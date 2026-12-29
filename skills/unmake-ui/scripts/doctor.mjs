#!/usr/bin/env node
// Runtime prerequisite check for unmake-ui v3.0 (by Pranav / @pranavk429).
// Aggregates ALL checks before exiting. Supports --url-only and --json flags.
import { execFileSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { launchBrowser } from './lib/browser.mjs';

const { values } = parseArgs({
  options: {
    'url-only': { type: 'boolean', default: false },
    json: { type: 'boolean', default: false },
    help: { type: 'boolean', short: 'h', default: false },
  },
});

if (values.help) {
  console.log(`Usage: node doctor.mjs [--url-only] [--json]

Checks runtime prerequisites for unmake-ui v3.0:
  - URL pipeline:   Node.js >= 20.9.0, playwright-core, sharp, pixelmatch, esbuild,
                    react, react-dom, typescript (dev), Chromium + headless WebGL2
  - Video pipeline: Python >= 3.9, numpy, scipy, pillow, ffmpeg, ffprobe
`);
  process.exit(0);
}

const SCRIPTS_DIR = dirname(fileURLToPath(import.meta.url));
const REQUIREMENTS_TXT = resolve(SCRIPTS_DIR, 'requirements.txt');

const checks = [];
const errors = [];
const warnings = [];

function recordCheck(group, name, ok, detail, { required = true } = {}) {
  checks.push({ group, name, ok, required, detail });
  if (!ok) {
    if (required) errors.push(`${name}: ${detail}`);
    else warnings.push(`${name}: ${detail}`);
  }
}

function checkNodeVersion(versionStr) {
  const [major = 0, minor = 0, patch = 0] = versionStr.split('.').map((n) => Number(n) || 0);
  const ok = major > 20 || (major === 20 && minor >= 9);
  return { ok, major, minor, patch };
}

function checkBin(bin, args) {
  try {
    const out = execFileSync(bin, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    return out.trim().split('\n')[0] || '';
  } catch {
    return null;
  }
}

function parsePythonVersion(verLine) {
  const m = /Python\s+(\d+)\.(\d+)(?:\.(\d+))?/i.exec(String(verLine || ''));
  if (!m) return null;
  const major = Number(m[1]);
  const minor = Number(m[2]);
  const patch = Number(m[3] || 0);
  return { major, minor, patch, ok: major > 3 || (major === 3 && minor >= 9) };
}

// 1. Node.js >= 20.9.0
const nodeCheck = checkNodeVersion(process.versions.node);
recordCheck(
  'url',
  'Node.js',
  nodeCheck.ok,
  nodeCheck.ok ? `${process.versions.node} (>=20.9.0)` : `${process.versions.node} (requires >=20.9.0)`,
);

// 2. Required npm packages
const requiredPackages = ['playwright-core', 'sharp', 'pixelmatch', 'esbuild', 'react', 'react-dom'];
const packageResults = {};
for (const pkg of requiredPackages) {
  try {
    await import(pkg);
    packageResults[pkg] = { ok: true };
    recordCheck('url', pkg, true, 'installed');
  } catch (error) {
    packageResults[pkg] = { ok: false, error: error.message };
    recordCheck('url', pkg, false, `MISSING (${error.message})`);
  }
}

// 3. Dev npm packages
const devPackageResults = {};
try {
  await import('typescript');
  devPackageResults.typescript = { ok: true };
  recordCheck('url', 'typescript (dev)', true, 'installed', { required: false });
} catch (error) {
  devPackageResults.typescript = { ok: false, error: error.message };
  recordCheck('url', 'typescript (dev)', false, `not installed (${error.message})`, { required: false });
}

// 4. Chromium launch + headless WebGL2 context check
const browserReport = { ok: false, version: null, source: null, gpuFallback: false, error: null };
const webgl2Report = { ok: false, version: null, renderer: null, vendor: null, error: null };

let browser = null;
try {
  browser = await launchBrowser({ timeoutMs: 15000, gpuFallback: true, throwOnError: true });
  browserReport.ok = true;
  browserReport.version = browser.version();
  browserReport.source = browser.__unmakeSource || 'unknown';
  browserReport.gpuFallback = Boolean(browser.__unmakeGpuFallback);
  recordCheck(
    'url',
    'Chromium',
    true,
    `${browserReport.version} via ${browserReport.source}${browserReport.gpuFallback ? ' [swiftshader]' : ''}`,
  );

  try {
    const page = await browser.newPage();
    try {
      const glInfo = await page.evaluate(() => {
        const canvas = document.createElement('canvas');
        canvas.width = 16;
        canvas.height = 16;
        const gl = canvas.getContext('webgl2');
        if (!gl) return { ok: false, error: 'getContext("webgl2") returned null' };
        const dbg = gl.getExtension('WEBGL_debug_renderer_info');
        return {
          ok: true,
          version: gl.getParameter(gl.VERSION),
          renderer: dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER),
          vendor: dbg ? gl.getParameter(dbg.UNMASKED_VENDOR_WEBGL) : gl.getParameter(gl.VENDOR),
        };
      });
      Object.assign(webgl2Report, glInfo);
      recordCheck(
        'url',
        'Headless WebGL2',
        Boolean(glInfo.ok),
        glInfo.ok ? `${glInfo.renderer || glInfo.version}` : glInfo.error || 'unavailable',
      );
    } finally {
      await page.close();
    }
  } catch (error) {
    webgl2Report.error = error.message;
    recordCheck('url', 'Headless WebGL2', false, error.message);
  }
} catch (error) {
  browserReport.error = error.message;
  recordCheck('url', 'Chromium', false, error.message.split('\n')[0]);
  recordCheck('url', 'Headless WebGL2', false, 'skipped (Chromium unavailable)');
} finally {
  if (browser) await browser.close().catch(() => {});
}

// 5. Video/GIF Pipeline (unless --url-only)
const videoReport = { skipped: Boolean(values['url-only']), python: null, packages: null, ffmpeg: null, ffprobe: null };
if (!values['url-only']) {
  let pyBin = null;
  let pyLine = null;
  for (const candidate of ['python3', 'python']) {
    const line = checkBin(candidate, ['--version']);
    if (line && /^Python\s+3\./i.test(line)) {
      pyBin = candidate;
      pyLine = line;
      break;
    }
  }

  if (pyBin && pyLine) {
    const parsed = parsePythonVersion(pyLine);
    const pyOk = Boolean(parsed?.ok);
    videoReport.python = { bin: pyBin, version: pyLine, ok: pyOk };
    recordCheck('video', 'Python', pyOk, pyOk ? `${pyLine} (${pyBin}, >=3.9)` : `${pyLine} (requires >=3.9)`);
  } else {
    videoReport.python = { bin: null, version: null, ok: false };
    recordCheck('video', 'Python', false, 'MISSING (python3/python >=3.9 required)');
  }

  if (pyBin) {
    try {
      const pkgs = execFileSync(
        pyBin,
        [
          '-c',
          'import numpy, scipy, PIL; print(f"numpy {numpy.__version__}, scipy {scipy.__version__}, pillow {PIL.__version__}")',
        ],
        { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
      ).trim();
      videoReport.packages = { ok: true, detail: pkgs };
      recordCheck('video', 'Python packages', true, pkgs);
    } catch {
      const hint = `MISSING (run: pip install -r "${REQUIREMENTS_TXT}")`;
      videoReport.packages = { ok: false, detail: hint };
      recordCheck('video', 'Python packages', false, hint);
    }
  } else {
    videoReport.packages = { ok: false, detail: 'skipped (Python unavailable)' };
    recordCheck('video', 'Python packages', false, 'skipped (Python unavailable)');
  }

  for (const bin of ['ffmpeg', 'ffprobe']) {
    const line = checkBin(bin, ['-version']);
    videoReport[bin] = { ok: Boolean(line), version: line };
    recordCheck('video', bin, Boolean(line), line || 'MISSING (install FFmpeg)');
  }
}

const allOk = errors.length === 0;

if (values.json) {
  console.log(
    JSON.stringify(
      {
        ok: allOk,
        node: { version: process.versions.node, ok: nodeCheck.ok, required: '>=20.9.0' },
        packages: packageResults,
        devPackages: devPackageResults,
        browser: browserReport,
        webgl2: webgl2Report,
        video: videoReport,
        requirementsTxt: REQUIREMENTS_TXT,
        checks,
        errors,
        warnings,
      },
      null,
      2,
    ),
  );
  process.exit(allOk ? 0 : 1);
}

console.log('unmake-ui v4.0 doctor — by Pranav (@pranavk429)');
console.log('\n[URL & Verification Pipeline]');
for (const c of checks.filter((x) => x.group === 'url')) {
  const status = c.ok ? 'ok' : c.required ? 'FAIL' : 'WARN';
  console.log(`- ${c.name}: ${c.detail} (${status})`);
}

if (!values['url-only']) {
  console.log('\n[Video/GIF Analysis Pipeline]');
  for (const c of checks.filter((x) => x.group === 'video')) {
    const status = c.ok ? 'ok' : c.required ? 'FAIL' : 'WARN';
    console.log(`- ${c.name}: ${c.detail} (${status})`);
  }
}

if (warnings.length > 0) {
  console.log('\nWarnings:');
  for (const w of warnings) console.log(`  ! ${w}`);
}

if (!allOk) {
  console.error('\nDoctor found missing prerequisites:');
  for (const e of errors) console.error(`  x ${e}`);
  process.exit(1);
}

console.log('\nAll checks passed.');
