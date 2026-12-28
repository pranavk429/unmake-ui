#!/usr/bin/env node
// Comprehensive End-to-End & Negative Regression CI Suite for unmake-ui v3.0 (by Pranav / @pranavk429).
// Every verification test checks REAL emitted code — never self-comparison against fixtures!
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const TEST_DIR = dirname(fileURLToPath(import.meta.url));
const SCRIPTS_DIR = dirname(TEST_DIR);
const FIXTURES_DIR = join(TEST_DIR, 'fixtures');
const { launchBrowser } = await import(join(SCRIPTS_DIR, 'lib/browser.mjs'));
const { serveDirectory } = await import(join(SCRIPTS_DIR, 'lib/static-server.mjs'));

function runProcess(cmd, args, cwd, { timeoutMs = 120000, allowFailure = false } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (c) => { stdout += c; });
    child.stderr.on('data', (c) => { stderr += c; });
    const timer = setTimeout(() => {
      child.kill('SIGTERM');
      reject(new Error(`${cmd} ${args.join(' ')} timed out\nSTDOUT:\n${stdout}\nSTDERR:\n${stderr}`));
    }, timeoutMs);
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code !== 0 && !allowFailure) {
        reject(new Error(`${cmd} ${args.join(' ')} exited ${code}\nSTDOUT:\n${stdout}\nSTDERR:\n${stderr}`));
      } else {
        resolve({ code, stdout, stderr });
      }
    });
  });
}

const runNode = (script, args, cwd, opts) =>
  runProcess(process.execPath, [join(SCRIPTS_DIR, script), ...args], cwd, opts);
const runPy = (scriptPath, args, cwd, opts) =>
  runProcess('python3', [scriptPath, ...args], cwd, opts);

const server = createServer(async (req, res) => {
  const urlObj = new URL(req.url || '/', 'http://127.0.0.1');
  let file = 'liquid-glass.html';
  if (urlObj.pathname === '/liquid-metal') file = 'liquid-metal.html';
  else if (urlObj.pathname === '/xss-literal') file = 'xss-literal.html';
  else if (urlObj.pathname === '/benchmark') file = 'benchmark-cases.html';
  else if (urlObj.pathname === '/liquid-glass') file = 'liquid-glass.html';

  try {
    const html = await readFile(join(FIXTURES_DIR, file), 'utf8');
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(html);
  } catch (err) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end(err.message);
  }
});

await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const { port } = server.address();
const baseUrl = `http://127.0.0.1:${port}`;
const glassUrl = `${baseUrl}/liquid-glass`;
const metalUrl = `${baseUrl}/liquid-metal`;
const tabsBgUrl = `${baseUrl}/benchmark?case=everyday-tabs-bg-webgl`;
const xssUrl = `${baseUrl}/xss-literal`;

const workDir = await mkdtemp(join(tmpdir(), 'unmake-ui-v3-test-'));

let passed = 0;
const failures = [];
const test = async (name, fn) => {
  process.stdout.write(`  [test] ${name} ... `);
  try {
    await fn();
    passed += 1;
    console.log('ok');
  } catch (err) {
    failures.push({ name, error: err });
    console.log(`FAIL\n    ${String(err.message || err).split('\n').join('\n    ')}`);
  }
};

