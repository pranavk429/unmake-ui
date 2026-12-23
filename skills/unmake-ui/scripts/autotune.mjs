#!/usr/bin/env node
// Zero-Token In-Browser GPU Inverse Shader Solver for unmake-ui v2.0 (by Pranav / @pranavk429).
// Uses Chromium WebGL2 inside a single page.evaluate() (zero IPC per iteration!) to solve
// optical/shader parameters against reference video frames or URL screenshots in ~1-3 seconds.
// Zero ML weights. Zero new dependencies.
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import sharp from 'sharp';
import { launchBrowser } from './lib/browser.mjs';
import { fail, parseHttpUrl, readJson, round, writeJson } from './lib/common.mjs';
import { createDefaultIr } from './lib/ir.mjs';
import { buildArchetypeFragmentShader, FULLSCREEN_VERTEX_GLSL } from './lib/shader-kernels.mjs';
import { serveDirectory } from './lib/static-server.mjs';

const HELP = `Usage: node autotune.mjs [options]

Zero-token in-browser WebGL2 inverse optimizer for unmake-ui v2.0.
Solves continuous optical/shader parameters in ~1-3s directly against reference pixels
and updates .uui/component.ir.json in place.

Options:
  --ir <path>         Path to component IR JSON (default: .uui/component.ir.json)
  --serve <dir>       Live-preview mode: serve <dir> and tune ANY custom window.renderAt(t, params) shader
  --url <httpUrl>     Live-preview mode against an already running preview URL
  --entry <file>      Entry HTML file for --serve (default: preview.html)
  --tune <spec>       Comma-separated param ranges for live mode: key:lo:hi[:init],...
                      e.g. --tune offsetX:-0.25:0.25:0,scale:0.7:1.3:1,exposure:0.6:1.6:1
  --ref-video <dir>   Reference video dir (default: .uui/video if present)
  --ref-url <dir>     Reference URL dir (default: .uui/url if present)
  --ref-image <png>   Explicit reference PNG
  --size <px>         Optimization grid size (default: 128)
  --evals <n>         Max GPU evaluations (default: 180)
  -h, --help          Show this help
`;

const { values } = parseArgs({
  options: {
    ir: { type: 'string', default: '.uui/component.ir.json' },
    serve: { type: 'string' },
    url: { type: 'string' },
    entry: { type: 'string', default: 'preview.html' },
    tune: { type: 'string' },
    'ref-video': { type: 'string' },
    'ref-url': { type: 'string' },
    'ref-image': { type: 'string' },
    size: { type: 'string', default: '128' },
    evals: { type: 'string', default: '180' },
    help: { type: 'boolean', short: 'h', default: false },
  },
});

if (values.help) {
  console.log(HELP);
  process.exit(0);
}

