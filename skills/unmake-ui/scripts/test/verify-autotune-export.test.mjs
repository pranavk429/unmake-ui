import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import test from 'node:test';
import sharp from 'sharp';
import { shutdownDaemon } from '../lib/browser.mjs';

const execFileAsync = promisify(execFile);
const SCRIPTS_DIR = resolve(fileURLToPath(new URL('..', import.meta.url)));

const BUTTON_TSX = `
import { useState } from 'react';
import './GlowPill.css';

export interface GlowPillProps {
  /** Pill text label */
  label?: string;
  /** Accent hex color */
  accentColor?: string;
}

export function GlowPill({ label = 'Unmake v4', accentColor = '#38bdf8' }: GlowPillProps) {
  const [active, setActive] = useState(false);
  return (
    <button
      type="button"
      data-uui-target
      aria-pressed={active}
      className={\`glow-pill \${active ? 'is-active' : ''}\`}
      style={{ '--accent': accentColor } as React.CSSProperties}
      onClick={() => setActive((v) => !v)}
    >
      {label}
    </button>
  );
}
`;

const BUTTON_CSS = `
.glow-pill {
  width: 220px;
  height: 56px;
  border-radius: 999px;
  border: 2px solid var(--accent, #38bdf8);
  background: #0f172a;
  color: #f8fafc;
  font: 600 16px/1 system-ui, sans-serif;
  cursor: pointer;
  transition: background-color 150ms ease, transform 150ms ease;
}
.glow-pill.is-active {
  background: var(--accent, #38bdf8);
  color: #090d16;
  transform: scale(1.03);
}
`;

const CANVAS_TUNE_TSX = `
import { useEffect, useRef } from 'react';

export interface TuneOrbProps {
  /** Radius fraction 0.1..0.48 */
  radius?: number;
  /** Brightness multiplier 0.2..1.5 */
  brightness?: number;
  time?: number;
  paused?: boolean;
}

export function TuneOrb({ radius = 0.16, brightness = 0.4 }: TuneOrbProps) {
  const ref = useRef<HTMLCanvasElement | null>(null);
  useEffect(() => {
    const c = ref.current;
    if (!c) return;
    const ctx = c.getContext('2d');
    if (!ctx) return;
    ctx.fillStyle = '#090d16';
    ctx.fillRect(0, 0, c.width, c.height);
    const v = Math.max(0, Math.min(255, Math.round(255 * brightness)));
    ctx.fillStyle = \`rgb(\${Math.round(v * 0.22)}, \${Math.round(v * 0.74)}, \${v})\`;
    ctx.beginPath();
    ctx.arc(c.width / 2, c.height / 2, Math.min(c.width, c.height) * radius, 0, Math.PI * 2);
    ctx.fill();
  }, [radius, brightness]);

  return (
    <div data-uui-target style={{ width: 160, height: 160 }}>
      <canvas ref={ref} width={160} height={160} style={{ display: 'block', width: 160, height: 160 }} />
    </div>
  );
}
`;

async function makeTargetOrbPng(outPath) {
  const w = 160;
  const h = 160;
  const buf = Buffer.alloc(w * h * 4);
  const rTarget = 160 * 0.36;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const d = Math.hypot(x - 80, y - 80);
      if (d <= rTarget) {
        buf[i] = 56;
        buf[i + 1] = 189;
        buf[i + 2] = 255;
      } else {
        buf[i] = 9;
        buf[i + 1] = 13;
        buf[i + 2] = 22;
      }
      buf[i + 3] = 255;
    }
  }
  await sharp(buf, { raw: { width: w, height: h, channels: 4 } }).png().toFile(outPath);
}

