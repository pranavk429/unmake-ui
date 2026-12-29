// Fast Perceptual Image Comparison (OKLab Color + Sobel Edge Alignment + Silhouette IoU + Zone MAE)
// and Comparison Strip Generator for unmake-ui v4.0 (by Pranav / @pranavk429).
import { mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import sharp from 'sharp';
import { round } from './common.mjs';

function srgbToLinear(c) {
  const x = c / 255;
  return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
}

const LIN_LUT = Float32Array.from({ length: 256 }, (_, i) => srgbToLinear(i));

/** Björn Ottosson's OKLab conversion from sRGB bytes (0..255). Returns [L, a, b]. */
function rgbBytesToOklab(r, g, b) {
  const lr = LIN_LUT[r];
  const lg = LIN_LUT[g];
  const lb = LIN_LUT[b];

  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);

  return [
    0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s,
  ];
}

function estimateBorderColor(rgba, width, height) {
  const samples = [];
  const stepX = Math.max(1, Math.floor(width / 32));
  const stepY = Math.max(1, Math.floor(height / 32));
  const pushPx = (x, y) => {
    const i = (y * width + x) * 4;
    samples.push([rgba[i], rgba[i + 1], rgba[i + 2]]);
  };
  for (let x = 0; x < width; x += stepX) {
    pushPx(x, 0);
    pushPx(x, height - 1);
  }
  for (let y = 0; y < height; y += stepY) {
    pushPx(0, y);
    pushPx(width - 1, y);
  }
  const med = (ch) => {
    const vals = samples.map((s) => s[ch]).sort((a, b) => a - b);
    return vals[Math.floor(vals.length / 2)] ?? 0;
  };
  return [med(0), med(1), med(2)];
}

function computeForegroundMask(rgba, width, height, bgRgb) {
  const n = width * height;
  const dists = new Float32Array(n);
  let maxDist = 0;
  for (let p = 0, i = 0; p < n; p++, i += 4) {
    const dr = rgba[i] - bgRgb[0];
    const dg = rgba[i + 1] - bgRgb[1];
    const db = rgba[i + 2] - bgRgb[2];
    const d = Math.hypot(dr, dg, db);
    dists[p] = d;
    if (d > maxDist) maxDist = d;
  }
  const thresh = Math.max(16, Math.min(48, maxDist * 0.14));
  const mask = new Uint8Array(n);
  let count = 0;
  for (let p = 0; p < n; p++) {
    if (dists[p] > thresh) {
      mask[p] = 1;
      count++;
    }
  }
  return { mask, count };
}

function computeSharpness(luma, width, height) {
  if (width < 3 || height < 3) return 0;
  let sum = 0;
  const count = (width - 2) * (height - 2);
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const idx = y * width + x;
      sum += Math.abs(4 * luma[idx] - luma[idx - 1] - luma[idx + 1] - luma[idx - width] - luma[idx + width]);
    }
  }
  return sum / count;
}

async function decodeNormalized(input, targetW = null, targetH = null) {
  let pipe = sharp(input, { limitInputPixels: false }).flatten({ background: '#000000' }).ensureAlpha();
  const meta = await sharp(input, { limitInputPixels: false }).metadata();
  if (targetW && targetH && (meta.width !== targetW || meta.height !== targetH)) {
    pipe = pipe.resize(targetW, targetH, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 1 } });
  }
  const { data, info } = await pipe.raw().toBuffer({ resolveWithObject: true });
  return {
    data,
    width: info.width,
    height: info.height,
    origWidth: meta.width || info.width,
    origHeight: meta.height || info.height,
  };
}

/**
 * Compares reference and build PNGs (Buffers or file paths) using:
 * - OKLab perceptual color delta
 * - Sobel edge alignment
 * - Silhouette IoU
 * - Zone-level MAE (background, foreground surface, rim/edge)
 */