// ─── LIVE CUSTOM-SHADER MODE (--serve <dir> or --url <httpUrl> + --tune) ───
if (values.serve || values.url) {
  if (!values.tune) fail('Live custom-shader mode requires --tune key:lo:hi[:init],...');
  const tuneSpecs = values.tune
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((entry) => {
      const [key, loS, hiS, initS] = entry.split(':');
      const lo = Number(loS);
      const hi = Number(hiS);
      const init = initS !== undefined ? Number(initS) : (lo + hi) / 2;
      if (!key || !Number.isFinite(lo) || !Number.isFinite(hi) || hi <= lo) {
        fail(`Invalid --tune entry "${entry}". Expected key:lo:hi[:init]`);
      }
      return { key, lo, hi, init };
    });

  let refImg = values['ref-image'] ? resolve(values['ref-image']) : null;
  let refT = 0;
  const vDir = values['ref-video'] || (existsSync('.uui/video/scene.json') ? '.uui/video' : null);
  const uDir = values['ref-url'] || (existsSync('.uui/url/component.png') ? '.uui/url' : null);
  if (!refImg && vDir && existsSync(join(vDir, 'scene.json'))) {
    const sc = await readJson(join(vDir, 'scene.json'));
    const ex = (sc.frames || []).filter((f) => f.file && existsSync(join(vDir, f.file)));
    if (ex.length) {
      const mid = ex[Math.floor(ex.length / 2)];
      refImg = resolve(join(vDir, mid.file));
      refT = mid.t || 0;
    }
  }
  if (!refImg && uDir && existsSync(join(uDir, 'component.png'))) refImg = resolve(join(uDir, 'component.png'));
  if (!refImg || !existsSync(refImg)) fail('No reference image found for live autotune.');

  const grid = Math.min(192, Math.max(64, Number(values.size) || 96));
  const budget = Math.min(200, Math.max(24, Number(values.evals) || 80));
  const targetArr = Array.from(
    await sharp(refImg, { limitInputPixels: false }).resize(grid, grid, { fit: 'fill' }).ensureAlpha().raw().toBuffer(),
  );

  const srv = values.serve ? await serveDirectory(values.serve, values.entry) : null;
  const liveUrl = parseHttpUrl(srv ? srv.url : values.url, 'Preview URL');
  const t0 = Date.now();
  const browser = await launchBrowser();
  let liveRes;
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    await page.goto(liveUrl.href, { waitUntil: 'load', timeout: 30000 });
    await page.waitForTimeout(250);
    liveRes = await page.evaluate(
      async ({ targetPixels, W, H, specs, maxEvals: cap, t }) => {
        if (typeof window.renderAt !== 'function') return { error: 'Preview page does not expose window.renderAt(t, params)' };
        const canvas = document.querySelector('[data-uui-target] canvas') || document.querySelector('canvas');
        if (!canvas) return { error: 'No <canvas> found inside [data-uui-target] for zero-IPC live autotune' };
        const off = document.createElement('canvas');
        off.width = W; off.height = H;
        const ctx2 = off.getContext('2d', { willReadFrequently: true });
        const tgt = new Uint8Array(targetPixels);

        const evalVec = async (vec) => {
          const params = {};
          for (let i = 0; i < specs.length; i++) params[specs[i].key] = vec[i];
          await window.renderAt(t, params);
          ctx2.clearRect(0, 0, W, H);
          ctx2.drawImage(canvas, 0, 0, W, H);
          const px = ctx2.getImageData(0, 0, W, H).data;
          let sum = 0;
          for (let i = 0; i < px.length; i += 4) {
            sum += Math.abs(px[i] - tgt[i]) + Math.abs(px[i + 1] - tgt[i + 1]) + Math.abs(px[i + 2] - tgt[i + 2]);
          }
          return sum / (3 * W * H * 255);
        };

        let seed = 9001;
        const rand = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
        const initVec = specs.map((s) => Math.min(s.hi, Math.max(s.lo, s.init)));
        const lossBefore = await evalVec(initVec);
        let bestVec = [...initVec];
        let bestLoss = lossBefore;
        let evals = 1;

        const lhs = Math.min(Math.max(12, Math.floor(cap * 0.35)), cap - 1);
        for (let i = 0; i < lhs && evals < cap; i++) {
          const c = specs.map((s) => s.lo + rand() * (s.hi - s.lo));
          const l = await evalVec(c);
          evals += 1;
          if (l < bestLoss) { bestLoss = l; bestVec = c; }
        }
        const steps = specs.map((s) => (s.hi - s.lo) * 0.22);
        while (evals < cap) {
          let imp = false;
          for (let d = 0; d < specs.length && evals < cap; d++) {
            for (const dir of [-1, 1]) {
              if (evals >= cap) break;
              const nv = Math.min(specs[d].hi, Math.max(specs[d].lo, bestVec[d] + dir * steps[d]));
              if (Math.abs(nv - bestVec[d]) < 1e-6) continue;
              const c = [...bestVec]; c[d] = nv;
              const l = await evalVec(c);
              evals += 1;
              if (l < bestLoss - 1e-5) { bestLoss = l; bestVec = c; imp = true; break; }
            }
          }
          if (!imp) {
            for (let d = 0; d < specs.length; d++) steps[d] *= 0.5;
            if (steps.every((st, idx) => st < (specs[idx].hi - specs[idx].lo) * 0.008)) break;
          }
        }
        const bestParams = {};
        for (let i = 0; i < specs.length; i++) bestParams[specs[i].key] = Math.round(bestVec[i] * 10000) / 10000;
        return { lossBefore, lossAfter: bestLoss, evals, bestParams };
      },
      { targetPixels: targetArr, W: grid, H: grid, specs: tuneSpecs, maxEvals: budget, t: refT },
    );
  } finally {
    await browser.close();
    if (srv) await srv.close();
  }
  if (liveRes?.error) fail(`Live autotune failed: ${liveRes.error}`);
  const out = {
    mode: 'live-custom-shader',
    elapsedMs: Date.now() - t0,
    evals: liveRes.evals,
    lossBefore: round(liveRes.lossBefore, 4),
    lossAfter: round(liveRes.lossAfter, 4),
    bestParams: liveRes.bestParams,
  };
  await writeJson('.uui/autotune-live.json', out);
  console.log(`Live-tuned custom shader in ${out.elapsedMs}ms (${out.evals} evals, 0 LLM tokens)`);
  console.log(`- L1 loss: ${out.lossBefore} -> ${out.lossAfter}`);
  console.log(`- Best params: ${JSON.stringify(out.bestParams)}`);
  process.exit(0);
}

