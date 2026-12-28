// Image comparison, pixelmatch diff heatmaps, contact sheets, AND
// Semantic Zone-Decomposed Diagnostic Attribution for unmake-ui v3.0 (by Pranav / @pranavk429).
import { mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import pixelmatch from 'pixelmatch';
import sharp from 'sharp';
import { round } from './common.mjs';

const OPEN = { limitInputPixels: false };

export function escapeXml(value) {
  return String(value).replace(/[<>&"']/g, (ch) => `&#${ch.charCodeAt(0)};`);
}

function rgbToHexStr(r, g, b) {
  const clampByte = (v) => Math.max(0, Math.min(255, Math.round(v)));
  return `#${[clampByte(r), clampByte(g), clampByte(b)].map((c) => c.toString(16).padStart(2, '0')).join('')}`;
}

/**
 * Renders a caption strip SVG with per-column <clipPath> and character truncation
 * so narrow components (< 170px) never overlap adjacent captions.
 */
export async function captionStrip(width, height, labels) {
  const safeW = Math.max(16, Math.round(width));
  const safeH = Math.max(16, Math.round(height));
  const sorted = [...(labels || [])].sort((a, b) => (a.x ?? 0) - (b.x ?? 0));

  const defs = [];
  const texts = [];
  for (let i = 0; i < sorted.length; i += 1) {
    const item = sorted[i];
    const x = Math.max(0, Math.round(item.x ?? 0));
    const nextX = i + 1 < sorted.length ? Math.round(sorted[i + 1].x ?? safeW) : safeW;
    const colW = Math.max(16, Math.round(item.width ?? Math.max(16, nextX - x)));
    const padX = Math.min(8, Math.max(3, Math.floor(colW * 0.06)));
    const availW = Math.max(8, colW - padX * 2);
    const fontSize = colW < 110 ? 10 : colW < 160 ? 11 : 13;
    const approxCharW = fontSize * 0.58;
    const maxChars = Math.max(2, Math.floor(availW / approxCharW));
    let rawText = String(item.text ?? '');
    if (rawText.length > maxChars) {
      rawText = maxChars <= 3 ? rawText.slice(0, maxChars) : `${rawText.slice(0, maxChars - 1)}…`;
    }
    const clipId = `uui-cap-clip-${i}`;
    defs.push(`<clipPath id="${clipId}"><rect x="${x}" y="0" width="${Math.max(1, colW - 2)}" height="${safeH}"/></clipPath>`);
    texts.push(
      `<text x="${x + padX}" y="${Math.round(safeH * 0.68)}" clip-path="url(#${clipId})" font-family="Helvetica, Arial, sans-serif" font-size="${fontSize}" font-weight="600" fill="#f4f4f5">${escapeXml(rawText)}</text>`,
    );
  }

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${safeW}" height="${safeH}"><defs>${defs.join('')}</defs><rect width="100%" height="100%" fill="#111114"/>${texts.join('')}</svg>`;
  return sharp(Buffer.from(svg)).png().toBuffer();
}

export async function describeImage(file) {
  const meta = await sharp(file, OPEN).metadata();
  return { width: meta.width, height: meta.height, channels: meta.channels };
}

/**
 * Computes the median RGB color along the outer border strip (top/bottom rows + left/right columns)
 * using exact O(perimeter) 256-bin histograms.
 */
function computeBorderMedianRgb(raw, width, height) {
  const histR = new Uint32Array(256);
  const histG = new Uint32Array(256);
  const histB = new Uint32Array(256);
  let count = 0;

  const sample = (x, y) => {
    const o = (y * width + x) * 4;
    histR[raw[o]] += 1;
    histG[raw[o + 1]] += 1;
    histB[raw[o + 2]] += 1;
    count += 1;
  };

  for (let x = 0; x < width; x += 1) {
    sample(x, 0);
    if (height > 1) sample(x, height - 1);
  }
  for (let y = 1; y < height - 1; y += 1) {
    sample(0, y);
    if (width > 1) sample(width - 1, y);
  }

  const medianOf = (hist) => {
    const half = Math.floor(count / 2);
    let acc = 0;
    for (let v = 0; v < 256; v += 1) {
      acc += hist[v];
      if (acc > half) return v;
    }
    return 0;
  };

  return [medianOf(histR), medianOf(histG), medianOf(histB)];
}

/**
 * Two-pass Manhattan distance transform from a binary seed mask, capped at 255.
 */
function computeDistanceToMask(seedMask, width, height) {
  const n = width * height;
  const dist = new Uint8Array(n);
  dist.fill(255);
  for (let i = 0; i < n; i += 1) {
    if (seedMask[i]) dist[i] = 0;
  }
  // Forward pass
  for (let y = 0; y < height; y += 1) {
    const row = y * width;
    for (let x = 0; x < width; x += 1) {
      const p = row + x;
      let d = dist[p];
      if (d === 0) continue;
      if (x > 0 && dist[p - 1] + 1 < d) d = dist[p - 1] + 1;
      if (y > 0 && dist[p - width] + 1 < d) d = dist[p - width] + 1;
      dist[p] = d;
    }
  }
  // Backward pass
  for (let y = height - 1; y >= 0; y -= 1) {
    const row = y * width;
    for (let x = width - 1; x >= 0; x -= 1) {
      const p = row + x;
      let d = dist[p];
      if (d === 0) continue;
      if (x + 1 < width && dist[p + 1] + 1 < d) d = dist[p + 1] + 1;
      if (y + 1 < height && dist[p + width] + 1 < d) d = dist[p + width] + 1;
      dist[p] = d;
    }
  }
  return dist;
}

/**
 * Computes spatial-zone diff diagnostics ("x-ray vision" for weak-vision / text-only models):
 * - RGB border-strip median background estimation (not 4-corner luma)
 * - Foreground-cropped region metrics (foregroundMae, foregroundMismatchPercent, foregroundCoverage)
 * - Silhouette IoU (null when both blank/uniform; 0 when only one has foreground)
 * - Contour-band rim isolation (restricted to <=4px of foreground contour, excluding interior text/icons)
 * - Directional rim luma bias, chromatic fringe delta, contrast & brightness deltas.
 */
function analyzeZoneDiagnostics(refRaw, buildRaw, diffMask, width, height) {
  const n = width * height;
  const refL = new Float32Array(n);
  const bldL = new Float32Array(n);
  const absErr = new Float32Array(n);
  const refFgMask = new Uint8Array(n);
  const bldFgMask = new Uint8Array(n);

  const refBgRgb = computeBorderMedianRgb(refRaw, width, height);
  const bldBgRgb = computeBorderMedianRgb(buildRaw, width, height);
  const FG_RGB_DIST_THRESH = 22;

  let refMeanL = 0;
  let bldMeanL = 0;
  let refInter = 0;
  let refUnion = 0;
  let refCx = 0;
  let refCy = 0;
  let refMass = 0;
  let bldCx = 0;
  let bldCy = 0;
  let bldMass = 0;

  let fgMinX = width;
  let fgMinY = height;
  let fgMaxX = -1;
  let fgMaxY = -1;

  const refLumaSample = [];
  const bldLumaSample = [];
  const stride = Math.max(1, Math.floor(n / 4096));

  for (let y = 0; y < height; y += 1) {
    const row = y * width;
    for (let x = 0; x < width; x += 1) {
      const p = row + x;
      const i = p * 4;
      const rr = refRaw[i];
      const rg = refRaw[i + 1];
      const rb = refRaw[i + 2];
      const br = buildRaw[i];
      const bg = buildRaw[i + 1];
      const bb = buildRaw[i + 2];

      const rl = 0.2126 * rr + 0.7152 * rg + 0.0722 * rb;
      const bl = 0.2126 * br + 0.7152 * bg + 0.0722 * bb;
      refL[p] = rl;
      bldL[p] = bl;
      absErr[p] = (Math.abs(rr - br) + Math.abs(rg - bg) + Math.abs(rb - bb)) / 3;
      refMeanL += rl;
      bldMeanL += bl;

      if (p % stride === 0) {
        refLumaSample.push(rl);
        bldLumaSample.push(bl);
      }

      const rDist = Math.hypot(rr - refBgRgb[0], rg - refBgRgb[1], rb - refBgRgb[2]);
      const bDist = Math.hypot(br - bldBgRgb[0], bg - bldBgRgb[1], bb - bldBgRgb[2]);
      const rFg = rDist > FG_RGB_DIST_THRESH;
      const bFg = bDist > FG_RGB_DIST_THRESH;

      if (rFg) {
        refFgMask[p] = 1;
        refCx += x;
        refCy += y;
        refMass += 1;
      }
      if (bFg) {
        bldFgMask[p] = 1;
        bldCx += x;
        bldCy += y;
        bldMass += 1;
      }
      if (rFg && bFg) refInter += 1;
      if (rFg || bFg) {
        refUnion += 1;
        if (x < fgMinX) fgMinX = x;
        if (x > fgMaxX) fgMaxX = x;
        if (y < fgMinY) fgMinY = y;
        if (y > fgMaxY) fgMaxY = y;
      }
    }
  }

  refLumaSample.sort((a, b) => a - b);
  bldLumaSample.sort((a, b) => a - b);
  const pct = (arr, q) => arr[Math.min(arr.length - 1, Math.max(0, Math.floor(arr.length * q)))] ?? 0;
  const refContrast = pct(refLumaSample, 0.95) - pct(refLumaSample, 0.05);
  const bldContrast = pct(bldLumaSample, 0.95) - pct(bldLumaSample, 0.05);

  // Foreground-cropped region metrics (union foreground bounding box padded by 2px).
  let foregroundMae = null;
  let foregroundMismatchPercent = null;
  let foregroundBox = null;
  const foregroundCoverage = round(refUnion / Math.max(1, n), 4);

  if (refUnion > 16 && fgMaxX >= fgMinX && fgMaxY >= fgMinY) {
    const bx0 = Math.max(0, fgMinX - 2);
    const by0 = Math.max(0, fgMinY - 2);
    const bx1 = Math.min(width - 1, fgMaxX + 2);
    const by1 = Math.min(height - 1, fgMaxY + 2);
    const bw = bx1 - bx0 + 1;
    const bh = by1 - by0 + 1;
    foregroundBox = { x: bx0, y: by0, width: bw, height: bh };

    let fgErrSum = 0;
    let fgDiffCount = 0;
    const fgTotal = bw * bh;
    for (let y = by0; y <= by1; y += 1) {
      const row = y * width;
      for (let x = bx0; x <= bx1; x += 1) {
        const p = row + x;
        fgErrSum += absErr[p];
        if (diffMask && diffMask[p]) fgDiffCount += 1;
      }
    }
    foregroundMae = round(fgErrSum / Math.max(1, fgTotal), 2);
    foregroundMismatchPercent = round((fgDiffCount / Math.max(1, fgTotal)) * 100, 2);
  }

  // Build foreground contour mask & distance transform so "rim" is restricted to <=4px of contour.
  const hasRefForeground = refMass > 16 && refMass < n * 0.98;
  let contourDist = null;
  if (hasRefForeground) {
    const contourMask = new Uint8Array(n);
    for (let y = 0; y < height; y += 1) {
      const row = y * width;
      for (let x = 0; x < width; x += 1) {
        const p = row + x;
        if (!refFgMask[p]) continue;
        const onEdge =
          x === 0 ||
          y === 0 ||
          x === width - 1 ||
          y === height - 1 ||
          !refFgMask[p - 1] ||
          !refFgMask[p + 1] ||
          !refFgMask[p - width] ||
          !refFgMask[p + width];
        if (onEdge) contourMask[p] = 1;
      }
    }
    contourDist = computeDistanceToMask(contourMask, width, height);
  }

  const bevelDepth = Math.max(8, Math.min(width, height) * 0.16);
  const hx = hasRefForeground ? refCx / refMass : width / 2;
  const hy = hasRefForeground ? refCy / refMass : height / 2;

  let bgErr = 0;
  let bgCnt = 0;
  let intErr = 0;
  let intCnt = 0;
  let bevErr = 0;
  let bevCnt = 0;
  let rimErr = 0;
  let rimCnt = 0;
  let refRimRb = 0;
  let bldRimRb = 0;
  const rimQuad = { tl: [0, 0], tr: [0, 0], bl: [0, 0], br: [0, 0] };

  for (let y = 1; y < height - 1; y += 1) {
    const row = y * width;
    for (let x = 1; x < width - 1; x += 1) {
      const p = row + x;
      const dContour = contourDist
        ? contourDist[p]
        : Math.min(x, width - 1 - x, y, height - 1 - y);
      const isFg = hasRefForeground ? refFgMask[p] === 1 : true;

      if (dContour <= 4) {
        rimErr += absErr[p];
        rimCnt += 1;
        const i = p * 4;
        refRimRb += Math.abs(refRaw[i] - refRaw[i + 2]);
        bldRimRb += Math.abs(buildRaw[i] - buildRaw[i + 2]);
        const bias = bldL[p] - refL[p];
        const qKey = y < hy ? (x < hx ? 'tl' : 'tr') : x < hx ? 'bl' : 'br';
        rimQuad[qKey][0] += bias;
        rimQuad[qKey][1] += 1;
      } else if (!isFg) {
        bgErr += absErr[p];
        bgCnt += 1;
      } else if (dContour <= bevelDepth) {
        bevErr += absErr[p];
        bevCnt += 1;
      } else {
        intErr += absErr[p];
        intCnt += 1;
      }
    }
  }

  const qAvg = ([sum, cnt]) => (cnt > 0 ? round(sum / cnt, 1) : 0);

  // Silhouette IoU: NEVER return 1.0 for blank/uniform images!
  let silhouetteIoU = null;
  if (refUnion <= 16) {
    silhouetteIoU = null;
  } else if ((refMass > 16 && bldMass <= 16) || (refMass <= 16 && bldMass > 16)) {
    silhouetteIoU = 0;
  } else {
    silhouetteIoU = round(refInter / refUnion, 3);
  }

  const boxShift = {
    dx: refMass > 16 && bldMass > 16 ? round(bldCx / bldMass - refCx / refMass, 1) : 0,
    dy: refMass > 16 && bldMass > 16 ? round(bldCy / bldMass - refCy / refMass, 1) : 0,
  };
  const chromaticFringeDelta = rimCnt > 0 ? round((bldRimRb - refRimRb) / rimCnt, 2) : 0;

  return {
    silhouetteIoU,
    boxShift,
    refBorderHex: rgbToHexStr(refBgRgb[0], refBgRgb[1], refBgRgb[2]),
    buildBorderHex: rgbToHexStr(bldBgRgb[0], bldBgRgb[1], bldBgRgb[2]),
    foregroundCoverage,
    foregroundBox,
    foregroundMae,
    foregroundMismatchPercent,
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
export function buildNextFixes(
  diag,
  meanMae,
  { sizeMismatch = false, aspectDelta = 0, refSize = null, buildSize = null, foregroundMae = null } = {},
) {
  const fixes = [];

  // Priority-0 geometry blocker: NEVER suppressed by global meanMae.
  if (sizeMismatch) {
    const dimNote =
      refSize && buildSize
        ? `reference is ${refSize.width}x${refSize.height}px but build is ${buildSize.width}x${buildSize.height}px`
        : 'reference and build dimensions differ';
    const aspectNote = aspectDelta > 0.02 ? ` (aspectDelta=${round(aspectDelta, 3)})` : '';
    fixes.push({
      priority: 0,
      area: 'size-mismatch',
      message: `Size mismatch (${dimNote}${aspectNote}): match exact bounding dimensions without stretching before tuning optics.`,
    });
  }

  if (!diag) {
    return fixes.slice(0, 3).map((f) => f.message);
  }

  const lowSilhouette = typeof diag.silhouetteIoU === 'number' && diag.silhouetteIoU < 0.85;

  // Priority-1 silhouette/geometry fix: NEVER suppressed when silhouetteIoU < 0.85 or sizeMismatch!
  if (lowSilhouette) {
    fixes.push({
      priority: 1,
      area: 'geometry',
      message: `Silhouette IoU is ${diag.silhouetteIoU} (shift dx=${diag.boxShift.dx}px, dy=${diag.boxShift.dy}px): align bounding dimensions, corner radius, and squircleN first.`,
    });
  }

  // Rim/contour fix: also never suppressed when sizeMismatch or lowSilhouette!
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

  const effectiveMae = Math.max(
    typeof meanMae === 'number' ? meanMae : 0,
    typeof foregroundMae === 'number' ? foregroundMae : typeof diag.foregroundMae === 'number' ? diag.foregroundMae : 0,
  );

  // Only suppress lower-priority optical tweaks when geometry, silhouette, and both global+foreground MAE are clean.
  if (!sizeMismatch && !lowSilhouette && effectiveMae <= 8) {
    return fixes.sort((a, b) => a.priority - b.priority).slice(0, 3).map((f) => f.message);
  }

  if (diag.zones.backgroundMae > 12 && diag.refBorderHex && diag.buildBorderHex !== diag.refBorderHex) {
    fixes.push({
      priority: 2.5,
      area: 'background',
      message: `Background MAE is ${diag.zones.backgroundMae} (ref border ${diag.refBorderHex} vs build ${diag.buildBorderHex}): align domSlots.background to ${diag.refBorderHex}.`,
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

  return fixes.sort((a, b) => a.priority - b.priority).slice(0, 3).map((f) => f.message);
}

/**
 * Aligns build RGBA to target (refW x refH) WITHOUT stretching:
 * - If dimensions match, returns raw build RGBA directly.
 * - If build is smaller/equal on both axes, centers it unscaled on borderRgb (never enlarges!).
 * - If build is larger on either axis, downscales proportionally with fit:'contain' letterboxed on borderRgb.
 */
async function alignBuildToRefContain(buildInput, buildW, buildH, refW, refH, borderRgb) {
  const bg = { r: borderRgb[0], g: borderRgb[1], b: borderRgb[2], alpha: 1 };
  const flattened = sharp(buildInput, OPEN).flatten({ background: bg });

  if (buildW === refW && buildH === refH) {
    return flattened.ensureAlpha().raw().toBuffer();
  }

  if (buildW <= refW && buildH <= refH) {
    const buildPng = await flattened.png().toBuffer();
    const left = Math.floor((refW - buildW) / 2);
    const top = Math.floor((refH - buildH) / 2);
    return sharp({
      create: { width: refW, height: refH, channels: 4, background: bg },
      limitInputPixels: false,
    })
      .composite([{ input: buildPng, left, top }])
      .ensureAlpha()
      .raw()
      .toBuffer();
  }

  // Downscale proportionally (fit: 'contain') and letterbox onto border color — NEVER stretch!
  return flattened
    .resize(refW, refH, { fit: 'contain', background: bg })
    .ensureAlpha()
    .raw()
    .toBuffer();
}

/**
 * Compares two PNG images without stretching with fit:'fill'.
 * Flags sizeMismatch when |refW - buildW| > 2 or |refH - buildH| > 2,
 * computes aspectDelta, foreground-cropped MAE/mismatch/coverage, and contour-restricted zone diagnostics.
 */
export async function compareImagePair(refInput, buildInput, { diffOut = null, triptychOut = null, threshold = 0.1 } = {}) {
  const refMeta = await sharp(refInput, OPEN).metadata();
  const buildMeta = await sharp(buildInput, OPEN).metadata();

  const refW = refMeta.width;
  const refH = refMeta.height;
  const buildW = buildMeta.width;
  const buildH = buildMeta.height;

  if (!refW || !refH || refW <= 2 || refH <= 2) {
    throw new Error(`Reference image has invalid or too-small dimensions (${refW || 0}x${refH || 0})`);
  }
  if (!buildW || !buildH || buildW <= 2 || buildH <= 2) {
    throw new Error(`Build image has invalid or too-small dimensions (${buildW || 0}x${buildH || 0})`);
  }

  const dw = buildW - refW;
  const dh = buildH - refH;
  const sizeMismatch = Math.abs(dw) > 2 || Math.abs(dh) > 2;
  const refAspect = refW / Math.max(refH, 1);
  const buildAspect = buildW / Math.max(buildH, 1);
  const aspectDelta = round(Math.abs(refAspect - buildAspect) / Math.max(refAspect, 0.001), 4);
  const sizeDelta = {
    dw,
    dh,
    maxAbsDelta: Math.max(Math.abs(dw), Math.abs(dh)),
  };

  // Load reference first and compute its median border color for honest letterboxing.
  const refRaw = await sharp(refInput, OPEN)
    .flatten({ background: '#000000' })
    .ensureAlpha()
    .raw()
    .toBuffer();
  const refBorderRgb = computeBorderMedianRgb(refRaw, refW, refH);

  // Align build to ref dimensions via fit:'contain' letterboxed on refBorderRgb (NEVER fit:'fill'!).
  const width = refW;
  const height = refH;
  const buildRaw = await alignBuildToRefContain(buildInput, buildW, buildH, width, height, refBorderRgb);

  const totalPixels = width * height;
  const diffRaw = Buffer.alloc(totalPixels * 4);
  const diffPixels = pixelmatch(refRaw, buildRaw, diffRaw, width, height, {
    threshold,
    alpha: 0.2,
    diffColor: [255, 52, 92],
    aaColor: [255, 190, 50],
  });

  // Build binary diff mask for foreground-cropped mismatch calculation.
  const diffMask = new Uint8Array(totalPixels);
  let sumAbsR = 0;
  let sumAbsG = 0;
  let sumAbsB = 0;
  let sumSq = 0;

  for (let p = 0; p < totalPixels; p += 1) {
    const i = p * 4;
    const dr = Math.abs(refRaw[i] - buildRaw[i]);
    const dg = Math.abs(refRaw[i + 1] - buildRaw[i + 1]);
    const db = Math.abs(refRaw[i + 2] - buildRaw[i + 2]);
    sumAbsR += dr;
    sumAbsG += dg;
    sumAbsB += db;
    sumSq += (dr * dr + dg * dg + db * db) / 3;
    // pixelmatch marks diff pixels with diffColor [255, 52, 92] or aaColor [255, 190, 50]
    if (
      (diffRaw[i] === 255 && diffRaw[i + 1] === 52 && diffRaw[i + 2] === 92) ||
      (diffRaw[i] === 255 && diffRaw[i + 1] === 190 && diffRaw[i + 2] === 50)
    ) {
      diffMask[p] = 1;
    }
  }

  const maeR = sumAbsR / totalPixels;
  const maeG = sumAbsG / totalPixels;
  const maeB = sumAbsB / totalPixels;
  const mae = (maeR + maeG + maeB) / 3;
  const rmse = Math.sqrt(sumSq / totalPixels);
  const mismatchPercent = (diffPixels / totalPixels) * 100;

  const diagnostics = analyzeZoneDiagnostics(refRaw, buildRaw, diffMask, width, height);
  const foregroundMae = diagnostics.foregroundMae ?? round(mae, 2);
  const foregroundMismatchPercent = diagnostics.foregroundMismatchPercent ?? round(mismatchPercent, 2);
  const foregroundCoverage = diagnostics.foregroundCoverage;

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
      { x: 0, width, text: `Ref (${refW}x${refH})` },
      { x: width + gap, width, text: `Build (${buildW}x${buildH})${sizeMismatch ? ' [SIZE!]' : ''}` },
      { x: (width + gap) * 2, width, text: `Diff (${round(mismatchPercent, 1)}% | MAE ${round(mae, 1)})` },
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
    refSize: { width: refW, height: refH },
    buildSize: { width: buildW, height: buildH },
    sizeMismatch,
    aspectDelta,
    sizeDelta,
    diffPixels,
    totalPixels,
    mismatchPercent: round(mismatchPercent, 2),
    mae: round(mae, 2),
    rmse: round(rmse, 2),
    foregroundMae,
    foregroundMismatchPercent,
    foregroundCoverage,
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
      composites.push({
        input: await captionStrip(cellWidth, captionHeight, [{ x: 0, width: cellWidth, text: cell.label }]),
        left,
        top,
      });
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
