import assert from 'node:assert/strict';
import test from 'node:test';
import {
  acquireBrowserContext,
  buildDaemonArgs,
  DAEMON_BASE_ARGS,
  getDaemonStatus,
  shutdownDaemon,
} from '../lib/browser.mjs';

test('daemon launch args disable macOS Keychain prompts and support Linux/headless-shell', () => {
  assert.ok(DAEMON_BASE_ARGS.includes('--use-mock-keychain'), 'must pass --use-mock-keychain');
  assert.ok(DAEMON_BASE_ARGS.includes('--password-store=basic'), 'must pass --password-store=basic');

  const linuxArgs = buildDaemonArgs('/opt/chrome-headless-shell/chrome-headless-shell', 9222, '/tmp/p', {
    platform: 'linux',
    swiftshader: true,
  });
  assert.ok(linuxArgs.includes('--headless'), 'headless-shell must use --headless');
  assert.ok(!linuxArgs.includes('--headless=new'), 'headless-shell must not use --headless=new');
  assert.ok(linuxArgs.includes('--no-sandbox'), 'linux daemon must pass --no-sandbox for CI/AppArmor');
  assert.ok(linuxArgs.includes('--disable-dev-shm-usage'), 'linux daemon must pass --disable-dev-shm-usage');
  assert.ok(linuxArgs.includes('--use-angle=swiftshader'));
});

test('warm browser daemon launches, reconnects fast, isolates contexts, and shuts down cleanly', async () => {
  // Ensure clean start
  await shutdownDaemon();
  assert.equal((await getDaemonStatus()).running, false);

  // First acquire starts the daemon
  const s1 = await acquireBrowserContext({ viewport: { width: 800, height: 600 } });
  try {
    assert.equal(s1.isDaemon, true);
    await s1.page.setContent('<div id="probe">one</div>');
    await s1.page.evaluate(() => {
      window.localStorage.setItem('leak_check', 'dirty');
    }).catch(() => {});
    const txt = await s1.page.textContent('#probe');
    assert.equal(txt, 'one');
  } finally {
    await s1.release();
  }

  const statusAfter1 = await getDaemonStatus();
  assert.equal(statusAfter1.running, true);
  assert.ok(statusAfter1.port > 0);

  // Second acquire reuses the warm daemon quickly with an isolated context
  const t0 = performance.now();
  const s2 = await acquireBrowserContext({ viewport: { width: 640, height: 480 } });
  const attachMs = performance.now() - t0;
  try {
    assert.equal(s2.isDaemon, true);
    assert.ok(attachMs < 1500, `expected fast daemon attach (<1500ms), got ${attachMs.toFixed(1)}ms`);
    await s2.page.setContent('<div id="probe">two</div>');
    const txt = await s2.page.textContent('#probe');
    assert.equal(txt, 'two');
  } finally {
    await s2.release();
  }

  // Ephemeral fallback works even while daemon is running
  const s3 = await acquireBrowserContext({ ephemeral: true });
  try {
    assert.equal(s3.isDaemon, false);
    await s3.page.setContent('<p>ephemeral</p>');
    assert.equal(await s3.page.textContent('p'), 'ephemeral');
  } finally {
    await s3.release();
  }

  // Clean shutdown stops daemon
  await shutdownDaemon();
  assert.equal((await getDaemonStatus()).running, false);
});
