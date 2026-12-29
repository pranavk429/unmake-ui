#!/usr/bin/env node
// Live Zero-IPC In-Browser GPU Parameter Locker for unmake-ui v4.0 (by Pranav / @pranavk429).
// Tunes any component's exposed visual/optical props directly inside Chromium in ~1.5s (0 LLM tokens)
// using a 4-term perceptual loss (OKLab + SSIM + Sobel Edge + Silhouette IoU).
import { existsSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import sharp from 'sharp';
import { acquireBrowserContext } from './lib/browser.mjs';
import { fail, readJson, round, writeJson } from './lib/common.mjs';
import { startPreviewServer } from './preview.mjs';

const HELP = `Usage: node autotune.mjs --dir <componentDir> --tune <key:lo:hi[:init],...> [options]

Zero-IPC in-browser GPU parameter optimizer (~1.5s, 0 LLM tokens):
  - Optimizes continuous numeric props on any live component exposing window.renderAt(t, params)
  - 4-term perceptual loss: OKLab color L1 + SSIM + Sobel edge alignment + Silhouette IoU
  - Strictly monotonic: keeps new parameters only if they strictly beat baseline

Options:
  --dir <path>        Component directory (alias: --serve)
  --ref <dir>         Reference directory (.uui/url or .uui/video)
  --ref-image <png>   Explicit single reference PNG
  --tune <spec>       Comma-separated ranges: key:lo:hi[:init],...
  --size <px>         Max optimization grid dimension (default: 144)
  --evals <n>         Max evaluations (default: 120)
  --out <path>        Output JSON path (default: .uui/autotune.json)
  -h, --help          Show this help
`;

const { values } = parseArgs({
  options: {
    dir: { type: 'string' },
    serve: { type: 'string' },
    ref: { type: 'string' },
    'ref-image': { type: 'string' },
    tune: { type: 'string' },
    size: { type: 'string', default: '144' },
    evals: { type: 'string', default: '120' },
    out: { type: 'string', default: '.uui/autotune.json' },
    help: { type: 'boolean', short: 'h', default: false },
  },
});

if (values.help) {
  console.log(HELP);
  process.exit(0);
}

const targetDirRaw = values.dir || values.serve;
if (!targetDirRaw) fail('Missing --dir <componentDir>');
if (!values.tune) fail('Missing --tune key:lo:hi[:init],...');

const tuneSpecs = values.tune
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean)
  .map((entry) => {
    const [key, loS, hiS, initS] = entry.split(':');
    const lo = Number(loS);
    const hi = Number(hiS);
    const init = initS !== undefined && initS !== '' ? Number(initS) : (lo + hi) / 2;
    if (!key || !Number.isFinite(lo) || !Number.isFinite(hi) || hi <= lo || !Number.isFinite(init)) {
      fail(`Invalid --tune entry "${entry}". Expected key:lo:hi[:init]`);
    }
    return { key, lo, hi, init };
  });

async function loadRefFrames() {
  if (values['ref-image']) {
    const p = resolve(values['ref-image']);
    if (!existsSync(p)) fail(`--ref-image not found: ${p}`);
    return [{ path: p, t: 0 }];
  }
  const refRaw = values.ref || (existsSync('.uui/video/forensics.json') ? '.uui/video' : existsSync('.uui/url/component.png') ? '.uui/url' : null);
  if (!refRaw) fail('No reference found. Pass --ref <dir> or --ref-image <png>.');
  const abs = resolve(refRaw);
  if (statSync(abs).isFile()) return [{ path: abs, t: 0 }];
  if (existsSync(join(abs, 'component.png'))) return [{ path: join(abs, 'component.png'), t: 0 }];
  const fPath = join(abs, 'forensics.json');
  if (existsSync(fPath)) {
    const f = await readJson(fPath);
    if (Array.isArray(f.beats) && f.beats.length > 0) {
      const picks = f.beats.length <= 3 ? f.beats : [f.beats[0], f.beats[Math.floor(f.beats.length / 2)], f.beats[f.beats.length - 1]];
      return picks
        .filter((b) => b.file && existsSync(join(abs, b.file)))
        .map((b) => ({ path: join(abs, b.file), t: Number(b.t) || 0 }));
    }
  }
  fail(`No reference images found in ${abs}`);
}

const refFrames = await loadRefFrames();
const meta = await sharp(refFrames[0].path, { limitInputPixels: false }).metadata();
const aspect = Math.max(0.2, Math.min(5, (meta.width || 1) / Math.max(1, meta.height || 1)));
const maxSide = Math.min(160, Math.max(48, Number(values.size) || 144));
const gridW = aspect >= 1 ? maxSide : Math.max(32, Math.round(maxSide * aspect));
const gridH = aspect >= 1 ? Math.max(32, Math.round(maxSide / aspect)) : maxSide;
const evalBudget = Math.min(240, Math.max(24, Number(values.evals) || 120));