export async function comparePerceptual(refInput, buildInput) {
  const refMeta = await sharp(refInput, { limitInputPixels: false }).metadata();
  const buildMeta = await sharp(buildInput, { limitInputPixels: false }).metadata();

  const refW = refMeta.width || 1;
  const refH = refMeta.height || 1;
  const buildW = buildMeta.width || 1;
  const buildH = buildMeta.height || 1;

  const widthRatio = Math.max(refW, buildW) / Math.max(1, Math.min(refW, buildW));
  const heightRatio = Math.max(refH, buildH) / Math.max(1, Math.min(refH, buildH));
  const sizeMismatch = widthRatio > 1.18 || heightRatio > 1.18;

  // Cap analysis dimension to 480px for blazing speed (~8ms) while preserving aspect ratio.
  const maxSide = 480;
  const scale = Math.min(1, maxSide / Math.max(refW, refH));
  const W = Math.max(8, Math.round(refW * scale));
  const H = Math.max(8, Math.round(refH * scale));

  const [refImg, buildImg] = await Promise.all([
    decodeNormalized(refInput, W, H),
    decodeNormalized(buildInput, W, H),
  ]);

  const N = W * H;
  const rData = refImg.data;
  const bData = buildImg.data;

  const refBg = estimateBorderColor(rData, W, H);
  const buildBg = estimateBorderColor(bData, W, H);
  const refFg = computeForegroundMask(rData, W, H, refBg);
  const buildFg = computeForegroundMask(bData, W, H, buildBg);

  let inter = 0;
  let union = 0;
  let sumOklab = 0;
  let sumRgb = 0;
  let bgRgb = 0;
  let bgCount = 0;
  let fgRgb = 0;
  let fgCount = 0;
  let mismatchCount = 0;

  const rLuma = new Float32Array(N);
  const bLuma = new Float32Array(N);

  for (let p = 0, i = 0; p < N; p++, i += 4) {
    const rr = rData[i];
    const rg = rData[i + 1];
    const rb = rData[i + 2];
    const br = bData[i];
    const bg = bData[i + 1];
    const bb = bData[i + 2];

    const [rL, ra, rbb] = rgbBytesToOklab(rr, rg, rb);
    const [bL, ba, bbb] = rgbBytesToOklab(br, bg, bb);
    const dLab = Math.hypot(rL - bL, ra - ba, rbb - bbb);
    sumOklab += dLab;

    const pxMae = (Math.abs(rr - br) + Math.abs(rg - bg) + Math.abs(rb - bb)) / 3;
    sumRgb += pxMae;
    if (dLab > 0.045 || pxMae > 12) mismatchCount++;

    rLuma[p] = 0.2126 * rr + 0.7152 * rg + 0.0722 * rb;
    bLuma[p] = 0.2126 * br + 0.7152 * bg + 0.0722 * bb;

    const rf = refFg.mask[p];
    const bf = buildFg.mask[p];
    if (rf || bf) {
      union++;
      if (rf && bf) inter++;
      fgRgb += pxMae;
      fgCount++;
    } else {
      bgRgb += pxMae;
      bgCount++;
    }
  }

  // Sobel edge alignment & rim zone MAE
  let edgeDiffSum = 0;
  let edgeEnergySum = 0;
  let rimRgbSum = 0;
  let rimCount = 0;
  const innerN = Math.max(1, (W - 2) * (H - 2));

  for (let y = 1; y < H - 1; y++) {
    for (let x = 1; x < W - 1; x++) {
      const idx = y * W + x;
      const rgx = rLuma[idx + 1] - rLuma[idx - 1];
      const rgy = rLuma[idx + W] - rLuma[idx - W];
      const rEdge = Math.hypot(rgx, rgy);

      const bgx = bLuma[idx + 1] - bLuma[idx - 1];
      const bgy = bLuma[idx + W] - bLuma[idx - W];
      const bEdge = Math.hypot(bgx, bgy);

      edgeDiffSum += Math.abs(rEdge - bEdge);
      edgeEnergySum += Math.max(rEdge, bEdge);

      if (rEdge > 24 || bEdge > 24) {
        const i = idx * 4;
        rimRgbSum += (Math.abs(rData[i] - bData[i]) + Math.abs(rData[i + 1] - bData[i + 1]) + Math.abs(rData[i + 2] - bData[i + 2])) / 3;
        rimCount++;
      }
    }
  }

  const oklabDelta = sumOklab / N;
  const meanMAE = sumRgb / N;
  const bgMAE = bgCount > 0 ? bgRgb / bgCount : 0;
  const fgMAE = fgCount > 0 ? fgRgb / fgCount : meanMAE;
  const rimMAE = rimCount > 0 ? rimRgbSum / rimCount : fgMAE;
  const mismatchPercent = (mismatchCount / N) * 100;
  const silhouetteIoU = union > 0 ? inter / union : 1;
  const edgeAlignment =
    edgeEnergySum > 1e-3 ? Math.max(0, 1 - edgeDiffSum / (edgeEnergySum + innerN * 2)) : 1;
  const refSharpness = computeSharpness(rLuma, W, H);
  const buildSharpness = computeSharpness(bLuma, W, H);
  const sharpnessRatio =
    refSharpness < 1e-3 && buildSharpness < 1e-3 ? 1 : round(buildSharpness / Math.max(1e-3, refSharpness), 3);

  // Composite perceptual score (0..100)
  const colorScore = Math.max(0, 1 - oklabDelta / 0.35);
  const rawScore = 100 * (0.45 * colorScore + 0.25 * edgeAlignment + 0.2 * silhouetteIoU + 0.1 * Math.max(0, 1 - fgMAE / 120));
  const matchScore = oklabDelta === 0 && !sizeMismatch ? 100 : round(Math.max(0, Math.min(100, sizeMismatch ? rawScore * 0.7 : rawScore)), 1);

  const nextFixes = [];
  if (refSharpness > 6 && sharpnessRatio < 0.58) {
    nextFixes.push(
      `BLURRY OUTPUT: build edge sharpness is ${Math.round(sharpnessRatio * 100)}% of reference — lock integer Retina DPR (2x), avoid fractional CSS transform:scale(), and keep crisp text/borders in DOM/SVG.`,
    );
  }
  if (sizeMismatch) {
    nextFixes.push(`Fix component dimensions: reference is ${refW}x${refH}px, build is ${buildW}x${buildH}px.`);
  }
  if (silhouetteIoU < 0.85) {
    nextFixes.push(`Re-align silhouette/shape placement (Silhouette IoU is ${round(silhouetteIoU, 2)} — check centering, border-radius, or padding).`);
  }
  if (bgMAE > 14) {
    nextFixes.push(`Match outer backdrop color/gradient (background MAE ${round(bgMAE, 1)}/255).`);
  }
  if (fgMAE > 18) {
    nextFixes.push(`Tighten main surface color/lighting/material contrast (foreground MAE ${round(fgMAE, 1)}/255, OKLab delta ${round(oklabDelta, 3)}).`);
  }
  if (rimMAE > 24 && edgeAlignment < 0.85) {
    nextFixes.push(`Sharpen border, bevel highlight, shadow, or typography edges (edge alignment ${round(edgeAlignment * 100, 1)}%, rim MAE ${round(rimMAE, 1)}/255).`);
  }

  return {
    matchScore,
    oklabDelta: round(oklabDelta, 4),
    edgeAlignment: round(edgeAlignment, 3),
    silhouetteIoU: round(silhouetteIoU, 3),
    sharpnessRatio,
    refSharpness: round(refSharpness, 2),
    buildSharpness: round(buildSharpness, 2),
    meanMAE: round(meanMAE, 2),
    mismatchPercent: round(mismatchPercent, 2),
    zones: {
      backgroundMAE: round(bgMAE, 2),
      foregroundMAE: round(fgMAE, 2),
      rimMAE: round(rimMAE, 2),
    },
    sizeMismatch,
    refSize: { width: refW, height: refH },
    buildSize: { width: buildW, height: buildH },
    nextFixes: nextFixes.slice(0, 5),
  };
}

