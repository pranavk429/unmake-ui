// Image comparison, pixelmatch diff heatmaps, and contact sheets for unmake-ui.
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
 * Compares two PNG images (resizing build to ref dimensions if needed) and writes
 * a pixelmatch diff PNG and optional 3-up (Ref | Build | Diff) strip.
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
