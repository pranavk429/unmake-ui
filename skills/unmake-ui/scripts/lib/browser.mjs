// Resilient Chromium discovery, Warm Persistent Browser Daemon (connectOverCDP),
// and isolated BrowserContext lifecycle for unmake-ui v4.0 (by Pranav / @pranavk429).
import { spawn } from 'node:child_process';
import { existsSync, readdirSync, rmSync } from 'node:fs';
import { mkdir, readFile, rm, unlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { fail, sleep } from './common.mjs';

const UID = typeof process.getuid === 'function' ? process.getuid() : 'user';
const DAEMON_STATE_PATH = join(tmpdir(), `unmake-ui-daemon-${UID}.json`);
const DAEMON_IDLE_MS = Number(process.env.UNMAKE_DAEMON_IDLE_MS) || 10 * 60 * 1000;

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
      [join(pf, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'), 'Windows Brave'],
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

export function findExecutablePath() {
  const envBin = process.env.UNMAKE_CHROMIUM || process.env.PW_CHROMIUM;
  if (envBin && existsSync(envBin)) return envBin;
  try {
    const pwExec = chromium.executablePath();
    if (pwExec && existsSync(pwExec)) return pwExec;
  } catch {
    // Fallback to cache/system
  }
  const cached = findCachedPlaywrightChromium();
  if (cached.length > 0) return cached[0].executablePath;
  const sys = findSystemBrowsers();
  if (sys.length > 0) return sys[0].executablePath;
  return null;
}

async function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

async function probeCdpPort(port, timeoutMs = 350) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: controller.signal });
    if (!resp.ok) return null;
    const data = await resp.json();
    if (data && typeof data.webSocketDebuggerUrl === 'string') {
      return {
        wsEndpoint: data.webSocketDebuggerUrl,
        browser: data.Browser || 'Chromium',
      };
    }
    return null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function readDaemonState() {
  if (!existsSync(DAEMON_STATE_PATH)) return null;
  try {
    const raw = JSON.parse(await readFile(DAEMON_STATE_PATH, 'utf8'));
    if (!raw || typeof raw.port !== 'number' || typeof raw.pid !== 'number') return null;
    return raw;
  } catch {
    return null;
  }
}

export async function getDaemonStatus() {
  const state = await readDaemonState();
  if (!state) return { running: false, port: null, pid: null, wsEndpoint: null };
  const probe = await probeCdpPort(state.port, 300);
  if (!probe) return { running: false, port: state.port, pid: state.pid, wsEndpoint: null };
  return {
    running: true,
    port: state.port,
    pid: state.pid,
    watchdogPid: state.watchdogPid || null,
    wsEndpoint: probe.wsEndpoint,
    browser: probe.browser,
    profileDir: state.profileDir || null,
  };
}

export async function shutdownDaemon() {
  const state = await readDaemonState();
  if (state) {
    for (const pid of [state.watchdogPid, state.pid]) {
      if (typeof pid === 'number' && pid > 1) {
        try {
          process.kill(pid, 'SIGTERM');
        } catch {
          // Process already exited
        }
      }
    }
    if (state.port) {
      const deadline = Date.now() + 2000;
      while (Date.now() < deadline) {
        const alive = await probeCdpPort(state.port, 150);
        if (!alive) break;
        await sleep(50);
      }
      if (typeof state.pid === 'number' && state.pid > 1) {
        try {
          process.kill(state.pid, 'SIGKILL');
        } catch {
          // Already gone
        }
      }
    }
    if (state.profileDir && state.profileDir.startsWith(tmpdir())) {
      await rm(state.profileDir, { recursive: true, force: true }).catch(() => {});
    }
  }
  await unlink(DAEMON_STATE_PATH).catch(() => {});
}

function spawnIdleWatchdog(chromePid, port, profileDir, statePath, idleMs) {
  const watchdogCode = `
    const fs = require('node:fs');
    const chromePid = ${chromePid};
    const port = ${port};
    const profileDir = ${JSON.stringify(profileDir)};
    const statePath = ${JSON.stringify(statePath)};
    const idleMs = ${Math.max(15000, idleMs)};
    let lastActive = Date.now();

    function cleanupAndExit() {
      try { process.kill(chromePid, 'SIGTERM'); } catch {}
      try { fs.rmSync(profileDir, { recursive: true, force: true }); } catch {}
      try { fs.unlinkSync(statePath); } catch {}
      process.exit(0);
    }

    async function check() {
      try {
        process.kill(chromePid, 0);
      } catch {
        try { fs.rmSync(profileDir, { recursive: true, force: true }); } catch {}
        try { fs.unlinkSync(statePath); } catch {}
        process.exit(0);
      }
      try {
        const res = await fetch('http://127.0.0.1:' + port + '/json/list');
        if (!res.ok) return cleanupAndExit();
        const targets = await res.json();
        const activePages = targets.filter((t) => t.type === 'page' && t.url && t.url !== 'about:blank');
        if (activePages.length > 0) {
          lastActive = Date.now();
        } else if (Date.now() - lastActive > idleMs) {
          return cleanupAndExit();
        }
      } catch {
        return cleanupAndExit();
      }
    }

    setInterval(check, 20000);
  `;
  const child = spawn(process.execPath, ['-e', watchdogCode], {
    detached: true,
    stdio: 'ignore',
  });
  child.unref();
  return child.pid;
}

export const DAEMON_BASE_ARGS = [
  '--headless=new',
  '--remote-debugging-address=127.0.0.1',
  '--no-first-run',
  '--no-default-browser-check',
  '--use-mock-keychain',
  '--password-store=basic',
  '--disable-background-networking',
  '--disable-renderer-backgrounding',
  '--use-gl=angle',
  '--enable-webgl',
  '--ignore-gpu-blocklist',
];

export function buildDaemonArgs(execPath, port, profileDir, { platform = process.platform, swiftshader = false } = {}) {
  const isHeadlessShell = /headless[_-]shell/i.test(String(execPath || ''));
  const args = DAEMON_BASE_ARGS.map((flag) => (flag === '--headless=new' && isHeadlessShell ? '--headless' : flag));
  if (platform === 'linux') {
    args.push('--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage', '--enable-unsafe-swiftshader');
    if (swiftshader || process.env.CI || !existsSync('/dev/dri')) {
      args.push('--use-angle=swiftshader');
    }
  } else if (swiftshader) {
    args.push('--use-angle=swiftshader', '--enable-unsafe-swiftshader');
  }
  args.push(`--remote-debugging-port=${port}`, `--user-data-dir=${profileDir}`, 'about:blank');
  return args;
}

async function spawnAndProbeDaemon(execPath, port, profileDir, swiftshader) {
  const args = buildDaemonArgs(execPath, port, profileDir, { swiftshader });
  const child = spawn(execPath, args, {
    detached: true,
    stdio: 'ignore',
  });
  let exited = false;
  child.once('exit', () => {
    exited = true;
  });
  child.unref();

  const deadline = Date.now() + 8000;
  let probe = null;
  while (Date.now() < deadline) {
    if (exited) break;
    probe = await probeCdpPort(port, 250);
    if (probe) break;
    await sleep(60);
  }
  if (!probe) {
    try {
      process.kill(child.pid, 'SIGKILL');
    } catch {}
    return null;
  }
  return { child, probe };
}

async function startDaemon() {
  const execPath = findExecutablePath();
  if (!execPath) return null;

  const port = await getFreePort();
  const profileDir = join(tmpdir(), `unmake-ui-profile-${UID}-${process.pid}-${Date.now()}`);
  await mkdir(profileDir, { recursive: true });

  let launched = await spawnAndProbeDaemon(execPath, port, profileDir, false);
  if (!launched) {
    launched = await spawnAndProbeDaemon(execPath, port, profileDir, true);
  }

  if (!launched) {
    rmSync(profileDir, { recursive: true, force: true });
    return null;
  }

  const { child, probe } = launched;
  const watchdogPid = spawnIdleWatchdog(child.pid, port, profileDir, DAEMON_STATE_PATH, DAEMON_IDLE_MS);
  const state = {
    pid: child.pid,
    watchdogPid,
    port,
    wsEndpoint: probe.wsEndpoint,
    profileDir,
    startedAt: Date.now(),
  };
  await writeFile(DAEMON_STATE_PATH, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
  return state;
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
  const baseArgs = [
    '--use-mock-keychain',
    '--password-store=basic',
    '--use-gl=angle',
    '--enable-webgl',
    '--ignore-gpu-blocklist',
  ];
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

  if (throwOnError) throw new Error(message);
  return fail(message);
}

/**
 * Acquires a fast isolated BrowserContext + Page.
 * Uses the warm 127.0.0.1 Chromium daemon (~30ms attach) unless ephemeral=true or UNMAKE_NO_DAEMON=1.
 */
export async function acquireBrowserContext({
  viewport = { width: 1440, height: 900 },
  deviceScaleFactor = 2,
  colorScheme,
  ephemeral = false,
  extraArgs = [],
} = {}) {
  const disableDaemon = Boolean(ephemeral || process.env.UNMAKE_NO_DAEMON === '1' || extraArgs.length > 0);
  const ctxOpts = {
    viewport,
    deviceScaleFactor,
    ...(colorScheme ? { colorScheme } : {}),
  };

  if (!disableDaemon) {
    let status = await getDaemonStatus();
    if (!status.running) {
      const started = await startDaemon();
      if (started) {
        status = { running: true, wsEndpoint: started.wsEndpoint, port: started.port, pid: started.pid };
      }
    }

    if (status.running && status.wsEndpoint) {
      try {
        const browser = await chromium.connectOverCDP(status.wsEndpoint, { timeout: 3000 });
        const context = await browser.newContext(ctxOpts);
        const page = await context.newPage();
        let released = false;
        return {
          browser,
          context,
          page,
          isDaemon: true,
          async release() {
            if (released) return;
            released = true;
            await context.close().catch(() => {});
            await browser.close().catch(() => {});
          },
        };
      } catch {
        // Stale daemon connection: fall through to ephemeral launch
      }
    }
  }

  const browser = await launchBrowser({ extraArgs });
  const context = await browser.newContext(ctxOpts);
  const page = await context.newPage();
  let released = false;
  return {
    browser,
    context,
    page,
    isDaemon: false,
    async release() {
      if (released) return;
      released = true;
      await context.close().catch(() => {});
      await browser.close().catch(() => {});
    },
  };
}