/**
 * Generates a side-by-side 3-panel PNG: [Reference | Build | Perceptual Heatmap].
 */
export async function renderComparisonStrip(refInput, buildInput, outPath) {
  const refMeta = await sharp(refInput, { limitInputPixels: false }).metadata();
  const maxPanel = 480;
  const scale = Math.min(1, maxPanel / Math.max(refMeta.width || 1, refMeta.height || 1));
  const W = Math.max(32, Math.round((refMeta.width || 256) * scale));
  const H = Math.max(32, Math.round((refMeta.height || 256) * scale));

  const [refImg, buildImg] = await Promise.all([
    decodeNormalized(refInput, W, H),
    decodeNormalized(buildInput, W, H),
  ]);

  const heat = Buffer.alloc(W * H * 4);
  for (let p = 0, i = 0; p < W * H; p++, i += 4) {
    const [rL, ra, rbb] = rgbBytesToOklab(refImg.data[i], refImg.data[i + 1], refImg.data[i + 2]);
    const [bL, ba, bbb] = rgbBytesToOklab(buildImg.data[i], buildImg.data[i + 1], buildImg.data[i + 2]);
    const d = Math.min(1, Math.hypot(rL - bL, ra - ba, rbb - bbb) / 0.25);
    // Thermal ramp: deep slate -> cyan -> amber -> crimson
    heat[i] = Math.round(18 + 237 * Math.min(1, d * 1.4));
    heat[i + 1] = Math.round(22 + 190 * Math.sin(d * Math.PI));
    heat[i + 2] = Math.round(40 + 180 * Math.max(0, 1 - d * 1.5));
    heat[i + 3] = 255;
  }

  const gap = 8;
  const totalW = W * 3 + gap * 2;
  const refPng = await sharp(refImg.data, { raw: { width: W, height: H, channels: 4 } }).png().toBuffer();
  const buildPng = await sharp(buildImg.data, { raw: { width: W, height: H, channels: 4 } }).png().toBuffer();
  const heatPng = await sharp(heat, { raw: { width: W, height: H, channels: 4 } }).png().toBuffer();

  await mkdir(dirname(outPath), { recursive: true });
  await sharp({
    create: { width: totalW, height: H, channels: 4, background: { r: 12, g: 14, b: 20, alpha: 1 } },
  })
    .composite([
      { input: refPng, left: 0, top: 0 },
      { input: buildPng, left: W + gap, top: 0 },
      { input: heatPng, left: (W + gap) * 2, top: 0 },
    ])
    .png()
    .toFile(outPath);

  return outPath;
}
