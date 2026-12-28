#!/usr/bin/env node
// Data-integrity & crash-safety regression suite for unmake-ui improve.mjs.
// Covers: upfront input validation, custom-code survival, stale-report isolation,
// rollback synchronization, SIGINT interruption safety, and workspace reuse.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const TEST_DIR = dirname(fileURLToPath(import.meta.url));
const SCRIPTS_DIR = dirname(TEST_DIR);

function runProcess(cmd, args, cwd, { timeoutMs = 180000, allowFailure = false } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (c) => {
      stdout += c;
    });
    child.stderr.on('data', (c) => {
      stderr += c;
    });
    const timer = setTimeout(() => {
      child.kill('SIGTERM');
      reject(new Error(`${cmd} ${args.join(' ')} timed out\nSTDOUT:\n${stdout}\nSTDERR:\n${stderr}`));
    }, timeoutMs);
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      if (code !== 0 && !allowFailure) {
        reject(
          new Error(
            `${cmd} ${args.join(' ')} exited ${code ?? signal}\nSTDOUT:\n${stdout}\nSTDERR:\n${stderr}`,
          ),
        );
      } else {
        resolve({ code, signal, stdout, stderr });
      }
    });
  });
}

const runNode = (script, args, cwd, opts) =>
  runProcess(process.execPath, [join(SCRIPTS_DIR, script), ...args], cwd, opts);

function waitForChild(child, timeoutMs = 30000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {
        // ignore
      }
      reject(new Error('timed out waiting for child process to exit'));
    }, timeoutMs);
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      resolve({ code, signal });
    });
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const STATIC_SHADER = ([r, g, b]) => `#version 300 es
precision highp float;
uniform vec2 uResolution;
out vec4 fragColor;
void main() {
  vec2 uv = gl_FragCoord.xy / uResolution;
  fragColor = vec4(${r.toFixed(3)} + 0.05 * uv.x, ${g.toFixed(3)} + 0.03 * uv.y, ${b.toFixed(3)}, 1.0);
}
`;

async function writeStaticProject(ws, { name, shaderName, color, irPath }) {
  const resolvedIrPath = irPath ?? join(ws, '.uui/component.ir.json');
  const irDir = dirname(resolvedIrPath);
  const shaderRel = `shaders/${shaderName}.frag`;
  await mkdir(join(irDir, 'url', 'shaders'), { recursive: true });
  await writeFile(join(irDir, 'url', shaderRel), STATIC_SHADER(color), 'utf8');

  const ir = {
    version: '3.0',
    name,
    source: { kind: 'custom', ref: `integrity-test:${name}` },
    strategy: {
      primary: 'webgl-shader',
      renderMode: 'webgl2',
      confidence: 0.9,
      rationale: 'Static opaque captured shader with square corners for deterministic rollback tests.',
    },
    archetype: 'captured-shader',
    provenance: {},
    geometry: { width: 320, height: 200, radius: 0 },
    structure: {
      rootTag: 'div',
      layout: {},
      controls: [],
      nodes: [],
      states: {},
      svgFilters: [],
    },
    optics: {
      renderMode: 'webgl2',
      refraction: 0.05,
      dispersion: 0.1,
      metalness: 1,
      iridescence: 0,
      speed: 1,
      palette: ['#112233'],
    },
    kinematics: {
      motionType: 'static',
      durationS: 0.45,
      stiffness: 200,
      damping: 22,
      bezier: [0.22, 1, 0.36, 1],
      pointerReactive: false,
      draggable: false,
      loop: false,
      cssAnimations: [],
    },
    passes: [
      {
        id: 'main',
        kind: 'captured-glsl',
        fragmentFile: shaderRel,
        vertexFile: null,
        inputs: [],
        output: 'screen',
      },
    ],
    uniforms: {},
    domSlots: {
      title: '',
      subtitle: '',
      background: '#090b10',
      surfaceBg: '#112233',
      textColor: '#ffffff',
      elements: [],
    },
    props: [],
  };
  await writeFile(resolvedIrPath, `${JSON.stringify(ir, null, 2)}\n`, 'utf8');
  return { irPath: resolvedIrPath, ir };
}

async function makeMagentaReference(filePath, { width = 320, height = 200 } = {}) {
  await mkdir(dirname(filePath), { recursive: true });
  const centerBox = await sharp({
    create: {
      width: Math.round(width * 0.56),
      height: Math.round(height * 0.55),
      channels: 4,
      background: { r: 20, g: 30, b: 50, alpha: 1 },
    },
  })
    .png()
    .toBuffer();
  await sharp({
    create: {
      width,
      height,
      channels: 4,
      background: { r: 255, g: 0, b: 255, alpha: 1 },
    },
  })
    .composite([
      {
        input: centerBox,
        left: Math.round((width - Math.round(width * 0.56)) / 2),
        top: Math.round((height - Math.round(height * 0.55)) / 2),
      },
    ])
    .png()
    .toFile(filePath);
}

