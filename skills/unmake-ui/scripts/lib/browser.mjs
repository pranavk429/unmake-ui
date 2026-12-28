// Resilient Chromium discovery and launch for unmake-ui v3.0 (by Pranav / @pranavk429).
// Priority: UNMAKE_CHROMIUM / PW_CHROMIUM env -> Playwright bundled -> cached ms-playwright -> system Chrome/Edge/Brave/Arc.
import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { fail } from './common.mjs';

function getPlatformCacheRoots(platform) {
  const roots = [process.env.PLAYWRIGHT_BROWSERS_PATH];
  if (platform === 'darwin') {
    roots.push(join(homedir(), 'Library', 'Caches', 'ms-playwright'));
  } else if (platform === 'win32') {
    const localAppData = process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local');
    roots.push(join(localAppData, 'ms-playwright'));
  } else {
    roots.push(join(homedir(), '.cache', 'ms-playwright'));
  }
  return [...new Set(roots.filter(Boolean))];
}

function getPlatformRelPaths(platform, arch) {
  if (platform === 'darwin') {
    const arm64Paths = [
      'chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
      'chrome-mac/Chromium.app/Contents/MacOS/Chromium',
      'chrome-headless-shell-mac-arm64/chrome-headless-shell',
    ];
    const x64Paths = [
      'chrome-mac-x64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
      'chrome-mac/Chromium.app/Contents/MacOS/Chromium',
      'chrome-headless-shell-mac-x64/chrome-headless-shell',
    ];
    // On arm64 macOS, prefer native arm64 first and allow x64 Rosetta fallback last.
    return arch === 'arm64' ? [...new Set([...arm64Paths, ...x64Paths])] : x64Paths;
  }

  if (platform === 'win32') {
    return [
      'chrome-win64/chrome.exe',
      'chrome-win/chrome.exe',
      'chrome-headless-shell-win64/chrome-headless-shell.exe',
      'chrome-headless-shell-win/chrome-headless-shell.exe',
    ];
  }

  // Linux / other POSIX
  const arm64Linux = [
    'chrome-linux-arm64/chrome',
    'chrome-headless-shell-linux-arm64/chrome-headless-shell',
  ];
  const x64Linux = [
    'chrome-linux64/chrome',
    'chrome-linux/chrome',
    'chrome-headless-shell-linux64/chrome-headless-shell',
    'chrome-headless-shell-linux/chrome-headless-shell',
  ];
  return arch === 'arm64' ? [...arm64Linux, ...x64Linux] : x64Linux;
}

function findCachedPlaywrightChromium(platform = process.platform, arch = process.arch) {
  const cacheRoots = getPlatformCacheRoots(platform);
  const relPaths = getPlatformRelPaths(platform, arch);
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
      for (const rel of relPaths) {
        const full = join(base, rel);
        if (existsSync(full)) {
          candidates.push({ label: `ms-playwright cache (${dir})`, executablePath: full });
        }
      }
    }
  }
  return candidates;
}

function findSystemBrowsers(platform = process.platform) {
  let paths = [];
  if (platform === 'darwin') {
    paths = [
      ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', 'macOS Google Chrome'],
      ['/Applications/Chromium.app/Contents/MacOS/Chromium', 'macOS Chromium'],
      ['/Applications/Brave Browser.app/Contents/MacOS/Brave Browser', 'macOS Brave'],
      ['/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge', 'macOS Edge'],
      ['/Applications/Arc.app/Contents/MacOS/Arc', 'macOS Arc'],
    ];
  } else if (platform === 'win32') {
    const pf = process.env.PROGRAMFILES || 'C:\\Program Files';
    const pf86 = process.env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)';
    const localAppData = process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local');
    paths = [
      [join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'), 'Windows Google Chrome'],
      [join(pf86, 'Google', 'Chrome', 'Application', 'chrome.exe'), 'Windows Google Chrome (x86)'],
      [join(localAppData, 'Google', 'Chrome', 'Application', 'chrome.exe'), 'Windows Google Chrome (User)'],
      [join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe'), 'Windows Microsoft Edge'],
      [join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'), 'Windows Microsoft Edge (x86)'],
      [join(localAppData, 'Microsoft', 'Edge', 'Application', 'msedge.exe'), 'Windows Microsoft Edge (User)'],
      [join(pf, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'), 'Windows Brave'],
      [join(localAppData, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'), 'Windows Brave (User)'],
    ];
  } else {
    paths = [
      ['/usr/bin/chromium', 'Linux Chromium'],
      ['/usr/bin/chromium-browser', 'Linux Chromium'],
      ['/usr/bin/google-chrome', 'Linux Google Chrome'],
      ['/usr/bin/google-chrome-stable', 'Linux Google Chrome'],
      ['/usr/bin/brave-browser', 'Linux Brave'],
      ['/usr/bin/microsoft-edge', 'Linux Microsoft Edge'],
    ];
  }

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

async function tryLaunchAll(attempts, args, timeoutMs) {
  const errors = [];
  for (const attempt of attempts) {
    try {
      const browser = await chromium.launch({
        headless: true,
        timeout: timeoutMs,
        args,
        ...attempt.options,
      });
      browser.__unmakeSource = attempt.label;
      return { browser, errors };
    } catch (error) {
      errors.push(`${attempt.label}: ${String(error.message).split('\n')[0]}`);
    }
  }
  return { browser: null, errors };
}

export async function launchBrowser(extraArgsOrOptions = [], maybeOptions = {}) {
  let extraArgs = [];
  let opts = {};
  if (Array.isArray(extraArgsOrOptions)) {
    extraArgs = extraArgsOrOptions;
    opts = maybeOptions && typeof maybeOptions === 'object' ? maybeOptions : {};
  } else if (extraArgsOrOptions && typeof extraArgsOrOptions === 'object') {
    opts = extraArgsOrOptions;
    extraArgs = Array.isArray(opts.extraArgs) ? opts.extraArgs : [];
  }

  const {
    timeoutMs = 10000,
    gpuFallback = true,
    enableWebGpu = false,
    stealth = false,
    throwOnError = false,
  } = opts;

  const attempts = discoverBrowsers();
  const baseArgs = ['--use-gl=angle', '--enable-webgl', '--ignore-gpu-blocklist'];
  if (enableWebGpu) baseArgs.push('--enable-unsafe-webgpu');
  if (stealth === true) baseArgs.push('--disable-blink-features=AutomationControlled');
  const primaryArgs = [...baseArgs, ...extraArgs];

  const primary = await tryLaunchAll(attempts, primaryArgs, timeoutMs);
  if (primary.browser) {
    primary.browser.__unmakeGpuFallback = false;
    return primary.browser;
  }

  const allErrors = [...primary.errors];

  if (gpuFallback) {
    const fallbackArgs = [
      ...primaryArgs.filter((a) => !a.startsWith('--use-angle=')),
      '--use-angle=swiftshader',
      '--enable-unsafe-swiftshader',
    ];
    const fallback = await tryLaunchAll(attempts, fallbackArgs, timeoutMs);
    if (fallback.browser) {
      fallback.browser.__unmakeGpuFallback = true;
      return fallback.browser;
    }
    allErrors.push(...fallback.errors.map((e) => `[swiftshader] ${e}`));
  }

  const message = [
    'no Chromium-based browser could be launched.',
    ...allErrors.slice(0, 6),
    'Install one with: npx playwright-core install chromium',
  ].join('\n');

  if (throwOnError) {
    throw new Error(message);
  }
  return fail(message);
}