const payloadFrames = await Promise.all(
  refFrames.map(async (fr) => {
    const buf = await sharp(fr.path, { limitInputPixels: false })
      .flatten({ background: '#000000' })
      .resize(gridW, gridH, { fit: 'fill' })
      .ensureAlpha()
      .raw()
      .toBuffer();
    return { t: fr.t, pixels: Array.from(buf) };
  }),
);

const t0 = performance.now();
const srv = await startPreviewServer({ dir: resolve(targetDirRaw), watch: false });
const session = await acquireBrowserContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });

try {
  const { page } = session;
  await page.goto(`${srv.url}?bare=1`, { waitUntil: 'load', timeout: 20000 });
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));

  const result = await page.evaluate(
    async ({ frames, W, H, specs, budget }) => {
      if (typeof window.renderAt !== 'function') {
        return { error: 'Preview does not expose window.renderAt(t, params)' };
      }
      const canvas = document.querySelector('[data-uui-target] canvas') || document.querySelector('canvas');
      if (!canvas) return { error: 'No <canvas> found inside [data-uui-target] for zero-IPC tuning' };

      const off = document.createElement('canvas');
      off.width = W;
      off.height = H;
      const ctx2 = off.getContext('2d', { willReadFrequently: true });
      const N = W * H;
      const innerN = Math.max(1, (W - 2) * (H - 2));

      const linLut = new Float32Array(256);
      for (let i = 0; i < 256; i++) {
        const x = i / 255;
        linLut[i] = x <= 0.04045 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);
      }

      const toLab = (r, g, b, out, offIdx) => {
        const lr = linLut[r];
        const lg = linLut[g];
        const lb = linLut[b];
        const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
        const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
        const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
        out[offIdx] = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
        out[offIdx + 1] = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
        out[offIdx + 2] = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
      };

      const prepared = frames.map((fr) => {
        const tgt = new Uint8Array(fr.pixels);
        const lab = new Float32Array(N * 3);
        const luma = new Float32Array(N);
        const bg = [tgt[0], tgt[1], tgt[2]];
        const fg = new Uint8Array(N);
        for (let p = 0, i = 0; p < N; p++, i += 4) {
          toLab(tgt[i], tgt[i + 1], tgt[i + 2], lab, p * 3);
          luma[p] = 0.2126 * tgt[i] + 0.7152 * tgt[i + 1] + 0.0722 * tgt[i + 2];
          if (Math.hypot(tgt[i] - bg[0], tgt[i + 1] - bg[1], tgt[i + 2] - bg[2]) > 22) fg[p] = 1;
        }
        const edge = new Float32Array(N);
        let meanB = 0;
        for (let y = 1; y < H - 1; y++) {
          for (let x = 1; x < W - 1; x++) {
            const idx = y * W + x;
            meanB += luma[idx];
            edge[idx] = Math.hypot(luma[idx + 1] - luma[idx - 1], luma[idx + W] - luma[idx - W]);
          }
        }
        meanB /= innerN;
        let varB = 0;
        for (let y = 1; y < H - 1; y++) {
          for (let x = 1; x < W - 1; x++) {
            const d = luma[y * W + x] - meanB;
            varB += d * d;
          }
        }
        varB /= innerN;
        return { t: fr.t, lab, luma, edge, fg, bg, meanB, varB };
      });

      const bLab = new Float32Array(N * 3);
      const bLuma = new Float32Array(N);

      const frameLoss = (px, fr) => {
        let sumLab = 0;
        let inter = 0;
        let union = 0;
        for (let p = 0, i = 0; p < N; p++, i += 4) {
          const r = px[i];
          const g = px[i + 1];
          const b = px[i + 2];
          toLab(r, g, b, bLab, p * 3);
          const dL = bLab[p * 3] - fr.lab[p * 3];
          const da = bLab[p * 3 + 1] - fr.lab[p * 3 + 1];
          const db = bLab[p * 3 + 2] - fr.lab[p * 3 + 2];
          sumLab += Math.hypot(dL, da, db);
          bLuma[p] = 0.2126 * r + 0.7152 * g + 0.0722 * b;
          const bf = Math.hypot(r - fr.bg[0], g - fr.bg[1], b - fr.bg[2]) > 22 ? 1 : 0;
          if (bf || fr.fg[p]) {
            union++;
            if (bf && fr.fg[p]) inter++;
          }
        }

        let meanA = 0;
        for (let y = 1; y < H - 1; y++) {
          for (let x = 1; x < W - 1; x++) meanA += bLuma[y * W + x];
        }
        meanA /= innerN;

        let varA = 0;
        let cov = 0;
        let edgeDiff = 0;
        for (let y = 1; y < H - 1; y++) {
          for (let x = 1; x < W - 1; x++) {
            const idx = y * W + x;
            const da = bLuma[idx] - meanA;
            const db = fr.luma[idx] - fr.meanB;
            varA += da * da;
            cov += da * db;
            const e = Math.hypot(bLuma[idx + 1] - bLuma[idx - 1], bLuma[idx + W] - bLuma[idx - W]);
            edgeDiff += Math.abs(e - fr.edge[idx]);
          }
        }
        varA /= innerN;
        cov /= innerN;
        const ssim = ((2 * meanA * fr.meanB + 6.5025) * (2 * cov + 58.5225)) / ((meanA * meanA + fr.meanB * fr.meanB + 6.5025) * (varA + fr.varB + 58.5225));
        const iou = union > 0 ? inter / union : 1;

        return (
          0.30 * (sumLab / N) +
          0.23 * (1 - Math.max(-1, Math.min(1, ssim))) +
          0.32 * (edgeDiff / (innerN * 255)) +
          0.15 * (1 - iou)
        );
      };

      const evalVec = async (vec) => {
        const params = {};
        for (let i = 0; i < specs.length; i++) params[specs[i].key] = vec[i];
        let total = 0;
        for (const fr of prepared) {
          await window.renderAt(fr.t, params);
          ctx2.clearRect(0, 0, W, H);
          ctx2.drawImage(canvas, 0, 0, W, H);
          total += frameLoss(ctx2.getImageData(0, 0, W, H).data, fr);
        }
        return total / prepared.length;
      };

      let seed = 4242;
      const rand = () => {
        seed = (seed + 0x6d2b79f5) | 0;
        let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
      };

      const initVec = specs.map((s) => s.init);
      const lossBefore = await evalVec(initVec);
      let bestVec = [...initVec];
      let bestLoss = lossBefore;
      let evals = 1;

      // Phase 1: Stratified Latin Hypercube exploration (40% of budget)
      const lhsN = Math.min(Math.max(10, Math.floor(budget * 0.4)), Math.max(0, budget - 1));
      if (lhsN > 0) {
        const perms = specs.map(() => {
          const a = Array.from({ length: lhsN }, (_, i) => i);
          for (let i = lhsN - 1; i > 0; i--) {
            const j = Math.floor(rand() * (i + 1));
            [a[i], a[j]] = [a[j], a[i]];
          }
          return a;
        });
        for (let i = 0; i < lhsN && evals < budget; i++) {
          const cand = specs.map((s, d) => s.lo + ((perms[d][i] + rand()) / lhsN) * (s.hi - s.lo));
          const l = await evalVec(cand);
          evals++;
          if (l < bestLoss) {
            bestLoss = l;
            bestVec = cand;
          }
        }
      }

      // Phase 2: Adaptive Coordinate Pattern Search polish (remaining 60%)
      const steps = specs.map((s) => (s.hi - s.lo) * 0.14);
      while (evals < budget) {
        let improved = false;
        for (let d = 0; d < specs.length && evals < budget; d++) {
          for (const dir of [1, -1]) {
            if (evals >= budget) break;
            const cand = [...bestVec];
            cand[d] = Math.max(specs[d].lo, Math.min(specs[d].hi, cand[d] + dir * steps[d]));
            if (Math.abs(cand[d] - bestVec[d]) < 1e-6) continue;
            const l = await evalVec(cand);
            evals++;
            if (l < bestLoss) {
              bestLoss = l;
              bestVec = cand;
              improved = true;
            }
          }
        }
        if (!improved) {
          for (let d = 0; d < steps.length; d++) steps[d] *= 0.5;
          if (Math.max(...steps) < 1e-4) break;
        }
      }

      const bestParams = {};
      for (let i = 0; i < specs.length; i++) {
        bestParams[specs[i].key] = Number(bestVec[i].toFixed(4));
      }
      return { lossBefore, lossAfter: bestLoss, evals, improved: bestLoss < lossBefore, bestParams };
    },
    { frames: payloadFrames, W: gridW, H: gridH, specs: tuneSpecs, budget: evalBudget },
  );

  if (result.error) fail(result.error);
  const elapsedMs = Math.round(performance.now() - t0);
  const output = {
    version: '4.0',
    elapsedMs,
    grid: { width: gridW, height: gridH },
    lossBefore: round(result.lossBefore, 5),
    lossAfter: round(result.lossAfter, 5),
    improved: result.improved,
    evals: result.evals,
    bestParams: result.bestParams,
  };
  await writeJson(resolve(values.out), output);
  console.log(
    `AUTOTUNE (${elapsedMs}ms, ${result.evals} evals): loss ${output.lossBefore} -> ${output.lossAfter} (${output.improved ? 'IMPROVED' : 'UNCHANGED'})`,
  );
  console.log(`  Params: ${JSON.stringify(output.bestParams)}`);
} finally {
  await session.release();
  await srv.close();
}
