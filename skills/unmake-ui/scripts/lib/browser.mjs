// Resilient Chromium discovery and launch for unmake-ui (by Pranav / @pranavk429).
// Priority: UNMAKE_CHROMIUM / PW_CHROMIUM env -> Playwright bundled -> cached ms-playwright -> system Chrome/Edge/Brave/Arc.
import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { fail } from './common.mjs';

function findCachedPlaywrightChromium() {
  const cacheRoots = [
    process.env.PLAYWRIGHT_BROWSERS_PATH,
    join(homedir(), 'Library', 'Caches', 'ms-playwright'),
    join(homedir(), '.cache', 'ms-playwright'),
    join(homedir(), 'AppData', 'Local', 'ms-playwright'),
  ].filter(Boolean);

  const candidates = [];
  for (const root of cacheRoots) {
    if (!existsSync(root)) continue;
    let entries = [];
    try {
      entries = readdirSync(root);
    } catch {
      continue;
    }
    const sorted = entries
      .filter((e) => /^chromium(?:_headless_shell)?-\d+$/.test(e))
      .sort((a, b) => {
        const aShell = a.includes('headless_shell') ? 1 : 0;
        const bShell = b.includes('headless_shell') ? 1 : 0;
        if (aShell !== bShell) return aShell - bShell;
        const aNum = Number(a.split('-').pop()) || 0;
        const bNum = Number(b.split('-').pop()) || 0;
        return bNum - aNum;
      });

    for (const dir of sorted) {
      const base = join(root, dir);
      const relPaths = [
        'chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
        'chrome-mac-x64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
        'chrome-mac/Chromium.app/Contents/MacOS/Chromium',
        'chrome-headless-shell-mac-arm64/chrome-headless-shell',
        'chrome-headless-shell-mac-x64/chrome-headless-shell',
        'chrome-linux/chrome',
        'chrome-linux64/chrome',
        'chrome-headless-shell-linux64/chrome-headless-shell',
        'chrome-win/chrome.exe',
        'chrome-win64/chrome.exe',
      ];
      for (const rel of relPaths) {
        const full = join(base, rel);
        if (existsSync(full)) candidates.push({ label: `ms-playwright cache (${dir})`, executablePath: full });
      }
    }
  }
  return candidates;
}

function findSystemBrowsers() {
  const paths = [
    ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', 'macOS Google Chrome'],
    ['/Applications/Chromium.app/Contents/MacOS/Chromium', 'macOS Chromium'],
    ['/Applications/Brave Browser.app/Contents/MacOS/Brave Browser', 'macOS Brave'],
    ['/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge', 'macOS Edge'],
    ['/Applications/Arc.app/Contents/MacOS/Arc', 'macOS Arc'],
    ['/usr/bin/chromium', 'Linux Chromium'],
    ['/usr/bin/chromium-browser', 'Linux Chromium'],
    ['/usr/bin/google-chrome', 'Linux Google Chrome'],
  ];
  return paths
    .filter(([p]) => existsSync(p))
    .map(([executablePath, label]) => ({ label, executablePath }));
}

export function discoverBrowsers() {
  const attempts = [];
  const envBin = process.env.UNMAKE_CHROMIUM || process.env.PW_CHROMIUM;
  if (envBin) attempts.push({ label: 'env executable', options: { executablePath: envBin } });
  attempts.push({ label: 'playwright default', options: {} });
  for (const cached of findCachedPlaywrightChromium()) {
    attempts.push({ label: cached.label, options: { executablePath: cached.executablePath } });
  }
  attempts.push({ label: 'channel chrome', options: { channel: 'chrome' } });
  attempts.push({ label: 'channel msedge', options: { channel: 'msedge' } });
  for (const sys of findSystemBrowsers()) {
    attempts.push({ label: sys.label, options: { executablePath: sys.executablePath } });
  }
  return attempts;
}

export async function launchBrowser(extraArgs = []) {
  const attempts = discoverBrowsers();
  const errors = [];
  const args = [
    '--disable-blink-features=AutomationControlled',
    '--use-gl=angle',
    '--enable-webgl',
    '--ignore-gpu-blocklist',
    ...extraArgs,
  ];
  for (const attempt of attempts) {
    try {
      const browser = await chromium.launch({ headless: true, args, ...attempt.options });
      browser.__unmakeSource = attempt.label;
      return browser;
    } catch (error) {
      errors.push(`${attempt.label}: ${String(error.message).split('\n')[0]}`);
    }
  }
  return fail(
    [
      'no Chromium-based browser could be launched.',
      ...errors.slice(0, 6),
      'Install one with: npx playwright-core install chromium',
    ].join('\n'),
  );
}