try {
  console.log(`unmake-ui v3.0 E2E & Negative Regression CI Suite (fixture server on 127.0.0.1:${port})\n`);

  // -------------------------------------------------------------------------
  // 1. Unit tests
  // -------------------------------------------------------------------------
  await test('v2-unit.test.mjs validates common, glsl-debloat, IR v3, shader kernels, static-server, and 8-target emit', async () => {
    const { stdout } = await runProcess(process.execPath, [join(TEST_DIR, 'v2-unit.test.mjs')], workDir);
    assert.match(stdout, /All \d+ v3\.0 unit tests passed/);
  });

  // -------------------------------------------------------------------------
  // 2. doctor.mjs & detect-project.mjs
  // -------------------------------------------------------------------------
  await test('doctor.mjs passes in text and --json modes', async () => {
    const { stdout } = await runNode('doctor.mjs', [], workDir);
    assert.match(stdout, /All checks passed/);
    const jsonRes = await runNode('doctor.mjs', ['--json'], workDir);
    const parsed = JSON.parse(jsonRes.stdout);
    assert.equal(parsed.ok, true);
    assert.equal(parsed.node.ok, true);
    assert.equal(parsed.browser.ok, true);
    assert.equal(parsed.webgl2.ok, true);
    assert.equal(parsed.video.ffmpeg.ok, true);
  });

  await test('detect-project.mjs identifies Next.js+TS+Tailwind v4 and plain-html projects', async () => {
    const nextDir = join(workDir, 'proj-next');
    await mkdir(join(nextDir, 'src/app'), { recursive: true });
    await mkdir(join(nextDir, 'src/components'), { recursive: true });
    await writeFile(
      join(nextDir, 'package.json'),
      JSON.stringify({
        name: 'demo-next',
        dependencies: { next: '15.1.0', react: '19.0.0' },
        devDependencies: { typescript: '5.8.0', '@tailwindcss/postcss': '4.0.0' },
      }),
    );
    await writeFile(join(nextDir, 'pnpm-lock.yaml'), 'lockfileVersion: 9.0\n');
    const r1 = await runNode('detect-project.mjs', ['--dir', nextDir, '--json'], workDir);
    const d1 = JSON.parse(r1.stdout);
    assert.equal(d1.framework, 'nextjs-app');
    assert.equal(d1.typescript, true);
    assert.equal(d1.tailwind, 'v4');
    assert.equal(d1.packageManager, 'pnpm');
    assert.equal(d1.recommendedTarget, 'react');

    const plainDir = join(workDir, 'proj-plain');
    await mkdir(plainDir, { recursive: true });
    const r2 = await runNode('detect-project.mjs', ['--dir', plainDir, '--json'], workDir);
    const d2 = JSON.parse(r2.stdout);
    assert.equal(d2.framework, 'plain-html');
    assert.equal(d2.recommendedTarget, 'html');
  });

  // -------------------------------------------------------------------------
  // 3. SSRF guard & missing explicit --selector
  // -------------------------------------------------------------------------
  await test('capture-url.mjs blocks localhost without --allow-local and rejects missing explicit --selector', async () => {
    const ssrf = await runNode('capture-url.mjs', [metalUrl, '--selector', '#metal-badge', '--out', '.uui/ssrf-test'], workDir, { allowFailure: true });
    assert.notEqual(ssrf.code, 0, 'localhost without --allow-local must fail');
    assert.match(ssrf.stderr + ssrf.stdout, /private|local|--allow-local/i);

    const badSel = await runNode(
      'capture-url.mjs',
      [metalUrl, '--allow-local', '--selector', '#nonexistent-selector-xyz', '--out', '.uui/bad-sel', '--wait', '200'],
      workDir,
      { allowFailure: true },
    );
    assert.notEqual(badSel.code, 0, 'missing explicit --selector must exit non-zero');
  });

  // -------------------------------------------------------------------------
  // 4. capture-url.mjs on liquid-glass, liquid-metal, and 3-tab control over WebGL background
  // -------------------------------------------------------------------------
  await test('capture-url.mjs extracts liquid-glass SVG displacement, CDP handlers, drag/tilt & IR v3', async () => {
    const glassOut = join(workDir, '.uui/url-glass');
    const glassIr = join(workDir, '.uui/glass.ir.json');
    await runNode('capture-url.mjs', [glassUrl, '--allow-local', '--selector', '#glass-card', '--out', glassOut, '--ir', glassIr, '--wait', '300'], workDir);
    assert.ok(existsSync(join(glassOut, 'component.png')));
    assert.ok(existsSync(join(glassOut, 'context.png')));
    assert.ok(existsSync(glassIr));

    const forensics = JSON.parse(await readFile(join(glassOut, 'forensics.json'), 'utf8'));
    assert.ok(forensics.svgFilters.length >= 1, 'must capture SVG <filter> chain');
    const dispPrim = forensics.svgFilters[0].primitives.find((p) => p.tag.toLowerCase() === 'fedisplacementmap');
    assert.ok(dispPrim && dispPrim.attrs.scale === '28', 'must extract feDisplacementMap scale=28');
    assert.ok(forensics.eventHandlers.some((h) => h.event === 'pointermove'));
    assert.ok(forensics.eventHandlers.some((h) => h.event === 'pointerdown'));

    const material = JSON.parse(await readFile(join(glassOut, 'material.json'), 'utf8'));
    assert.equal(material.hasSvgDisplacement, true);
    assert.equal(material.pointerReactive, true);
    assert.equal(material.draggable, true);

    const ir = JSON.parse(await readFile(glassIr, 'utf8'));
    assert.equal(ir.version, '3.0');
    assert.equal(ir.archetype, 'svg-glass');
    assert.equal(ir.optics.renderMode, 'svg-displacement');
  });

  await test('capture-url.mjs extracts liquid-metal Render-Pass DAG, Uniform Causality, clean GLSL & IR v3', async () => {
    await runNode('capture-url.mjs', [metalUrl, '--allow-local', '--selector', '#metal-badge', '--out', '.uui/url', '--wait', '300'], workDir);
    const forensics = JSON.parse(await readFile(join(workDir, '.uui/url/forensics.json'), 'utf8'));
    assert.ok(forensics.shaders.length >= 2);
    assert.ok(forensics.shaders[0].cleanFile && existsSync(join(workDir, '.uui/url', forensics.shaders[0].cleanFile)));
    assert.ok(forensics.renderGraph.passes.length >= 1);
    assert.ok(forensics.uniforms.includes('uTime') && forensics.uniforms.includes('uIridescence'));
    assert.equal(forensics.uniformSamples.uIridescence, 0.45);
    assert.equal(forensics.uniformCausality.uPointer?.binding, 'pointer_reactive');
    assert.equal(forensics.uniformCausality.uPointerVel?.binding, 'pointer_velocity');
    assert.equal(forensics.uniformCausality.uResolution?.binding, 'resolution');

    const ir = JSON.parse(await readFile(join(workDir, '.uui/component.ir.json'), 'utf8'));
    assert.equal(ir.version, '3.0');
    assert.equal(ir.archetype, 'liquid-metal');
    assert.equal(ir.optics.iridescence, 0.45);
    assert.equal(ir.passes[0].kind, 'captured-glsl');
  });

  await test('capture-url.mjs target-scopes 3-tab control over unrelated full-screen WebGL background', async () => {
    const tabsOut = join(workDir, '.uui/url-tabs');
    const tabsIr = join(workDir, '.uui/tabs.ir.json');
    await runNode('capture-url.mjs', [tabsBgUrl, '--allow-local', '--selector', '#target', '--out', tabsOut, '--ir', tabsIr, '--wait', '350'], workDir);
    const forensics = JSON.parse(await readFile(join(tabsOut, 'forensics.json'), 'utf8'));
    assert.equal(forensics.targetContexts.length, 0, 'unrelated background WebGL canvas must NOT leak into targetContexts');
    assert.equal(forensics.targetShaders.length, 0, 'unrelated background WebGL shaders must NOT leak into targetShaders');

    const material = JSON.parse(await readFile(join(tabsOut, 'material.json'), 'utf8'));
    assert.equal(material.draggable, false, 'ordinary tab bar over animated background must have draggable=false');

    const ir = JSON.parse(await readFile(tabsIr, 'utf8'));
    assert.equal(ir.version, '3.0');
    assert.equal(ir.archetype, 'interactive-dom', `expected interactive-dom, got ${ir.archetype}`);
    assert.equal(ir.kinematics.draggable, false);
    assert.equal(ir.structure.controls[0]?.kind, 'tabs');
    assert.deepEqual(ir.structure.controls[0]?.labels, ['Overview', 'Analytics', 'Settings']);
  });

  // -------------------------------------------------------------------------
  // 5. Video forensics: spring-motion (with & without --color), glass-lens, metal-ripples, invalid --roi
  // -------------------------------------------------------------------------
  const clipsDir = join(workDir, 'clips');
  await test('generate synthetic GIF/MP4 clips and validate analyze-video.py invalid --roi rejection', async () => {
    await runPy(join(FIXTURES_DIR, 'make_synthetic_clip.py'), [clipsDir], workDir);
    assert.ok(existsSync(join(clipsDir, 'spring-motion.gif')));
    assert.ok(existsSync(join(clipsDir, 'glass-lens.mp4')));
    assert.ok(existsSync(join(clipsDir, 'metal-ripples.mp4')));

    const badRoi = await runPy(
      join(SCRIPTS_DIR, 'analyze-video.py'),
      [join(clipsDir, 'spring-motion.gif'), '--out', join(workDir, '.uui/bad-roi'), '--roi', '-5,0,10,10'],
      workDir,
      { allowFailure: true },
    );
    assert.notEqual(badRoi.code, 0, 'negative --roi must exit non-zero');
    const badRoi2 = await runPy(
      join(SCRIPTS_DIR, 'analyze-video.py'),
      [join(clipsDir, 'spring-motion.gif'), '--out', join(workDir, '.uui/bad-roi2'), '--roi', '10,10,0,50'],
      workDir,
      { allowFailure: true },
    );
    assert.notEqual(badRoi2.code, 0, 'zero-width --roi must exit non-zero');
  });

  await test('analyze-video.py tracks spring-motion.gif both WITHOUT --color and WITH --color', async () => {
    // Without --color (automatic adaptive foreground segmentation)
    const autoOut = join(workDir, '.uui/video-spring-auto');
    const autoIrPath = join(workDir, '.uui/spring-auto.ir.json');
    await runPy(join(SCRIPTS_DIR, 'analyze-video.py'), [join(clipsDir, 'spring-motion.gif'), '--out', autoOut, '--ir', autoIrPath], workDir);
    const autoCurves = JSON.parse(await readFile(join(autoOut, 'curves.json'), 'utf8'));
    assert.ok(autoCurves.fits.cx, 'auto mode must fit cx trajectory without --color');
    assert.equal(autoCurves.fits.cx.models[0].name, 'underdamped', `expected underdamped without --color, got ${autoCurves.fits.cx.models[0].name}`);
    const autoIr = JSON.parse(await readFile(autoIrPath, 'utf8'));
    assert.equal(autoIr.version, '3.0');
    assert.ok(autoIr.kinematics.trajectories.length >= 1, 'auto spring IR must contain trajectory');

    // With --color
    const colorOut = join(workDir, '.uui/video-spring');
    const colorIrPath = join(workDir, '.uui/spring.ir.json');
    await runPy(
      join(SCRIPTS_DIR, 'analyze-video.py'),
      [join(clipsDir, 'spring-motion.gif'), '--out', colorOut, '--ir', colorIrPath, '--color', '56,189,248'],
      workDir,
    );
    const curves = JSON.parse(await readFile(join(colorOut, 'curves.json'), 'utf8'));
    const top = curves.fits.cx.models[0];
    assert.equal(top.name, 'underdamped');
    assert.ok(top.spring_derived.stiffness > 140 && top.spring_derived.stiffness < 260, `unexpected stiffness ${top.spring_derived.stiffness}`);
  });

  await test('analyze-video.py measures glass-lens.mp4 warp/dispersion and metal-ripples.mp4 FFT/flow', async () => {
    const glassVidOut = join(workDir, '.uui/video');
    const glassVidIr = join(workDir, '.uui/glass-video.ir.json');
    await runPy(join(SCRIPTS_DIR, 'analyze-video.py'), [join(clipsDir, 'glass-lens.mp4'), '--out', glassVidOut, '--ir', glassVidIr, '--warp-frames', '0,11'], workDir);
    const warp = JSON.parse(await readFile(join(glassVidOut, 'warp.json'), 'utf8'));
    assert.ok(warp.matches >= 12);
    assert.ok(warp.best && warp.best.params.radial > 0.05 && warp.best.rmse_px < 1.5);
    assert.ok(warp.after_mae < warp.before_mae * 0.85);
    const glassMat = JSON.parse(await readFile(join(glassVidOut, 'material.json'), 'utf8'));
    assert.equal(glassMat.material_hint, 'liquid-glass');
    assert.ok(glassMat.glass.chromatic_dispersion_px >= 0.8);

    const metalVidOut = join(workDir, '.uui/video-metal');
    const metalVidIr = join(workDir, '.uui/metal-video.ir.json');
    await runPy(join(SCRIPTS_DIR, 'analyze-video.py'), [join(clipsDir, 'metal-ripples.mp4'), '--out', metalVidOut, '--ir', metalVidIr], workDir);
    const metalMat = JSON.parse(await readFile(join(metalVidOut, 'material.json'), 'utf8'));
    assert.equal(metalMat.material_hint, 'liquid-metal');
    assert.ok(metalMat.metal.contrast_p95_p5 >= 180);
    assert.ok(Math.abs(metalMat.metal.dominant_fft_peaks[0].pitch_px - 24) < 2.5);
    assert.ok(Math.abs(metalMat.metal.flow_speed_hz - 1.5) < 0.25);
  });

  // -------------------------------------------------------------------------
  // 6. autotune.mjs: preserves captured shader AND improves built-in archetype
  // -------------------------------------------------------------------------
  await test('autotune.mjs preserves captured liquid-metal shader AND improves built-in archetype', async () => {
    // A. Captured shader preservation
    const capturedIrPath = join(workDir, '.uui/component.ir.json');
    await runNode('autotune.mjs', ['--ir', capturedIrPath, '--ref-url', join(workDir, '.uui/url')], workDir);
    const afterCaptured = JSON.parse(await readFile(capturedIrPath, 'utf8'));
    assert.equal(afterCaptured.autotune.keptResult, true);
    assert.equal(afterCaptured.autotune.reason, 'captured-shader-preserved');
    assert.equal(afterCaptured.passes[0].kind, 'captured-glsl');

    // B. Built-in liquid-metal archetype optimization
    const metalVidIr = join(workDir, '.uui/metal-video.ir.json');
    await runNode('autotune.mjs', ['--ir', metalVidIr, '--ref-video', join(workDir, '.uui/video-metal'), '--size', '96', '--evals', '110'], workDir);
    const tuned = JSON.parse(await readFile(metalVidIr, 'utf8'));
    assert.equal(tuned.autotune.ran, true);
    assert.ok(tuned.autotune.evals >= 40);
    assert.ok(
      tuned.autotune.lossAfter < tuned.autotune.lossBefore,
      `expected autotune to strictly improve loss (${tuned.autotune.lossBefore} -> ${tuned.autotune.lossAfter})`,
    );
  });

  // -------------------------------------------------------------------------
  // 7. FULL REAL-COMPONENT E2E (capture -> emit -> verify real emitted builds!)
  // -------------------------------------------------------------------------
  await test('Real E2E (WebGL): liquid-metal.html -> emit React --package -> verify READY, meanMae<10, strict tsc, component.zip', async () => {
    const outDir = join(workDir, 'dist-metal-react');
    await runNode(
      'emit.mjs',
      ['--ir', join(workDir, '.uui/component.ir.json'), '--target', 'react', '--name', 'MetalBadge', '--package', '--out', outDir],
      workDir,
    );
    assert.ok(existsSync(join(outDir, 'MetalBadge.tsx')), 'must emit MetalBadge.tsx');
    assert.ok(existsSync(join(outDir, 'component.zip')), '--package must create component.zip');

    const verDir = join(workDir, '.uui/verify');
    await runNode('verify.mjs', ['--serve', outDir, '--ref-url', join(workDir, '.uui/url'), '--out', verDir], workDir);
    const rep = JSON.parse(await readFile(join(verDir, 'report.json'), 'utf8'));
    assert.equal(rep.compileCheck.ran, true);
    assert.equal(rep.compileCheck.passed, true, `MetalBadge.tsx strict tsc failed: ${JSON.stringify(rep.compileCheck.diagnostics)}`);
    assert.equal(rep.consoleErrors.length, 0);
    assert.equal(rep.pageErrors.length, 0);
    assert.equal(rep.externalRequests.length, 0);
    assert.equal(rep.verdict, 'READY', `expected READY for real emitted MetalBadge, got ${rep.verdict}: ${JSON.stringify(rep.verdictReasons)}`);
    assert.ok(rep.meanMae < 10, `expected meanMae < 10, got ${rep.meanMae}`);
    assert.equal(rep.liveAudit.reducedMotionSupported, true);
  });

  await test('Real E2E (DOM): 3-tab control -> emit React -> verify strict tsc, keyboardPassed, READY/SUBSTITUTIONS', async () => {
    const outDir = join(workDir, 'dist-tabs-react');
    await runNode('emit.mjs', ['--ir', join(workDir, '.uui/tabs.ir.json'), '--target', 'react', '--name', 'WorkspaceTabs', '--out', outDir], workDir);
    assert.ok(existsSync(join(outDir, 'WorkspaceTabs.tsx')));

    const verDir = join(workDir, '.uui/verify-tabs');
    await runNode('verify.mjs', ['--serve', outDir, '--ref-url', join(workDir, '.uui/url-tabs'), '--out', verDir], workDir);
    const rep = JSON.parse(await readFile(join(verDir, 'report.json'), 'utf8'));
    assert.equal(rep.compileCheck.passed, true, `WorkspaceTabs.tsx strict tsc failed: ${JSON.stringify(rep.compileCheck.diagnostics)}`);
    assert.equal(rep.liveAudit.keyboardPassed, true, `expected keyboardPassed=true, got ${JSON.stringify(rep.liveAudit.tabs)}`);
    assert.ok(
      rep.verdict === 'READY' || rep.verdict === 'READY WITH SUBSTITUTIONS',
      `expected READY or READY WITH SUBSTITUTIONS, got ${rep.verdict}: ${JSON.stringify(rep.verdictReasons)}`,
    );
  });

  await test('Real E2E (Video Motion): spring-motion.gif -> emit React -> verify strict tsc, framesVary=true, meanMae<10', async () => {
    const outDir = join(workDir, 'dist-spring-react');
    await runNode('emit.mjs', ['--ir', join(workDir, '.uui/spring-auto.ir.json'), '--target', 'react', '--name', 'SpringPill', '--out', outDir], workDir);
    assert.ok(existsSync(join(outDir, 'SpringPill.tsx')));

    const verDir = join(workDir, '.uui/verify-spring');
    await runNode('verify.mjs', ['--serve', outDir, '--ref-video', join(workDir, '.uui/video-spring-auto'), '--out', verDir], workDir);
    const rep = JSON.parse(await readFile(join(verDir, 'report.json'), 'utf8'));
    assert.equal(rep.compileCheck.passed, true, `SpringPill.tsx strict tsc failed: ${JSON.stringify(rep.compileCheck.diagnostics)}`);
    assert.equal(rep.framesVary, true, 'real emitted spring motion component must vary across frames');
    assert.ok(rep.meanMae < 10, `expected spring-motion meanMae < 10, got ${rep.meanMae}`);
    assert.equal(rep.liveAudit.reducedMotionSupported, true);
  });

  await test('Real E2E (HTML ESM): liquid-glass.html & DOM control mount real ESM Component.js in Chromium with 0 errors', async () => {
    const glassHtmlDir = join(workDir, 'dist-glass-html');
    await runNode('emit.mjs', ['--ir', join(workDir, '.uui/glass.ir.json'), '--target', 'html', '--name', 'GlassCard', '--out', glassHtmlDir], workDir);
    assert.ok(existsSync(join(glassHtmlDir, 'GlassCard.js')));
    const vGlass = join(workDir, '.uui/verify-glass-html');
    await runNode('verify.mjs', ['--serve', glassHtmlDir, '--ref-url', join(workDir, '.uui/url-glass'), '--no-fail-exit', '--out', vGlass], workDir);
    const rGlass = JSON.parse(await readFile(join(vGlass, 'report.json'), 'utf8'));
    assert.equal(rGlass.consoleErrors.length, 0, `GlassCard.js consoleErrors: ${JSON.stringify(rGlass.consoleErrors)}`);
    assert.equal(rGlass.pageErrors.length, 0, `GlassCard.js pageErrors: ${JSON.stringify(rGlass.pageErrors)}`);
    assert.equal(rGlass.externalRequests.length, 0);

    const tabsHtmlDir = join(workDir, 'dist-tabs-html');
    await runNode('emit.mjs', ['--ir', join(workDir, '.uui/tabs.ir.json'), '--target', 'html', '--name', 'TabsWidget', '--out', tabsHtmlDir], workDir);
    assert.ok(existsSync(join(tabsHtmlDir, 'TabsWidget.js')));
    const vTabs = join(workDir, '.uui/verify-tabs-html');
    await runNode('verify.mjs', ['--serve', tabsHtmlDir, '--ref-url', join(workDir, '.uui/url-tabs'), '--out', vTabs], workDir);
    const rTabs = JSON.parse(await readFile(join(vTabs, 'report.json'), 'utf8'));
    assert.equal(rTabs.consoleErrors.length, 0);
    assert.equal(rTabs.pageErrors.length, 0);
    assert.equal(rTabs.liveAudit.keyboardPassed, true);
  });

  // -------------------------------------------------------------------------
  // 8. XSS regression fixture (React + HTML)
  // -------------------------------------------------------------------------
  await test('XSS regression: xss-literal.html captured & emitted to React + HTML never executes injected scripts', async () => {
    const xssOut = join(workDir, '.uui/url-xss');
    const xssIr = join(workDir, '.uui/xss.ir.json');
    await runNode('capture-url.mjs', [xssUrl, '--allow-local', '--selector', '#xss-card', '--out', xssOut, '--ir', xssIr, '--wait', '250'], workDir);

    const xssReactDir = join(workDir, 'dist-xss-react');
    const xssHtmlDir = join(workDir, 'dist-xss-html');
    await runNode('emit.mjs', ['--ir', xssIr, '--target', 'react', '--name', 'XssCard', '--out', xssReactDir], workDir);
    await runNode('emit.mjs', ['--ir', xssIr, '--target', 'html', '--name', 'XssCard', '--out', xssHtmlDir], workDir);

    const browser = await launchBrowser();
    try {
      for (const [label, dir] of [['react', xssReactDir], ['html', xssHtmlDir]]) {
        const srv = await serveDirectory(dir, 'preview.html');
        try {
          for (const suffix of ['', '?bare=1']) {
            const page = await browser.newPage();
            const pageErrors = [];
            page.on('pageerror', (e) => pageErrors.push(e.message));
            await page.goto(`${srv.url}${suffix}`, { waitUntil: 'networkidle' });
            await page.waitForTimeout(200);
            const xssVal = await page.evaluate(() => window.__xss);
            assert.equal(xssVal, undefined, `XSS executed in ${label}${suffix}: window.__xss=${xssVal}`);
            assert.equal(pageErrors.length, 0, `${label}${suffix} pageErrors: ${pageErrors.join('; ')}`);
            await page.close();
          }
        } finally {
          await srv.close();
        }
      }
    } finally {
      await browser.close();
    }
  });

  // -------------------------------------------------------------------------
  // 9. ALL negative verifier gates
  // -------------------------------------------------------------------------
  await test('Negative verifier gates: missing --ref-image, no-ref UNVERIFIED, sizeMismatch, stationary vs video, broken reduced-motion', async () => {
    const metalReactDir = join(workDir, 'dist-metal-react');

    // Gate A: Missing explicit --ref-image exits 1
    const missRef = await runNode(
      'verify.mjs',
      ['--serve', metalReactDir, '--ref-image', join(workDir, 'does-not-exist.png'), '--out', join(workDir, '.uui/v-miss')],
      workDir,
      { allowFailure: true },
    );
    assert.equal(missRef.code, 1, 'missing explicit --ref-image must exit 1');

    // Gate B: No reference yields UNVERIFIED (never READY or READY WITH SUBSTITUTIONS)
    const noRefDir = join(workDir, '.uui/v-noref');
    await runNode('verify.mjs', ['--serve', metalReactDir, '--times', '0,0.4', '--out', noRefDir], workDir);
    const noRefRep = JSON.parse(await readFile(join(noRefDir, 'report.json'), 'utf8'));
    assert.equal(noRefRep.verdict, 'UNVERIFIED', `no-ref must yield UNVERIFIED, got ${noRefRep.verdict}`);

    // Gate C: Wrong-dimension build (120x40 vs 240x80) flags sizeMismatch and fails NOT READY
    const wrongRefPng = join(workDir, 'ref-240x80.png');
    await sharp({ create: { width: 240, height: 80, channels: 4, background: { r: 37, g: 99, b: 235, alpha: 1 } } })
      .png()
      .toFile(wrongRefPng);
    const wrongBuildDir = join(workDir, 'build-wrong-size');
    await mkdir(wrongBuildDir, { recursive: true });
    await writeFile(
      join(wrongBuildDir, 'preview.html'),
      `<!doctype html><html><body style="margin:0;background:#0b1020;display:grid;place-items:center;min-height:100vh">
        <div data-uui-target style="width:120px;height:40px;background:#2563eb"></div>
        <script>window.renderAt = () => {};</script>
      </body></html>`,
    );
    const wrongVerDir = join(workDir, '.uui/v-wrong-size');
    const wrongRes = await runNode(
      'verify.mjs',
      ['--serve', wrongBuildDir, '--ref-image', wrongRefPng, '--out', wrongVerDir],
      workDir,
      { allowFailure: true },
    );
    assert.equal(wrongRes.code, 1, 'wrong-dimension build must fail exit 1');
    const wrongRep = JSON.parse(await readFile(join(wrongVerDir, 'report.json'), 'utf8'));
    assert.equal(wrongRep.verdict, 'NOT READY');
    assert.ok(wrongRep.sizeMismatchCount >= 1 && wrongRep.frames[0].sizeMismatch === true, 'must flag sizeMismatch: true');

    // Gate D: Stationary build vs animated spring-motion.gif flags framesVary=false and fails NOT READY (exit 1)
    const staticBuildDir = join(workDir, 'build-static');
    await mkdir(staticBuildDir, { recursive: true });
    await writeFile(
      join(staticBuildDir, 'preview.html'),
      `<!doctype html><html><body style="margin:0;background:#0f1420;display:grid;place-items:center;min-height:100vh">
        <div data-uui-target style="width:240px;height:120px;background:#0f1420;position:relative">
          <div style="position:absolute;left:20px;top:42px;width:44px;height:36px;border-radius:14px;background:#38bdf8"></div>
        </div>
        <script>window.renderAt = () => {};</script>
      </body></html>`,
    );
    const staticVerDir = join(workDir, '.uui/v-static');
    const staticRes = await runNode(
      'verify.mjs',
      ['--serve', staticBuildDir, '--ref-video', join(workDir, '.uui/video-spring-auto'), '--out', staticVerDir],
      workDir,
      { allowFailure: true },
    );
    assert.equal(staticRes.code, 1, 'stationary build vs animated video must exit 1');
    const staticRep = JSON.parse(await readFile(join(staticVerDir, 'report.json'), 'utf8'));
    assert.equal(staticRep.framesVary, false);
    assert.equal(staticRep.verdict, 'NOT READY');

    // Gate E: Continuous rAF ignoring prefers-reduced-motion flags reducedMotionSupported=false and fails NOT READY
    const badRmDir = join(workDir, 'build-bad-rm');
    await mkdir(badRmDir, { recursive: true });
    await writeFile(
      join(badRmDir, 'preview.html'),
      `<!doctype html><html><body style="margin:0;background:#000;display:grid;place-items:center;min-height:100vh">
        <canvas id="c" data-uui-target width="160" height="100"></canvas>
        <script>
          const ctx = document.getElementById('c').getContext('2d');
          let f = 0;
          function tick() {
            f += 1;
            const v = (f * 23) % 255;
            ctx.fillStyle = 'rgb(' + v + ',' + (255 - v) + ',120)';
            ctx.fillRect(0, 0, 160, 100);
            requestAnimationFrame(tick);
          }
          requestAnimationFrame(tick);
          window.renderAt = (t) => {
            const v = Math.floor((t * 100) % 255);
            ctx.fillStyle = 'rgb(' + v + ',100,120)';
            ctx.fillRect(0, 0, 160, 100);
          };
        </script>
      </body></html>`,
    );
    const badRmVerDir = join(workDir, '.uui/v-bad-rm');
    const badRmRes = await runNode(
      'verify.mjs',
      ['--serve', badRmDir, '--times', '0,0.5', '--out', badRmVerDir],
      workDir,
      { allowFailure: true },
    );
    assert.equal(badRmRes.code, 1, 'continuous rAF ignoring prefers-reduced-motion must exit 1');
    const badRmRep = JSON.parse(await readFile(join(badRmVerDir, 'report.json'), 'utf8'));
    assert.equal(badRmRep.liveAudit.reducedMotionSupported, false);
    assert.equal(badRmRep.verdict, 'NOT READY');
  });

  // -------------------------------------------------------------------------
  // 10. improve.mjs: fixes geometry mismatch AND preserves best snapshot on rollback
  // -------------------------------------------------------------------------
  await test('improve.mjs fixes geometry size mismatch and preserves best snapshot cleanly', async () => {
    const impBase = join(workDir, 'improve-test');
    await mkdir(impBase, { recursive: true });
    // Take valid MetalBadge IR and intentionally corrupt geometry width/height to trigger sizeMismatch fix!
    const origIr = JSON.parse(await readFile(join(workDir, '.uui/component.ir.json'), 'utf8'));
    const brokenIr = structuredClone(origIr);
    brokenIr.geometry.width = 160;
    brokenIr.geometry.height = 100;
    brokenIr.geometry.aspect = 1.6;
    // Copy shaders/ subdir into impBase/url/ so captured-glsl remains contained inside impBase!
    const impIrPath = join(impBase, 'component.ir.json');
    const srcShaderRel = brokenIr.passes[0].fragmentFile;
    if (srcShaderRel) {
      const srcShaderAbs = join(workDir, '.uui/url', srcShaderRel);
      const dstShaderAbs = join(impBase, 'url', srcShaderRel);
      await mkdir(dirname(dstShaderAbs), { recursive: true });
      await writeFile(dstShaderAbs, await readFile(srcShaderAbs, 'utf8'), 'utf8');
    }
    await writeFile(impIrPath, JSON.stringify(brokenIr, null, 2), 'utf8');

    const impOutDir = join(impBase, 'dist');
    const impHistoryPath = join(impBase, 'history.json');
    await runNode(
      'improve.mjs',
      ['--ir', impIrPath, '--target', 'react', '--out', impOutDir, '--ref-url', join(workDir, '.uui/url'), '--max-iterations', '3', '--history', impHistoryPath],
      workDir,
    );
    const hist = JSON.parse(await readFile(impHistoryPath, 'utf8'));
    assert.equal(hist.iterations[0].verdict, 'NOT READY', 'baseline corrupted geometry must start NOT READY');
    assert.ok(hist.iterations.length >= 2, 'improve.mjs must run at least 1 fix iteration');
    assert.ok(
      hist.iterations[1].appliedFixes.some((f) => f.startsWith('align-geometry-size')),
      `expected align-geometry-size fix, got ${JSON.stringify(hist.iterations[1].appliedFixes)}`,
    );
    assert.equal(hist.finalVerdict, 'READY', `expected improve.mjs to reach READY, got ${hist.finalVerdict}`);
    const fixedIr = JSON.parse(await readFile(impIrPath, 'utf8'));
    assert.equal(fixedIr.geometry.width, 320);
    assert.equal(fixedIr.geometry.height, 200);

    // Part B: Rollback & best-snapshot preservation when a fix does NOT improve score
    const rbBase = join(workDir, 'improve-rollback');
    await mkdir(rbBase, { recursive: true });
    const rbIr = structuredClone(origIr);
    rbIr.domSlots.background = '#090b10';
    if (srcShaderRel) {
      const srcShaderAbs = join(workDir, '.uui/url', srcShaderRel);
      const dstShaderAbs = join(rbBase, 'url', srcShaderRel);
      await mkdir(dirname(dstShaderAbs), { recursive: true });
      await writeFile(dstShaderAbs, await readFile(srcShaderAbs, 'utf8'), 'utf8');
    }
    const rbIrPath = join(rbBase, 'component.ir.json');
    await writeFile(rbIrPath, JSON.stringify(rbIr, null, 2), 'utf8');
    const magentaRef = join(rbBase, 'magenta-border-320x200.png');
    const centerBox = await sharp({
      create: { width: 180, height: 110, channels: 4, background: { r: 20, g: 30, b: 50, alpha: 1 } },
    })
      .png()
      .toBuffer();
    await sharp({ create: { width: 320, height: 200, channels: 4, background: { r: 255, g: 0, b: 255, alpha: 1 } } })
      .composite([{ input: centerBox, left: 70, top: 45 }])
      .png()
      .toFile(magentaRef);
    const rbOutDir = join(rbBase, 'dist');
    const rbHistPath = join(rbBase, 'history.json');
    await runNode(
      'improve.mjs',
      ['--ir', rbIrPath, '--target', 'react', '--out', rbOutDir, '--ref-image', magentaRef, '--max-iterations', '2', '--history', rbHistPath],
      workDir,
    );
    const rbHist = JSON.parse(await readFile(rbHistPath, 'utf8'));
    assert.equal(rbHist.stopReason, 'rolled-back-to-best-snapshot', `expected rollback, got ${JSON.stringify(rbHist)}`);
    assert.equal(rbHist.iterations[1].rolledBack, true);
    assert.equal(rbHist.bestIteration, 0);
    const restoredIr = JSON.parse(await readFile(rbIrPath, 'utf8'));
    assert.equal(restoredIr.domSlots.background, '#090b10', 'rollback must restore original IR domSlots.background');
  });

  // -------------------------------------------------------------------------
  // 11. inspect.mjs across all 14 commands + --dir before command + --json
  // -------------------------------------------------------------------------
  await test('inspect.mjs serves <=80-line queries across all 14 commands, --dir before command, and --json', async () => {
    // Ensure .uui/video has curves.json too so every command inspects populated artifacts
    const springCurves = await readFile(join(workDir, '.uui/video-spring/curves.json'), 'utf8');
    await writeFile(join(workDir, '.uui/video/curves.json'), springCurves, 'utf8');

    const commands = [
      'summary',
      'ir',
      'structure',
      'layers',
      'graph',
      'style',
      'shaders',
      'svg-filters',
      'handlers',
      'motion',
      'material',
      'curves',
      'warp',
      'diff',
    ];
    for (const cmd of commands) {
      const { stdout } = await runNode('inspect.mjs', [cmd], workDir);
      const lines = stdout.trim().split('\n').length;
      assert.ok(lines > 0 && lines <= 80, `inspect ${cmd} returned ${lines} lines (must be 1..80)`);

      // Test --dir BEFORE command AND --json
      const jsonOut = await runNode('inspect.mjs', ['--dir', join(workDir, '.uui'), cmd, '--json'], tmpdir());
      assert.doesNotThrow(() => JSON.parse(jsonOut.stdout), `inspect --dir ... ${cmd} --json must emit valid JSON`);
    }
  });

  if (failures.length > 0) {
    console.error(`\n${failures.length} test(s) failed (${passed} passed):`);
    for (const f of failures) {
      console.error(`  x ${f.name}`);
    }
    process.exitCode = 1;
  } else {
    console.log(`\nAll ${passed} v3.0 E2E & regression tests passed!`);
  }
} finally {
  server.close();
  await rm(workDir, { recursive: true, force: true });
}