async function snapshotDir(dirPath) {
  const files = new Map();
  if (!existsSync(dirPath)) return files;
  const walk = async (curDir, prefix = '') => {
    const { readdir } = await import('node:fs/promises');
    const entries = await readdir(curDir, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      const full = join(curDir, entry.name);
      if (entry.isDirectory()) {
        await walk(full, rel);
      } else if (entry.isFile()) {
        files.set(rel, await readFile(full));
      }
    }
  };
  await walk(dirPath);
  return files;
}

function assertDirSnapshotsEqual(actual, expected, label) {
  assert.deepEqual(
    [...actual.keys()].sort(),
    [...expected.keys()].sort(),
    `${label}: file list changed`,
  );
  for (const [rel, buf] of expected.entries()) {
    assert.ok(
      actual.get(rel).equals(buf),
      `${label}: file bytes changed for ${rel}`,
    );
  }
}

let passed = 0;
const failures = [];
async function test(name, fn) {
  process.stdout.write(`  [integrity] ${name} ... `);
  try {
    await fn();
    passed += 1;
    console.log('ok');
  } catch (err) {
    failures.push({ name, error: err });
    console.log(`FAIL\n    ${String(err?.stack || err).split('\n').join('\n    ')}`);
  }
}

const workRoot = await mkdtemp(join(tmpdir(), 'unmake-ui-integrity-'));
try {
  console.log('unmake-ui improve.mjs data-integrity & safety tests\n');

  // -------------------------------------------------------------------------
  // 1. Custom code survival (baseline existing build + regression/no-improvement)
  // -------------------------------------------------------------------------
  await test('custom Component.tsx code survives a regression/no-improvement run byte-for-byte', async () => {
    const ws = join(workRoot, 't1-custom-survival');
    await mkdir(ws, { recursive: true });
    const { irPath } = await writeStaticProject(ws, {
      name: 'StaticCard',
      shaderName: 'static-t1',
      color: [0.12, 0.22, 0.38],
    });
    const outDir = join(ws, 'output');
    await runNode('emit.mjs', ['--ir', irPath, '--target', 'react', '--out', outDir], ws);

    const tsxPath = join(outDir, 'StaticCard.tsx');
    const originalTsx = await readFile(tsxPath, 'utf8');
    const customMarker =
      '\n// UUI_CUSTOM_MARKER_T1: user-customized component must never be lost\nexport const __uuiCustomMarkerT1 = "keep-me";\n';
    await writeFile(tsxPath, originalTsx + customMarker, 'utf8');
    const editedTsxBuf = await readFile(tsxPath);
    assert.ok(editedTsxBuf.toString('utf8').includes('UUI_CUSTOM_MARKER_T1'));

    const refPath = join(ws, 'magenta-ref.png');
    await makeMagentaReference(refPath);
    const historyPath = join(ws, 'history.json');

    const res = await runNode(
      'improve.mjs',
      [
        '--ir',
        irPath,
        '--target',
        'react',
        '--out',
        outDir,
        '--ref-image',
        refPath,
        '--max-iterations',
        '1',
        '--history',
        historyPath,
      ],
      ws,
    );
    assert.equal(res.code, 0, `improve failed:\n${res.stderr}\n${res.stdout}`);

    const history = JSON.parse(await readFile(historyPath, 'utf8'));
    assert.equal(history.iterations.length, 2, 'expected baseline + 1 fix iteration');
    assert.ok(
      history.iterations[1].appliedFixes.some((f) => f.startsWith('align-background')),
      `expected align-background fix, got ${JSON.stringify(history.iterations[1].appliedFixes)}`,
    );
    assert.equal(history.iterations[1].rolledBack, true, 'candidate must roll back when score does not improve');
    assert.equal(history.stopReason, 'rolled-back-to-best-snapshot');

    const finalTsxBuf = await readFile(tsxPath);
    assert.ok(
      finalTsxBuf.equals(editedTsxBuf),
      'customized Component.tsx must survive byte-for-byte after rollback',
    );
    assert.equal(existsSync(join(outDir, 'dist-component')), false);
  });

  // -------------------------------------------------------------------------
  // 2. Validation failures with stale READY report present
  // -------------------------------------------------------------------------
  await test('missing/invalid references fail upfront without touching files or reusing stale READY report', async () => {
    const ws = join(workRoot, 't2-validation');
    await mkdir(ws, { recursive: true });
    const { irPath } = await writeStaticProject(ws, {
      name: 'ValidationCard',
      shaderName: 'static-t2',
      color: [0.16, 0.24, 0.36],
    });
    const outDir = join(ws, 'output');
    await runNode('emit.mjs', ['--ir', irPath, '--target', 'react', '--out', outDir], ws);

    const verifyOutDir = join(ws, '.uui/verify');
    await mkdir(verifyOutDir, { recursive: true });
    const staleReport = {
      verdict: 'READY',
      verifiedAt: '2020-01-01T00:00:00.000Z',
      reference: { mode: 'url', source: join(ws, 'does-not-exist') },
      sentinel: 'STALE_READY_REPORT_SENTINEL',
    };
    await writeFile(join(verifyOutDir, 'report.json'), JSON.stringify(staleReport, null, 2), 'utf8');
    await writeFile(join(verifyOutDir, 'contact-sheet.png'), Buffer.from('stale-contact-sheet'));

    const originalOut = await snapshotDir(outDir);
    const originalVerify = await snapshotDir(verifyOutDir);
    const originalIr = await readFile(irPath);
    const historyPath = join(ws, '.uui/improve/history.json');

    // Empty ref-video directory with scene.json pointing only at missing frames.
    const badVideoDir = join(ws, 'bad-video');
    await mkdir(badVideoDir, { recursive: true });
    await writeFile(
      join(badVideoDir, 'scene.json'),
      JSON.stringify({ frames: [{ id: 0, t: 0, file: 'frame-0.png' }] }),
      'utf8',
    );

    // Non-empty but corrupt image file: upfront size check passes, verify.mjs must hard-fail.
    const badRefDir = join(ws, 'bad-url');
    await mkdir(badRefDir, { recursive: true });
    await writeFile(join(badRefDir, 'component.png'), Buffer.from('not a real png'));

    const failingCases = [
      {
        name: 'missing --ref-url',
        args: ['--ref-url', './does-not-exist'],
        match: /ref-url directory not found/i,
      },
      {
        name: 'multiple reference flags',
        args: ['--ref-url', join(ws, 'does-not-exist'), '--ref-image', join(ws, 'also-missing.png')],
        match: /ambiguous reference options/i,
      },
      {
        name: 'missing --ref-image',
        args: ['--ref-image', join(ws, 'missing.png')],
        match: /ref-image not found/i,
      },
      {
        name: '--ref-video with no existing frames',
        args: ['--ref-video', badVideoDir],
        match: /frame.*not found|no existing extracted frame/i,
      },
      {
        name: 'verify.mjs hard failure on corrupt reference image',
        args: ['--ref-url', badRefDir],
        match: /verify\.mjs failed|not a readable image|invalid/i,
      },
    ];

    for (const c of failingCases) {
      const res = await runNode(
        'improve.mjs',
        [
          '--ir',
          irPath,
          '--target',
          'react',
          '--out',
          outDir,
          '--max-iterations',
          '1',
          '--history',
          historyPath,
          ...c.args,
        ],
        ws,
        { allowFailure: true },
      );
      assert.notEqual(res.code ?? 0, 0, `${c.name}: expected non-zero exit`);
      assert.match(
        `${res.stderr}\n${res.stdout}`,
        c.match,
        `${c.name}: expected matching error message, got:\n${res.stderr}\n${res.stdout}`,
      );

      assertDirSnapshotsEqual(await snapshotDir(outDir), originalOut, `${c.name} outDir`);
      assertDirSnapshotsEqual(
        await snapshotDir(verifyOutDir),
        originalVerify,
        `${c.name} verifyOutDir`,
      );
      assert.ok(
        (await readFile(irPath)).equals(originalIr),
        `${c.name}: IR must remain byte-identical`,
      );
      assert.equal(
        existsSync(historyPath),
        false,
        `${c.name}: history must not be written on failure (must not claim READY)`,
      );

      const staleOnDisk = JSON.parse(await readFile(join(verifyOutDir, 'report.json'), 'utf8'));
      assert.equal(staleOnDisk.sentinel, 'STALE_READY_REPORT_SENTINEL');
    }
  });

  // -------------------------------------------------------------------------
  // 3. Forced regression rollback with existing out + verify artifacts
  // -------------------------------------------------------------------------
  await test('forced regression preserves every original outDir & verifyOutDir artifact intact', async () => {
    const ws = join(workRoot, 't3-rollback-artifacts');
    await mkdir(ws, { recursive: true });
    const { irPath } = await writeStaticProject(ws, {
      name: 'RollbackCard',
      shaderName: 'static-t3',
      color: [0.1, 0.3, 0.4],
    });
    const outDir = join(ws, 'output');
    await runNode('emit.mjs', ['--ir', irPath, '--target', 'react', '--out', outDir], ws);

    const tsxPath = join(outDir, 'RollbackCard.tsx');
    await writeFile(
      tsxPath,
      `${await readFile(tsxPath, 'utf8')}\n// UUI_CUSTOM_MARKER_T3\n`,
      'utf8',
    );

    const refPath = join(ws, 'magenta-ref.png');
    await makeMagentaReference(refPath);
    const verifyOutDir = join(ws, '.uui/verify');
    await runNode(
      'verify.mjs',
      [
        '--serve',
        outDir,
        '--ref-image',
        refPath,
        '--out',
        verifyOutDir,
        '--no-fail-exit',
      ],
      ws,
    );

    // Ensure the populate-verify produced all key synchronized artifacts.
    for (const rel of [
      'report.json',
      'contact-sheet.png',
      'ref-0.png',
      'build-0.png',
      'comparison.png',
      'live-probe.json',
    ]) {
      assert.equal(
        existsSync(join(verifyOutDir, rel)),
        true,
        `setup verify missing ${rel}`,
      );
    }
    const verifyBefore = await snapshotDir(verifyOutDir);
    assert.ok([...verifyBefore.keys()].some((k) => k.startsWith('frames/')));
    assert.ok([...verifyBefore.keys()].some((k) => k.startsWith('diffs/')));

    const outBefore = await snapshotDir(outDir);
    const irBefore = await readFile(irPath);
    const historyPath = join(ws, 'history.json');

    const res = await runNode(
      'improve.mjs',
      [
        '--ir',
        irPath,
        '--target',
        'react',
        '--out',
        outDir,
        '--ref-image',
        refPath,
        '--max-iterations',
        '2',
        '--history',
        historyPath,
      ],
      ws,
    );
    assert.equal(res.code, 0, `improve failed:\n${res.stderr}\n${res.stdout}`);

    const history = JSON.parse(await readFile(historyPath, 'utf8'));
    assert.equal(history.stopReason, 'rolled-back-to-best-snapshot');
    assert.equal(history.bestIteration, 0);
    assert.equal(history.iterations[1].rolledBack, true);

    const outAfter = await snapshotDir(outDir);
    const verifyAfter = await snapshotDir(verifyOutDir);
    assertDirSnapshotsEqual(outAfter, outBefore, 'outDir after forced regression');
    assertDirSnapshotsEqual(verifyAfter, verifyBefore, 'verifyOutDir after forced regression');
    assert.ok((await readFile(irPath)).equals(irBefore), 'IR must be restored byte-for-byte');

    // Synchronized evidence: <outDir>/verification/report.json matches verifyOutDir/report.json.
    assert.ok(
      (await readFile(join(outDir, 'verification', 'report.json'))).equals(
        await readFile(join(verifyOutDir, 'report.json')),
      ),
      'outDir/verification/report.json must stay synchronized with verifyOutDir/report.json',
    );
  });

  // -------------------------------------------------------------------------
  // 4. SIGINT interruption safety on existing customized project
  // -------------------------------------------------------------------------
  await test('SIGINT mid-run leaves existing customized project files intact and usable', async () => {
    const ws = join(workRoot, 't4-interrupt');
    await mkdir(ws, { recursive: true });
    const { irPath } = await writeStaticProject(ws, {
      name: 'InterruptCard',
      shaderName: 'static-t4',
      color: [0.14, 0.26, 0.42],
    });
    const outDir = join(ws, 'output');
    await runNode('emit.mjs', ['--ir', irPath, '--target', 'react', '--out', outDir], ws);

    const tsxPath = join(outDir, 'InterruptCard.tsx');
    await writeFile(
      tsxPath,
      `${await readFile(tsxPath, 'utf8')}\n// UUI_CUSTOM_MARKER_T4\n`,
      'utf8',
    );
    const refPath = join(ws, 'magenta-ref.png');
    await makeMagentaReference(refPath);

    const irBefore = await readFile(irPath);
    const outBefore = await snapshotDir(outDir);

    const child = spawn(
      process.execPath,
      [
        join(SCRIPTS_DIR, 'improve.mjs'),
        '--ir',
        irPath,
        '--target',
        'react',
        '--out',
        outDir,
        '--ref-image',
        refPath,
        '--max-iterations',
        '2',
        '--history',
        join(ws, 'history.json'),
      ],
      { cwd: ws, stdio: ['ignore', 'pipe', 'pipe'] },
    );
    let childOutput = '';
    child.stdout.on('data', (c) => {
      childOutput += c;
    });
    child.stderr.on('data', (c) => {
      childOutput += c;
    });
    const closePromise = waitForChild(child, 30000);

    // Let improve enter its isolated baseline verification (Chromium launch takes seconds).
    await sleep(1200);
    assert.equal(
      child.exitCode,
      null,
      `improve exited before interruption window:\n${childOutput}`,
    );
    child.kill('SIGINT');
    const { code, signal } = await closePromise;
    assert.notEqual(
      code ?? 0,
      0,
      `expected non-zero exit after SIGINT (code=${code}, signal=${signal})`,
    );

    assertDirSnapshotsEqual(await snapshotDir(outDir), outBefore, 'outDir after SIGINT');
    assert.ok((await readFile(irPath)).equals(irBefore), 'IR must be intact after SIGINT');
    assert.ok(
      (await readFile(tsxPath, 'utf8')).includes('UUI_CUSTOM_MARKER_T4'),
      'custom marker must remain after SIGINT',
    );

    // Usability check: the untouched build still verifies (compile/preview health PASS).
    const usabilityVerifyDir = join(ws, '.usability-verify');
    const verifyRes = await runNode(
      'verify.mjs',
      [
        '--serve',
        outDir,
        '--ref-image',
        refPath,
        '--out',
        usabilityVerifyDir,
        '--no-fail-exit',
        '--no-live',
      ],
      ws,
    );
    assert.equal(verifyRes.code, 0, `untouched project verify failed:\n${verifyRes.stderr}`);
    const usableReport = JSON.parse(
      await readFile(join(usabilityVerifyDir, 'report.json'), 'utf8'),
    );
    assert.equal(usableReport.previewHealth, 'PASS');
    assert.equal(usableReport.compileCheck.passed, true);
  });

  // -------------------------------------------------------------------------
  // 5. Reused workspace with a different component (clear stale evidence)
  // -------------------------------------------------------------------------
  await test('reused workspace with a different component clears stale artifacts & verdict', async () => {
    const ws = join(workRoot, 't5-reused-workspace');
    await mkdir(ws, { recursive: true });
    const irPath = join(ws, '.uui/component.ir.json');

    // Component A: generate + verify into .uui/verify.
    await writeStaticProject(ws, {
      name: 'ComponentA',
      shaderName: 'comp-a',
      color: [0.05, 0.55, 0.15],
      irPath,
    });
    const outA = join(ws, 'output-a');
    await runNode('emit.mjs', ['--ir', irPath, '--target', 'react', '--out', outA], ws);
    const refA = join(ws, 'ref-a.png');
    await makeMagentaReference(refA);
    const verifyOutDir = join(ws, '.uui/verify');
    await runNode(
      'verify.mjs',
      [
        '--serve',
        outA,
        '--ref-image',
        refA,
        '--out',
        verifyOutDir,
        '--no-fail-exit',
      ],
      ws,
    );
    const buildA = await readFile(join(verifyOutDir, 'build-0.png'));

    // Poison A's report with a stale READY verdict sentinel + stale artifact files.
    const staleReportPath = join(verifyOutDir, 'report.json');
    const staleReport = JSON.parse(await readFile(staleReportPath, 'utf8'));
    staleReport.verdict = 'READY';
    staleReport.__staleSentinel = 'FROM_COMPONENT_A';
    await writeFile(staleReportPath, JSON.stringify(staleReport, null, 2), 'utf8');
    await writeFile(join(verifyOutDir, 'frames', 'stale-component-a.png'), Buffer.from('stale-a'));
    await writeFile(join(verifyOutDir, 'stale-component-a.txt'), 'stale-a', 'utf8');

    // Component B in the SAME workspace (overwrites IR, different component/name/shader/reference).
    await writeStaticProject(ws, {
      name: 'ComponentB',
      shaderName: 'comp-b',
      color: [0.05, 0.2, 0.6],
      irPath,
    });
    const refB = join(ws, 'ref-b.png');
    await makeMagentaReference(refB);
    const historyPath = join(ws, '.uui/improve/history.json');

    // Deliberately omit --out to exercise the new ./output default.
    const res = await runNode(
      'improve.mjs',
      [
        '--ir',
        '.uui/component.ir.json',
        '--target',
        'react',
        '--ref-image',
        refB,
        '--max-iterations',
        '1',
        '--history',
        historyPath,
      ],
      ws,
    );
    assert.equal(res.code, 0, `improve failed:\n${res.stderr}\n${res.stdout}`);

    const outB = join(ws, 'output');
    assert.equal(existsSync(outB), true, 'default --out ./output must be populated');
    assert.equal(
      existsSync(join(ws, 'dist-component')),
      false,
      'default --out must no longer be ./dist-component',
    );
    assert.ok(existsSync(join(outB, 'ComponentB.tsx')));

    assert.equal(
      existsSync(join(verifyOutDir, 'frames', 'stale-component-a.png')),
      false,
      'stale frame from component A must be removed',
    );
    assert.equal(
      existsSync(join(verifyOutDir, 'stale-component-a.txt')),
      false,
      'stale file from component A must be removed',
    );
    assert.equal(
      existsSync(join(outB, 'verification', 'stale-component-a.txt')),
      false,
      'stale verification file must not be copied into new output',
    );

    const reportB = JSON.parse(await readFile(join(verifyOutDir, 'report.json'), 'utf8'));
    assert.equal(reportB.__staleSentinel, undefined, 'stale A report must not survive');
    assert.equal(reportB.reference.source, refB, 'report must reference component B reference');
    assert.ok(reportB.verdict !== 'READY', 'B baseline must not inherit A stale READY verdict');
    assert.ok(
      (await readFile(join(outB, 'verification', 'report.json'))).equals(
        await readFile(join(verifyOutDir, 'report.json')),
      ),
      'out verification report must match fresh verifyOutDir report',
    );

    const buildB = await readFile(join(verifyOutDir, 'build-0.png'));
    assert.ok(!buildB.equals(buildA), 'build-0.png must be regenerated from component B');

    const history = JSON.parse(await readFile(historyPath, 'utf8'));
    assert.notEqual(history.iterations[0].verdict, 'READY', 'stale A READY must not influence B history');
    assert.equal(history.finalVerdict, reportB.verdict);
  });

  // -------------------------------------------------------------------------
  // 6. Unsafe --out paths & non-build directories are rejected upfront
  // -------------------------------------------------------------------------
  await test('unsafe --out paths, regular files, and non-build directories are rejected before mutation', async () => {
    const ws = join(workRoot, 't6-unsafe-out');
    await mkdir(ws, { recursive: true });
    const { irPath } = await writeStaticProject(ws, {
      name: 'SafetyCard',
      shaderName: 'static-t6',
      color: [0.1, 0.2, 0.3],
    });
    const irDir = dirname(irPath);
    const verifyOutDir = join(irDir, 'verify');
    const outFile = join(ws, 'not-a-dir.txt');
    await writeFile(outFile, 'keep-me-file', 'utf8');
    const userDir = join(ws, 'user-files');
    await mkdir(userDir, { recursive: true });
    await writeFile(join(userDir, 'README.md'), 'user readme\n', 'utf8');
    await writeFile(join(userDir, 'style.css'), 'body { color: red; }\n', 'utf8');
    const histOut = join(ws, 'hist-out');
    const irBefore = await readFile(irPath);

    const cases = [
      { name: 'cwd', out: ws, extra: [], match: /--out must not/i },
      { name: 'filesystem root', out: '/', extra: [], match: /filesystem root/i },
      { name: 'ir dir', out: irDir, extra: [], match: /--out must not equal or contain/i },
      { name: 'verify dir', out: verifyOutDir, extra: [], match: /verify output directory/i },
      { name: 'inside verify dir', out: join(verifyOutDir, 'nested'), extra: [], match: /verify output directory/i },
      { name: 'contains history', out: histOut, extra: ['--history', join(histOut, 'history.json')], match: /history path/i },
      { name: 'regular file', out: outFile, extra: [], match: /not a directory/i },
      { name: 'non-build user dir', out: userDir, extra: [], match: /does not contain an unmake-ui build|refusing to overwrite/i },
    ];
    for (const c of cases) {
      const res = await runNode(
        'improve.mjs',
        ['--ir', irPath, '--target', 'react', '--out', c.out, '--max-iterations', '1', ...c.extra],
        ws,
        { allowFailure: true },
      );
      assert.notEqual(res.code ?? 0, 0, `${c.name}: expected non-zero exit`);
      assert.match(
        `${res.stderr}\n${res.stdout}`,
        c.match,
        `${c.name}: unexpected error output:\n${res.stderr}\n${res.stdout}`,
      );
      assert.ok((await readFile(irPath)).equals(irBefore), `${c.name}: IR must stay untouched`);
    }
    assert.equal(await readFile(outFile, 'utf8'), 'keep-me-file');
    assert.equal(await readFile(join(userDir, 'README.md'), 'utf8'), 'user readme\n');
    assert.equal(await readFile(join(userDir, 'style.css'), 'utf8'), 'body { color: red; }\n');
    assert.equal(existsSync(join(histOut, 'history.json')), false);
  });

  // -------------------------------------------------------------------------
  // 7. Symlink containment: shader staging + snapshot escaping symlink
  // -------------------------------------------------------------------------
  await test('symlinked shader escaping IR dir and escaping symlink in --out are refused', async () => {
    const ws = join(workRoot, 't7-symlink-shader');
    await mkdir(ws, { recursive: true });
    const { irPath } = await writeStaticProject(ws, {
      name: 'SymlinkCard',
      shaderName: 'static-t7',
      color: [0.2, 0.3, 0.4],
    });
    const outsideShader = join(ws, 'outside.frag');
    await writeFile(outsideShader, STATIC_SHADER([0.1, 0.1, 0.1]), 'utf8');
    const shaderLink = join(dirname(irPath), 'url', 'shaders', 'static-t7.frag');
    await rm(shaderLink);
    await symlink(outsideShader, shaderLink);
    const outDirA = join(ws, 'output-a');
    const resA = await runNode(
      'improve.mjs',
      ['--ir', irPath, '--target', 'react', '--out', outDirA, '--max-iterations', '1'],
      ws,
      { allowFailure: true },
    );
    assert.notEqual(resA.code ?? 0, 0, 'escaping shader symlink must be rejected');
    assert.match(
      `${resA.stderr}\n${resA.stdout}`,
      /escapes IR directory/i,
      `unexpected error output:\n${resA.stderr}\n${resA.stdout}`,
    );
    assert.equal(existsSync(outDirA), false, 'no output directory should be created');

    // Escaping symlink inside an existing build must be refused by snapshotDirFiles.
    const wsB = join(workRoot, 't7-symlink-out');
    await mkdir(wsB, { recursive: true });
    const projectB = await writeStaticProject(wsB, {
      name: 'SymlinkOutCard',
      shaderName: 'static-t7b',
      color: [0.2, 0.3, 0.4],
    });
    const outDirB = join(wsB, 'output');
    await runNode('emit.mjs', ['--ir', projectB.irPath, '--target', 'react', '--out', outDirB], wsB);
    const outsideSecret = join(wsB, 'outside-secret.txt');
    await writeFile(outsideSecret, 'secret', 'utf8');
    await symlink(outsideSecret, join(outDirB, 'escape-link.txt'));
    const outBefore = await snapshotDir(outDirB);
    const resB = await runNode(
      'improve.mjs',
      ['--ir', projectB.irPath, '--target', 'react', '--out', outDirB, '--max-iterations', '1'],
      wsB,
      { allowFailure: true },
    );
    assert.notEqual(resB.code ?? 0, 0, 'escaping symlink in --out must be refused');
    assert.match(
      `${resB.stderr}\n${resB.stdout}`,
      /refusing symlink/i,
      `unexpected error output:\n${resB.stderr}\n${resB.stdout}`,
    );
    assertDirSnapshotsEqual(await snapshotDir(outDirB), outBefore, 'outDir with escaping symlink');
  });

  // -------------------------------------------------------------------------
  // 8. ref-video scene.json frame traversal / symlink escape rejected
  // -------------------------------------------------------------------------
  await test('--ref-video scene.json traversal and symlink frame escapes are rejected upfront', async () => {
    const ws = join(workRoot, 't8-refvideo-escape');
    await mkdir(ws, { recursive: true });
    const { irPath } = await writeStaticProject(ws, {
      name: 'VideoEscapeCard',
      shaderName: 'static-t8',
      color: [0.15, 0.25, 0.35],
    });
    const victim = join(ws, 'victim.png');
    await makeMagentaReference(victim);
    const refDir = join(ws, 'ref-video');
    await mkdir(refDir, { recursive: true });
    const outDir = join(ws, 'output');
    const historyPath = join(ws, 'history.json');

    await writeFile(
      join(refDir, 'scene.json'),
      JSON.stringify({ frames: [{ id: 0, t: 0, file: '../victim.png' }] }),
      'utf8',
    );
    let res = await runNode(
      'improve.mjs',
      ['--ir', irPath, '--out', outDir, '--ref-video', refDir, '--history', historyPath],
      ws,
      { allowFailure: true },
    );
    assert.notEqual(res.code ?? 0, 0);
    assert.match(`${res.stderr}\n${res.stdout}`, /escapes reference directory/i);
    assert.equal(existsSync(outDir), false);
    assert.equal(existsSync(historyPath), false);

    await symlink(victim, join(refDir, 'evil.png'));
    await writeFile(
      join(refDir, 'scene.json'),
      JSON.stringify({ frames: [{ id: 0, t: 0, file: 'evil.png' }] }),
      'utf8',
    );
    res = await runNode(
      'improve.mjs',
      ['--ir', irPath, '--out', outDir, '--ref-video', refDir, '--history', historyPath],
      ws,
      { allowFailure: true },
    );
    assert.notEqual(res.code ?? 0, 0);
    assert.match(`${res.stderr}\n${res.stdout}`, /escapes reference directory/i);
    assert.equal(existsSync(outDir), false);
  });

  // -------------------------------------------------------------------------
  // 9. Baseline-preserved path refreshes stale verifyOutDir without touching source
  // -------------------------------------------------------------------------
  await test('baseline-preserved path refreshes stale verifyOutDir from fresh baseline and keeps component source intact', async () => {
    const ws = join(workRoot, 't9-baseline-verify-sync');
    await mkdir(ws, { recursive: true });
    const { irPath } = await writeStaticProject(ws, {
      name: 'VerifySyncCard',
      shaderName: 'static-t9',
      color: [0.12, 0.22, 0.38],
    });
    const outDir = join(ws, 'output');
    await runNode('emit.mjs', ['--ir', irPath, '--target', 'react', '--out', outDir], ws);
    const tsxPath = join(outDir, 'VerifySyncCard.tsx');
    const customMarker = '\n// UUI_CUSTOM_MARKER_T9: stays intact\nexport const __t9 = "keep";\n';
    await writeFile(tsxPath, `${await readFile(tsxPath, 'utf8')}${customMarker}`, 'utf8');
    const tsxBefore = await readFile(tsxPath);

    // Plant a stale verify dir from a different reference/component.
    const verifyOutDir = join(ws, '.uui/verify');
    await mkdir(join(verifyOutDir, 'frames'), { recursive: true });
    await writeFile(
      join(verifyOutDir, 'report.json'),
      JSON.stringify({
        verdict: 'READY',
        verifiedAt: '2020-01-01T00:00:00.000Z',
        reference: { mode: 'url', source: join(ws, 'stale-old-ref') },
        __staleSentinel: 'OLD_VERIFY_T9',
      }),
      'utf8',
    );
    await writeFile(join(verifyOutDir, 'stale-file.txt'), 'stale', 'utf8');
    await writeFile(join(verifyOutDir, 'frames', 'stale-frame.png'), 'stale', 'utf8');

    const refPath = join(ws, 'magenta-ref.png');
    await makeMagentaReference(refPath);
    const historyPath = join(ws, 'history.json');
    const res = await runNode(
      'improve.mjs',
      [
        '--ir',
        irPath,
        '--out',
        outDir,
        '--ref-image',
        refPath,
        '--max-iterations',
        '1',
        '--history',
        historyPath,
      ],
      ws,
    );
    assert.equal(res.code, 0, `improve failed:\n${res.stderr}\n${res.stdout}`);

    // Component source untouched.
    assert.ok((await readFile(tsxPath)).equals(tsxBefore), 'Component.tsx must stay byte-identical');

    // verifyOutDir refreshed cleanly from fresh baseline verification.
    assert.equal(existsSync(join(verifyOutDir, 'stale-file.txt')), false);
    assert.equal(existsSync(join(verifyOutDir, 'frames', 'stale-frame.png')), false);
    const freshReport = JSON.parse(await readFile(join(verifyOutDir, 'report.json'), 'utf8'));
    assert.equal(freshReport.__staleSentinel, undefined);
    assert.equal(freshReport.reference.mode, 'image');
    assert.equal(freshReport.reference.source, refPath);
    assert.notEqual(freshReport.verdict, 'READY');

    const history = JSON.parse(await readFile(historyPath, 'utf8'));
    assert.equal(history.bestIteration, 0);
  });

  // -------------------------------------------------------------------------
  // 10. Composite score & functional regression guard cover ALL audits
  // -------------------------------------------------------------------------
  await test('improve.mjs composite score & functional regression cover every audit and preview failure', async () => {
    const src = await readFile(join(SCRIPTS_DIR, 'improve.mjs'), 'utf8');
    const listMatch = /const ALL_AUDIT_KEYS = \[([\s\S]*?)\];/.exec(src);
    assert.ok(listMatch, 'ALL_AUDIT_KEYS list must exist');
    for (const key of [
      'tabAudit',
      'switchAudit',
      'accordionAudit',
      'rangeAudit',
      'stepperAudit',
      'checkboxAudit',
      'radioAudit',
      'dropdownAudit',
      'pointerAudit',
    ]) {
      assert.match(listMatch[1], new RegExp(`'${key}'`), `ALL_AUDIT_KEYS missing ${key}`);
    }
    const scoreFn = /function computeCompositeScore\(report\) \{[\s\S]*?\n\}/.exec(src)?.[0] || '';
    assert.ok(scoreFn, 'computeCompositeScore must exist');
    assert.match(scoreFn, /ALL_AUDIT_KEYS/);
    assert.match(scoreFn, /svgIdUnique/);
    assert.match(scoreFn, /reducedMotionSupported/);
    assert.match(scoreFn, /previewConsistency[\s\S]*FAIL/);
    const regFn = /function hasFunctionalRegression\(bestReport, nextReport\) \{[\s\S]*?\n\}/.exec(src)?.[0] || '';
    assert.ok(regFn, 'hasFunctionalRegression must exist');
    assert.match(regFn, /ALL_AUDIT_KEYS/);
    assert.match(regFn, /svgIdUnique/);
    assert.match(regFn, /reducedMotionSupported/);
    assert.match(regFn, /previewConsistency/);
  });
} finally {
  await rm(workRoot, { recursive: true, force: true });
}

if (failures.length > 0) {
  console.error(`\n${failures.length} integrity test(s) failed (${passed} passed):`);
  for (const f of failures) {
    console.error(`  x ${f.name}`);
  }
  process.exitCode = 1;
} else {
  console.log(`\nAll ${passed} integrity tests passed!`);
}
