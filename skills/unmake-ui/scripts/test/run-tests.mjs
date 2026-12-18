#!/usr/bin/env node
// End-to-end automated verification suite for unmake-ui (by Pranav / @pranavk429).
// Verifies:
//   1. doctor.mjs (Node, Playwright, sharp, pixelmatch, Chromium, Python3, NumPy/SciPy/Pillow, FFmpeg/ffprobe)
//   2. capture-url.mjs on Liquid Glass fixture (SVG feDisplacementMap normal map, CDP handlers, drag/tilt, material classification)
//   3. capture-url.mjs on Liquid Metal WebGL2 fixture (GLSL shaders, uniforms, uniformSamples, CDP handlers, canvas pointer sweep)
//   4. analyze-video.py on synthetic animated GIF (underdamped spring curve fit via BIC)
//   5. analyze-video.py on synthetic glass lens clip (radial lens warp + RGB chromatic dispersion + liquid-glass classification)
//   6. analyze-video.py on synthetic liquid-metal wave clip (2D FFT pitch + traveling phase Hz + studio band contrast)
//   7. verify.mjs deterministic window.renderAt(t) frame diffing + live audit + reduced-motion
//   8. inspect.mjs compact <=80-line queries across all 10 commands
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const TEST_DIR = dirname(fileURLToPath(import.meta.url));
const SCRIPTS_DIR = dirname(TEST_DIR);
const FIXTURES_DIR = join(TEST_DIR, 'fixtures');

function runProcess(cmd, args, cwd, timeoutMs = 90000) {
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
      if (code !== 0) {
        reject(new Error(`${cmd} ${args.join(' ')} exited ${code}\nSTDOUT:\n${stdout}\nSTDERR:\n${stderr}`));
      } else {
        resolve(stdout);
      }
    });
  });
}

const runNode = (script, args, cwd) => runProcess(process.execPath, [join(SCRIPTS_DIR, script), ...args], cwd);
const runPy = (scriptPath, args, cwd) => runProcess('python3', [scriptPath, ...args], cwd);

const server = createServer(async (req, res) => {
  const file = req.url?.startsWith('/liquid-metal') ? 'liquid-metal.html' : 'liquid-glass.html';
  const html = await readFile(join(FIXTURES_DIR, file), 'utf8');
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(html);
});

await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const { port } = server.address();
const glassUrl = `http://127.0.0.1:${port}/liquid-glass`;
const metalUrl = `http://127.0.0.1:${port}/liquid-metal`;
const workDir = await mkdtemp(join(tmpdir(), 'unmake-ui-test-'));

let passed = 0;
const test = async (name, fn) => {
  process.stdout.write(`  [test] ${name} ... `);
  await fn();
  passed += 1;
  console.log('ok');
};

