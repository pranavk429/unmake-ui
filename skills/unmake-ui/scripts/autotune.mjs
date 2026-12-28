#!/usr/bin/env node
// Zero-Token In-Browser GPU Inverse Shader Solver for unmake-ui v3.0 (by Pranav / @pranavk429).
// Uses Chromium WebGL2 inside a single page.evaluate() (zero IPC per iteration!) to solve
// optical/shader parameters against reference video frames or URL screenshots in ~1-3 seconds.
// Preserves captured GLSL shaders & DOM/SVG strategies; guards against baseline regressions.
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import sharp from 'sharp';
import { launchBrowser } from './lib/browser.mjs';
import { fail, parseHttpUrl, readJson, round, writeJson } from './lib/common.mjs';
import { createDefaultIr, validateIr } from './lib/ir.mjs';
import { buildArchetypeFragmentShader, FULLSCREEN_VERTEX_GLSL, isShaderArchetype } from './lib/shader-kernels.mjs';
import { serveDirectory } from './lib/static-server.mjs';
import { rgbToHex } from './lib/style-utils.mjs';

const HELP = `Usage: node autotune.mjs [options]

Zero-token in-browser WebGL2 inverse optimizer for unmake-ui v3.0.
Solves continuous optical/shader parameters directly against reference pixels
with strict baseline evaluation, aspect-ratio preservation, and regression rollback.

Options:
  --ir <path>         Path to component IR JSON (default: .uui/component.ir.json)
  --serve <dir>       Live-preview mode: serve <dir> and tune ANY custom window.renderAt(t, params) shader
  --url <httpUrl>     Live-preview mode against an already running preview URL
  --entry <file>      Entry HTML file for --serve (default: preview.html)
  --tune <spec>       Comma-separated param ranges for live mode: key:lo:hi[:init],...
                      e.g. --tune offsetX:-0.25:0.25:0,scale:0.7:1.3:1,exposure:0.6:1.6:1
  --out <path>        Output JSON path for live mode (default: .uui/autotune-live.json)
  --ref-video <dir>   Reference video dir (default: .uui/video if present)
  --ref-url <dir>     Reference URL dir (default: .uui/url if present)
  --ref-image <png>   Explicit reference PNG
  --size <px>         Max optimization grid dimension preserving aspect ratio (default: 128)
  --evals <n>         Max GPU evaluations (default: 180)
  -h, --help          Show this help
`;