const irPath = resolve(values.ir);
const irRaw = await readJson(irPath, 'Component IR');
const ir = createDefaultIr(irRaw);

if (ir.archetype === 'kinetic-dom' || ir.optics.renderMode === 'svg-displacement') {
  console.log(`Autotune skipped for ${ir.archetype} (${ir.optics.renderMode}) — DOM/SVG parameters already measured directly.`);
  process.exit(0);
}

const gridSize = Math.min(256, Math.max(64, Number(values.size) || 128));
const maxEvals = Math.min(600, Math.max(40, Number(values.evals) || 180));

// Pick reference image(s) + optional clean background.
let refImagePath = values['ref-image'] ? resolve(values['ref-image']) : null;
let bgImagePath = null;
let refTime = 0;

const refVideoDir = values['ref-video'] || (existsSync('.uui/video/scene.json') ? '.uui/video' : null);
const refUrlDir = values['ref-url'] || (existsSync('.uui/url/component.png') ? '.uui/url' : null);

if (!refImagePath && ir.source?.kind === 'video' && refVideoDir && existsSync(join(refVideoDir, 'scene.json'))) {
  const scene = await readJson(join(refVideoDir, 'scene.json'));
  const extracted = (scene.frames || []).filter((f) => f.file && existsSync(join(refVideoDir, f.file)));
  if (extracted.length > 0) {
    const mid = extracted[Math.floor(extracted.length / 2)];
    refImagePath = resolve(join(refVideoDir, mid.file));
    refTime = mid.t || 0;
  }
  const cleanBg = resolve(join(refVideoDir, 'diagnostics/clean_bg.png'));
  if (existsSync(cleanBg)) bgImagePath = cleanBg;
}

if (!refImagePath && refUrlDir && existsSync(join(refUrlDir, 'component.png'))) {
  refImagePath = resolve(join(refUrlDir, 'component.png'));
  refTime = 0;
}

if (!refImagePath && refVideoDir && existsSync(join(refVideoDir, 'scene.json'))) {
  const scene = await readJson(join(refVideoDir, 'scene.json'));
  const extracted = (scene.frames || []).filter((f) => f.file && existsSync(join(refVideoDir, f.file)));
  if (extracted.length > 0) {
    const mid = extracted[Math.floor(extracted.length / 2)];
    refImagePath = resolve(join(refVideoDir, mid.file));
    refTime = mid.t || 0;
  }
}