try {
  console.log(`unmake-ui E2E Test Suite (fixture server on 127.0.0.1:${port})\n`);

  await test('doctor.mjs verifies Node, Playwright, Chromium, Python, SciPy/NumPy/Pillow, and FFmpeg', async () => {
    const out = await runNode('doctor.mjs', [], workDir);
    assert.match(out, /All checks passed/);
  });

  await test('capture-url.mjs extracts Liquid Glass SVG displacement filter, CDP handlers, and drag/tilt probes', async () => {
    const glassOut = join(workDir, '.uui/url-glass');
    await runNode('capture-url.mjs', [glassUrl, '--selector', '#glass-card', '--out', glassOut, '--wait', '300'], workDir);
    assert.ok(existsSync(join(glassOut, 'component.png')));
    assert.ok(existsSync(join(glassOut, 'context.png')));

    const forensics = JSON.parse(await readFile(join(glassOut, 'forensics.json'), 'utf8'));
    assert.ok(forensics.svgFilters.length >= 1, 'must capture SVG <filter> chain');
    const dispPrim = forensics.svgFilters[0].primitives.find((p) => p.tag.toLowerCase() === 'fedisplacementmap');
    assert.ok(dispPrim && dispPrim.attrs.scale === '28', 'must extract feDisplacementMap scale=28');
    assert.ok(forensics.eventHandlers.some((h) => h.event === 'pointermove'), 'must slice pointermove CDP handler');
    assert.ok(forensics.eventHandlers.some((h) => h.event === 'pointerdown'), 'must slice pointerdown CDP handler');

    const material = JSON.parse(await readFile(join(glassOut, 'material.json'), 'utf8'));
    assert.equal(material.materialHint, 'liquid-glass');
    assert.equal(material.hasSvgDisplacement, true);
    assert.equal(material.pointerReactive, true);
    assert.equal(material.draggable, true);
  });

  await test('capture-url.mjs extracts Liquid Metal WebGL2 shaders, uniforms, and pointer-reactive canvas', async () => {
    await runNode('capture-url.mjs', [metalUrl, '--selector', '#metal-badge', '--out', '.uui/url', '--wait', '300'], workDir);
    const forensics = JSON.parse(await readFile(join(workDir, '.uui/url/forensics.json'), 'utf8'));
    assert.ok(forensics.shaders.length >= 2, `expected >=2 GLSL shaders, got ${forensics.shaders.length}`);
    assert.ok(forensics.uniforms.includes('uTime') && forensics.uniforms.includes('uIridescence'), 'must capture shader uniforms');
    assert.equal(forensics.uniformSamples.uIridescence, 0.45, 'must sample live uniform value');
    assert.ok(forensics.eventHandlers.some((h) => h.event === 'pointermove'), 'must slice pointermove handler');

    const material = JSON.parse(await readFile(join(workDir, '.uui/url/material.json'), 'utf8'));
    assert.equal(material.materialHint, 'liquid-metal-iridescent');
    assert.equal(material.hasWebGL, true);
    assert.equal(material.pointerReactive, true);
  });

  const clipsDir = join(workDir, 'clips');
  await test('generate synthetic GIF/MP4 clips for video pipeline verification', async () => {
    await runPy(join(FIXTURES_DIR, 'make_synthetic_clip.py'), [clipsDir], workDir);
    assert.ok(existsSync(join(clipsDir, 'spring-motion.gif')));
    assert.ok(existsSync(join(clipsDir, 'glass-lens.mp4')));
    assert.ok(existsSync(join(clipsDir, 'metal-ripples.mp4')));
  });

  await test('analyze-video.py decodes animated GIF and fits underdamped spring via BIC', async () => {
    const outDir = join(workDir, '.uui/video-spring');
    await runPy(join(SCRIPTS_DIR, 'analyze-video.py'), [join(clipsDir, 'spring-motion.gif'), '--out', outDir, '--color', '56,189,248'], workDir);
    const curves = JSON.parse(await readFile(join(outDir, 'curves.json'), 'utf8'));
    assert.ok(curves.fits.cx, 'must fit cx trajectory');
    const top = curves.fits.cx.models[0];
    assert.equal(top.name, 'underdamped', `expected underdamped spring winner, got ${top.name}`);
    assert.ok(top.spring_derived.stiffness > 140 && top.spring_derived.stiffness < 260, `unexpected stiffness ${top.spring_derived.stiffness}`);
  });

  await test('analyze-video.py measures radial lens refraction warp & RGB chromatic dispersion on glass clip', async () => {
    const outDir = join(workDir, '.uui/video');
    await runPy(join(SCRIPTS_DIR, 'analyze-video.py'), [join(clipsDir, 'glass-lens.mp4'), '--out', outDir, '--warp-frames', '0,11'], workDir);
    const warp = JSON.parse(await readFile(join(outDir, 'warp.json'), 'utf8'));
    assert.ok(warp.matches >= 12, `expected >=12 NCC warp matches, got ${warp.matches}`);
    assert.ok(warp.best && warp.best.params.radial > 0.05 && warp.best.rmse_px < 1.5, `expected positive radial lens warp with low RMSE, got ${JSON.stringify(warp.best)}`);
    assert.ok(warp.after_mae < warp.before_mae * 0.85, `warp must significantly reduce MAE (${warp.before_mae} -> ${warp.after_mae})`);

    const mat = JSON.parse(await readFile(join(outDir, 'material.json'), 'utf8'));
    assert.equal(mat.material_hint, 'liquid-glass');
    assert.ok(mat.glass.chromatic_dispersion_px >= 0.8, `expected RGB dispersion >= 0.8px, got ${mat.glass.chromatic_dispersion_px}`);
  });

  await test('analyze-video.py measures 2D FFT ripple pitch, flow speed Hz, and chrome band contrast on metal clip', async () => {
    const outDir = join(workDir, '.uui/video-metal');
    await runPy(join(SCRIPTS_DIR, 'analyze-video.py'), [join(clipsDir, 'metal-ripples.mp4'), '--out', outDir], workDir);
    const mat = JSON.parse(await readFile(join(outDir, 'material.json'), 'utf8'));
    assert.equal(mat.material_hint, 'liquid-metal');
    assert.ok(mat.metal.contrast_p95_p5 >= 180, `expected high chrome contrast, got ${mat.metal.contrast_p95_p5}`);
    assert.ok(mat.metal.dominant_fft_peaks.length >= 1, 'must find dominant 2D FFT peak');
    const pitch = mat.metal.dominant_fft_peaks[0].pitch_px;
    assert.ok(Math.abs(pitch - 24) < 2.5, `expected ripple pitch ~24px, got ${pitch}`);
    assert.ok(Math.abs(mat.metal.flow_speed_hz - 1.5) < 0.25, `expected flow speed ~1.5Hz, got ${mat.metal.flow_speed_hz}`);
  });

  await test('verify.mjs verifies deterministic window.renderAt(t) frame diffs + live interactions + reduced-motion', async () => {
    // 1. Compare rebuilt /liquid-metal against .uui/url/component.png
    await runNode('verify.mjs', [metalUrl, '--selector', '#metal-badge', '--ref-url', '.uui/url', '--out', '.uui/verify'], workDir);
    const rep = JSON.parse(await readFile(join(workDir, '.uui/verify/report.json'), 'utf8'));
    assert.equal(rep.renderAtSupported, true);
    assert.equal(rep.consoleErrors.length, 0);
    assert.equal(rep.pageErrors.length, 0);
    assert.equal(rep.failedRequests.length, 0);
    assert.equal(rep.externalRequests.length, 0);
    assert.ok(rep.meanMae <= 8, `expected self-verification meanMAE <= 8, got ${rep.meanMae}`);
    assert.equal(rep.verdict, 'READY');
    assert.equal(rep.liveAudit.pointerSweepReacts, true);
    assert.equal(rep.liveAudit.reducedMotionSupported, true);
    assert.ok(existsSync(join(workDir, '.uui/verify/contact-sheet.png')));

    // 2. Verify multi-timestamp deterministic renderAt(t) produces distinct frames across time
    const multiOut = join(workDir, '.uui/verify-times');
    await runNode('verify.mjs', [metalUrl, '--selector', '#metal-badge', '--times', '0,0.4,0.9', '--out', multiOut, '--no-live'], workDir);
    const repTimes = JSON.parse(await readFile(join(multiOut, 'report.json'), 'utf8'));
    assert.equal(repTimes.framesTested, 3);
    assert.equal(repTimes.framesVary, true, 'renderAt(t) must advance shader time deterministically');
  });

  await test('inspect.mjs serves compact <=80-line queries across all 10 commands', async () => {
    // Copy curves.json from video-spring into .uui/video so curves command also has rich data.
    const springCurves = await readFile(join(workDir, '.uui/video-spring/curves.json'), 'utf8');
    await import('node:fs/promises').then((fs) => fs.writeFile(join(workDir, '.uui/video/curves.json'), springCurves));

    const cmds = [
      ['summary'],
      ['style'],
      ['shaders'],
      ['svg-filters'],
      ['handlers'],
      ['motion'],
      ['material'],
      ['curves'],
      ['warp'],
      ['diff'],
    ];
    for (const args of cmds) {
      const out = await runNode('inspect.mjs', args, workDir);
      const lines = out.trim().split('\n').length;
      assert.ok(lines > 0 && lines <= 80, `inspect ${args.join(' ')} returned ${lines} lines (must be 1..80)`);
    }
  });

  console.log(`\nAll ${passed} E2E tests passed!`);
} finally {
  server.close();
  await rm(workDir, { recursive: true, force: true });
}
