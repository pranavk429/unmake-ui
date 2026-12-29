import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { acquireBrowserContext, shutdownDaemon } from '../lib/browser.mjs';
import { startPreviewServer } from '../preview.mjs';

const SAMPLE_TSX = `
import { useState } from 'react';
import './DemoCard.css';

export interface DemoCardProps {
  /** Card title text */
  title?: string;
  /** Accent highlight color */
  accentColor?: string;
  /** Large height to verify zero top/left clipping */
  tall?: boolean;
  /** Optional deterministic time override */
  time?: number;
}

export function DemoCard({
  title = 'Interactive Studio Card',
  accentColor = '#38bdf8',
  tall = false,
}: DemoCardProps) {
  const [count, setCount] = useState(0);
  return (
    <div
      data-uui-target
      className="demo-card"
      style={{
        width: tall ? 1100 : 320,
        height: tall ? 1400 : 180,
        borderColor: accentColor,
      }}
      onClick={() => setCount((c) => c + 1)}
      role="button"
      tabIndex={0}
    >
      <h2>{title}</h2>
      <span data-clicks>{count}</span>
    </div>
  );
}
`;

const SAMPLE_CSS = `
.demo-card {
  display: grid;
  place-items: center;
  border-radius: 16px;
  border: 2px solid #38bdf8;
  background: #111827;
  color: #f8fafc;
  cursor: pointer;
  user-select: none;
  font-family: system-ui, sans-serif;
}
`;

test('preview studio renders full-bleed unclipped canvas, auto-discovers real props, supports interactive tweaks, hot-reloads, and serves ?bare=1', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'uui-prev-'));
  await writeFile(join(dir, 'DemoCard.tsx'), SAMPLE_TSX, 'utf8');
  await writeFile(join(dir, 'DemoCard.css'), SAMPLE_CSS, 'utf8');

  const srv = await startPreviewServer({ dir, watch: true });
  const session = await acquireBrowserContext({ viewport: { width: 1024, height: 700 } });

  try {
    const { page } = session;
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));

    // 1. Load Studio UI
    await page.goto(srv.url, { waitUntil: 'load' });
    await page.waitForSelector('[data-uui-target]');
    assert.equal(errors.length, 0, `unexpected page errors: ${errors.join('; ')}`);

    // Floating dock exists, Tweaks drawer is COLLAPSED by default (full-bleed preview first!)
    const dockVisible = await page.isVisible('#uui-dock');
    assert.equal(dockVisible, true);
    const drawerVisibleDefault = await page.isVisible('#uui-tweaks-drawer');
    assert.equal(drawerVisibleDefault, false, 'tweaks drawer must be collapsed by default');

    // Interactive click works directly on the stage
    await page.click('[data-uui-target]');
    assert.equal(await page.textContent('[data-clicks]'), '1');

    // Open Tweaks drawer -> real props auto-discovered from DemoCard.tsx!
    await page.click('[data-action="tweaks"]');
    await page.waitForSelector('#uui-tweaks-drawer');
    const titleInput = page.locator('#uui-tweaks-drawer input[data-prop="title"]');
    assert.equal(await titleInput.inputValue(), 'Interactive Studio Card');
    await titleInput.fill('Live Edited Title');
    assert.equal(await page.textContent('[data-uui-target] h2'), 'Live Edited Title');

    // Toggle tall oversized component (1100x1400 in 1024x700 viewport) while in Fit mode:
    // .uui-mount MUST NEVER use blurry CSS transform: scale(...) — must use layout-level CSS zoom!
    await page.click('#uui-tweaks-drawer input[data-prop="tall"]');
    await page.waitForTimeout(120);
    const fitZoomCheck = await page.evaluate(() => {
      const mount = document.querySelector('.uui-mount');
      const cs = getComputedStyle(mount);
      return {
        inlineTransform: mount.style.transform || '',
        computedTransform: cs.transform,
        zoom: Number(cs.zoom || mount.style.zoom || 1),
      };
    });
    assert.equal(fitZoomCheck.inlineTransform, '', '.uui-mount must NEVER set inline transform: scale(...)');
    assert.equal(fitZoomCheck.computedTransform, 'none', `.uui-mount must NEVER use transform: scale(...), got ${fitZoomCheck.computedTransform}`);
    assert.ok(fitZoomCheck.zoom > 0.1 && fitZoomCheck.zoom < 1, `expected CSS zoom < 1 for oversized component in Fit mode, got ${fitZoomCheck.zoom}`);

    // Switch to 100% mode:
    // Top & left MUST NOT clip into unreachable negative scroll coordinates, and zoom resets to 1!
    await page.click('[data-frame="100%"]');
    await page.waitForTimeout(100);
    const clipCheck = await page.evaluate(() => {
      const stage = document.getElementById('uui-stage');
      const mount = document.querySelector('.uui-mount');
      stage.scrollTop = 0;
      stage.scrollLeft = 0;
      const r = document.querySelector('[data-uui-target]').getBoundingClientRect();
      const cs = getComputedStyle(mount);
      return {
        top: r.top,
        left: r.left,
        scrollH: stage.scrollHeight,
        clientH: stage.clientHeight,
        transform: cs.transform,
        zoom: Number(cs.zoom || 1),
      };
    });
    assert.ok(clipCheck.top >= 0, `oversized component clipped off top! top=${clipCheck.top}`);
    assert.ok(clipCheck.left >= 0, `oversized component clipped off left! left=${clipCheck.left}`);
    assert.ok(clipCheck.scrollH > clipCheck.clientH, 'stage must scroll smoothly for tall components');
    assert.equal(clipCheck.transform, 'none', '.uui-mount must not use transform in 100% mode');
    assert.equal(clipCheck.zoom, 1, '.uui-mount zoom must be 1 in 100% mode');

    // Switch to Mobile mode cleanly
    await page.click('[data-frame="mobile"]');
    await page.waitForTimeout(60);
    const mobileCheck = await page.evaluate(() => {
      const mount = document.querySelector('.uui-mount');
      return {
        hasMobileClass: mount.classList.contains('uui-mount--mobile'),
        transform: getComputedStyle(mount).transform,
      };
    });
    assert.equal(mobileCheck.hasMobileClass, true, 'Mobile mode should apply uui-mount--mobile');
    assert.equal(mobileCheck.transform, 'none', 'Mobile mode must not use transform: scale(...)');

    // 2. Clean ?bare=1 mode has NO dock and mounts component directly
    await page.goto(`${srv.url}?bare=1`, { waitUntil: 'load' });
    await page.waitForSelector('[data-uui-target]');
    assert.equal(await page.locator('#uui-dock').count(), 0, '?bare=1 must have zero studio chrome');

    // 3. Hot-reload updates bundle cleanly when DemoCard.tsx changes on disk
    await writeFile(join(dir, 'DemoCard.tsx'), SAMPLE_TSX.replace('Interactive Studio Card', 'Hot Reloaded Card'), 'utf8');
    await page.waitForTimeout(250);
    await page.goto(`${srv.url}?bare=1`, { waitUntil: 'load' });
    await page.waitForSelector('[data-uui-target]');
    assert.equal(await page.textContent('[data-uui-target] h2'), 'Hot Reloaded Card');
  } finally {
    await session.release();
    await srv.close();
    await rm(dir, { recursive: true, force: true });
    await shutdownDaemon();
  }
});
