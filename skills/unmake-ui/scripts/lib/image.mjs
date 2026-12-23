// Image comparison, pixelmatch diff heatmaps, contact sheets, AND
// Semantic Zone-Decomposed Diagnostic Attribution for unmake-ui v2.0 (by Pranav / @pranavk429).
import { mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import pixelmatch from 'pixelmatch';
import sharp from 'sharp';
import { round } from './common.mjs';

const OPEN = { limitInputPixels: false };

export function escapeXml(value) {
  return String(value).replace(/[<>&"']/g, (ch) => `&#${ch.charCodeAt(0)};`);
}

export async function captionStrip(width, height, labels) {
  const texts = labels
    .map(
      ({ x, text }) =>
        `<text x="${x + 10}" y="${Math.round(height * 0.68)}" font-family="Helvetica, Arial, sans-serif" font-size="13" font-weight="600" fill="#f4f4f5">${escapeXml(text)}</text>`,
    )
    .join('');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="100%" height="100%" fill="#111114"/>${texts}</svg>`;
  return sharp(Buffer.from(svg)).png().toBuffer();
}

export async function describeImage(file) {
  const meta = await sharp(file, OPEN).metadata();
  return { width: meta.width, height: meta.height, channels: meta.channels };
}

/**
 * Computes spatial-zone diff diagnostics ("x-ray vision" for weak-vision / text-only models):
 * silhouette IoU, centroid shift, zone-split MAE (bg/interior/bevel/rim),
 * directional rim luma bias, chromatic fringe delta, and contrast/brightness deltas.
 */
function analyzeZoneDiagnostics(refRaw, buildRaw, width, height) {
  const n = width * height;
  const refL = new Float32Array(n);
  const bldL = new Float32Array(n);
  const absErr = new Float32Array(n);

  // Corner average estimates background luma.
  const cornerIdx = [0, width - 1, (height - 1) * width, n - 1];
  let refBgSum = 0;
  let bldBgSum = 0;
  for (const ci of cornerIdx) {
    const o = ci * 4;
    refBgSum += 0.2126 * refRaw[o] + 0.7152 * refRaw[o + 1] + 0.0722 * refRaw[o + 2];
    bldBgSum += 0.2126 * buildRaw[o] + 0.7152 * buildRaw[o + 1] + 0.0722 * buildRaw[o + 2];
  }
  const refBgL = refBgSum / cornerIdx.length;
  const bldBgL = bldBgSum / cornerIdx.length;

  let refMeanL = 0;
  let bldMeanL = 0;
  let refInter = 0;
  let refUnion = 0;
  let refCx = 0, refCy = 0, refMass = 0;
  let bldCx = 0, bldCy = 0, bldMass = 0;

  const refLumaSample = [];
  const bldLumaSample = [];
  const stride = Math.max(1, Math.floor(n / 4096));

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const p = y * width + x;
      const i = p * 4;
      const rl = 0.2126 * refRaw[i] + 0.7152 * refRaw[i + 1] + 0.0722 * refRaw[i + 2];
      const bl = 0.2126 * buildRaw[i] + 0.7152 * buildRaw[i + 1] + 0.0722 * buildRaw[i + 2];
      refL[p] = rl;
      bldL[p] = bl;
      absErr[p] = (Math.abs(refRaw[i] - buildRaw[i]) + Math.abs(refRaw[i + 1] - buildRaw[i + 1]) + Math.abs(refRaw[i + 2] - buildRaw[i + 2])) / 3;
      refMeanL += rl;
      bldMeanL += bl;
      if (p % stride === 0) {
        refLumaSample.push(rl);
        bldLumaSample.push(bl);
      }

      const rFg = Math.abs(rl - refBgL) > 14;
      const bFg = Math.abs(bl - bldBgL) > 14;
      if (rFg && bFg) refInter += 1;
      if (rFg || bFg) refUnion += 1;
      if (rFg) { refCx += x; refCy += y; refMass += 1; }
      if (bFg) { bldCx += x; bldCy += y; bldMass += 1; }
    }
  }

  refLumaSample.sort((a, b) => a - b);
  bldLumaSample.sort((a, b) => a - b);
  const pct = (arr, q) => arr[Math.min(arr.length - 1, Math.max(0, Math.floor(arr.length * q)))] ?? 0;
  const refContrast = pct(refLumaSample, 0.95) - pct(refLumaSample, 0.05);
  const bldContrast = pct(bldLumaSample, 0.95) - pct(bldLumaSample, 0.05);

  // Split image into radial/border zones: outer background, rim band (high ref gradient), bevel zone, interior.
  let bgErr = 0, bgCnt = 0;
  let intErr = 0, intCnt = 0;
  let bevErr = 0, bevCnt = 0;
  let rimErr = 0, rimCnt = 0;
  let refRimRb = 0, bldRimRb = 0;
  const rimQuad = { tl: [0, 0], tr: [0, 0], bl: [0, 0], br: [0, 0] };

  const hx = width / 2;
  const hy = height / 2;
  const marginX = Math.max(4, width * 0.08);
  const marginY = Math.max(4, height * 0.08);
  const bevelX = Math.max(8, width * 0.2);
  const bevelY = Math.max(8, height * 0.2);

  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const p = y * width + x;
      const gx = refL[p + 1] - refL[p - 1];
      const gy = refL[p + width] - refL[p - width];
      const grad = Math.hypot(gx, gy);
      const dxEdge = Math.min(x, width - 1 - x);
      const dyEdge = Math.min(y, height - 1 - y);
      const nearOuter = dxEdge < marginX || dyEdge < marginY;
      const inBevel = !nearOuter && (dxEdge < bevelX || dyEdge < bevelY);

      if (grad > 28) {
        rimErr += absErr[p];
        rimCnt += 1;
        const i = p * 4;
        refRimRb += Math.abs(refRaw[i] - refRaw[i + 2]);
        bldRimRb += Math.abs(buildRaw[i] - buildRaw[i + 2]);
        const bias = bldL[p] - refL[p];
        const qKey = y < hy ? (x < hx ? 'tl' : 'tr') : (x < hx ? 'bl' : 'br');
        rimQuad[qKey][0] += bias;
        rimQuad[qKey][1] += 1;
      } else if (nearOuter) {
        bgErr += absErr[p];
        bgCnt += 1;
      } else if (inBevel) {
        bevErr += absErr[p];
        bevCnt += 1;
      } else {
        intErr += absErr[p];
        intCnt += 1;
      }
    }
  }

  const qAvg = ([sum, cnt]) => (cnt > 0 ? round(sum / cnt, 1) : 0);
  const silhouetteIoU = refUnion > 16 ? round(refInter / refUnion, 3) : 1.0;
  const boxShift = {
    dx: refMass > 16 && bldMass > 16 ? round(bldCx / bldMass - refCx / refMass, 1) : 0,
    dy: refMass > 16 && bldMass > 16 ? round(bldCy / bldMass - refCy / refMass, 1) : 0,
  };
  const chromaticFringeDelta = rimCnt > 0 ? round((bldRimRb - refRimRb) / rimCnt, 2) : 0;

  return {
    silhouetteIoU,
    boxShift,
    zones: {
      backgroundMae: bgCnt > 0 ? round(bgErr / bgCnt, 2) : 0,
      interiorMae: intCnt > 0 ? round(intErr / intCnt, 2) : 0,
      bevelMae: bevCnt > 0 ? round(bevErr / bevCnt, 2) : 0,
      rimMae: rimCnt > 0 ? round(rimErr / rimCnt, 2) : 0,
    },
    rimLumaBias: {
      topLeft: qAvg(rimQuad.tl),
      topRight: qAvg(rimQuad.tr),
      bottomLeft: qAvg(rimQuad.bl),
      bottomRight: qAvg(rimQuad.br),
    },
    lumaBias: round((bldMeanL - refMeanL) / Math.max(1, n), 2),
    contrastDelta: round(bldContrast - refContrast, 2),
    chromaticFringeDelta,
  };
}

/** Generate ranked, concrete repair hints from aggregated diagnostics. */
export function buildNextFixes(diag, meanMae) {
  if (!diag || (typeof meanMae === 'number' && meanMae <= 8)) return [];
  const fixes = [];
  if (diag.silhouetteIoU < 0.85) {
    fixes.push({
      priority: 1,
      area: 'geometry',
      message: `Silhouette IoU is ${diag.silhouetteIoU} (shift dx=${diag.boxShift.dx}px, dy=${diag.boxShift.dy}px): align bounding dimensions, corner radius, and squircleN first.`,
    });
  }
  if (diag.zones.rimMae > Math.max(12, diag.zones.interiorMae * 1.4)) {
    const rb = diag.rimLumaBias;
    const worst = Object.entries(rb).sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]))[0];
    const dir = worst && worst[1] < 0 ? 'darker' : 'brighter';
    fixes.push({
      priority: 2,
      area: 'rim-specular',
      message: `Rim MAE (${diag.zones.rimMae}) dominates interior (${diag.zones.interiorMae}); ${worst?.[0] || 'rim'} is ${dir} by ${worst?.[1] ?? 0} luma — adjust rimIntensity/fresnelPower/keyAngle.`,
    });
  }
  if (Math.abs(diag.chromaticFringeDelta) > 8) {
    const dir = diag.chromaticFringeDelta < 0 ? 'increase' : 'decrease';
    fixes.push({
      priority: 3,
      area: 'dispersion',
      message: `Chromatic R-B rim delta is ${diag.chromaticFringeDelta}: ${dir} uDispersion / iridescence.`,
    });
  }
  if (Math.abs(diag.contrastDelta) > 25) {
    const dir = diag.contrastDelta < 0 ? 'increase contrast / deepen darkHorizon' : 'soften contrast / lift shadows';
    fixes.push({
      priority: 4,
      area: 'contrast',
      message: `Contrast delta (p95-p5) is ${diag.contrastDelta}: ${dir}.`,
    });
  }
  if (Math.abs(diag.lumaBias) > 18) {
    const dir = diag.lumaBias < 0 ? 'brighten tint / exposure' : 'darken tint / background';
    fixes.push({
      priority: 5,
      area: 'exposure',
      message: `Overall mean luma bias is ${diag.lumaBias}: ${dir}.`,
    });
  }
  if (diag.zones.bevelMae > 14) {
    fixes.push({
      priority: 6,
      area: 'bevel-refraction',
      message: `Bevel zone MAE is ${diag.zones.bevelMae}: tune bevelWidth, bevelExponent, and refraction strength (or re-run autotune.mjs).`,
    });
  }
  return fixes.slice(0, 3).map((f) => f.message);
}

/**
 * Compares two PNG images (resizing build to ref dimensions if needed) and writes
 * a pixelmatch diff PNG, optional 3-up (Ref | Build | Diff) strip, and zone diagnostics.
 */
export async function compareImagePair(refInput, buildInput, { diffOut = null, triptychOut = null, threshold = 0.1 } = {}) {
  const refImg = sharp(refInput, OPEN);
  const buildImg = sharp(buildInput, OPEN);
  const refMeta = await refImg.metadata();
  const buildMeta = await buildImg.metadata();

  const width = refMeta.width;
  const height = refMeta.height;
  const sizeMismatch = width !== buildMeta.width || height !== buildMeta.height;

  const refRaw = await sharp(refInput, OPEN)
    .flatten({ background: '#000000' })
    .ensureAlpha()
    .raw()
    .toBuffer();

  const buildResizedPipeline = sharp(buildInput, OPEN)
    .flatten({ background: '#000000' })
    .ensureAlpha();
  if (sizeMismatch) {
    buildResizedPipeline.resize(width, height, { fit: 'fill' });
  }
  const buildRaw = await buildResizedPipeline.raw().toBuffer();

  const diffRaw = Buffer.alloc(width * height * 4);
  const diffPixels = pixelmatch(refRaw, buildRaw, diffRaw, width, height, {
    threshold,
    alpha: 0.2,
    diffColor: [255, 52, 92],
    aaColor: [255, 190, 50],
  });

  const totalPixels = width * height;
  let sumAbsR = 0;
  let sumAbsG = 0;
  let sumAbsB = 0;
  let sumSq = 0;
  for (let i = 0; i < refRaw.length; i += 4) {
    const dr = Math.abs(refRaw[i] - buildRaw[i]);
    const dg = Math.abs(refRaw[i + 1] - buildRaw[i + 1]);
    const db = Math.abs(refRaw[i + 2] - buildRaw[i + 2]);
    sumAbsR += dr;
    sumAbsG += dg;
    sumAbsB += db;
    sumSq += (dr * dr + dg * dg + db * db) / 3;
  }

  const maeR = sumAbsR / totalPixels;
  const maeG = sumAbsG / totalPixels;
  const maeB = sumAbsB / totalPixels;
  const mae = (maeR + maeG + maeB) / 3;
  const rmse = Math.sqrt(sumSq / totalPixels);
  const mismatchPercent = (diffPixels / totalPixels) * 100;
  const diagnostics = analyzeZoneDiagnostics(refRaw, buildRaw, width, height);

  const diffPngBuffer = await sharp(diffRaw, { raw: { width, height, channels: 4 }, ...OPEN }).png().toBuffer();
  if (diffOut) {
    await mkdir(dirname(diffOut), { recursive: true });
    await sharp(diffPngBuffer, OPEN).toFile(diffOut);
  }

  let triptychBuffer = null;
  if (triptychOut) {
    await mkdir(dirname(triptychOut), { recursive: true });
    const refPng = await sharp(refRaw, { raw: { width, height, channels: 4 }, ...OPEN }).png().toBuffer();
    const buildPng = await sharp(buildRaw, { raw: { width, height, channels: 4 }, ...OPEN }).png().toBuffer();
    const gap = 8;
    const capH = 24;
    const totalW = width * 3 + gap * 2;
    const cap = await captionStrip(totalW, capH, [
      { x: 0, text: `Reference (${refMeta.width}x${refMeta.height})` },
      { x: width + gap, text: `Build (${buildMeta.width}x${buildMeta.height})` },
      { x: (width + gap) * 2, text: `Diff (${round(mismatchPercent, 2)}% | MAE ${round(mae, 2)})` },
    ]);
    triptychBuffer = await sharp({
      create: { width: totalW, height: height + capH, channels: 4, background: '#18181b' },
      limitInputPixels: false,
    })
      .composite([
        { input: cap, left: 0, top: 0 },
        { input: refPng, left: 0, top: capH },
        { input: buildPng, left: width + gap, top: capH },
        { input: diffPngBuffer, left: (width + gap) * 2, top: capH },
      ])
      .png()
      .toBuffer();
    await sharp(triptychBuffer, OPEN).toFile(triptychOut);
  }

  return {
    width,
    height,
    refSize: { width: refMeta.width, height: refMeta.height },
    buildSize: { width: buildMeta.width, height: buildMeta.height },
    sizeMismatch,
    diffPixels,
    totalPixels,
    mismatchPercent: round(mismatchPercent, 2),
    mae: round(mae, 2),
    rmse: round(rmse, 2),
    channelMae: { r: round(maeR, 2), g: round(maeG, 2), b: round(maeB, 2) },
    diagnostics,
    triptychBuffer,
  };
}

export async function contactSheet(items, outFile, { columns = 2, cellWidth = 560, gap = 12 } = {}) {
  const usable = items.filter((item) => item?.buffer);
  if (usable.length === 0) return null;
  const captionHeight = 24;
  const cells = await Promise.all(
    usable.map(async ({ label, buffer }) => {
      const { data, info } = await sharp(buffer, OPEN)
        .resize({ width: cellWidth, withoutEnlargement: true })
        .png()
        .toBuffer({ resolveWithObject: true });
      return { label, data, width: info.width, height: info.height };
    }),
  );
  const composites = [];
  let top = gap;
  for (let start = 0; start < cells.length; start += columns) {
    const row = cells.slice(start, start + columns);
    for (const [col, cell] of row.entries()) {
      const left = gap + col * (cellWidth + gap);
      composites.push({ input: await captionStrip(cellWidth, captionHeight, [{ x: 0, text: cell.label }]), left, top });
      composites.push({ input: cell.data, left, top: top + captionHeight });
    }
    top += captionHeight + Math.max(...row.map((c) => c.height)) + gap;
  }
  const usedCols = Math.min(columns, cells.length);
  await mkdir(dirname(outFile), { recursive: true });
  await sharp({
    create: { width: gap + usedCols * (cellWidth + gap), height: top, channels: 4, background: '#18181b' },
    limitInputPixels: false,
  })
    .composite(composites)
    .png()
    .toFile(outFile);
  return outFile;
}