if (!refImagePath || !existsSync(refImagePath)) {
  fail('No reference image found for autotune. Pass --ref-video, --ref-url, or --ref-image.');
}

async function loadResizedRgba(filePath, w, h) {
  const buf = await sharp(filePath, { limitInputPixels: false })
    .resize(w, h, { fit: 'fill' })
    .ensureAlpha()
    .raw()
    .toBuffer();
  return Array.from(buf);
}

const targetPixels = await loadResizedRgba(refImagePath, gridSize, gridSize);
const bgPixels = bgImagePath ? await loadResizedRgba(bgImagePath, gridSize, gridSize) : null;

// Define continuous search space per archetype (bounds + initial value from IR).
const archetype = ir.archetype === 'custom-shader' ? 'liquid-metal' : ir.archetype;
const paramSpecsByArchetype = {
  'liquid-glass': [
    { key: 'refraction', path: ['optics', 'refraction'], lo: 0.005, hi: 0.16, init: ir.optics.refraction },
    { key: 'dispersion', path: ['optics', 'dispersion'], lo: 0.0, hi: 0.45, init: ir.optics.dispersion },
    { key: 'bevelWidth', path: ['geometry', 'bevelWidth'], lo: 4, hi: Math.min(60, gridSize * 0.4), init: ir.geometry.bevelWidth },
    { key: 'bevelExponent', path: ['optics', 'bevelExponent'], lo: 0.6, hi: 3.2, init: ir.optics.bevelExponent },
    { key: 'rimIntensity', path: ['optics', 'rimIntensity'], lo: 0.05, hi: 1.2, init: ir.optics.rimIntensity },
    { key: 'fresnelPower', path: ['optics', 'fresnelPower'], lo: 1.2, hi: 5.0, init: ir.optics.fresnelPower },
  ],
  'liquid-metal': [
    { key: 'iridescence', path: ['optics', 'iridescence'], lo: 0.0, hi: 1.0, init: ir.optics.iridescence },
    { key: 'rippleScale', path: ['optics', 'rippleScale'], lo: 1.0, hi: 16.0, init: ir.optics.rippleScale },
    { key: 'darkHorizon', path: ['optics', 'darkHorizon'], lo: 0.1, hi: 0.96, init: ir.optics.darkHorizon },
    { key: 'keyAngle', path: ['optics', 'keyAngle'], lo: -1.57, hi: 1.57, init: ir.optics.keyAngle },
    { key: 'keySharpness', path: ['optics', 'keySharpness'], lo: 2.0, hi: 18.0, init: ir.optics.keySharpness },
    { key: 'contrast', path: ['optics', 'contrast'], lo: 0.45, hi: 2.0, init: ir.optics.contrast },
    { key: 'metalness', path: ['optics', 'metalness'], lo: 0.2, hi: 1.4, init: ir.optics.metalness },
  ],
  'fluid-sim': [
    { key: 'rippleScale', path: ['optics', 'rippleScale'], lo: 1.0, hi: 14.0, init: ir.optics.rippleScale },
    { key: 'curl', path: ['optics', 'curl'], lo: 0.2, hi: 3.2, init: ir.optics.curl },
    { key: 'bloom', path: ['optics', 'bloom'], lo: 0.0, hi: 1.2, init: ir.optics.bloom },
    { key: 'speed', path: ['optics', 'speed'], lo: 0.1, hi: 3.5, init: ir.optics.speed },
  ],
  'aurora-mesh': [
    { key: 'bloom', path: ['optics', 'bloom'], lo: 0.0, hi: 1.2, init: ir.optics.bloom },
    { key: 'grain', path: ['optics', 'grain'], lo: 0.0, hi: 0.12, init: ir.optics.grain },
    { key: 'speed', path: ['optics', 'speed'], lo: 0.1, hi: 3.5, init: ir.optics.speed },
  ],
  'holo-card-3d': [
    { key: 'iridescence', path: ['optics', 'iridescence'], lo: 0.0, hi: 1.0, init: ir.optics.iridescence },
    { key: 'glitter', path: ['optics', 'glitter'], lo: 0.0, hi: 1.2, init: ir.optics.glitter },
    { key: 'rimIntensity', path: ['optics', 'rimIntensity'], lo: 0.05, hi: 1.2, init: ir.optics.rimIntensity },
  ],
};

