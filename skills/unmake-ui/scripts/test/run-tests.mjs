#!/usr/bin/env node
// End-to-end automated verification suite for unmake-ui v2.0 (by Pranav / @pranavk429).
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

let emittedPreviewDir = null;
const server = createServer(async (req, res) => {
  if (req.url?.startsWith('/emitted-preview') && emittedPreviewDir) {
    const html = await readFile(join(emittedPreviewDir, 'preview.html'), 'utf8');
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(html);
    return;
  }
  const file = req.url?.startsWith('/liquid-metal') ? 'liquid-metal.html' : 'liquid-glass.html';
  const html = await readFile(join(FIXTURES_DIR, file), 'utf8');
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(html);
});

await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const { port } = server.address();
const glassUrl = `http://127.0.0.1:${port}/liquid-glass`;
const metalUrl = `http://127.0.0.1:${port}/liquid-metal`;
const emittedPreviewUrl = `http://127.0.0.1:${port}/emitted-preview`;
const workDir = await mkdtemp(join(tmpdir(), 'unmake-ui-test-'));

let passed = 0;
const test = async (name, fn) => {
  process.stdout.write(`  [test] ${name} ... `);
  await fn();
  passed += 1;
  console.log('ok');
};

try {
  console.log(`unmake-ui v2.0 E2E Test Suite (fixture server on 127.0.0.1:${port})\n`);

  await test('v2-unit.test.mjs validates glsl-debloat, IR, 6 shader archetypes, transpiler, and 8-target emit', async () => {
    const out = await runProcess(process.execPath, [join(TEST_DIR, 'v2-unit.test.mjs')], workDir);
    assert.match(out, /All 4 v2\.0 unit tests passed/);
  });

  await test('doctor.mjs verifies Node, Playwright, Chromium, Python, SciPy/NumPy/Pillow, and FFmpeg', async () => {
    const out = await runNode('doctor.mjs', [], workDir);
    assert.match(out, /All checks passed/);
  });

  await test('capture-url.mjs v2 extracts Liquid Glass SVG displacement, CDP handlers, drag/tilt & component.ir.json', async () => {
    const glassOut = join(workDir, '.uui/url-glass');
    const glassIr = join(workDir, '.uui/glass.ir.json');
    await runNode('capture-url.mjs', [glassUrl, '--selector', '#glass-card', '--out', glassOut, '--ir', glassIr, '--wait', '300'], workDir);
    assert.ok(existsSync(join(glassOut, 'component.png')));
    assert.ok(existsSync(join(glassOut, 'context.png')));
    assert.ok(existsSync(glassIr));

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

    const ir = JSON.parse(await readFile(glassIr, 'utf8'));
    assert.equal(ir.archetype, 'liquid-glass');
    assert.equal(ir.optics.renderMode, 'svg-displacement');
  });

  await test('capture-url.mjs v2 extracts Liquid Metal Render-Pass DAG, Uniform Causality, clean GLSL & IR', async () => {
    await runNode('capture-url.mjs', [metalUrl, '--selector', '#metal-badge', '--out', '.uui/url', '--wait', '300'], workDir);
    const forensics = JSON.parse(await readFile(join(workDir, '.uui/url/forensics.json'), 'utf8'));
    assert.ok(forensics.shaders.length >= 2, `expected >=2 GLSL shaders, got ${forensics.shaders.length}`);
    assert.ok(forensics.shaders[0].cleanFile && existsSync(join(workDir, '.uui/url', forensics.shaders[0].cleanFile)), 'must save de-bloated .clean.glsl');
    assert.ok(forensics.renderGraph.passes.length >= 1, `expected >=1 render pass in DAG, got ${forensics.renderGraph.passes.length}`);
    assert.ok(forensics.uniforms.includes('uTime') && forensics.uniforms.includes('uIridescence'), 'must capture shader uniforms');
    assert.equal(forensics.uniformSamples.uIridescence, 0.45, 'must sample live uniform value');
    assert.ok(['clock', 'event_driven_clock'].includes(forensics.uniformCausality.uTime?.binding), `expected uTime clock binding, got ${JSON.stringify(forensics.uniformCausality.uTime)}`);
    assert.equal(forensics.uniformCausality.uPointer?.binding, 'pointer_reactive', `expected uPointer=pointer_reactive, got ${JSON.stringify(forensics.uniformCausality.uPointer)}`);
    assert.equal(forensics.uniformCausality.uPointerVel?.binding, 'pointer_velocity', `expected uPointerVel=pointer_velocity, got ${JSON.stringify(forensics.uniformCausality.uPointerVel)}`);
    assert.equal(forensics.uniformCausality.uResolution?.binding, 'resolution', `expected uResolution=resolution, got ${JSON.stringify(forensics.uniformCausality.uResolution)}`);
    assert.ok(forensics.eventHandlers.some((h) => h.event === 'pointermove'), 'must slice pointermove handler');

    const material = JSON.parse(await readFile(join(workDir, '.uui/url/material.json'), 'utf8'));
    assert.equal(material.materialHint, 'liquid-metal-iridescent');
    assert.equal(material.hasWebGL, true);
    assert.equal(material.pointerReactive, true);

    const ir = JSON.parse(await readFile(join(workDir, '.uui/component.ir.json'), 'utf8'));
    assert.equal(ir.archetype, 'liquid-metal');
    assert.equal(ir.optics.iridescence, 0.45);
  });

  const clipsDir = join(workDir, 'clips');
  await test('generate synthetic GIF/MP4 clips for video pipeline verification', async () => {
    await runPy(join(FIXTURES_DIR, 'make_synthetic_clip.py'), [clipsDir], workDir);
    assert.ok(existsSync(join(clipsDir, 'spring-motion.gif')));
    assert.ok(existsSync(join(clipsDir, 'glass-lens.mp4')));
    assert.ok(existsSync(join(clipsDir, 'metal-ripples.mp4')));
  });

  await test('analyze-video.py v2 decodes animated GIF, fits spring via BIC & extracts phases/flow/IR', async () => {
    const outDir = join(workDir, '.uui/video-spring');
    const irOut = join(workDir, '.uui/spring.ir.json');
    await runPy(join(SCRIPTS_DIR, 'analyze-video.py'), [join(clipsDir, 'spring-motion.gif'), '--out', outDir, '--ir', irOut, '--color', '56,189,248'], workDir);
    const curves = JSON.parse(await readFile(join(outDir, 'curves.json'), 'utf8'));
    assert.ok(curves.fits.cx, 'must fit cx trajectory');
    const top = curves.fits.cx.models[0];
    assert.equal(top.name, 'underdamped', `expected underdamped spring winner, got ${top.name}`);
    assert.ok(top.spring_derived.stiffness > 140 && top.spring_derived.stiffness < 260, `unexpected stiffness ${top.spring_derived.stiffness}`);

    const layers = JSON.parse(await readFile(join(outDir, 'layers.json'), 'utf8'));
    assert.ok(existsSync(join(outDir, layers.clean_bg_file)), 'must save clean_bg.png');
    assert.ok(layers.optical_flow && typeof layers.optical_flow.mean_speed_px === 'number', 'must compute pyramid Lucas-Kanade optical flow');
    assert.ok(existsSync(irOut), 'must auto-emit video IR');
  });

  await test('analyze-video.py v2 measures radial lens warp, bevel exponent, RGB dispersion & squircle fit', async () => {
    const outDir = join(workDir, '.uui/video');
    await runPy(join(SCRIPTS_DIR, 'analyze-video.py'), [join(clipsDir, 'glass-lens.mp4'), '--out', outDir, '--warp-frames', '0,11'], workDir);
    const warp = JSON.parse(await readFile(join(outDir, 'warp.json'), 'utf8'));
    assert.ok(warp.matches >= 12, `expected >=12 NCC warp matches, got ${warp.matches}`);
    assert.ok(warp.best && warp.best.params.radial > 0.05 && warp.best.rmse_px < 1.5, `expected positive radial lens warp with low RMSE, got ${JSON.stringify(warp.best)}`);
    assert.ok(warp.after_mae < warp.before_mae * 0.85, `warp must significantly reduce MAE (${warp.before_mae} -> ${warp.after_mae})`);

    const mat = JSON.parse(await readFile(join(outDir, 'material.json'), 'utf8'));
    assert.equal(mat.material_hint, 'liquid-glass');
    assert.ok(mat.palette.length === 4, 'must extract 4-color palette');
    assert.ok(mat.glass.chromatic_dispersion_px >= 0.8, `expected RGB dispersion >= 0.8px, got ${mat.glass.chromatic_dispersion_px}`);
  });

  await test('analyze-video.py v2 measures 2D FFT ripple pitch, flow speed Hz, chrome bands & emits metal IR', async () => {
    const outDir = join(workDir, '.uui/video-metal');
    const irOut = join(workDir, '.uui/metal-video.ir.json');
    await runPy(join(SCRIPTS_DIR, 'analyze-video.py'), [join(clipsDir, 'metal-ripples.mp4'), '--out', outDir, '--ir', irOut], workDir);
    const mat = JSON.parse(await readFile(join(outDir, 'material.json'), 'utf8'));
    assert.equal(mat.material_hint, 'liquid-metal');
    assert.ok(mat.metal.contrast_p95_p5 >= 180, `expected high chrome contrast, got ${mat.metal.contrast_p95_p5}`);
    assert.ok(mat.metal.dominant_fft_peaks.length >= 1, 'must find dominant 2D FFT peak');
    const pitch = mat.metal.dominant_fft_peaks[0].pitch_px;
    assert.ok(Math.abs(pitch - 24) < 2.5, `expected ripple pitch ~24px, got ${pitch}`);
    assert.ok(Math.abs(mat.metal.flow_speed_hz - 1.5) < 0.25, `expected flow speed ~1.5Hz, got ${mat.metal.flow_speed_hz}`);

    const ir = JSON.parse(await readFile(irOut, 'utf8'));
    assert.equal(ir.archetype, 'liquid-metal');
  });

  await test('autotune.mjs runs zero-token in-browser WebGL2 inverse solver and lowers perceptual loss', async () => {
    const irOut = join(workDir, '.uui/metal-video.ir.json');
    await runNode('autotune.mjs', ['--ir', irOut, '--ref-video', join(workDir, '.uui/video-metal'), '--size', '96', '--evals', '90'], workDir);
    const tuned = JSON.parse(await readFile(irOut, 'utf8'));
    assert.equal(tuned.autotune.ran, true);
    assert.ok(tuned.autotune.evals >= 40, `expected >=40 GPU evals, got ${tuned.autotune.evals}`);
    assert.ok(tuned.autotune.lossAfter <= tuned.autotune.lossBefore, `loss must not worsen (${tuned.autotune.lossBefore} -> ${tuned.autotune.lossAfter})`);
  });

  await test('emit.mjs + verify.mjs --serve + autotune.mjs --serve --tune work zero-leak end-to-end', async () => {
    emittedPreviewDir = join(workDir, 'emitted-metal');
    await runNode('emit.mjs', ['--ir', join(workDir, '.uui/metal-video.ir.json'), '--target', 'react', '--out', emittedPreviewDir], workDir);
    assert.ok(existsSync(join(emittedPreviewDir, 'preview.html')));
    const outVer = join(workDir, '.uui/verify-emitted');
    await runNode('verify.mjs', ['--serve', emittedPreviewDir, '--selector', '[data-uui-target]', '--times', '0,0.4,0.8', '--out', outVer], workDir);
    const rep = JSON.parse(await readFile(join(outVer, 'report.json'), 'utf8'));
    assert.equal(rep.renderAtSupported, true);
    assert.equal(rep.framesVary, true);
    assert.equal(rep.consoleErrors.length, 0);
    assert.equal(rep.pageErrors.length, 0);
    assert.equal(rep.externalRequests.length, 0);
    assert.equal(rep.liveAudit.reducedMotionSupported, true);

    await runNode(
      'autotune.mjs',
      ['--serve', emittedPreviewDir, '--ref-video', join(workDir, '.uui/video-metal'), '--tune', 'iridescence:0:1:0.3,contrast:0.6:1.8:1.0', '--size', '64', '--evals', '32'],
      workDir,
    );
    const liveTune = JSON.parse(await readFile(join(workDir, '.uui/autotune-live.json'), 'utf8'));
    assert.equal(liveTune.mode, 'live-custom-shader');
    assert.ok(liveTune.evals >= 16);
    assert.ok(liveTune.lossAfter <= liveTune.lossBefore);
  });

  await test('verify.mjs v2 outputs semantic zone diagnostics, silhouetteIoU & deterministic renderAt(t) checks', async () => {
    await runNode('verify.mjs', [metalUrl, '--selector', '#metal-badge', '--ref-url', '.uui/url', '--out', '.uui/verify'], workDir);
    const rep = JSON.parse(await readFile(join(workDir, '.uui/verify/report.json'), 'utf8'));
    assert.equal(rep.renderAtSupported, true);
    assert.equal(rep.consoleErrors.length, 0);
    assert.equal(rep.pageErrors.length, 0);
    assert.equal(rep.failedRequests.length, 0);
    assert.equal(rep.externalRequests.length, 0);
    assert.ok(rep.meanMae <= 8, `expected self-verification meanMAE <= 8, got ${rep.meanMae}`);
    assert.equal(rep.verdict, 'READY');
    assert.ok(rep.diagnostics && typeof rep.diagnostics.silhouetteIoU === 'number', 'must compute silhouetteIoU diagnostics');
    assert.ok(rep.diagnostics.zones && typeof rep.diagnostics.zones.rimMae === 'number', 'must compute zone MAE breakdown');
    assert.equal(rep.liveAudit.pointerSweepReacts, true);
    assert.equal(rep.liveAudit.reducedMotionSupported, true);
    assert.ok(existsSync(join(workDir, '.uui/verify/contact-sheet.png')));
  });

  await test('inspect.mjs v2 serves compact <=80-line queries across all 12 commands', async () => {
    const springCurves = await readFile(join(workDir, '.uui/video-spring/curves.json'), 'utf8');
    await import('node:fs/promises').then((fs) => fs.writeFile(join(workDir, '.uui/video/curves.json'), springCurves));

    const cmds = [
      ['summary'],
      ['ir'],
      ['graph'],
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