test('verify v4, autotune v4, inspect v4, and export v4 work fast and accurately', async () => {
  const tmp = await mkdtemp(join(tmpdir(), 'uui-v4-pipe-'));
  try {
    // 1. Verify interactive button
    const btnDir = join(tmp, 'btn');
    const verifyOut = join(tmp, 'verify');
    await writeFile(join(tmp, 'dummy.txt'), 'ok');
    await import('node:fs/promises').then((fs) => fs.mkdir(btnDir, { recursive: true }));
    await writeFile(join(btnDir, 'GlowPill.tsx'), BUTTON_TSX, 'utf8');
    await writeFile(join(btnDir, 'GlowPill.css'), BUTTON_CSS, 'utf8');

    const t0 = performance.now();
    await execFileAsync(process.execPath, [
      join(SCRIPTS_DIR, 'verify.mjs'),
      '--dir',
      btnDir,
      '--out',
      verifyOut,
    ]);
    const verifyMs = performance.now() - t0;
    const report = JSON.parse(await readFile(join(verifyOut, 'report.json'), 'utf8'));
    assert.equal(report.version, '4.0');
    assert.equal(report.runtime.errors.length, 0);
    assert.equal(report.interaction.responded, true, 'should detect real click aria-pressed response');
    assert.ok(report.performance.medianFps >= 30, `expected smooth FPS, got ${report.performance.medianFps}`);
    assert.ok(verifyMs < 9000, `verify should be fast (<9s), took ${verifyMs.toFixed(0)}ms`);

    // 2. Live GPU autotuner reduces perceptual loss on TuneOrb
    const orbDir = join(tmp, 'orb');
    await import('node:fs/promises').then((fs) => fs.mkdir(orbDir, { recursive: true }));
    await writeFile(join(orbDir, 'TuneOrb.tsx'), CANVAS_TUNE_TSX, 'utf8');
    const refOrbPng = join(tmp, 'ref-orb.png');
    await makeTargetOrbPng(refOrbPng);
    const tuneOut = join(tmp, 'tune.json');

    await execFileAsync(process.execPath, [
      join(SCRIPTS_DIR, 'autotune.mjs'),
      '--dir',
      orbDir,
      '--ref-image',
      refOrbPng,
      '--tune',
      'radius:0.12:0.46:0.16,brightness:0.3:1.2:0.4',
      '--evals',
      '70',
      '--out',
      tuneOut,
    ]);
    const tuneRes = JSON.parse(await readFile(tuneOut, 'utf8'));
    assert.equal(tuneRes.grid.width, 144, `expected sharper default 144px optimization grid, got ${tuneRes.grid.width}`);
    assert.ok(tuneRes.lossAfter < tuneRes.lossBefore * 0.45, `expected major loss reduction: before=${tuneRes.lossBefore} after=${tuneRes.lossAfter}`);
    assert.ok(Math.abs(tuneRes.bestParams.radius - 0.36) < 0.08, `expected tuned radius near 0.36, got ${tuneRes.bestParams.radius}`);

    // 2b. Verify with reference surfaces sharpnessRatio in report.json and inspect diff
    const orbVerifyOut = join(tmp, 'verify-orb');
    await execFileAsync(process.execPath, [
      join(SCRIPTS_DIR, 'verify.mjs'),
      '--dir',
      orbDir,
      '--ref',
      refOrbPng,
      '--out',
      orbVerifyOut,
    ]);
    const orbReport = JSON.parse(await readFile(join(orbVerifyOut, 'report.json'), 'utf8'));
    assert.equal(typeof orbReport.visual.sharpnessRatio, 'number', 'verify report.visual must include sharpnessRatio');
    assert.equal(typeof orbReport.visual.frames[0].sharpnessRatio, 'number', 'per-frame visual report must include sharpnessRatio');
    const { stdout: orbDiff } = await execFileAsync(process.execPath, [
      join(SCRIPTS_DIR, 'inspect.mjs'),
      'diff',
      '--dir',
      orbVerifyOut,
    ]);
    assert.ok(orbDiff.split('\n').length <= 80);
    assert.match(orbDiff, /Sharpness|sharp=/i);

    // 3. Export v4 enforces strict tsc, strips studio bloat, and builds atomic component.zip
    const exportOut = join(tmp, 'exported');
    await execFileAsync(process.execPath, [
      join(SCRIPTS_DIR, 'export.mjs'),
      '--dir',
      btnDir,
      '--out',
      exportOut,
      '--zip',
    ]);
    assert.equal(existsSync(join(exportOut, 'GlowPill.tsx')), true);
    assert.equal(existsSync(join(exportOut, 'GlowPill.css')), true);
    assert.equal(existsSync(join(exportOut, 'README.md')), true);
    assert.equal(existsSync(join(exportOut, 'component.zip')), true);
    assert.equal(existsSync(join(exportOut, 'preview.html')), false, 'export must NOT include studio preview files');

    // 4. Inspect v4 produces compact <=80-line diff slice
    const { stdout } = await execFileAsync(process.execPath, [
      join(SCRIPTS_DIR, 'inspect.mjs'),
      'diff',
      '--dir',
      verifyOut,
    ]);
    assert.ok(stdout.split('\n').length <= 80);
    assert.match(stdout, /FPS|Interaction|Verdict/i);
  } finally {
    await rm(tmp, { recursive: true, force: true });
    await shutdownDaemon();
  }
});