const paramSpecs = paramSpecsByArchetype[archetype] || paramSpecsByArchetype['liquid-metal'];
const fragSrc = buildArchetypeFragmentShader(archetype, ir);

const tStart = Date.now();
const browser = await launchBrowser();
let result;
try {
  const page = await browser.newPage({ viewport: { width: gridSize, height: gridSize } });
  result = await page.evaluate(
    ({ W, H, vertSrc, fragSrc: fSrc, targetArr, bgArr, baseIr, specs, maxEvals: budget, refT }) => {
      const canvas = document.createElement('canvas');
      canvas.width = W;
      canvas.height = H;
      document.body.appendChild(canvas);
      const gl = canvas.getContext('webgl2', { alpha: true, antialias: false, preserveDrawingBuffer: true });
      if (!gl) return { error: 'WebGL2 unavailable' };

      const compile = (type, src) => {
        const sh = gl.createShader(type);
        gl.shaderSource(sh, src);
        gl.compileShader(sh);
        if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(sh));
        return sh;
      };
      const prog = gl.createProgram();
      gl.attachShader(prog, compile(gl.VERTEX_SHADER, vertSrc));
      gl.attachShader(prog, compile(gl.FRAGMENT_SHADER, fSrc));
      gl.linkProgram(prog);
      if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog));
      gl.useProgram(prog);

      let hasBg = 0;
      if (bgArr) {
        const tex = gl.createTexture();
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, tex);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, W, H, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(bgArr));
        const locBg = gl.getUniformLocation(prog, 'uBackground');
        if (locBg) gl.uniform1i(locBg, 0);
        hasBg = 1;
      }

      const locs = {};
      for (const n of [
        'uResolution', 'uTime', 'uPointer', 'uPointerVel', 'uHasBg', 'uRefraction', 'uDispersion',
        'uBevel', 'uBevelExp', 'uRadius', 'uSquircleN', 'uFresnelPower', 'uRimIntensity', 'uMetaball',
        'uTint', 'uSpeed', 'uMetalness', 'uIridescence', 'uRippleScale', 'uDarkHorizon', 'uKeyAngle',
        'uKeySharpness', 'uContrast', 'uBloom', 'uGrain', 'uGlitter', 'uCurl',
      ]) {
        locs[n] = gl.getUniformLocation(prog, n);
      }

      const target = new Uint8Array(targetArr);
      const readBuf = new Uint8Array(W * H * 4);
      const tgtLuma = new Float32Array(W * H);
      for (let i = 0, p = 0; i < target.length; i += 4, p += 1) {
        tgtLuma[p] = 0.2126 * target[i] + 0.7152 * target[i + 1] + 0.0722 * target[i + 2];
      }
      // Precompute target Sobel edge magnitude for rim-aware loss.
      const tgtEdge = new Float32Array(W * H);
      for (let y = 1; y < H - 1; y++) {
        for (let x = 1; x < W - 1; x++) {
          const idx = y * W + x;
          const gx = tgtLuma[idx + 1] - tgtLuma[idx - 1];
          const gy = tgtLuma[idx + W] - tgtLuma[idx - W];
          tgtEdge[idx] = Math.hypot(gx, gy);
        }
      }

      const buildLuma = new Float32Array(W * H);
      const scaleFactor = W / Math.max(1, baseIr.geometry.width);

      const evalVec = (vec) => {
        const o = { ...baseIr.optics };
        const g = { ...baseIr.geometry };
        for (let i = 0; i < specs.length; i++) {
          const s = specs[i];
          if (s.path[0] === 'optics') o[s.path[1]] = vec[i];
          else if (s.path[0] === 'geometry') g[s.path[1]] = vec[i];
        }
        gl.viewport(0, 0, W, H);
        gl.clearColor(0, 0, 0, 0);
        gl.clear(gl.COLOR_BUFFER_BIT);
        const s1 = (n, v) => { if (locs[n] !== null) gl.uniform1f(locs[n], v); };
        const s2 = (n, x, y) => { if (locs[n] !== null) gl.uniform2f(locs[n], x, y); };
        const s3 = (n, a) => { if (locs[n] !== null) gl.uniform3f(locs[n], a[0], a[1], a[2]); };
        s2('uResolution', W, H);
        s1('uTime', refT);
        s2('uPointer', 0.5, 0.5);
        s2('uPointerVel', 0, 0);
        s1('uHasBg', hasBg);
        s1('uRefraction', o.refraction);
        s1('uDispersion', o.dispersion);
        s1('uBevel', Math.max(2, g.bevelWidth * scaleFactor));
        s1('uBevelExp', o.bevelExponent);
        s1('uRadius', Math.max(0, g.radius * scaleFactor));
        s1('uSquircleN', g.squircleN);
        s1('uFresnelPower', o.fresnelPower);
        s1('uRimIntensity', o.rimIntensity);
        s1('uMetaball', g.metaball ? 1 : 0);
        s3('uTint', o.tint);
        s1('uSpeed', o.speed);
        s1('uMetalness', o.metalness);
        s1('uIridescence', o.iridescence);
        s1('uRippleScale', o.rippleScale);
        s1('uDarkHorizon', o.darkHorizon);
        s1('uKeyAngle', o.keyAngle);
        s1('uKeySharpness', o.keySharpness);
        s1('uContrast', o.contrast);
        s1('uBloom', o.bloom);
        s1('uGrain', o.grain);
        s1('uGlitter', o.glitter);
        s1('uCurl', o.curl);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, readBuf);

        // Multi-term loss: RGB L1 + Luma Contrast/SSIM-approx + Rim Edge L1 + Chroma-Fringe L1.
        let sumRgb = 0;
        let sumChroma = 0;
        let meanA = 0, meanB = 0;
        for (let y = 0; y < H; y++) {
          const glRow = (H - 1 - y) * W * 4;
          const imgRow = y * W * 4;
          for (let x = 0; x < W; x++) {
            const gi = glRow + x * 4;
            const ti = imgRow + x * 4;
            const r = readBuf[gi], gVal = readBuf[gi + 1], b = readBuf[gi + 2];
            const tr = target[ti], tg = target[ti + 1], tb = target[ti + 2];
            sumRgb += Math.abs(r - tr) + Math.abs(gVal - tg) + Math.abs(b - tb);
            sumChroma += Math.abs((r - b) - (tr - tb));
            const l = 0.2126 * r + 0.7152 * gVal + 0.0722 * b;
            buildLuma[y * W + x] = l;
            meanA += l;
            meanB += tgtLuma[y * W + x];
          }
        }
        const N = W * H;
        meanA /= N; meanB /= N;
        let varA = 0, varB = 0, cov = 0, sumEdge = 0;
        for (let y = 1; y < H - 1; y++) {
          for (let x = 1; x < W - 1; x++) {
            const idx = y * W + x;
            const da = buildLuma[idx] - meanA;
            const db = tgtLuma[idx] - meanB;
            varA += da * da;
            varB += db * db;
            cov += da * db;
            const gx = buildLuma[idx + 1] - buildLuma[idx - 1];
            const gy = buildLuma[idx + W] - buildLuma[idx - W];
            sumEdge += Math.abs(Math.hypot(gx, gy) - tgtEdge[idx]);
          }
        }
        const nInner = (W - 2) * (H - 2);
        varA /= nInner; varB /= nInner; cov /= nInner;
        const c1 = 6.5025, c2 = 58.5225;
        const ssim = ((2 * meanA * meanB + c1) * (2 * cov + c2)) / ((meanA * meanA + meanB * meanB + c1) * (varA + varB + c2));

        const l1Rgb = sumRgb / (3 * N * 255);
        const l1Edge = sumEdge / (nInner * 255);
        const l1Chroma = sumChroma / (N * 255);
        return 0.45 * l1Rgb + 0.25 * (1 - Math.max(-1, Math.min(1, ssim))) + 0.20 * l1Edge + 0.10 * l1Chroma;
      };

      // Deterministic PRNG (Mulberry32) for reproducible Latin-Hypercube global search.
      let seed = 133742;
      const rand = () => {
        seed |= 0; seed = (seed + 0x6D2B79F5) | 0;
        let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
      };

      const D = specs.length;
      const initVec = specs.map((s) => Math.min(s.hi, Math.max(s.lo, Number(s.init))));
      let bestVec = [...initVec];
      const lossBefore = evalVec(initVec);
      let bestLoss = lossBefore;
      let evals = 1;

      // Phase 1: Latin-Hypercube global exploration (35% of budget).
      const lhsCount = Math.min(Math.max(20, Math.floor(budget * 0.35)), budget - 1);
      for (let i = 0; i < lhsCount && evals < budget; i++) {
        const cand = specs.map((s) => s.lo + rand() * (s.hi - s.lo));
        const l = evalVec(cand);
        evals += 1;
        if (l < bestLoss) {
          bestLoss = l;
          bestVec = cand;
        }
      }

      // Phase 2: Adaptive Coordinate Pattern Search (coarse -> fine step shrinking).
      const steps = specs.map((s) => (s.hi - s.lo) * 0.2);
      while (evals < budget) {
        let improved = false;
        for (let d = 0; d < D && evals < budget; d++) {
          const s = specs[d];
          for (const dir of [-1, 1]) {
            if (evals >= budget) break;
            const nextVal = Math.min(s.hi, Math.max(s.lo, bestVec[d] + dir * steps[d]));
            if (Math.abs(nextVal - bestVec[d]) < 1e-6) continue;
            const cand = [...bestVec];
            cand[d] = nextVal;
            const l = evalVec(cand);
            evals += 1;
            if (l < bestLoss - 1e-5) {
              bestLoss = l;
              bestVec = cand;
              improved = true;
              break;
            }
          }
        }
        if (!improved) {
          for (let d = 0; d < D; d++) steps[d] *= 0.5;
          if (steps.every((st, idx) => st < (specs[idx].hi - specs[idx].lo) * 0.004)) break;
        }
      }

      return { lossBefore, lossAfter: bestLoss, evals, bestVec };
    },
    {
      W: gridSize,
      H: gridSize,
      vertSrc: FULLSCREEN_VERTEX_GLSL,
      fragSrc,
      targetArr: targetPixels,
      bgArr: bgPixels,
      baseIr: ir,
      specs: paramSpecs,
      maxEvals,
      refT: refTime,
    },
  );
} finally {
  await browser.close();
}

if (result?.error) fail(`Autotune failed: ${result.error}`);

// Write solved parameters back into IR.
for (let i = 0; i < paramSpecs.length; i += 1) {
  const s = paramSpecs[i];
  const val = round(result.bestVec[i], 4);
  if (s.path[0] === 'optics') ir.optics[s.path[1]] = val;
  else if (s.path[0] === 'geometry') ir.geometry[s.path[1]] = val;
}
const elapsedMs = Date.now() - tStart;
ir.autotune = {
  ran: true,
  lossBefore: round(result.lossBefore, 4),
  lossAfter: round(result.lossAfter, 4),
  evals: result.evals,
  elapsedMs,
};
await writeJson(irPath, ir);

console.log(`Autotuned ${ir.name} (${archetype}) in ${elapsedMs}ms (${result.evals} GPU evals, 0 LLM tokens)`);
console.log(`- Perceptual loss: ${ir.autotune.lossBefore} -> ${ir.autotune.lossAfter}`);
console.log(`- Updated IR saved to ${irPath}`);