let parsedArgs;
try {
  parsedArgs = parseArgs({
    options: {
      ir: { type: 'string', default: '.uui/component.ir.json' },
      serve: { type: 'string' },
      url: { type: 'string' },
      entry: { type: 'string', default: 'preview.html' },
      tune: { type: 'string' },
      out: { type: 'string', default: '.uui/autotune-live.json' },
      'ref-video': { type: 'string' },
      'ref-url': { type: 'string' },
      'ref-image': { type: 'string' },
      size: { type: 'string', default: '128' },
      evals: { type: 'string', default: '180' },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });
} catch (err) {
  fail(err.message);
}

const { values } = parsedArgs;

if (values.help) {
  console.log(HELP);
  process.exit(0);
}

function parseColorToRgbBytes(colorStr, fallback = [11, 16, 32]) {
  const hex = rgbToHex(colorStr) || (typeof colorStr === 'string' && /^#[0-9a-f]{6}$/i.test(colorStr.trim()) ? colorStr.trim() : null);
  if (!hex) return fallback;
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

async function computeGridDims(refImagePath, maxSide, fallbackAspect = 1) {
  let aspect = fallbackAspect;
  try {
    const meta = await sharp(refImagePath, { limitInputPixels: false }).metadata();
    if (meta.width > 0 && meta.height > 0) {
      aspect = meta.width / meta.height;
    }
  } catch {
    // Keep fallback aspect
  }
  aspect = Math.max(0.2, Math.min(5.0, aspect));
  let gridW;
  let gridH;
  if (aspect >= 1) {
    gridW = maxSide;
    gridH = Math.max(32, Math.round(maxSide / aspect));
  } else {
    gridH = maxSide;
    gridW = Math.max(32, Math.round(maxSide * aspect));
  }
  return { gridW, gridH };
}

async function loadResizedRgba(filePath, w, h) {
  const buf = await sharp(filePath, { limitInputPixels: false })
    .flatten({ background: '#000000' })
    .resize(w, h, { fit: 'fill' })
    .ensureAlpha()
    .raw()
    .toBuffer();
  return Array.from(buf);
}

async function loadVideoSampleFrames(videoDir) {
  const scenePath = join(videoDir, 'scene.json');
  if (!existsSync(scenePath)) return [];
  const sc = await readJson(scenePath);
  const extracted = (sc.frames || [])
    .filter((f) => f && f.file && existsSync(join(videoDir, f.file)))
    .map((f, idx) => ({
      path: resolve(join(videoDir, f.file)),
      t: Number.isFinite(Number(f.t)) ? Number(f.t) : idx * 0.1,
    }));
  if (extracted.length === 0) return [];
  if (extracted.length <= 3) return extracted;
  // Pick 3 keyframes: first, middle, and late (~85% or last) so temporal speed is identifiable.
  const indices = [0, Math.floor(extracted.length / 2), extracted.length - 1];
  const unique = [...new Set(indices)];
  return unique.map((i) => extracted[i]);
}

function appendBareQuery(urlObj) {
  const u = new URL(urlObj.href);
  if (!u.searchParams.has('bare')) {
    u.searchParams.set('bare', '1');
  }
  return u;
}

// ─── LIVE CUSTOM-SHADER MODE (--serve <dir> or --url <httpUrl> + --tune) ───
if (values.serve || values.url) {
  if (!values.tune) fail('Live custom-shader mode requires --tune key:lo:hi[:init],...');
  const tuneSpecs = values.tune
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((entry) => {
      const parts = entry.split(':');
      const [key, loS, hiS, initS] = parts;
      const lo = Number(loS);
      const hi = Number(hiS);
      const init = initS !== undefined && initS !== '' ? Number(initS) : (lo + hi) / 2;
      if (!key || !Number.isFinite(lo) || !Number.isFinite(hi) || hi <= lo) {
        fail(`Invalid --tune entry "${entry}". Expected key:lo:hi[:init]`);
      }
      if (!Number.isFinite(init)) {
        fail(`Invalid initial value "${initS}" in --tune entry "${entry}". Expected a finite number.`);
      }
      return { key, lo, hi, init };
    });

  if (tuneSpecs.length === 0) fail('--tune must specify at least one parameter');

  let refFrames = [];
  if (values['ref-image']) {
    const p = resolve(values['ref-image']);
    if (!existsSync(p)) fail(`--ref-image not found: ${p}`);
    refFrames = [{ path: p, t: 0 }];
  } else {
    const vDir = values['ref-video'] || (existsSync('.uui/video/scene.json') ? '.uui/video' : null);
    const uDir = values['ref-url'] || (existsSync('.uui/url/component.png') ? '.uui/url' : null);
    if (vDir && existsSync(join(vDir, 'scene.json'))) {
      refFrames = await loadVideoSampleFrames(vDir);
    }
    if (refFrames.length === 0 && uDir && existsSync(join(uDir, 'component.png'))) {
      refFrames = [{ path: resolve(join(uDir, 'component.png')), t: 0 }];
    }
  }
  if (refFrames.length === 0) fail('No reference image found for live autotune.');

  const maxSide = Math.min(192, Math.max(64, Number(values.size) || 96));
  const { gridW, gridH } = await computeGridDims(refFrames[0].path, maxSide);
  const budget = Math.min(240, Math.max(24, Number(values.evals) || 80));

  const targetFramesPayload = await Promise.all(
    refFrames.map(async (f) => ({
      t: f.t,
      pixels: await loadResizedRgba(f.path, gridW, gridH),
    })),
  );

  const srv = values.serve ? await serveDirectory(values.serve, values.entry, { autoBundleReact: true }) : null;
  const rawLiveUrl = parseHttpUrl(srv ? srv.url : values.url, 'Preview URL');
  const liveUrl = srv ? appendBareQuery(rawLiveUrl) : rawLiveUrl;
  const t0 = Date.now();
  const browser = await launchBrowser();
  let liveRes;
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    await page.goto(liveUrl.href, { waitUntil: 'load', timeout: 30000 });
    await page.waitForTimeout(250);
    liveRes = await page.evaluate(
      async ({ framesPayload, W, H, specs, maxEvals: cap }) => {
        if (typeof window.renderAt !== 'function') {
          return { error: 'Preview page does not expose window.renderAt(t, params)' };
        }
        const canvas = document.querySelector('[data-uui-target] canvas') || document.querySelector('canvas');
        if (!canvas) {
          return { error: 'No <canvas> found inside [data-uui-target] for zero-IPC live autotune' };
        }
        const off = document.createElement('canvas');
        off.width = W;
        off.height = H;
        const ctx2 = off.getContext('2d', { willReadFrequently: true });

        const N = W * H;
        const nInner = Math.max(1, (W - 2) * (H - 2));

        // Precompute luma and Sobel edge gradients for each target keyframe.
        const prepared = framesPayload.map((fr) => {
          const tgt = new Uint8Array(fr.pixels);
          const tgtLuma = new Float32Array(N);
          for (let i = 0, p = 0; i < tgt.length; i += 4, p += 1) {
            tgtLuma[p] = 0.2126 * tgt[i] + 0.7152 * tgt[i + 1] + 0.0722 * tgt[i + 2];
          }
          const tgtEdge = new Float32Array(N);
          let meanB = 0;
          for (let y = 1; y < H - 1; y += 1) {
            for (let x = 1; x < W - 1; x += 1) {
              const idx = y * W + x;
              meanB += tgtLuma[idx];
              const gx = tgtLuma[idx + 1] - tgtLuma[idx - 1];
              const gy = tgtLuma[idx + W] - tgtLuma[idx - W];
              tgtEdge[idx] = Math.hypot(gx, gy);
            }
          }
          meanB /= nInner;
          let varB = 0;
          for (let y = 1; y < H - 1; y += 1) {
            for (let x = 1; x < W - 1; x += 1) {
              const db = tgtLuma[y * W + x] - meanB;
              varB += db * db;
            }
          }
          varB /= nInner;
          return { t: fr.t, tgt, tgtLuma, tgtEdge, meanB, varB };
        });

        const buildLuma = new Float32Array(N);

        // Multi-term perceptual loss: RGB L1 + inner-domain luma SSIM + Sobel edge gradient L1 + R-B chroma L1.
        const lossForFrame = (px, fr) => {
          const tgt = fr.tgt;
          let sumRgb = 0;
          let sumChroma = 0;
          for (let p = 0, i = 0; p < N; p += 1, i += 4) {
            const r = px[i];
            const g = px[i + 1];
            const b = px[i + 2];
            const tr = tgt[i];
            const tg = tgt[i + 1];
            const tb = tgt[i + 2];
            sumRgb += Math.abs(r - tr) + Math.abs(g - tg) + Math.abs(b - tb);
            sumChroma += Math.abs((r - b) - (tr - tb));
            buildLuma[p] = 0.2126 * r + 0.7152 * g + 0.0722 * b;
          }

          let meanA = 0;
          for (let y = 1; y < H - 1; y += 1) {
            for (let x = 1; x < W - 1; x += 1) {
              meanA += buildLuma[y * W + x];
            }
          }
          meanA /= nInner;

          let varA = 0;
          let cov = 0;
          let sumEdge = 0;
          for (let y = 1; y < H - 1; y += 1) {
            for (let x = 1; x < W - 1; x += 1) {
              const idx = y * W + x;
              const da = buildLuma[idx] - meanA;
              const db = fr.tgtLuma[idx] - fr.meanB;
              varA += da * da;
              cov += da * db;
              const gx = buildLuma[idx + 1] - buildLuma[idx - 1];
              const gy = buildLuma[idx + W] - buildLuma[idx - W];
              sumEdge += Math.abs(Math.hypot(gx, gy) - fr.tgtEdge[idx]);
            }
          }
          varA /= nInner;
          cov /= nInner;
          const c1 = 6.5025;
          const c2 = 58.5225;
          const ssim =
            ((2 * meanA * fr.meanB + c1) * (2 * cov + c2)) /
            ((meanA * meanA + fr.meanB * fr.meanB + c1) * (varA + fr.varB + c2));

          const l1Rgb = sumRgb / (3 * N * 255);
          const l1Edge = sumEdge / (nInner * 255);
          const l1Chroma = sumChroma / (N * 255);
          return 0.45 * l1Rgb + 0.25 * (1 - Math.max(-1, Math.min(1, ssim))) + 0.20 * l1Edge + 0.10 * l1Chroma;
        };

        const evalVec = async (vec) => {
          const params = {};
          for (let i = 0; i < specs.length; i += 1) params[specs[i].key] = vec[i];
          let totalLoss = 0;
          for (const fr of prepared) {
            await window.renderAt(fr.t, params);
            ctx2.clearRect(0, 0, W, H);
            ctx2.drawImage(canvas, 0, 0, W, H);
            const px = ctx2.getImageData(0, 0, W, H).data;
            totalLoss += lossForFrame(px, fr);
          }
          return totalLoss / prepared.length;
        };

        // Deterministic PRNG (Mulberry32)
        let seed = 9001;
        const rand = () => {
          seed |= 0;
          seed = (seed + 0x6d2b79f5) | 0;
          let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
          t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
          return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
        };

        // True unclamped baseline first!
        const rawInitVec = specs.map((s) => s.init);
        const lossBefore = await evalVec(rawInitVec);
        let bestVec = [...rawInitVec];
        let bestLoss = lossBefore;
        let evals = 1;

        // Real stratified Latin-Hypercube Sampling (shuffled strata per dimension)
        const D = specs.length;
        const lhsCount = Math.min(Math.max(12, Math.floor(cap * 0.35)), Math.max(0, cap - 1));
        if (lhsCount > 0) {
          const perms = specs.map(() => {
            const arr = Array.from({ length: lhsCount }, (_, idx) => idx);
            for (let k = lhsCount - 1; k > 0; k -= 1) {
              const j = Math.floor(rand() * (k + 1));
              const tmp = arr[k];
              arr[k] = arr[j];
              arr[j] = tmp;
            }
            return arr;
          });
          for (let i = 0; i < lhsCount && evals < cap; i += 1) {
            const c = specs.map((s, d) => s.lo + ((perms[d][i] + rand()) / lhsCount) * (s.hi - s.lo));
            const l = await evalVec(c);
            evals += 1;
            if (l < bestLoss) {
              bestLoss = l;
              bestVec = c;
            }
          }
        }

        // Coordinate pattern search around best
        const steps = specs.map((s) => (s.hi - s.lo) * 0.22);
        while (evals < cap) {
          let imp = false;
          for (let d = 0; d < D && evals < cap; d += 1) {
            for (const dir of [-1, 1]) {
              if (evals >= cap) break;
              const nv = Math.min(specs[d].hi, Math.max(specs[d].lo, bestVec[d] + dir * steps[d]));
              if (Math.abs(nv - bestVec[d]) < 1e-6) continue;
              const c = [...bestVec];
              c[d] = nv;
              const l = await evalVec(c);
              evals += 1;
              if (l < bestLoss - 1e-5) {
                bestLoss = l;
                bestVec = c;
                imp = true;
                break;
              }
            }
          }
          if (!imp) {
            for (let d = 0; d < D; d += 1) steps[d] *= 0.5;
            if (steps.every((st, idx) => st < (specs[idx].hi - specs[idx].lo) * 0.008)) break;
          }
        }

        const improved = bestLoss < lossBefore - 1e-4;
        const chosenVec = improved ? bestVec : rawInitVec;
        const bestParams = {};
        for (let i = 0; i < specs.length; i += 1) {
          bestParams[specs[i].key] = Math.round(chosenVec[i] * 10000) / 10000;
        }
        return {
          lossBefore,
          lossAfter: improved ? bestLoss : lossBefore,
          keptResult: improved,
          reason: improved ? 'improved-over-baseline' : 'no-improvement-kept-baseline',
          evals,
          bestParams,
        };
      },
      { framesPayload: targetFramesPayload, W: gridW, H: gridH, specs: tuneSpecs, maxEvals: budget },
    );
  } finally {
    await browser.close();
    if (srv) await srv.close();
  }

  if (liveRes?.error) fail(`Live autotune failed: ${liveRes.error}`);
  const outPath = resolve(values.out);
  const out = {
    mode: 'live-custom-shader',
    grid: { width: gridW, height: gridH },
    framesUsed: refFrames.length,
    elapsedMs: Date.now() - t0,
    evals: liveRes.evals,
    keptResult: Boolean(liveRes.keptResult),
    reason: liveRes.reason,
    lossBefore: round(liveRes.lossBefore, 4),
    lossAfter: round(liveRes.lossAfter, 4),
    bestParams: liveRes.bestParams,
  };
  await writeJson(outPath, out);
  console.log(`Live-tuned custom shader in ${out.elapsedMs}ms (${out.evals} evals, ${gridW}x${gridH}, 0 LLM tokens)`);
  console.log(`- Perceptual loss (RGB L1 + SSIM + Edge + Chroma): ${out.lossBefore} -> ${out.lossAfter} (kept=${out.keptResult})`);
  console.log(`- Best params: ${JSON.stringify(out.bestParams)}`);
  console.log(`- Saved to ${outPath}`);
  process.exit(0);
}

// ─── IR ARCHETYPE AUTOTUNE MODE ───
const irPath = resolve(values.ir);
const irRaw = await readJson(irPath, 'Component IR');
const ir = createDefaultIr(irRaw);

// CRITICAL GUARD 1: Never overwrite or destroy an accurate captured GLSL shader!
const hasCapturedGlsl =
  (Array.isArray(ir.passes) && ir.passes.some((p) => p?.kind === 'captured-glsl')) ||
  ir.archetype === 'captured-shader' ||
  ir.archetype === 'custom-shader';

if (hasCapturedGlsl) {
  ir.autotune = {
    ran: false,
    keptResult: true,
    reason: 'captured-shader-preserved',
    lossBefore: ir.autotune?.lossBefore ?? null,
    lossAfter: ir.autotune?.lossAfter ?? null,
    evals: 0,
    elapsedMs: 0,
  };
  await writeJson(irPath, ir);
  console.log(`Autotune skipped for ${ir.name} (${ir.archetype}): captured GLSL shader constants preserved.`);
  console.log(`- To tune explicit shader uniforms live, run: node autotune.mjs --serve <outDir> --tune key:lo:hi[:init],...`);
  process.exit(0);
}

// CRITICAL GUARD 2: Never run WebGL shader tuning on DOM or SVG strategies!
const renderMode = ir.strategy?.renderMode || ir.optics?.renderMode || 'dom';
if (
  renderMode === 'dom' ||
  renderMode === 'svg-displacement' ||
  ir.optics?.renderMode === 'dom' ||
  ir.optics?.renderMode === 'svg-displacement' ||
  !isShaderArchetype(ir.archetype)
) {
  ir.autotune = {
    ran: false,
    keptResult: true,
    reason: 'non-shader-strategy',
    lossBefore: ir.autotune?.lossBefore ?? null,
    lossAfter: ir.autotune?.lossAfter ?? null,
    evals: 0,
    elapsedMs: 0,
  };
  await writeJson(irPath, ir);
  console.log(`Autotune skipped for ${ir.name} (${ir.archetype}, renderMode=${renderMode}) — non-shader strategy preserved.`);
  process.exit(0);
}

const maxSide = Math.min(256, Math.max(64, Number(values.size) || 128));
const maxEvals = Math.min(600, Math.max(40, Number(values.evals) || 180));

// Pick reference keyframe(s) + optional clean background.
let refFrames = [];
let bgImagePath = null;

const refVideoDir = values['ref-video'] || (existsSync('.uui/video/scene.json') ? '.uui/video' : null);
const refUrlDir = values['ref-url'] || (existsSync('.uui/url/component.png') ? '.uui/url' : null);

if (values['ref-image']) {
  const p = resolve(values['ref-image']);
  if (!existsSync(p)) fail(`--ref-image not found: ${p}`);
  refFrames = [{ path: p, t: 0 }];
} else if (ir.source?.kind === 'video' && refVideoDir && existsSync(join(refVideoDir, 'scene.json'))) {
  refFrames = await loadVideoSampleFrames(refVideoDir);
  const cleanBg = resolve(join(refVideoDir, 'diagnostics/clean_bg.png'));
  if (existsSync(cleanBg)) bgImagePath = cleanBg;
} else if (refUrlDir && existsSync(join(refUrlDir, 'component.png'))) {
  refFrames = [{ path: resolve(join(refUrlDir, 'component.png')), t: 0 }];
} else if (refVideoDir && existsSync(join(refVideoDir, 'scene.json'))) {
  refFrames = await loadVideoSampleFrames(refVideoDir);
  const cleanBg = resolve(join(refVideoDir, 'diagnostics/clean_bg.png'));
  if (existsSync(cleanBg)) bgImagePath = cleanBg;
}

if (refFrames.length === 0) {
  fail('No reference image found for autotune. Pass --ref-video, --ref-url, or --ref-image.');
}

const fallbackAspect = (ir.geometry?.width || 320) / Math.max(1, ir.geometry?.height || 200);
const { gridW, gridH } = await computeGridDims(refFrames[0].path, maxSide, fallbackAspect);

const targetFramesPayload = await Promise.all(
  refFrames.map(async (f) => ({
    t: f.t,
    pixels: await loadResizedRgba(f.path, gridW, gridH),
  })),
);
const bgPixels = bgImagePath ? await loadResizedRgba(bgImagePath, gridW, gridH) : null;
const backdropRgb = parseColorToRgbBytes(ir.domSlots?.background, [11, 16, 32]);

const isMultiFrameTemporal = refFrames.length >= 2 && refFrames.some((f) => f.t > 0);
const minIrDim = Math.min(ir.geometry.width || 320, ir.geometry.height || 200);
const maxBevelIrPx = Math.max(6, Math.min(64, round(minIrDim * 0.45, 1)));

const archetype = ir.archetype;
const paramSpecsByArchetype = {
  'liquid-glass': [
    { key: 'refraction', path: ['optics', 'refraction'], lo: 0.005, hi: 0.16, init: ir.optics.refraction },
    { key: 'dispersion', path: ['optics', 'dispersion'], lo: 0.0, hi: 0.45, init: ir.optics.dispersion },
    { key: 'bevelWidth', path: ['geometry', 'bevelWidth'], lo: 2, hi: maxBevelIrPx, init: ir.geometry.bevelWidth },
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
    ...(isMultiFrameTemporal
      ? [{ key: 'speed', path: ['optics', 'speed'], lo: 0.1, hi: 3.5, init: ir.optics.speed }]
      : []),
  ],
  'fluid-sim': [
    { key: 'rippleScale', path: ['optics', 'rippleScale'], lo: 1.0, hi: 14.0, init: ir.optics.rippleScale },
    { key: 'curl', path: ['optics', 'curl'], lo: 0.2, hi: 3.2, init: ir.optics.curl },
    { key: 'bloom', path: ['optics', 'bloom'], lo: 0.0, hi: 1.2, init: ir.optics.bloom },
    ...(isMultiFrameTemporal
      ? [{ key: 'speed', path: ['optics', 'speed'], lo: 0.1, hi: 3.5, init: ir.optics.speed }]
      : []),
  ],
  'aurora-mesh': [
    { key: 'bloom', path: ['optics', 'bloom'], lo: 0.0, hi: 1.2, init: ir.optics.bloom },
    { key: 'grain', path: ['optics', 'grain'], lo: 0.0, hi: 0.12, init: ir.optics.grain },
    ...(isMultiFrameTemporal
      ? [{ key: 'speed', path: ['optics', 'speed'], lo: 0.1, hi: 3.5, init: ir.optics.speed }]
      : []),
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
  const page = await browser.newPage({ viewport: { width: Math.max(128, gridW), height: Math.max(128, gridH) } });
  result = await page.evaluate(
    ({ W, H, vertSrc, fragSrc: fSrc, framesPayload, bgArr, backdrop, baseIr, specs, maxEvals: budget }) => {
      const canvas = document.createElement('canvas');
      canvas.width = W;
      canvas.height = H;
      document.body.appendChild(canvas);
      const gl = canvas.getContext('webgl2', {
        alpha: true,
        premultipliedAlpha: false,
        antialias: false,
        preserveDrawingBuffer: true,
      });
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

      const N = W * H;
      const nInner = Math.max(1, (W - 2) * (H - 2));
      const readBuf = new Uint8Array(N * 4);
      const buildLuma = new Float32Array(N);

      // Precompute luma, inner mean/variance, and Sobel edge magnitude for each reference keyframe.
      const prepared = framesPayload.map((fr) => {
        const target = new Uint8Array(fr.pixels);
        const tgtLuma = new Float32Array(N);
        for (let i = 0, p = 0; i < target.length; i += 4, p += 1) {
          tgtLuma[p] = 0.2126 * target[i] + 0.7152 * target[i + 1] + 0.0722 * target[i + 2];
        }
        const tgtEdge = new Float32Array(N);
        let meanB = 0;
        for (let y = 1; y < H - 1; y += 1) {
          for (let x = 1; x < W - 1; x += 1) {
            const idx = y * W + x;
            meanB += tgtLuma[idx];
            const gx = tgtLuma[idx + 1] - tgtLuma[idx - 1];
            const gy = tgtLuma[idx + W] - tgtLuma[idx - W];
            tgtEdge[idx] = Math.hypot(gx, gy);
          }
        }
        meanB /= nInner;
        let varB = 0;
        for (let y = 1; y < H - 1; y += 1) {
          for (let x = 1; x < W - 1; x += 1) {
            const db = tgtLuma[y * W + x] - meanB;
            varB += db * db;
          }
        }
        varB /= nInner;
        return { t: fr.t, target, tgtLuma, tgtEdge, meanB, varB };
      });

      const scaleFactor = Math.min(
        W / Math.max(1, baseIr.geometry.width),
        H / Math.max(1, baseIr.geometry.height),
      );
      const [bgR, bgG, bgB] = backdrop;

      const evalFrameLoss = (o, g, fr) => {
        gl.viewport(0, 0, W, H);
        gl.clearColor(0, 0, 0, 0);
        gl.clear(gl.COLOR_BUFFER_BIT);
        const s1 = (n, v) => { if (locs[n] !== null) gl.uniform1f(locs[n], v); };
        const s2 = (n, x, y) => { if (locs[n] !== null) gl.uniform2f(locs[n], x, y); };
        const s3 = (n, a) => { if (locs[n] !== null) gl.uniform3f(locs[n], a[0], a[1], a[2]); };
        s2('uResolution', W, H);
        s1('uTime', fr.t);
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

        const target = fr.target;
        let sumRgb = 0;
        let sumChroma = 0;

        for (let y = 0; y < H; y += 1) {
          const glRow = (H - 1 - y) * W * 4;
          const imgRow = y * W * 4;
          const lumaRow = y * W;
          for (let x = 0; x < W; x += 1) {
            const gi = glRow + x * 4;
            const ti = imgRow + x * 4;
            const a = readBuf[gi + 3] / 255;
            const invA = 1 - a;
            // Composite transparent shader output onto domSlots.background!
            const r = readBuf[gi] * a + bgR * invA;
            const gVal = readBuf[gi + 1] * a + bgG * invA;
            const b = readBuf[gi + 2] * a + bgB * invA;
            const tr = target[ti];
            const tg = target[ti + 1];
            const tb = target[ti + 2];
            sumRgb += Math.abs(r - tr) + Math.abs(gVal - tg) + Math.abs(b - tb);
            sumChroma += Math.abs((r - b) - (tr - tb));
            buildLuma[lumaRow + x] = 0.2126 * r + 0.7152 * gVal + 0.0722 * b;
          }
        }

        // Consistent inner-domain SSIM (both mean and variance over (W-2)*(H-2)) + edge gradient L1.
        let meanA = 0;
        for (let y = 1; y < H - 1; y += 1) {
          for (let x = 1; x < W - 1; x += 1) {
            meanA += buildLuma[y * W + x];
          }
        }
        meanA /= nInner;

        let varA = 0;
        let cov = 0;
        let sumEdge = 0;
        for (let y = 1; y < H - 1; y += 1) {
          for (let x = 1; x < W - 1; x += 1) {
            const idx = y * W + x;
            const da = buildLuma[idx] - meanA;
            const db = fr.tgtLuma[idx] - fr.meanB;
            varA += da * da;
            cov += da * db;
            const gx = buildLuma[idx + 1] - buildLuma[idx - 1];
            const gy = buildLuma[idx + W] - buildLuma[idx - W];
            sumEdge += Math.abs(Math.hypot(gx, gy) - fr.tgtEdge[idx]);
          }
        }
        varA /= nInner;
        cov /= nInner;
        const c1 = 6.5025;
        const c2 = 58.5225;
        const ssim =
          ((2 * meanA * fr.meanB + c1) * (2 * cov + c2)) /
          ((meanA * meanA + fr.meanB * fr.meanB + c1) * (varA + fr.varB + c2));

        const l1Rgb = sumRgb / (3 * N * 255);
        const l1Edge = sumEdge / (nInner * 255);
        const l1Chroma = sumChroma / (N * 255);
        return 0.45 * l1Rgb + 0.25 * (1 - Math.max(-1, Math.min(1, ssim))) + 0.20 * l1Edge + 0.10 * l1Chroma;
      };

      const evalVec = (vec) => {
        const o = { ...baseIr.optics };
        const g = { ...baseIr.geometry };
        for (let i = 0; i < specs.length; i += 1) {
          const s = specs[i];
          if (s.path[0] === 'optics') o[s.path[1]] = vec[i];
          else if (s.path[0] === 'geometry') g[s.path[1]] = vec[i];
        }
        let sumLoss = 0;
        for (const fr of prepared) {
          sumLoss += evalFrameLoss(o, g, fr);
        }
        return sumLoss / prepared.length;
      };

      // Deterministic PRNG (Mulberry32) for reproducible stratified LHS.
      let seed = 133742;
      const rand = () => {
        seed |= 0;
        seed = (seed + 0x6d2b79f5) | 0;
        let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
      };

      const D = specs.length;
      // Evaluate the TRUE unclamped IR baseline first!
      const rawBaselineVec = specs.map((s) => Number(s.init));
      const lossBefore = evalVec(rawBaselineVec);
      let bestVec = [...rawBaselineVec];
      let bestLoss = lossBefore;
      let evals = 1;

      // Phase 1: Real stratified Latin-Hypercube Sampling (shuffled strata per dimension, 35% of budget).
      const lhsCount = Math.min(Math.max(20, Math.floor(budget * 0.35)), Math.max(0, budget - 1));
      if (lhsCount > 0) {
        const perms = specs.map(() => {
          const arr = Array.from({ length: lhsCount }, (_, idx) => idx);
          for (let k = lhsCount - 1; k > 0; k -= 1) {
            const j = Math.floor(rand() * (k + 1));
            const tmp = arr[k];
            arr[k] = arr[j];
            arr[j] = tmp;
          }
          return arr;
        });
        for (let i = 0; i < lhsCount && evals < budget; i += 1) {
          const cand = specs.map((s, d) => s.lo + ((perms[d][i] + rand()) / lhsCount) * (s.hi - s.lo));
          const l = evalVec(cand);
          evals += 1;
          if (l < bestLoss) {
            bestLoss = l;
            bestVec = cand;
          }
        }
      }

      // Phase 2: Adaptive Coordinate Pattern Search (coarse -> fine step shrinking).
      const steps = specs.map((s) => (s.hi - s.lo) * 0.2);
      while (evals < budget) {
        let improved = false;
        for (let d = 0; d < D && evals < budget; d += 1) {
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
          for (let d = 0; d < D; d += 1) steps[d] *= 0.5;
          if (steps.every((st, idx) => st < (specs[idx].hi - specs[idx].lo) * 0.004)) break;
        }
      }

      return { lossBefore, lossAfter: bestLoss, evals, bestVec };
    },
    {
      W: gridW,
      H: gridH,
      vertSrc: FULLSCREEN_VERTEX_GLSL,
      fragSrc,
      framesPayload: targetFramesPayload,
      bgArr: bgPixels,
      backdrop: backdropRgb,
      baseIr: ir,
      specs: paramSpecs,
      maxEvals,
    },
  );
} finally {
  await browser.close();
}

if (result?.error) fail(`Autotune failed: ${result.error}`);

const elapsedMs = Date.now() - tStart;
const lossBefore = round(result.lossBefore, 4);
const lossAfter = round(result.lossAfter, 4);
const improved = result.lossAfter < result.lossBefore - 1e-4;

// Strict regression & validation guard: never overwrite parameters unless strictly improved AND valid IR!
let keptResult = false;
let reason = 'no-improvement-kept-baseline';

if (improved) {
  const candidate = structuredClone(ir);
  const changedKeys = [];
  for (let i = 0; i < paramSpecs.length; i += 1) {
    const s = paramSpecs[i];
    const newVal = round(result.bestVec[i], 4);
    const oldVal = candidate[s.path[0]][s.path[1]];
    if (Math.abs(newVal - Number(oldVal)) > 1e-6) {
      candidate[s.path[0]][s.path[1]] = newVal;
      changedKeys.push(`${s.path[0]}.${s.path[1]}`);
    }
  }
  const check = validateIr(candidate);
  if (check.valid && changedKeys.length > 0) {
    for (const k of changedKeys) {
      candidate.provenance[k] = 'autotuned';
    }
    keptResult = true;
    reason = `improved-${changedKeys.length}-params`;
    candidate.autotune = {
      ran: true,
      keptResult: true,
      reason,
      lossBefore,
      lossAfter,
      evals: result.evals,
      elapsedMs,
    };
    await writeJson(irPath, candidate);
  } else if (!check.valid) {
    reason = `validation-failed-kept-baseline: ${check.errors.join('; ')}`;
    ir.autotune = {
      ran: true,
      keptResult: false,
      reason,
      lossBefore,
      lossAfter: lossBefore,
      evals: result.evals,
      elapsedMs,
    };
    await writeJson(irPath, ir);
  } else {
    reason = 'no-param-delta-kept-baseline';
    ir.autotune = {
      ran: true,
      keptResult: false,
      reason,
      lossBefore,
      lossAfter: lossBefore,
      evals: result.evals,
      elapsedMs,
    };
    await writeJson(irPath, ir);
  }
} else {
  ir.autotune = {
    ran: true,
    keptResult: false,
    reason,
    lossBefore,
    lossAfter: lossBefore,
    evals: result.evals,
    elapsedMs,
  };
  await writeJson(irPath, ir);
}

console.log(
  `Autotuned ${ir.name} (${archetype}) in ${elapsedMs}ms (${result.evals} GPU evals, ${gridW}x${gridH}, ${refFrames.length} frame(s), 0 LLM tokens)`,
);
console.log(`- Perceptual loss (RGB L1 + SSIM + Edge + Chroma): ${lossBefore} -> ${keptResult ? lossAfter : lossBefore} (kept=${keptResult}, ${reason})`);
console.log(`- IR saved to ${irPath}`);
