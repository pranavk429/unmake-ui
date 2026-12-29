import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import sharp from 'sharp';
import {
  comparePerceptual,
  renderComparisonStrip,
} from '../lib/perceptual.mjs';
import { parseComponentProps } from '../lib/prop-parser.mjs';

async function makeBoxPng({ width = 120, height = 80, bg = [15, 20, 32], box = [56, 189, 248], offsetX = 0 }) {
  const buf = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4;
      const inBox = x >= 24 + offsetX && x < 96 + offsetX && y >= 18 && y < 62;
      const c = inBox ? box : bg;
      buf[idx] = c[0];
      buf[idx + 1] = c[1];
      buf[idx + 2] = c[2];
      buf[idx + 3] = 255;
    }
  }
  return sharp(buf, { raw: { width, height, channels: 4 } }).png().toBuffer();
}

test('perceptual diff scores identical images at 100% and detects color/shift differences accurately', async () => {
  const refPng = await makeBoxPng({});
  const sameRes = await comparePerceptual(refPng, refPng);
  assert.equal(sameRes.matchScore, 100);
  assert.equal(sameRes.oklabDelta, 0);
  assert.equal(sameRes.silhouetteIoU, 1);
  assert.equal(sameRes.sizeMismatch, false);

  const colorPng = await makeBoxPng({ box: [244, 63, 94] });
  const colorRes = await comparePerceptual(refPng, colorPng);
  assert.ok(colorRes.matchScore < 85, `expected lower matchScore for color diff, got ${colorRes.matchScore}`);
  assert.ok(colorRes.oklabDelta > 0.05);
  assert.ok(colorRes.silhouetteIoU > 0.9, 'silhouette should still align when only fill color changes');
  assert.ok(colorRes.nextFixes.length > 0 && colorRes.nextFixes.length <= 5);

  const shiftedPng = await makeBoxPng({ offsetX: 18 });
  const shiftRes = await comparePerceptual(refPng, shiftedPng);
  assert.ok(shiftRes.silhouetteIoU < 0.85, `expected lower IoU for shifted box, got ${shiftRes.silhouetteIoU}`);

  const tmp = await mkdtemp(join(tmpdir(), 'uui-perc-'));
  try {
    const outPath = join(tmp, 'comparison.png');
    await renderComparisonStrip(refPng, colorPng, outPath);
    assert.equal(existsSync(outPath), true);
    const meta = await sharp(outPath).metadata();
    assert.ok(meta.width >= 360, 'strip should combine Ref | Build | Heatmap side-by-side');
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});

test('perceptual blur gate flags Gaussian-blurred builds with sharpnessRatio < 0.58 and BLURRY OUTPUT fix', async () => {
  const refPng = await makeBoxPng({});
  const sameRes = await comparePerceptual(refPng, refPng);
  assert.ok(sameRes.refSharpness > 6, `expected sharp reference > 6, got ${sameRes.refSharpness}`);
  assert.equal(sameRes.sharpnessRatio, 1);
  assert.equal(sameRes.nextFixes.some((f) => f.includes('BLURRY OUTPUT')), false);

  const blurredPng = await sharp(refPng).blur(2.5).png().toBuffer();
  const blurRes = await comparePerceptual(refPng, blurredPng);
  assert.ok(blurRes.refSharpness > 6, `expected refSharpness > 6, got ${blurRes.refSharpness}`);
  assert.ok(
    blurRes.sharpnessRatio < 0.58,
    `expected sharpnessRatio < 0.58 for blurred build, got ${blurRes.sharpnessRatio}`,
  );
  assert.ok(
    blurRes.nextFixes.some((f) => f.includes('BLURRY OUTPUT')),
    `expected BLURRY OUTPUT in nextFixes, got ${JSON.stringify(blurRes.nextFixes)}`,
  );
});

test('prop-parser extracts real TypeScript interface props, JSDoc descriptions, and defaults', () => {
  const sampleTsx = `
import { type CSSProperties, type ReactNode } from 'react';

export interface GlowButtonProps {
  /** Button label text */
  label?: string;
  /** Glow accent color */
  accentColor?: string;
  /** Animation speed multiplier */
  speed?: number;
  /** Enable metallic sheen */
  metallic?: boolean;
  /** Visual variant */
  variant?: 'solid' | 'ghost' | 'glass';
  /** Called on press */
  onClick?: () => void;
  /** Passive verification override */
  time?: number;
  className?: string;
  style?: CSSProperties;
  children?: ReactNode;
}

export function GlowButton({
  label = 'Launch',
  accentColor = '#38bdf8',
  speed = 1.25,
  metallic = true,
  variant = 'glass',
  onClick,
}: GlowButtonProps) {
  return <button onClick={onClick}>{label}</button>;
}
`;
  const parsed = parseComponentProps(sampleTsx);
  assert.equal(parsed.componentName, 'GlowButton');
  const byName = Object.fromEntries(parsed.controls.map((c) => [c.name, c]));

  assert.equal(byName.label.type, 'string');
  assert.equal(byName.label.defaultValue, 'Launch');
  assert.equal(byName.label.description, 'Button label text');

  assert.equal(byName.accentColor.type, 'color');
  assert.equal(byName.accentColor.defaultValue, '#38bdf8');

  assert.equal(byName.speed.type, 'number');
  assert.equal(byName.speed.defaultValue, 1.25);

  assert.equal(byName.metallic.type, 'boolean');
  assert.equal(byName.metallic.defaultValue, true);

  assert.equal(byName.variant.type, 'enum');
  assert.deepEqual(byName.variant.options, ['solid', 'ghost', 'glass']);
  assert.equal(byName.variant.defaultValue, 'glass');

  // Callbacks, internal verification hooks, className, style, children must be excluded from Tweaks UI
  assert.equal(byName.onClick, undefined);
  assert.equal(byName.time, undefined);
  assert.equal(byName.className, undefined);
  assert.equal(byName.style, undefined);
  assert.equal(byName.children, undefined);
});
