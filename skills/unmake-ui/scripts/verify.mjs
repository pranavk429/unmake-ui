#!/usr/bin/env node
// Deterministic Frame-by-Frame (window.renderAt(t, params)), Strict TypeScript Compile Check,
// Foreground-Cropped Semantic Zone Diagnostics, Real Reduced-Motion Freeze Audit,
// Clock-Frozen Pointer/Keyboard/Multi-Instance Verifier for unmake-ui v3.0 (by Pranav / @pranavk429).
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, realpathSync, statSync } from 'node:fs';
import {
  copyFile,
  lstat,
  mkdir,
  readdir,
  readFile,
  realpath,
  rm,
  unlink,
  writeFile,
} from 'node:fs/promises';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs, promisify } from 'node:util';
import { launchBrowser } from './lib/browser.mjs';
import {
  assertContainedRealpath,
  fail,
  isPathContained,
  isPrivateHost,
  parseHttpUrl,
  parseSize,
  readJson,
  round,
  sleep,
  toInt,
  writeJson,
} from './lib/common.mjs';
import { buildNextFixes, compareImagePair, contactSheet, describeImage } from './lib/image.mjs';
import { ensureReactPreviewBundle, inspectReactPreviewSync, serveDirectory } from './lib/static-server.mjs';

const execFileAsync = promisify(execFile);
const SCRIPTS_DIR = dirname(fileURLToPath(import.meta.url));
const SCRIPTS_NODE_MODULES = resolve(SCRIPTS_DIR, 'node_modules');

const HELP = `Usage: node verify.mjs [<build-url> | --serve <dir>] [options]

Verifies a rebuilt UI component preview in Chromium (unmake-ui v3.0):
  1. Auto-bundles local React preview (--serve) & loads ?bare=1 clean stage.
  2. Runs strict TypeScript compilation check (tsc --noEmit --strict) on emitted .tsx files.
  3. Deterministic frame diffing via window.renderAt(t, params) against an explicit reference
     (--ref-video, --ref-url, or --ref-image) without fit:'fill' stretching.
  4. Foreground-cropped + contour-band zone diagnostics, sizeMismatch & aspectDelta blockers,
     real animated-video motion check, and ranked nextFixes[].
  5. Clock-frozen hover/press/5-point-sweep/drag probes, real 350ms prefers-reduced-motion freeze
     check, DOM control & keyboard (tab/switch/accordion/range) audit, and duplicate SVG ID check.

Options:
  --serve <dir>           Built-in ephemeral static server for <dir> (auto-bundles React, appends ?bare=1)
  --entry <file>          Entry HTML file when using --serve (default: preview.html)
  --selector <css>        Target component selector (must match 1 visible element if passed; auto-detects if omitted)
  --ref-url <dir>         Explicit reference URL artifacts dir (requires component.png)
  --ref-video <dir>       Explicit reference video artifacts dir (requires scene.json + extracted frames)
  --ref-image <png>       Explicit single reference PNG to compare against
  --times <csv>           Explicit timestamps in seconds for window.renderAt(t) (e.g. 0,0.25,0.5,1.0)
  --params <json>         Optional JSON object passed as 2nd arg to window.renderAt(t, params)
  --max-frames <n>        Max reference video frames to compare, 1..24 (default: 6; includes first & last)
  --viewport <WxH>        Viewport size (default: 1280x800)
  --out <dir>             Output directory (default: .uui/verify)
  --skip-typecheck        Skip strict TypeScript compilation check on .tsx files
  --sync-preview          Sync verification artifacts into <serveDir>/verification/ (default on when preview.html exists)
  --no-sync-preview       Disable syncing verification artifacts into <serveDir>/verification/
  --no-live               Skip live interaction & reduced-motion audit (never READY)
  --no-fail-exit          Exit 0 even when verdict is NOT READY (useful for automated loops)
  --strict                Exit nonzero unless verdict is READY (for CI)
  -h, --help              Show this help
`;

class CliError extends Error {
  constructor(message, code = 1) {
    super(message);
    this.code = code;
  }
}

function sha1(buf) {
  return createHash('sha1').update(buf).digest('hex');
}

function parseTimesCsv(raw) {
  const trimmed = String(raw).trim();
  if (!trimmed) fail('--times must not be empty');
  const parts = trimmed.split(',');
  const out = [];
  for (const part of parts) {
    const token = part.trim();
    if (!token) fail(`--times contains an empty value in "${raw}"`);
    const n = Number(token);
    if (!Number.isFinite(n) || n < 0) {
      fail(`--times must contain non-negative finite numbers, got "${token}"`);
    }
    out.push(n);
  }
  return out;
}

function pickVideoFrames(extracted, maxFrames) {
  const n = extracted.length;
  if (n <= maxFrames) return extracted.slice();
  if (maxFrames <= 1) return [extracted[0]];
  const indices = new Set([0, n - 1]);
  for (let i = 1; i < maxFrames - 1; i += 1) {
    const idx = Math.round((i * (n - 1)) / (maxFrames - 1));
    indices.add(idx);
  }
  return [...indices]
    .sort((a, b) => a - b)
    .map((idx) => extracted[idx]);
}

async function assertValidImageFile(filePath, label) {
  if (!existsSync(filePath)) fail(`${label} not found: ${filePath}`);
  let st;
  try {
    st = statSync(filePath);
  } catch (err) {
    fail(`cannot inspect ${label} (${filePath}): ${err.message}`);
  }
  if (!st.isFile() || st.size === 0) {
    fail(`${label} is empty or not a regular file: ${filePath}`);
  }
  try {
    const meta = await describeImage(filePath);
    if (!meta.width || !meta.height || meta.width <= 2 || meta.height <= 2) {
      fail(`${label} has invalid image dimensions (${meta.width}x${meta.height}): ${filePath}`);
    }
    return meta;
  } catch (err) {
    fail(`${label} is not a readable image (${filePath}): ${err.message}`);
  }
}

function extractSceneNodeText(node) {
  if (typeof node === 'string') return node;
  if (!node || typeof node !== 'object') return '';
  const parts = [];
  if (typeof node.text === 'string' && node.text.trim()) parts.push(node.text.trim());
  if (Array.isArray(node.children)) {
    for (const child of node.children) {
      const t = extractSceneNodeText(child);
      if (t) parts.push(t);
    }
  }
  return parts.join(' ').replace(/\s+/g, ' ').trim();
}

function collectTabsFromSceneTree(node, out = []) {
  if (!node || typeof node !== 'object') return out;
  const attrs = node.attrs && typeof node.attrs === 'object' ? node.attrs : {};
  const role = typeof attrs.role === 'string' ? attrs.role.trim().toLowerCase() : '';
  if (role === 'tab') {
    const text = extractSceneNodeText(node);
    const ariaLabel = typeof attrs['aria-label'] === 'string' ? attrs['aria-label'].trim() : '';
    const title = typeof attrs.title === 'string' ? attrs.title.trim() : '';
    const ariaSelRaw = attrs['aria-selected'];
    const ariaSelected =
      ariaSelRaw !== undefined && ariaSelRaw !== null ? String(ariaSelRaw).trim().toLowerCase() : null;
    out.push({
      tag: typeof node.tag === 'string' ? node.tag.toLowerCase() : null,
      label: text || ariaLabel || title || '',
      ariaSelected,
      source: 'scene.json',
    });
  }
  if (Array.isArray(node.children)) {
    for (const child of node.children) {
      if (child && typeof child === 'object') collectTabsFromSceneTree(child, out);
    }
  }
  return out;
}

function collectTabsFromBlueprint(blueprint) {
  const elements = Array.isArray(blueprint?.elements) ? blueprint.elements : [];
  const out = [];
  for (const el of elements) {
    const role = String(el?.role ?? el?.attrs?.role ?? '').trim().toLowerCase();
    if (role === 'tab') {
      const ariaSelRaw = el?.attrs?.['aria-selected'] ?? el?.['aria-selected'] ?? el?.ariaSelected ?? null;
      const ariaSelected =
        ariaSelRaw !== undefined && ariaSelRaw !== null ? String(ariaSelRaw).trim().toLowerCase() : null;
      const label = String(el?.text || el?.ariaLabel || el?.attrs?.['aria-label'] || '').trim();
      out.push({
        tag: typeof el?.tag === 'string' ? el.tag.toLowerCase() : null,
        label,
        ariaSelected,
        source: 'blueprint.json',
      });
    }
  }
  return out;
}

async function loadExpectedTabs(refUrlDir) {
  if (!refUrlDir) return [];
  const scenePath = join(refUrlDir, 'scene.json');
  if (existsSync(scenePath) && statSync(scenePath).isFile()) {
    try {
      const scene = JSON.parse(await readFile(scenePath, 'utf8'));
      const tabs = collectTabsFromSceneTree(scene?.tree ?? scene);
      if (tabs.length > 0) return tabs;
    } catch {
      // Optional scene.json fallback
    }
  }
  const bpPath = join(refUrlDir, 'blueprint.json');
  if (existsSync(bpPath) && statSync(bpPath).isFile()) {
    try {
      const bp = JSON.parse(await readFile(bpPath, 'utf8'));
      return collectTabsFromBlueprint(bp);
    } catch {
      return [];
    }
  }
  return [];
}

async function compareBuffersFast(bufA, bufB, hashA = null, hashB = null) {
  const hA = hashA ?? sha1(bufA);
  const hB = hashB ?? sha1(bufB);
  if (hA === hB) {
    return { identical: true, mae: 0, mismatchPercent: 0, sizeMismatch: false };
  }
  const m = await compareImagePair(bufA, bufB);
  return {
    identical: false,
    mae: m.mae,
    mismatchPercent: m.mismatchPercent,
    sizeMismatch: m.sizeMismatch,
  };
}

async function measureSequenceMotion(items) {
  if (items.length < 2) {
    return { maxMae: 0, maxMismatchPercent: 0, maxDiffFromFirstIdx: 0 };
  }
  let maxMae = 0;
  let maxMismatchPercent = 0;
  let maxDiffFromFirstMae = -1;
  let maxDiffFromFirstIdx = items.length - 1;

  const pairKeys = new Set();
  const pairs = [];
  for (let i = 1; i < items.length; i += 1) {
    const adjKey = `${i - 1}:${i}`;
    if (!pairKeys.has(adjKey)) {
      pairKeys.add(adjKey);
      pairs.push([i - 1, i]);
    }
    const firstKey = `0:${i}`;
    if (!pairKeys.has(firstKey)) {
      pairKeys.add(firstKey);
      pairs.push([0, i]);
    }
  }

  for (const [a, b] of pairs) {
    const diff = await compareBuffersFast(items[a].buf, items[b].buf, items[a].hash, items[b].hash);
    if (diff.mae > maxMae) maxMae = diff.mae;
    if (diff.mismatchPercent > maxMismatchPercent) maxMismatchPercent = diff.mismatchPercent;
    if (a === 0 && diff.mae > maxDiffFromFirstMae) {
      maxDiffFromFirstMae = diff.mae;
      maxDiffFromFirstIdx = b;
    }
  }

  return {
    maxMae: round(maxMae, 2),
    maxMismatchPercent: round(maxMismatchPercent, 2),
    maxDiffFromFirstIdx,
  };
}

const TS_SKIP_DIRS = new Set(['node_modules', 'verification', '.git', 'dist', 'build']);

function collectTsxFiles(dirPath, prefix = '', out = [], rootRealPath = null) {
  let realRoot;
  try {
    realRoot = rootRealPath || realpathSync(resolve(dirPath));
  } catch {
    return out;
  }
  let entries;
  try {
    entries = readdirSync(dirPath, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    const full = resolve(dirPath, entry.name);
    if (entry.isDirectory()) {
      if (TS_SKIP_DIRS.has(entry.name)) continue;
      collectTsxFiles(full, rel, out, realRoot);
      continue;
    }
    if (!entry.isFile() && !entry.isSymbolicLink()) continue;
    if (extname(entry.name).toLowerCase() === '.tsx') {
      if (entry.isSymbolicLink()) {
        let realTarget;
        try {
          realTarget = realpathSync(full);
        } catch {
          continue;
        }
        if (!isPathContained(realRoot, realTarget)) {
          // Skip symlinked .tsx files that escape the served directory.
          continue;
        }
        out.push({ abs: full, rel });
      } else {
        out.push({ abs: full, rel });
      }
    }
  }
  return out;
}

/**
 * Runs strict TypeScript compilation check on all .tsx files inside serveDirPath
 * using the local scripts/node_modules/.bin/tsc and a temporary tsconfig inside outDir.
 * Always reports an explicit `status`: PASS | FAIL | NOT_APPLICABLE | UNVERIFIED.
 */
async function runTypeScriptCompileCheck(serveDirPath, outDirPath) {
  const tsxEntries = collectTsxFiles(serveDirPath).sort((a, b) => a.rel.localeCompare(b.rel));
  const filesChecked = tsxEntries.map((f) => f.rel);

  if (tsxEntries.length === 0) {
    return {
      ran: false,
      passed: null,
      status: 'NOT_APPLICABLE',
      skipped: false,
      reason: 'No .tsx sources found in build directory',
      errorCount: 0,
      diagnostics: [],
      filesChecked: [],
    };
  }

  const tscBin = resolve(SCRIPTS_NODE_MODULES, '.bin', process.platform === 'win32' ? 'tsc.cmd' : 'tsc');
  const tscJs = resolve(SCRIPTS_NODE_MODULES, 'typescript', 'bin', 'tsc');
  if (!existsSync(tscBin) && !existsSync(tscJs)) {
    const msg = 'local TypeScript compiler (tsc) not found in scripts/node_modules';
    return {
      ran: false,
      passed: null,
      status: 'UNVERIFIED',
      skipped: false,
      reason: msg,
      errorCount: 0,
      diagnostics: [msg],
      filesChecked,
    };
  }

  await mkdir(outDirPath, { recursive: true });
  const stamp = `${process.pid}-${Date.now()}`;
  const tmpCssDts = resolve(outDirPath, `.uui-css-${stamp}.d.ts`);
  const tmpTsconfig = resolve(outDirPath, `.uui-tsconfig-${stamp}.json`);

  const tsconfigObj = {
    compilerOptions: {
      noEmit: true,
      strict: true,
      noUnusedLocals: true,
      noUnusedParameters: true,
      jsx: 'react-jsx',
      esModuleInterop: true,
      moduleResolution: 'bundler',
      module: 'esnext',
      target: 'es2022',
      lib: ['es2022', 'dom', 'dom.iterable'],
      skipLibCheck: true,
      baseUrl: SCRIPTS_NODE_MODULES,
      typeRoots: [resolve(SCRIPTS_NODE_MODULES, '@types')],
      paths: {
        react: ['@types/react/index.d.ts'],
        'react/jsx-runtime': ['@types/react/jsx-runtime.d.ts'],
        'react/jsx-dev-runtime': ['@types/react/jsx-dev-runtime.d.ts'],
        'react-dom': ['@types/react-dom/index.d.ts'],
        'react-dom/client': ['@types/react-dom/client.d.ts'],
      },
    },
    files: [tmpCssDts, ...tsxEntries.map((f) => f.abs)],
  };

  await writeFile(tmpCssDts, "declare module '*.css' {}\n", 'utf8');
  await writeFile(tmpTsconfig, `${JSON.stringify(tsconfigObj, null, 2)}\n`, 'utf8');

  try {
    const cmd = existsSync(tscBin) ? tscBin : process.execPath;
    const cmdArgs = existsSync(tscBin) ? ['-p', tmpTsconfig, '--pretty', 'false'] : [tscJs, '-p', tmpTsconfig, '--pretty', 'false'];
    await execFileAsync(cmd, cmdArgs, { maxBuffer: 4 * 1024 * 1024 });
    return {
      ran: true,
      passed: true,
      status: 'PASS',
      skipped: false,
      reason: null,
      errorCount: 0,
      diagnostics: [],
      filesChecked,
    };
  } catch (err) {
    const rawOut = `${err.stdout || ''}\n${err.stderr || ''}`.trim();
    const lines = rawOut
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l && /error TS\d+:/.test(l));
    const fallbackLines = lines.length
      ? lines
      : rawOut
          .split('\n')
          .map((l) => l.trim())
          .filter(Boolean);
    return {
      ran: true,
      passed: false,
      status: 'FAIL',
      skipped: false,
      reason: fallbackLines[0] || 'tsc reported errors',
      errorCount: Math.max(1, lines.length || fallbackLines.length),
      diagnostics: fallbackLines.slice(0, 20),
      filesChecked,
    };
  } finally {
    await unlink(tmpTsconfig).catch(() => {});
    await unlink(tmpCssDts).catch(() => {});
  }
}

/**
 * Checks local React preview consistency using static-server's inspect/ensure helpers.
 * Reports PASS | FAIL | NOT_APPLICABLE | UNVERIFIED, and rebuilds a stale bundle when possible.
 */
async function checkPreviewConsistency(serveDirPath) {
  const initial = inspectReactPreviewSync(serveDirPath);
  const isReactCandidate =
    Boolean(initial.hasEntry || initial.hasTsxSources || initial.hasBundle || initial.stale);

  if (!isReactCandidate) {
    return {
      status: 'NOT_APPLICABLE',
      observed: false,
      details: 'No .tsx sources, preview-entry.tsx, or preview.bundle.js (plain HTML/static target)',
      hasEntry: false,
      hasTsxSources: false,
      hasBundle: false,
      reason: 'not-react',
      error: null,
    };
  }

  if (!initial.hasEntry && !initial.hasTsxSources) {
    // Prebuilt bundle only: inspect staleness relative to other source files (js/css/jsx).
    if (initial.stale) {
      return {
        status: 'FAIL',
        observed: true,
        details: `preview.bundle.js is stale (${initial.reason}) and no preview-entry.tsx exists to rebuild it`,
        hasEntry: false,
        hasTsxSources: false,
        hasBundle: initial.hasBundle,
        reason: initial.reason,
        error: 'preview-entry.tsx is missing; cannot rebuild preview.bundle.js',
      };
    }
    return {
      status: 'PASS',
      observed: true,
      details: 'Prebuilt preview.bundle.js is present and current',
      hasEntry: false,
      hasTsxSources: false,
      hasBundle: initial.hasBundle,
      reason: 'ok',
      error: null,
    };
  }

  const res = await ensureReactPreviewBundle(serveDirPath);
  const failed =
    res.stale === true ||
    res.bundled === false ||
    ['no-entry', 'esbuild-error', 'esbuild-unavailable', 'esbuild-invalid', 'stale', 'stale-css', 'no-bundle'].includes(
      res.reason,
    );

  if (failed) {
    const why = res.reason || 'unknown';
    const detail = `Preview bundle ${why}${res.error ? `: ${String(res.error).split('\n')[0]}` : ''}`;
    return {
      status: 'FAIL',
      observed: true,
      details: detail,
      hasEntry: Boolean(res.hasEntry),
      hasTsxSources: Boolean(res.hasTsxSources),
      hasBundle: Boolean(res.hasBundle),
      reason: why,
      error: res.error || null,
      rebuilt: Boolean(res.rebuilt),
    };
  }

  return {
    status: 'PASS',
    observed: true,
    details: res.rebuilt
      ? 'Rebuilt preview.bundle.js from preview-entry.tsx; all React sources are current'
      : 'preview.bundle.js is present and newer than all React sources',
    hasEntry: Boolean(res.hasEntry),
    hasTsxSources: Boolean(res.hasTsxSources),
    hasBundle: Boolean(res.hasBundle),
    reason: 'ok',
    error: null,
    rebuilt: Boolean(res.rebuilt),
  };
}

function normalizeComparableText(value) {
  return String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function textsMatch(actual, expected) {
  const a = normalizeComparableText(actual);
  const e = normalizeComparableText(expected);
  if (!a || !e) return false;
  if (a === e) return true;
  const shorter = a.length <= e.length ? a : e;
  const longer = a.length <= e.length ? e : a;
  if (shorter.length >= 6 && longer.includes(shorter)) return true;
  const tokens = (s) => new Set(s.split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= 2));
  const at = tokens(a);
  const et = tokens(e);
  if (at.size === 0 || et.size === 0) return false;
  let inter = 0;
  for (const t of at) if (et.has(t)) inter += 1;
  const union = at.size + et.size - inter;
  return union > 0 && inter / union >= 0.6;
}

/** Mirrors capture-url.mjs parseTransformTranslation so direction signs compare consistently. */
function parseTransformMetrics(transformStr) {
  if (!transformStr || transformStr === 'none') {
    return { tx: 0, ty: 0, rotateXDeg: 0, rotateYDeg: 0, is3d: false };
  }
  const m3d = /^matrix3d\(([^)]+)\)$/.exec(transformStr.trim());
  if (m3d) {
    const vals = m3d[1].split(',').map((s) => Number(s.trim()));
    if (vals.length === 16) {
      const tx = Number.isFinite(vals[12]) ? vals[12] : 0;
      const ty = Number.isFinite(vals[13]) ? vals[13] : 0;
      const rotateYDeg =
        Number.isFinite(vals[0]) && Number.isFinite(vals[8])
          ? (Math.atan2(vals[8], vals[0]) * 180) / Math.PI
          : 0;
      const sinX = Number.isFinite(vals[6]) ? vals[6] : 0;
      const cosXApprox = Math.hypot(
        Number.isFinite(vals[2]) ? vals[2] : 0,
        Number.isFinite(vals[10]) ? vals[10] : 0,
      );
      const rotateXDeg = (Math.atan2(sinX, cosXApprox) * 180) / Math.PI;
      return { tx, ty, rotateXDeg, rotateYDeg, is3d: true };
    }
  }
  const m2d = /^matrix\(([^)]+)\)$/.exec(transformStr.trim());
  if (m2d) {
    const vals = m2d[1].split(',').map((s) => Number(s.trim()));
    if (vals.length === 6 && Number.isFinite(vals[4]) && Number.isFinite(vals[5])) {
      return { tx: vals[4], ty: vals[5], rotateXDeg: 0, rotateYDeg: 0, is3d: false };
    }
  }
  return { tx: 0, ty: 0, rotateXDeg: 0, rotateYDeg: 0, is3d: false };
}

function signOf(value, epsilon = 1e-4) {
  if (!Number.isFinite(value) || Math.abs(value) <= epsilon) return 0;
  return value > 0 ? 1 : -1;
}

async function readJsonIfExists(filePath) {
  if (!existsSync(filePath)) return null;
  try {
    return JSON.parse(await readFile(filePath, 'utf8'));
  } catch {
    return null;
  }
}

async function clickSelectorSafe(page, selector) {
  const loc = page.locator(selector).first();
  const clicked = await loc
    .click({ timeout: 1800, force: true })
    .then(() => true)
    .catch(() => false);
  if (clicked) return true;
  await page.evaluate((s) => {
    const el = document.querySelector(s);
    if (!el) return;
    if (typeof el.click === 'function') el.click();
    else el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
  }, selector);
  return false;
}

// ─── CLI ARGUMENT PARSING & STRICT VALIDATION ───
let parsedArgs;
try {
  parsedArgs = parseArgs({
    allowPositionals: true,
    options: {
      serve: { type: 'string' },
      entry: { type: 'string', default: 'preview.html' },
      selector: { type: 'string' },
      'ref-url': { type: 'string' },
      'ref-video': { type: 'string' },
      'ref-image': { type: 'string' },
      times: { type: 'string' },
      params: { type: 'string' },
      'max-frames': { type: 'string', default: '6' },
      viewport: { type: 'string', default: '1280x800' },
      out: { type: 'string', default: '.uui/verify' },
      'skip-typecheck': { type: 'boolean', default: false },
      'sync-preview': { type: 'boolean', default: false },
      'no-sync-preview': { type: 'boolean', default: false },
      'no-live': { type: 'boolean', default: false },
      'no-fail-exit': { type: 'boolean', default: false },
      strict: { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });
} catch (err) {
  fail(err.message);
}

const { values, positionals } = parsedArgs;

if (values.help) {
  console.log(HELP);
  process.exit(0);
}
if (!values.serve && positionals.length === 0) {
  console.log(HELP);
  process.exit(1);
}
if (values.serve !== undefined && !values.serve.trim()) {
  fail('--serve directory must not be empty');
}
if (values.serve && positionals.length > 0) {
  fail('ambiguous target: pass either --serve <dir> or a positional <build-url>, not both');
}
if (positionals.length > 1) {
  fail(`expected at most one <build-url> positional argument, got ${positionals.length}`);
}
if (!values.entry || !values.entry.trim()) {
  fail('--entry must not be empty');
}
if (!values.out || !values.out.trim()) {
  fail('--out must not be empty');
}
if (values.selector !== undefined && !values.selector.trim()) {
  fail('--selector must not be empty');
}

const viewportExplicit = process.argv.some(
  (arg) => arg === '--viewport' || arg.startsWith('--viewport='),
);
const viewport = parseSize(values.viewport, '--viewport');
if (viewport.width < 16 || viewport.height < 16) {
  fail(`--viewport dimensions must be at least 16x16, got "${values.viewport}"`);
}
const maxFrames = toInt(values['max-frames'], '--max-frames', 1, 24);
const outDir = resolve(values.out.trim());
const explicitSelector = values.selector !== undefined ? values.selector.trim() : null;
const explicitTimes = values.times !== undefined ? parseTimesCsv(values.times) : [];

let renderParams = {};
if (values.params !== undefined) {
  if (!values.params.trim()) fail('--params must be a valid JSON object');
  try {
    renderParams = JSON.parse(values.params);
  } catch (err) {
    fail(`--params must be valid JSON: ${err.message}`);
  }
  if (renderParams === null || typeof renderParams !== 'object' || Array.isArray(renderParams)) {
    fail('--params must be a JSON object');
  }
}

// Validate --serve directory and entry file before starting server or Chromium.
let serveDirPath = null;
if (values.serve) {
  serveDirPath = resolve(values.serve.trim());
  if (!existsSync(serveDirPath) || !statSync(serveDirPath).isDirectory()) {
    fail(`--serve directory not found: ${serveDirPath}`);
  }
  const entryRel = values.entry.trim().split(/[?#]/)[0].replace(/^\/+/, '');
  if (!entryRel) fail('--entry must specify a file path');
  const entryFull = resolve(serveDirPath, entryRel);
  if (!isPathContained(serveDirPath, entryFull)) {
    fail(`--entry escapes --serve directory: ${values.entry}`);
  }
  if (!existsSync(entryFull) || !statSync(entryFull).isFile()) {
    fail(`--serve entry file not found: ${entryFull}`);
  }
}

const positionalBuildUrl = !values.serve ? parseHttpUrl(positionals[0], 'Build URL') : null;

// ─── EXPLICIT REFERENCE VALIDATION (NO SILENT STALE AUTO-DISCOVERY) ───
if (values['ref-url'] !== undefined && !values['ref-url'].trim()) fail('--ref-url must not be empty');
if (values['ref-video'] !== undefined && !values['ref-video'].trim()) fail('--ref-video must not be empty');
if (values['ref-image'] !== undefined && !values['ref-image'].trim()) fail('--ref-image must not be empty');

const explicitRefFlags = [
  values['ref-url'] !== undefined ? '--ref-url' : null,
  values['ref-video'] !== undefined ? '--ref-video' : null,
  values['ref-image'] !== undefined ? '--ref-image' : null,
].filter(Boolean);

if (explicitRefFlags.length > 1) {
  fail(
    `ambiguous reference options (${explicitRefFlags.join(', ')}): pass at most one of --ref-url, --ref-video, or --ref-image`,
  );
}

let referenceMode = 'none';
let referenceSource = null;
let refUrlDir = null;
let refVideoDir = null;
let videoEndpointsIncluded = null;
const refPairs = [];

if (values['ref-image'] !== undefined) {
  referenceMode = 'image';
  const refImgPath = resolve(values['ref-image'].trim());
  await assertValidImageFile(refImgPath, '--ref-image');
  referenceSource = refImgPath;
  const tList = explicitTimes.length > 0 ? explicitTimes : [0];
  for (const t of tList) {
    refPairs.push({ label: `t=${round(t, 3)}s`, t, refImagePath: refImgPath });
  }
} else if (values['ref-video'] !== undefined) {
  referenceMode = 'video';
  refVideoDir = resolve(values['ref-video'].trim());
  if (!existsSync(refVideoDir) || !statSync(refVideoDir).isDirectory()) {
    fail(`--ref-video directory not found: ${refVideoDir}`);
  }
  const scenePath = join(refVideoDir, 'scene.json');
  if (!existsSync(scenePath) || !statSync(scenePath).isFile()) {
    fail(`--ref-video is missing scene.json: ${scenePath}`);
  }
  const scene = await readJson(scenePath, '--ref-video scene.json');
  if (!scene || typeof scene !== 'object' || !Array.isArray(scene.frames)) {
    fail(`--ref-video scene.json must contain a "frames" array: ${scenePath}`);
  }
  const extracted = [];
  for (let idx = 0; idx < scene.frames.length; idx += 1) {
    const row = scene.frames[idx];
    if (!row || row.file === null || row.file === undefined || row.file === '') continue;
    if (typeof row.file !== 'string') {
      fail(`--ref-video scene.json frames[${idx}].file must be a string`);
    }
    const tVal = Number(row.t);
    if (!Number.isFinite(tVal) || tVal < 0) {
      fail(`--ref-video scene.json frames[${idx}].t must be a non-negative finite number`);
    }
    const fullFramePath = resolve(refVideoDir, row.file);
    if (!isPathContained(refVideoDir, fullFramePath)) {
      fail(
        `--ref-video scene.json frames[${idx}].file escapes reference directory: ${row.file}`,
      );
    }
    let realFramePath = fullFramePath;
    if (existsSync(fullFramePath)) {
      try {
        realFramePath = await assertContainedRealpath(refVideoDir, row.file);
      } catch (err) {
        fail(
          `--ref-video scene.json frames[${idx}].file is invalid or escapes reference directory (${row.file}): ${err.message}`,
        );
      }
    }
    await assertValidImageFile(realFramePath, `--ref-video frame (${row.file})`);
    extracted.push({ id: row.id ?? idx, t: tVal, file: row.file, refImagePath: realFramePath, origIdx: idx });
  }
  if (extracted.length === 0) {
    fail(`--ref-video "${refVideoDir}" has no extracted reference frames in scene.json`);
  }
  extracted.sort((a, b) => (a.t !== b.t ? a.t - b.t : a.origIdx - b.origIdx));
  const picked = pickVideoFrames(extracted, maxFrames);
  videoEndpointsIncluded =
    extracted.length <= 1
      ? true
      : picked[0] === extracted[0] && picked[picked.length - 1] === extracted[extracted.length - 1];
  referenceSource = refVideoDir;
  for (const row of picked) {
    refPairs.push({
      label: `f=${row.id} t=${round(row.t, 3)}s`,
      t: row.t,
      refImagePath: row.refImagePath,
    });
  }
} else if (values['ref-url'] !== undefined) {
  referenceMode = 'url';
  refUrlDir = resolve(values['ref-url'].trim());
  if (!existsSync(refUrlDir) || !statSync(refUrlDir).isDirectory()) {
    fail(`--ref-url directory not found: ${refUrlDir}`);
  }
  const compPng = join(refUrlDir, 'component.png');
  await assertValidImageFile(compPng, '--ref-url component.png');
  referenceSource = refUrlDir;
  const tList = explicitTimes.length > 0 ? explicitTimes : [0];
  for (const t of tList) {
    refPairs.push({ label: t === 0 ? 'rest (t=0s)' : `t=${round(t, 3)}s`, t, refImagePath: compPng });
  }
}

if (!viewportExplicit && refPairs.length > 0) {
  let maxRefW = 0;
  let maxRefH = 0;
  for (const pair of refPairs) {
    try {
      const meta = await describeImage(pair.refImagePath);
      if (meta?.width > maxRefW) maxRefW = meta.width;
      if (meta?.height > maxRefH) maxRefH = meta.height;
    } catch {
      // ignore metadata lookup failures; already validated above
    }
  }
  if (maxRefW > viewport.width) {
    viewport.width = Math.min(2560, Math.ceil(maxRefW + 64));
  }
  if (maxRefH > viewport.height) {
    viewport.height = Math.min(2560, Math.ceil(maxRefH + 64));
  }
}

const expectedTabs = await loadExpectedTabs(refUrlDir);

// ─── REFERENCE BEHAVIORAL EVIDENCE (probe.json / blueprint.json) ───
const refProbe = refUrlDir ? await readJsonIfExists(join(refUrlDir, 'probe.json')) : null;
const refBlueprint = refUrlDir ? await readJsonIfExists(join(refUrlDir, 'blueprint.json')) : null;
const refBehavioralEvidence =
  refProbe && typeof refProbe.behavioralEvidence === 'object' && refProbe.behavioralEvidence
    ? refProbe.behavioralEvidence
    : {};
const refControlsList = Array.isArray(refBlueprint?.controls) ? refBlueprint.controls : [];
const refElementsList = Array.isArray(refBlueprint?.elements) ? refBlueprint.elements : [];

function findRefControl(kinds) {
  const wanted = Array.isArray(kinds) ? kinds : [kinds];
  return refControlsList.find((c) => c && wanted.includes(String(c.kind || '').toLowerCase())) || null;
}

function getRefAccordion() {
  const be = refBehavioralEvidence.accordion;
  const ctrl = findRefControl('accordion');
  if ((be && (be.items?.length || be.labels?.length)) || ctrl) {
    const source = be && (be.items?.length || be.labels?.length) ? 'probe.json' : 'blueprint.json';
    const base = be || ctrl || {};
    const items = Array.isArray(base.items) && base.items.length
      ? base.items
      : (Array.isArray(ctrl?.items) ? ctrl.items : []);
    const labels =
      Array.isArray(base.labels) && base.labels.length
        ? base.labels
        : items.map((it, i) => it?.label || `Section ${i + 1}`);
    if (items.length === 0 && labels.length === 0) return null;
    return {
      source,
      labels,
      items,
      allowMultiple:
        typeof base.allowMultiple === 'boolean'
          ? base.allowMultiple
          : typeof ctrl?.allowMultiple === 'boolean'
            ? ctrl.allowMultiple
            : null,
    };
  }
  return null;
}

function getRefStepper() {
  const be = refBehavioralEvidence.stepper;
  const ctrl = findRefControl('stepper');
  if ((be && String(be.kind || '').toLowerCase() === 'stepper') || ctrl) {
    const base = be || {};
    const merged = { ...(ctrl || {}), ...base, kind: 'stepper' };
    return { source: be ? 'probe.json' : 'blueprint.json', ...merged };
  }
  return null;
}

function getRefCheckboxes() {
  const be = refBehavioralEvidence.checkboxes;
  const ctrl = findRefControl(['checkbox-group', 'checkbox']);
  if ((be && (Number(be.count) > 0 || be.items?.length > 0)) || ctrl) {
    const source = be ? 'probe.json' : 'blueprint.json';
    const base = be || {};
    const items = Array.isArray(base.items) && base.items.length
      ? base.items
      : (Array.isArray(ctrl?.items) ? ctrl.items : []);
    const normalizedItems = items.map((it, i) => ({
      index: it?.index ?? i,
      id: it?.id ?? null,
      label: String(it?.label ?? ''),
      checked:
        typeof it?.checkedBefore === 'boolean'
          ? it.checkedBefore
          : typeof it?.checked === 'boolean'
            ? it.checked
            : false,
    }));
    const count =
      Number.isFinite(Number(base.count)) && Number(base.count) > 0
        ? Number(base.count)
        : normalizedItems.length ||
          (Number.isFinite(Number(ctrl?.count)) ? Number(ctrl.count) : null);
    const labels = normalizedItems.map((it) => it.label).filter(Boolean);
    return {
      source,
      count,
      items: normalizedItems,
      labels,
      labelTogglesInput:
        typeof base.labelTogglesInput === 'boolean' ? base.labelTogglesInput : null,
      hadLabels: Boolean(
        base.labelTogglesInput === true ||
          labels.length > 0 ||
          (Array.isArray(ctrl?.labels) && ctrl.labels.length > 0),
      ),
    };
  }
  return null;
}

function getRefRadio() {
  const be = refBehavioralEvidence.radiogroup;
  const ctrl = findRefControl('radiogroup');
  if ((be && (Number(be.count) > 0 || be.items?.length > 0)) || ctrl) {
    const source = be ? 'probe.json' : 'blueprint.json';
    const base = be || {};
    const items = Array.isArray(base.items) && base.items.length
      ? base.items
      : (Array.isArray(ctrl?.items) ? ctrl.items : []);
    const normalizedItems = items.map((it, i) => ({
      index: it?.index ?? i,
      label: String(it?.label ?? ''),
      checked: Boolean(it?.checked),
    }));
    let initialIndex = -1;
    if (base && Number.isFinite(Number(base.initialIndex))) {
      initialIndex = Number(base.initialIndex);
    } else {
      const foundIdx = normalizedItems.findIndex((it) => it.checked);
      if (foundIdx >= 0) initialIndex = foundIdx;
      else if (ctrl && Number.isFinite(Number(ctrl.activeIndex))) initialIndex = Number(ctrl.activeIndex);
    }
    return {
      source,
      count:
        Number.isFinite(Number(base.count)) && Number(base.count) > 0
          ? Number(base.count)
          : normalizedItems.length || null,
      items: normalizedItems,
      initialIndex,
      keyboardPattern: base.keyboardPattern || ctrl?.keyboardPattern || null,
    };
  }
  return null;
}

function getRefDropdown() {
  const be = refBehavioralEvidence.dropdown;
  const ctrl = findRefControl('dropdown');
  if ((be && (String(be.kind || '').toLowerCase() === 'dropdown' || be.itemCount > 0 || be.triggerLabel)) || ctrl) {
    const source = be ? 'probe.json' : 'blueprint.json';
    const base = be || {};
    const items = Array.isArray(base.items) && base.items.length
      ? base.items
      : (Array.isArray(ctrl?.items) ? ctrl.items : []);
    return {
      source,
      triggerLabel: base.triggerLabel || ctrl?.triggerLabel || ctrl?.labels?.[0] || '',
      itemCount: Number.isFinite(Number(base.itemCount))
        ? Number(base.itemCount)
        : items.length || (Number.isFinite(Number(ctrl?.itemCount)) ? Number(ctrl.itemCount) : 0),
      items,
      expandedBefore: typeof base.expandedBefore === 'boolean' ? base.expandedBefore : null,
    };
  }
  return null;
}

function getRefPointerRequirement() {
  const pe =
    refBehavioralEvidence.pointerEffect ||
    (refProbe && typeof refProbe.pointerEffect === 'object' ? refProbe.pointerEffect : null);
  const sweep = Array.isArray(refProbe?.pointerSweep) ? refProbe.pointerSweep : [];
  const sweepVaries = sweep.some((s) => s && s.transformVaries === true);
  let effect = String(pe?.kind || pe?.effect || pe?.pointerEffect || '').toLowerCase();
  if (!effect || effect === 'none') {
    const sweepEffect = sweep
      .map((s) => String(s?.pointerEffect || '').toLowerCase())
      .find((e) => e === 'tilt' || e === 'magnetic');
    if (sweepEffect) effect = sweepEffect;
  }
  const required = effect === 'tilt' || effect === 'magnetic' || sweepVaries;
  return { required, effect: effect || null, effectData: pe, sweepVaries, sweep };
}

// Detect whether the reference video actually changes across picked frames.
let refVideoChanges = null;
let refMotionMaxMae = null;
let refMotionMaxMismatchPercent = null;
let refMaxDiffFromFirstIdx = refPairs.length > 1 ? refPairs.length - 1 : 0;

if (referenceMode === 'video') {
  if (refPairs.length < 2) {
    refVideoChanges = false;
    refMotionMaxMae = 0;
    refMotionMaxMismatchPercent = 0;
  } else {
    const refBuffers = await Promise.all(
      refPairs.map(async (pair) => {
        const buf = await readFile(pair.refImagePath);
        return { buf, hash: sha1(buf) };
      }),
    );
    const refMotion = await measureSequenceMotion(refBuffers);
    refMotionMaxMae = refMotion.maxMae;
    refMotionMaxMismatchPercent = refMotion.maxMismatchPercent;
    refMaxDiffFromFirstIdx = refMotion.maxDiffFromFirstIdx;
    refVideoChanges = refMotionMaxMae >= 0.5 || refMotionMaxMismatchPercent >= 0.1;
  }
}

// Clear stale artifacts from any previous run before generating fresh ones.
await rm(join(outDir, 'frames'), { recursive: true, force: true });
await rm(join(outDir, 'diffs'), { recursive: true, force: true });
for (const staleFile of ['ref-0.png', 'build-0.png', 'comparison.png', 'live-probe.json']) {
  await rm(join(outDir, staleFile), { force: true });
}
await mkdir(join(outDir, 'frames'), { recursive: true });
await mkdir(join(outDir, 'diffs'), { recursive: true });

// ─── STRICT TYPESCRIPT COMPILATION CHECK ───
const serveHasTsx = Boolean(serveDirPath && collectTsxFiles(serveDirPath).length > 0);
let compileCheck = {
  ran: false,
  passed: null,
  status: 'NOT_APPLICABLE',
  skipped: false,
  reason: 'No .tsx sources to check',
  errorCount: 0,
  diagnostics: [],
  filesChecked: [],
};
if (serveDirPath && values['skip-typecheck']) {
  const tsxFiles = collectTsxFiles(serveDirPath)
    .map((f) => f.rel)
    .sort();
  if (tsxFiles.length > 0) {
    compileCheck = {
      ran: false,
      passed: null,
      status: 'SKIPPED',
      skipped: true,
      reason: 'Skipped via --skip-typecheck',
      errorCount: 0,
      diagnostics: [],
      filesChecked: tsxFiles,
    };
  } else {
    compileCheck = {
      ran: false,
      passed: null,
      status: 'NOT_APPLICABLE',
      skipped: false,
      reason: 'No .tsx sources found in build directory',
      errorCount: 0,
      diagnostics: [],
      filesChecked: [],
    };
  }
} else if (serveDirPath) {
  compileCheck = await runTypeScriptCompileCheck(serveDirPath, outDir);
} else {
  compileCheck = {
    ran: false,
    passed: null,
    status: 'UNVERIFIED',
    skipped: false,
    reason: 'No local --serve directory: TypeScript compilation not evaluated',
    errorCount: 0,
    diagnostics: [],
    filesChecked: [],
  };
}

let previewConsistency = {
  status: serveDirPath ? 'NOT_APPLICABLE' : 'UNVERIFIED',
  observed: false,
  details: serveDirPath
    ? 'Preview consistency not yet evaluated'
    : 'Remote/live URL build: local preview bundle consistency unavailable',
  reason: null,
  error: null,
};

// ─── BROWSER HELPERS ───
async function resolveTargetSelector(page, explicitSel, buildUrlHref) {
  if (explicitSel !== null) {
    const info = await page.evaluate((sel) => {
      let nodes;
      try {
        nodes = [...document.querySelectorAll(sel)];
      } catch (err) {
        return { error: `invalid CSS selector "${sel}": ${err.message}` };
      }
      if (nodes.length === 0) return { count: 0 };
      if (nodes.length > 1) return { count: nodes.length };
      const el = nodes[0];
      const st = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      const hidden = st.display === 'none' || st.visibility === 'hidden' || Number(st.opacity) === 0;
      return { count: 1, hidden, width: r.width, height: r.height };
    }, explicitSel);

    if (info.error) throw new CliError(info.error);
    if (info.count === 0) {
      throw new CliError(`--selector "${explicitSel}" matched no elements on ${buildUrlHref}`);
    }
    if (info.count > 1) {
      throw new CliError(`--selector "${explicitSel}" is ambiguous: matched ${info.count} elements on ${buildUrlHref}`);
    }
    if (info.hidden || info.width < 2 || info.height < 2) {
      throw new CliError(
        `--selector "${explicitSel}" matched an empty or hidden element (${Math.round(info.width)}x${Math.round(info.height)}) on ${buildUrlHref}`,
      );
    }
    return explicitSel;
  }

  return page.evaluate(() => {
    for (const candidate of ['[data-uui-target]', '[data-component]', 'canvas', 'main > *', '#app > *', 'body > *']) {
      const el = document.querySelector(candidate);
      if (el) {
        const st = getComputedStyle(el);
        const r = el.getBoundingClientRect();
        if (st.display !== 'none' && st.visibility !== 'hidden' && r.width >= 16 && r.height >= 16) {
          return candidate;
        }
      }
    }
    return 'body';
  });
}

async function getTargetClipSafe(page, sel, vp) {
  const loc = page.locator(sel).first();
  const box = await loc.boundingBox().catch(() => null);
  if (!box || box.width < 2 || box.height < 2) return null;
  const x = Math.max(0, Math.floor(box.x));
  const y = Math.max(0, Math.floor(box.y));
  const availW = vp.width - x;
  const availH = vp.height - y;
  if (availW < 2 || availH < 2 || box.x + box.width <= 0 || box.y + box.height <= 0) {
    return null;
  }
  const width = Math.min(availW, Math.ceil(box.width));
  const height = Math.min(availH, Math.ceil(box.height));
  if (width < 2 || height < 2) return null;
  return { clip: { x, y, width, height }, box };
}

async function getTargetClip(page, sel, vp, buildUrlHref) {
  const res = await getTargetClipSafe(page, sel, vp);
  if (!res) {
    throw new CliError(`target selector "${sel}" has empty or off-screen bounding box on ${buildUrlHref}`);
  }
  return res;
}

async function invokeRenderAt(page, t, params) {
  return page.evaluate(
    async ({ time, p }) => {
      try {
        await window.renderAt(time, p);
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        return { ok: true };
      } catch (err) {
        return { ok: false, error: String(err?.message || err) };
      }
    },
    { time: t, p: params },
  );
}

async function checkDuplicateSvgIds(page) {
  return page.evaluate(() => {
    const els = document.querySelectorAll('svg filter[id], svg clipPath[id], svg mask[id], svg linearGradient[id], svg radialGradient[id]');
    const counts = new Map();
    for (const el of els) {
      const id = el.getAttribute('id');
      if (!id) continue;
      counts.set(id, (counts.get(id) || 0) + 1);
    }
    const duplicates = [...counts.entries()].filter(([, c]) => c > 1).map(([id]) => id);
    return { totalSvgIds: counts.size, duplicates };
  });
}

async function readBuildTabState(page, sel) {
  return page.evaluate((targetSel) => {
    const root = document.querySelector(targetSel);
    if (!root) {
      return {
        tabs: [],
        focusedTabIdx: -1,
        selectedIndices: [],
        orientation: 'horizontal',
        rootText: '',
        panelStates: [],
      };
    }
    const rawTabs = root.matches('[role="tab"]') ? [root] : [...root.querySelectorAll('[role="tab"]')];
    const activeEl = document.activeElement;
    const tabs = [];

    for (let domIndex = 0; domIndex < rawTabs.length; domIndex += 1) {
      const el = rawTabs[domIndex];
      const st = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      const visible =
        st.display !== 'none' &&
        st.visibility !== 'hidden' &&
        Number(st.opacity) > 0.02 &&
        r.width >= 2 &&
        r.height >= 2;
      if (!visible) continue;
      const ariaSelRaw = el.getAttribute('aria-selected');
      const ariaSelected = ariaSelRaw !== null ? ariaSelRaw.trim().toLowerCase() : null;
      const href = el.tagName === 'A' ? el.getAttribute('href') : null;
      const label = (
        el.getAttribute('aria-label') ||
        el.innerText ||
        el.textContent ||
        el.getAttribute('title') ||
        ''
      )
        .replace(/\s+/g, ' ')
        .trim();
      tabs.push({
        index: tabs.length,
        domIndex,
        tag: el.tagName.toLowerCase(),
        label,
        ariaSelected,
        tabIndexAttr: el.getAttribute('tabindex'),
        disabled: Boolean(el.disabled || el.getAttribute('aria-disabled') === 'true'),
        isFocused: Boolean(activeEl && (activeEl === el || el.contains(activeEl))),
        ariaControls: el.getAttribute('aria-controls') || null,
        dataState:
          el.getAttribute('data-state') ||
          el.getAttribute('data-selected') ||
          el.getAttribute('data-active') ||
          null,
        href,
      });
    }

    const tablist = root.matches('[role="tablist"]')
      ? root
      : root.querySelector('[role="tablist"]') || rawTabs[0]?.closest('[role="tablist"]') || null;
    const orientation =
      (tablist?.getAttribute('aria-orientation') || 'horizontal').trim().toLowerCase() === 'vertical'
        ? 'vertical'
        : 'horizontal';

    const focusedTabIdx = tabs.findIndex((t) => t.isFocused);
    const selectedIndices = tabs.filter((t) => t.ariaSelected === 'true').map((t) => t.index);

    return {
      tabs,
      focusedTabIdx,
      selectedIndices,
      orientation,
    };
  }, sel);
}

function getTabLocator(page, sel, domIndex) {
  return page.locator(sel).first().locator('[role="tab"]').nth(domIndex);
}

async function runTabAudit(page, sel, vp, buildUrl, expectedList, { interactive, skipReason }) {
  const initialState = await readBuildTabState(page, sel);
  const foundTabs = initialState.tabs;

  if (expectedList.length === 0 && foundTabs.length < 2) {
    return null;
  }

  const failures = [];
  const expectedLabels = expectedList.map((t) => t.label).filter(Boolean);
  const expectedInitial = expectedList.find((t) => t.ariaSelected === 'true') || null;
  const foundLabels = foundTabs.map((t) => t.label);
  const enabledTabs = foundTabs.filter((t) => !t.disabled);

  const norm = (s) => String(s || '').trim().replace(/\s+/g, ' ').toLowerCase();
  const foundLabelSet = new Set(foundLabels.map(norm).filter(Boolean));
  const missingExpectedLabels = expectedLabels.filter((lbl) => !foundLabelSet.has(norm(lbl)));

  if (expectedLabels.length > 0 && missingExpectedLabels.length === expectedLabels.length) {
    failures.push(
      `tab labels completely mismatch reference: expected [${expectedLabels.join(', ')}], found [${foundLabels.join(', ')}]`,
    );
  }
  if (expectedList.length > 0 && foundTabs.length < expectedList.length) {
    failures.push(
      `expected at least ${expectedList.length} visible role="tab" control(s) from reference (${expectedList[0].source}), found ${foundTabs.length}`,
    );
  }
  if (expectedList.length >= 2 && enabledTabs.length < 2) {
    failures.push(`expected at least 2 enabled role="tab" controls, found ${enabledTabs.length}`);
  }
  if (initialState.selectedIndices.length > 1) {
    failures.push(
      `multiple role="tab" elements (${initialState.selectedIndices.length}) have aria-selected="true" simultaneously at rest`,
    );
  }
  if (expectedInitial && initialState.selectedIndices.length === 0 && foundTabs.length > 0) {
    failures.push(
      `reference has an initially selected tab (aria-selected="true"${expectedInitial.label ? `: "${expectedInitial.label}"` : ''}), but no role="tab" in build has aria-selected="true"`,
    );
  }

  const initialSelectedIndex =
    initialState.selectedIndices.length === 1
      ? initialState.selectedIndices[0]
      : foundTabs.findIndex((t) => t.dataState === 'active' || t.dataState === 'selected' || t.dataState === 'true');
  const activeStartIdx = initialSelectedIndex >= 0 ? initialSelectedIndex : 0;

  let clickTested = false;
  let clickPassed = null;
  let clickTargetLabel = null;
  let clickVisualChanged = null;
  let keyboardTested = false;
  let keyboardPassed = null;
  let keyboardMethod = null;
  let keyboardTargetLabel = null;
  let keyboardVisualChanged = null;
  let homeKeyTested = false;
  let homeKeyPassed = null;
  let interactionsSkippedReason = skipReason || null;

  if (interactive && enabledTabs.length >= 2) {
    const clipInfo = await getTargetClipSafe(page, sel, vp);
    const snapHash = async () => (clipInfo ? sha1(await page.screenshot({ clip: clipInfo.clip, type: 'png' })) : null);

    // 1. Click another enabled tab.
    const clickTarget = enabledTabs.find((t) => t.index !== activeStartIdx) || enabledTabs[0];
    clickTargetLabel = clickTarget.label || `#${clickTarget.index + 1}`;
    const isUnsafeExternalHref = (() => {
      if (!clickTarget.href || clickTarget.href.startsWith('#') || clickTarget.href.startsWith('javascript:')) {
        return false;
      }
      try {
        const u = new URL(clickTarget.href, buildUrl.href);
        return u.origin !== buildUrl.origin;
      } catch {
        return false;
      }
    })();

    if (isUnsafeExternalHref) {
      failures.push(`tab "${clickTargetLabel}" links off-origin (${clickTarget.href}) and cannot be safely clicked`);
      clickTested = true;
      clickPassed = false;
    } else {
      clickTested = true;
      const beforeClickHash = await snapHash();
      const targetLoc = getTabLocator(page, sel, clickTarget.domIndex);
      try {
        await targetLoc.click({ timeout: 3000 });
        await sleep(200);
      } catch (err) {
        failures.push(`clicking tab "${clickTargetLabel}" failed: ${String(err.message || err).split('\n')[0]}`);
        clickPassed = false;
      }

      if (clickPassed !== false) {
        const afterClick = await readBuildTabState(page, sel);
        const afterClickHash = await snapHash();
        clickVisualChanged = beforeClickHash !== null && afterClickHash !== null ? afterClickHash !== beforeClickHash : null;
        const clickExclusive =
          afterClick.selectedIndices.length === 1 &&
          afterClick.selectedIndices[0] === clickTarget.index &&
          (activeStartIdx === clickTarget.index || afterClick.tabs[activeStartIdx]?.ariaSelected !== 'true');

        if (clickExclusive) {
          clickPassed = true;
        } else {
          clickPassed = false;
          if (afterClick.selectedIndices.length > 1) {
            failures.push(
              `clicking tab "${clickTargetLabel}" left ${afterClick.selectedIndices.length} tabs with aria-selected="true"`,
            );
          } else {
            failures.push(
              `clicking tab "${clickTargetLabel}" did not set aria-selected="true" on that tab (selected indices: [${afterClick.selectedIndices.join(', ')}])`,
            );
          }
        }

        // 2. Test keyboard navigation (ArrowRight/Left, Home, Enter/Space).
        keyboardTested = true;
        const currentIdx = afterClick.selectedIndices.length === 1 ? afterClick.selectedIndices[0] : clickTarget.index;
        const currentTab = afterClick.tabs[currentIdx] || clickTarget;
        const currentLabel = currentTab.label || `#${currentIdx + 1}`;
        const beforeKeyHash = afterClickHash;

        let focusState = afterClick;
        if (focusState.focusedTabIdx !== currentIdx) {
          await getTabLocator(page, sel, currentTab.domIndex).focus().catch(() => {});
          await sleep(60);
          focusState = await readBuildTabState(page, sel);
        }

        if (focusState.focusedTabIdx !== currentIdx) {
          keyboardPassed = false;
          failures.push(`keyboard focus failed: role="tab" "${currentLabel}" is not keyboard-focusable`);
        } else {
          const isVertical = focusState.orientation === 'vertical';
          const isAtEnd = currentIdx >= focusState.tabs.length - 1;
          const arrowKeys = isVertical
            ? isAtEnd
              ? ['ArrowUp', 'ArrowDown']
              : ['ArrowDown', 'ArrowUp']
            : isAtEnd
              ? ['ArrowLeft', 'ArrowRight']
              : ['ArrowRight', 'ArrowLeft'];

          let arrowAttemptedSelection = false;
          let arrowFailureMsg = null;

          for (const key of arrowKeys) {
            await getTabLocator(page, sel, currentTab.domIndex).focus().catch(() => {});
            await sleep(40);
            await page.keyboard.press(key);
            await sleep(140);
            const afterArrow = await readBuildTabState(page, sel);

            const focusMovedToOtherTab =
              afterArrow.focusedTabIdx !== -1 && afterArrow.focusedTabIdx !== currentIdx;
            const selectedMovedToOtherTab =
              afterArrow.selectedIndices.length === 1 && afterArrow.selectedIndices[0] !== currentIdx;

            if (
              focusMovedToOtherTab &&
              afterArrow.selectedIndices.length === 1 &&
              afterArrow.selectedIndices[0] === afterArrow.focusedTabIdx
            ) {
              keyboardPassed = true;
              keyboardMethod = 'arrow-auto';
              keyboardTargetLabel =
                afterArrow.tabs[afterArrow.focusedTabIdx]?.label || `#${afterArrow.focusedTabIdx + 1}`;
              const afterKeyHash = await snapHash();
              keyboardVisualChanged = beforeKeyHash !== null && afterKeyHash !== null ? afterKeyHash !== beforeKeyHash : null;
              break;
            }

            if (focusMovedToOtherTab) {
              arrowAttemptedSelection = true;
              const focusedIdx = afterArrow.focusedTabIdx;
              const focusedLabel = afterArrow.tabs[focusedIdx]?.label || `#${focusedIdx + 1}`;
              await page.keyboard.press('Enter');
              await sleep(140);
              let afterAct = await readBuildTabState(page, sel);
              if (!(afterAct.selectedIndices.length === 1 && afterAct.selectedIndices[0] === focusedIdx)) {
                await page.keyboard.press(' ');
                await sleep(140);
                afterAct = await readBuildTabState(page, sel);
              }
              if (afterAct.selectedIndices.length === 1 && afterAct.selectedIndices[0] === focusedIdx) {
                keyboardPassed = true;
                keyboardMethod = 'arrow-manual';
                keyboardTargetLabel = focusedLabel;
                const afterKeyHash = await snapHash();
                keyboardVisualChanged = beforeKeyHash !== null && afterKeyHash !== null ? afterKeyHash !== beforeKeyHash : null;
              } else {
                keyboardPassed = false;
                arrowFailureMsg = `keyboard ${key} moved focus to tab "${focusedLabel}" but Enter/Space did not select it`;
              }
              break;
            }

            if (selectedMovedToOtherTab) {
              arrowAttemptedSelection = true;
              keyboardPassed = false;
              const selIdx = afterArrow.selectedIndices[0];
              arrowFailureMsg = `keyboard ${key} changed selection to tab "${afterArrow.tabs[selIdx]?.label || selIdx}" without moving focus to it`;
              break;
            }
          }

          if (!keyboardPassed && !arrowAttemptedSelection) {
            const tabKeys = isAtEnd ? ['Shift+Tab', 'Tab'] : ['Tab', 'Shift+Tab'];
            let tabMovedFocus = false;
            for (const tabKey of tabKeys) {
              await getTabLocator(page, sel, currentTab.domIndex).focus().catch(() => {});
              await sleep(40);
              await page.keyboard.press(tabKey);
              await sleep(120);
              const afterTab = await readBuildTabState(page, sel);
              if (afterTab.focusedTabIdx !== -1 && afterTab.focusedTabIdx !== currentIdx) {
                tabMovedFocus = true;
                const focusedIdx = afterTab.focusedTabIdx;
                const focusedLabel = afterTab.tabs[focusedIdx]?.label || `#${focusedIdx + 1}`;
                await page.keyboard.press('Enter');
                await sleep(140);
                let afterAct = await readBuildTabState(page, sel);
                if (!(afterAct.selectedIndices.length === 1 && afterAct.selectedIndices[0] === focusedIdx)) {
                  await page.keyboard.press(' ');
                  await sleep(140);
                  afterAct = await readBuildTabState(page, sel);
                }
                if (afterAct.selectedIndices.length === 1 && afterAct.selectedIndices[0] === focusedIdx) {
                  keyboardPassed = true;
                  keyboardMethod = 'tab-manual';
                  keyboardTargetLabel = focusedLabel;
                  const afterKeyHash = await snapHash();
                  keyboardVisualChanged = beforeKeyHash !== null && afterKeyHash !== null ? afterKeyHash !== beforeKeyHash : null;
                } else {
                  keyboardPassed = false;
                  failures.push(
                    `keyboard ${tabKey} moved focus to tab "${focusedLabel}" but Enter/Space did not select it`,
                  );
                }
                break;
              }
            }
            if (!tabMovedFocus) {
              keyboardPassed = false;
              failures.push(
                `keyboard navigation could not move focus from tab "${currentLabel}" to another tab (tried ${arrowKeys.join('/')} and Tab/Shift+Tab)`,
              );
            }
          } else if (arrowFailureMsg) {
            failures.push(arrowFailureMsg);
          }

          // Optional Home key test when keyboard passed and active tab isn't index 0
          if (keyboardPassed) {
            const postState = await readBuildTabState(page, sel);
            if (postState.focusedTabIdx > 0) {
              homeKeyTested = true;
              await page.keyboard.press('Home');
              await sleep(100);
              const afterHome = await readBuildTabState(page, sel);
              homeKeyPassed = afterHome.focusedTabIdx === 0 || afterHome.selectedIndices[0] === 0;
            }
          }
        }
      }
    }
  } else if (!interactive && !interactionsSkippedReason) {
    interactionsSkippedReason = 'interactive tab test not executed';
  }

  return {
    expectedSource: expectedList[0]?.source || (foundTabs.length >= 2 ? 'dom' : null),
    expectedCount: expectedList.length,
    expectedLabels,
    expectedInitialSelectedLabel: expectedInitial?.label || null,
    foundCount: foundTabs.length,
    foundLabels,
    missingExpectedLabels,
    initialSelectedIndex: initialSelectedIndex >= 0 ? initialSelectedIndex : -1,
    initialSelectedLabel: initialSelectedIndex >= 0 ? foundTabs[initialSelectedIndex]?.label || null : null,
    clickTested,
    clickPassed,
    clickTargetLabel,
    clickVisualChanged,
    keyboardTested,
    keyboardPassed,
    keyboardMethod,
    keyboardTargetLabel,
    keyboardVisualChanged,
    homeKeyTested,
    homeKeyPassed,
    interactionsSkippedReason,
    passed: failures.length === 0,
    failures,
  };
}

async function runSwitchAudit(page, sel) {
  const switches = await page.evaluate((targetSel) => {
    const root = document.querySelector(targetSel);
    if (!root) return [];
    const isRoot = root.matches('[role="switch"]');
    const raw = isRoot ? [root] : [...root.querySelectorAll('[role="switch"]')];
    const out = [];
    for (let domIndex = 0; domIndex < raw.length && out.length < 3; domIndex += 1) {
      const el = raw[domIndex];
      const st = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      if (st.display === 'none' || st.visibility === 'hidden' || Number(st.opacity) <= 0.02 || r.width < 2 || r.height < 2) {
        continue;
      }
      if (el.disabled || el.getAttribute('aria-disabled') === 'true') continue;
      out.push({
        domIndex,
        isRoot,
        label: (el.getAttribute('aria-label') || el.innerText || el.textContent || '').trim() || `switch#${domIndex + 1}`,
        ariaChecked: el.getAttribute('aria-checked'),
      });
    }
    return out;
  }, sel);

  if (switches.length === 0) return null;

  const failures = [];
  for (const sw of switches) {
    const loc = sw.isRoot
      ? page.locator(sel).first()
      : page.locator(sel).first().locator('[role="switch"]').nth(sw.domIndex);
    const before = await loc.getAttribute('aria-checked');
    try {
      await loc.click({ timeout: 2500 });
      await sleep(150);
    } catch (err) {
      failures.push(`clicking switch "${sw.label}" failed: ${String(err.message || err).split('\n')[0]}`);
      continue;
    }
    const afterClick = await loc.getAttribute('aria-checked');
    if (afterClick === before || (afterClick !== 'true' && afterClick !== 'false')) {
      failures.push(`clicking switch "${sw.label}" did not toggle aria-checked (was "${before}", got "${afterClick}")`);
      continue;
    }
    await loc.focus().catch(() => {});
    await sleep(40);
    await page.keyboard.press(' ');
    await sleep(150);
    let afterKey = await loc.getAttribute('aria-checked');
    if (afterKey === afterClick) {
      await page.keyboard.press('Enter');
      await sleep(150);
      afterKey = await loc.getAttribute('aria-checked');
    }
    if (afterKey === afterClick) {
      failures.push(`keyboard Space/Enter did not toggle switch "${sw.label}"`);
    }
  }

  return {
    testedCount: switches.length,
    keyboardTested: true,
    keyboardPassed: failures.length === 0,
    passed: failures.length === 0,
    failures,
  };
}

async function runAccordionAudit(page, sel, refAccordion = null) {
  const meta = await page.evaluate((targetSel) => {
    const isVisible = (el) => {
      if (!(el instanceof Element)) return false;
      const st = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      return (
        st.display !== 'none' &&
        st.visibility !== 'hidden' &&
        Number(st.opacity) > 0.02 &&
        r.width >= 2 &&
        r.height >= 2
      );
    };
    const isDecorativeSibling = (el) => {
      const tag = el.tagName.toLowerCase();
      if (tag === 'svg' || tag === 'i') return true;
      if (el.getAttribute('aria-hidden') === 'true' || el.getAttribute('role') === 'presentation') {
        return true;
      }
      if (tag === 'span' || tag === 'em') {
        const txt = (el.textContent || '').trim();
        if (!txt) return true;
        if (
          txt.length <= 3 &&
          /^[\s\u25B2\u25BC\u25BE\u25B8\u25B4\u25B6\u25C0\u2190-\u21FF+\-−–—×✕✖▾▸▴◂●○]+$/.test(txt)
        ) {
          return true;
        }
      }
      return false;
    };
    const resolvePanel = (el) => {
      const cid = el.getAttribute('aria-controls');
      if (cid) {
        try {
          const p = document.getElementById(cid);
          if (p) return p;
        } catch {}
      }
      if (el.tagName === 'SUMMARY' && el.parentElement?.tagName === 'DETAILS') {
        return (
          [...el.parentElement.children].find(
            (c) => c !== el && c.tagName !== 'SUMMARY',
          ) || el.parentElement
        );
      }
      let sib = el.nextElementSibling;
      while (sib) {
        const tag = sib.tagName.toLowerCase();
        if (tag === 'script' || tag === 'style' || isDecorativeSibling(sib)) {
          sib = sib.nextElementSibling;
          continue;
        }
        if (!sib.matches('button, summary, [aria-expanded]')) return sib;
        sib = sib.nextElementSibling;
      }
      const parent = el.parentElement;
      if (parent) {
        for (const c of parent.querySelectorAll(
          '[role="region"], [class*="panel"], [class*="content"], [class*="body"]',
        )) {
          if (c === el || el.contains(c) || c.contains(el)) continue;
          return c;
        }
      }
      return null;
    };
    const isDropdownTrigger = (el) => {
      const ha = (el.getAttribute('aria-haspopup') || '').toLowerCase();
      if (ha === 'menu' || ha === 'listbox' || ha === 'true') return true;
      const cid = el.getAttribute('aria-controls');
      if (cid) {
        try {
          const t = document.getElementById(cid);
          if (t && t.matches('[role="menu"], [role="listbox"]')) return true;
        } catch {}
      }
      return false;
    };
    const root = document.querySelector(targetSel);
    if (!root) return { triggers: [] };
    let raw = [
      ...root.querySelectorAll('button[aria-expanded], summary, [role="button"][aria-expanded]'),
    ];
    if (root.matches('button[aria-expanded], summary, [role="button"][aria-expanded]')) {
      raw.unshift(root);
    }
    raw = [...new Set(raw)];
    const triggers = [];
    for (const el of raw) {
      if (triggers.length >= 6) break;
      if (!isVisible(el)) continue;
      if (el.disabled || el.getAttribute('aria-disabled') === 'true') continue;
      if ((el.getAttribute('role') || '').toLowerCase() === 'combobox') continue;
      if (isDropdownTrigger(el)) continue;
      const idx = triggers.length;
      el.setAttribute('data-uui-vacc', String(idx));
      const expanded =
        el.getAttribute('aria-expanded') === 'true' ||
        (el.tagName === 'SUMMARY' &&
          el.parentElement?.tagName === 'DETAILS' &&
          el.parentElement.hasAttribute('open'));
      triggers.push({
        index: idx,
        label:
          (el.getAttribute('aria-label') || el.innerText || el.textContent || '')
            .replace(/\s+/g, ' ')
            .trim()
            .slice(0, 80) || `accordion#${idx + 1}`,
        expanded,
        panelFound: Boolean(resolvePanel(el)),
      });
    }
    return { triggers };
  }, sel);

  const expectedItems = Array.isArray(refAccordion?.items) ? refAccordion.items : [];
  const expectedLabels = Array.isArray(refAccordion?.labels) ? refAccordion.labels : [];
  const expectedCount = Math.max(expectedItems.length, expectedLabels.length);

  if (meta.triggers.length === 0) {
    if (refAccordion) {
      return {
        testedCount: 0,
        keyboardTested: false,
        keyboardPassed: null,
        expectedFromReference: true,
        referenceCompared: true,
        expectedCount,
        allowMultipleExpected: refAccordion.allowMultiple ?? null,
        items: [],
        failures: [
          `reference has accordion with ${expectedCount || 'multiple'} trigger(s), but build exposes no visible accordion buttons (button[aria-expanded] or summary)`,
        ],
        passed: false,
      };
    }
    return null;
  }

  const readStates = () =>
    page.evaluate((targetSel) => {
      const isDecorativeSibling = (el) => {
      const tag = el.tagName.toLowerCase();
      if (tag === 'svg' || tag === 'i') return true;
      if (el.getAttribute('aria-hidden') === 'true' || el.getAttribute('role') === 'presentation') {
        return true;
      }
      if (tag === 'span' || tag === 'em') {
        const txt = (el.textContent || '').trim();
        if (!txt) return true;
        if (
          txt.length <= 3 &&
          /^[\s\u25B2\u25BC\u25BE\u25B8\u25B4\u25B6\u25C0\u2190-\u21FF+\-−–—×✕✖▾▸▴◂●○]+$/.test(txt)
        ) {
          return true;
        }
      }
      return false;
    };
    const resolvePanel = (el) => {
        const cid = el.getAttribute('aria-controls');
        if (cid) {
          try {
            const p = document.getElementById(cid);
            if (p) return p;
          } catch {}
        }
        if (el.tagName === 'SUMMARY' && el.parentElement?.tagName === 'DETAILS') {
          return (
            [...el.parentElement.children].find(
              (c) => c !== el && c.tagName !== 'SUMMARY',
            ) || el.parentElement
          );
        }
        let sib = el.nextElementSibling;
        while (sib) {
          const tag = sib.tagName.toLowerCase();
          if (tag === 'script' || tag === 'style' || isDecorativeSibling(sib)) {
            sib = sib.nextElementSibling;
            continue;
          }
          if (!sib.matches('button, summary, [aria-expanded]')) return sib;
          sib = sib.nextElementSibling;
        }
        const parent = el.parentElement;
        if (parent) {
          for (const c of parent.querySelectorAll(
            '[role="region"], [class*="panel"], [class*="content"], [class*="body"]',
          )) {
            if (c === el || el.contains(c) || c.contains(el)) continue;
            return c;
          }
        }
        return null;
      };
      const root = document.querySelector(targetSel);
      if (!root) return [];
      return [...root.querySelectorAll('[data-uui-vacc]')].map((el) => {
        const idx = Number(el.getAttribute('data-uui-vacc'));
        const expanded =
          el.getAttribute('aria-expanded') === 'true' ||
          (el.tagName === 'SUMMARY' &&
            el.parentElement?.tagName === 'DETAILS' &&
            el.parentElement.hasAttribute('open'));
        const panel = resolvePanel(el);
        let panelVisible = false;
        if (panel && panel.hidden !== true) {
          const st = getComputedStyle(panel);
          const r = panel.getBoundingClientRect();
          panelVisible =
            st.display !== 'none' &&
            st.visibility !== 'hidden' &&
            Number(st.opacity) > 0.02 &&
            r.width >= 2 &&
            r.height >= 2;
        }
        return {
          idx,
          expanded,
          panelVisible,
          panelText: panel ? (panel.textContent || '').replace(/\s+/g, ' ').trim() : '',
        };
      });
    }, sel);

  const failures = [];
  const keyboardFailures = [];
  const initialStates = await readStates();
  const initialByIdx = new Map(initialStates.map((s) => [s.idx, s.expanded]));
  const locatorFor = (idx) => page.locator(`[data-uui-vacc="${idx}"]`).first();

  if (expectedCount > meta.triggers.length) {
    failures.push(
      `expected ${expectedCount} accordion trigger(s) from reference, found ${meta.triggers.length}`,
    );
  }

  // 1. Toggle + keyboard test every visible trigger (up to 6).
  for (const t of meta.triggers) {
    const loc = locatorFor(t.index);
    const beforeState = (await readStates()).find((s) => s.idx === t.index);
    const before = beforeState?.expanded;
    try {
      await loc.click({ timeout: 2500 });
    } catch (err) {
      failures.push(
        `clicking accordion button "${t.label}" failed: ${String(err.message || err).split('\n')[0]}`,
      );
      continue;
    }
    await sleep(130);
    const afterState = (await readStates()).find((s) => s.idx === t.index);
    if (!afterState || afterState.expanded === before) {
      failures.push(
        `clicking accordion button "${t.label}" did not toggle aria-expanded (stayed "${String(before)}")`,
      );
      continue;
    }
    let kbdOk = false;
    await loc.focus().catch(() => {});
    await sleep(30);
    await page.keyboard.press('Enter');
    await sleep(120);
    let kState = (await readStates()).find((s) => s.idx === t.index);
    if (kState && kState.expanded !== afterState.expanded) kbdOk = true;
    if (!kbdOk) {
      await page.keyboard.press(' ');
      await sleep(120);
      kState = (await readStates()).find((s) => s.idx === t.index);
      if (kState && kState.expanded !== afterState.expanded) kbdOk = true;
    }
    if (!kbdOk) {
      const msg = `keyboard Enter/Space did not toggle accordion button "${t.label}"`;
      failures.push(msg);
      keyboardFailures.push(msg);
    }
  }

  // 2. Reveal each panel's visible text and compare with reference answers.
  const answers = new Map();
  for (const t of meta.triggers) {
    let st = (await readStates()).find((s) => s.idx === t.index);
    if (!st?.expanded) {
      await clickSelectorSafe(page, `[data-uui-vacc="${t.index}"]`);
      await sleep(120);
      st = (await readStates()).find((s) => s.idx === t.index);
    }
    answers.set(t.index, {
      revealedText: st?.panelVisible ? st.panelText : '',
      panelVisible: Boolean(st?.panelVisible),
      expanded: Boolean(st?.expanded),
    });
  }

  // 3. Two different questions must not show the exact same non-empty answer
  //    unless the reference also had identical answers for them.
  if (meta.triggers.length >= 2) {
    for (let i = 0; i < meta.triggers.length; i += 1) {
      for (let j = i + 1; j < meta.triggers.length; j += 1) {
        if (
          normalizeComparableText(meta.triggers[i].label) ===
          normalizeComparableText(meta.triggers[j].label)
        ) {
          continue;
        }
        const a = normalizeComparableText(answers.get(meta.triggers[i].index)?.revealedText);
        const b = normalizeComparableText(answers.get(meta.triggers[j].index)?.revealedText);
        if (!a || a !== b) continue;
        const refA = normalizeComparableText(expectedItems[i]?.content);
        const refB = normalizeComparableText(expectedItems[j]?.content);
        const referenceAlsoSame = Boolean(refA && refB && refA === refB);
        if (!referenceAlsoSame) {
          failures.push(
            `accordion questions "${meta.triggers[i].label}" and "${meta.triggers[j].label}" both reveal identical answer text "${a.slice(0, 70)}" (shared/wrong panel content)`,
          );
        }
      }
    }
  }

  // 4. Reference answer comparison (per question index).
  if (expectedItems.length > 0) {
    for (let i = 0; i < meta.triggers.length; i += 1) {
      const expected = expectedItems[i]?.content ?? expectedItems[i]?.answer ?? '';
      if (!String(expected).trim()) continue;
      const actual = answers.get(i)?.revealedText || '';
      const label = meta.triggers[i].label;
      if (!String(actual).trim()) {
        failures.push(
          `accordion question "${label}" revealed no visible panel content (expected reference answer "${String(expected).trim().slice(0, 70)}")`,
        );
        continue;
      }
      if (!textsMatch(actual, expected)) {
        const otherIdx = expectedItems.findIndex(
          (it, j) =>
            j !== i &&
            String(it?.content ?? it?.answer ?? '').trim() &&
            textsMatch(actual, it.content ?? it.answer),
        );
        if (otherIdx >= 0) {
          const otherLabel =
            expectedLabels[otherIdx] || expectedItems[otherIdx]?.label || `#${otherIdx + 1}`;
          failures.push(
            `accordion question "${label}" revealed the answer for question "${otherLabel}" instead of its own reference answer`,
          );
        } else {
          failures.push(
            `accordion question "${label}" revealed text that does not match reference answer (got "${String(actual).slice(0, 70)}", expected "${String(expected).trim().slice(0, 70)}")`,
          );
        }
      }
    }
  }

  // 5. allowMultiple reference check.
  let allowMultipleConfirmed = null;
  let singleOpenConfirmed = null;
  if (refAccordion?.allowMultiple === true && meta.triggers.length >= 2) {
    for (const idx of [0, 1]) {
      const st = (await readStates()).find((s) => s.idx === idx);
      if (st?.expanded) {
        await clickSelectorSafe(page, `[data-uui-vacc="${idx}"]`);
        await sleep(110);
      }
    }
    await clickSelectorSafe(page, '[data-uui-vacc="0"]');
    await sleep(130);
    const open0 = (await readStates()).find((s) => s.idx === 0)?.expanded === true;
    await clickSelectorSafe(page, '[data-uui-vacc="1"]');
    await sleep(130);
    const statesAfter = await readStates();
    const open0After = statesAfter.find((s) => s.idx === 0)?.expanded === true;
    const open1After = statesAfter.find((s) => s.idx === 1)?.expanded === true;
    allowMultipleConfirmed = open0 && open1After && open0After;
    if (!open0) {
      failures.push(
        `could not open accordion trigger "${meta.triggers[0].label}" during multi-open check`,
      );
    } else if (!open1After) {
      failures.push(
        `could not open accordion trigger "${meta.triggers[1].label}" during multi-open check`,
      );
    } else if (!open0After) {
      failures.push(
        'accordion closed panel 1 when opening panel 2, but reference allowed multiple panels open simultaneously',
      );
    }
  } else if (refAccordion?.allowMultiple === false && meta.triggers.length >= 2) {
    for (const idx of [0, 1]) {
      const st = (await readStates()).find((s) => s.idx === idx);
      if (st?.expanded) {
        await clickSelectorSafe(page, `[data-uui-vacc="${idx}"]`);
        await sleep(110);
      }
    }
    await clickSelectorSafe(page, '[data-uui-vacc="0"]');
    await sleep(130);
    const open0 = (await readStates()).find((s) => s.idx === 0)?.expanded === true;
    await clickSelectorSafe(page, '[data-uui-vacc="1"]');
    await sleep(130);
    const statesAfter = await readStates();
    const open0After = statesAfter.find((s) => s.idx === 0)?.expanded === true;
    const open1After = statesAfter.find((s) => s.idx === 1)?.expanded === true;
    singleOpenConfirmed = open0 && open1After && !open0After;
    if (!open0) {
      failures.push(
        `could not open accordion trigger "${meta.triggers[0].label}" during single-open check`,
      );
    } else if (!open1After) {
      failures.push(
        `could not open accordion trigger "${meta.triggers[1].label}" during single-open check`,
      );
    } else if (open0After) {
      failures.push(
        'accordion kept panel 1 open when opening panel 2, but reference allowed only one panel open at a time',
      );
    }
  }

  // 6. Restore initial expanded states.
  for (let pass = 0; pass < 3; pass += 1) {
    const states = await readStates();
    const mismatched = states.filter(
      (s) => (initialByIdx.get(s.idx) ?? false) !== s.expanded,
    );
    if (mismatched.length === 0) break;
    for (const m of mismatched) {
      await clickSelectorSafe(page, `[data-uui-vacc="${m.idx}"]`);
      await sleep(100);
    }
  }
  const restoredStates = await readStates();
  const restored = restoredStates.every(
    (s) => (initialByIdx.get(s.idx) ?? false) === s.expanded,
  );

  return {
    testedCount: meta.triggers.length,
    expectedCount,
    keyboardTested: meta.triggers.length > 0,
    keyboardPassed: keyboardFailures.length === 0,
    referenceCompared: Boolean(refAccordion),
    expectedAllowMultiple: refAccordion?.allowMultiple ?? null,
    allowMultipleConfirmed,
    singleOpenConfirmed,
    restored,
    items: meta.triggers.map((t) => ({
      index: t.index,
      label: t.label,
      expandedInitial: Boolean(initialByIdx.get(t.index)),
      revealedText: answers.get(t.index)?.revealedText || '',
      panelVisible: Boolean(answers.get(t.index)?.panelVisible),
      expectedAnswer: expectedItems[t.index]?.content ?? expectedItems[t.index]?.answer ?? null,
    })),
    passed: failures.length === 0,
    failures,
  };
}

async function runRangeAudit(page, sel) {
  const ranges = await page.evaluate((targetSel) => {
    const root = document.querySelector(targetSel);
    if (!root) return [];
    const isRoot = root.matches('input[type="range"]');
    const raw = isRoot ? [root] : [...root.querySelectorAll('input[type="range"]')];
    const out = [];
    for (let domIndex = 0; domIndex < raw.length && out.length < 2; domIndex += 1) {
      const el = raw[domIndex];
      const st = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      if (st.display === 'none' || st.visibility === 'hidden' || Number(st.opacity) <= 0.02 || r.width < 2 || r.height < 2) {
        continue;
      }
      if (el.disabled) continue;
      out.push({
        domIndex,
        isRoot,
        label: el.getAttribute('aria-label') || el.name || `range#${domIndex + 1}`,
      });
    }
    return out;
  }, sel);

  if (ranges.length === 0) return null;

  const failures = [];
  for (const rng of ranges) {
    const loc = rng.isRoot
      ? page.locator(sel).first()
      : page.locator(sel).first().locator('input[type="range"]').nth(rng.domIndex);
    const before = await loc.inputValue();
    await loc.focus().catch(() => {});
    await sleep(40);
    await page.keyboard.press('ArrowRight');
    await sleep(100);
    let after = await loc.inputValue();
    if (after === before) {
      await page.keyboard.press('ArrowLeft');
      await sleep(100);
      after = await loc.inputValue();
    }
    if (after === before) {
      // Vertical range sliders respond to ArrowUp/ArrowDown instead of ArrowLeft/ArrowRight.
      await loc.focus().catch(() => {});
      await sleep(30);
      await page.keyboard.press('ArrowUp');
      await sleep(100);
      after = await loc.inputValue();
    }
    if (after === before) {
      await page.keyboard.press('ArrowDown');
      await sleep(100);
      after = await loc.inputValue();
    }
    if (after === before) {
      failures.push(
        `keyboard ArrowRight/ArrowLeft/ArrowUp/ArrowDown did not change range input "${rng.label}" (stayed "${before}")`,
      );
    }
  }

  return {
    testedCount: ranges.length,
    keyboardTested: true,
    keyboardPassed: failures.length === 0,
    passed: failures.length === 0,
    failures,
  };
}

async function runPointerAudit(page, sel, viewport, refPointer) {
  if (!refPointer?.required) return null;
  const clipInfo = await getTargetClipSafe(page, sel, viewport);
  if (!clipInfo) {
    return {
      tested: false,
      referenceEffect: refPointer.effect || null,
      failures: ['could not locate target bounding box for pointer sweep audit'],
      passed: false,
    };
  }
  const { clip, box } = clipInfo;
  const effect = refPointer.effect || null;
  const pe = refPointer.effectData || {};
  const clampX = (x) => Math.min(viewport.width - 2, Math.max(2, Math.round(x)));
  const clampY = (y) => Math.min(viewport.height - 2, Math.max(2, Math.round(y)));
  const outside = (() => {
    if (box.x >= 18) return { x: clampX(box.x - 14), y: clampY(box.y + 6) };
    if (box.x + box.width <= viewport.width - 18) {
      return { x: clampX(box.x + box.width + 14), y: clampY(box.y + 6) };
    }
    if (box.y >= 18) return { x: clampX(box.x + 6), y: clampY(box.y - 14) };
    if (box.y + box.height <= viewport.height - 18) {
      return { x: clampX(box.x + 6), y: clampY(box.y + box.height + 14) };
    }
    return { x: 2, y: 2 };
  })();

  const readTransform = async () => {
    const raw = await page.evaluate((s) => {
      const el = document.querySelector(s);
      return el ? getComputedStyle(el).transform || 'none' : 'none';
    }, sel);
    return { raw, ...parseTransformMetrics(raw) };
  };
  const moveSample = async (fx, fy) => {
    const px = clampX(clip.x + clip.width * fx);
    const py = clampY(clip.y + clip.height * fy);
    await page.mouse.move(px, py, { steps: 5 });
    await sleep(110);
    return readTransform();
  };

  await page.mouse.move(outside.x, outside.y);
  await sleep(150);
  const rest = await readTransform();
  const left = await moveSample(0.2, 0.5);
  const right = await moveSample(0.8, 0.5);
  const top = await moveSample(0.5, 0.2);
  const bottom = await moveSample(0.5, 0.8);
  await page.mouse.move(outside.x, outside.y);
  await sleep(280);
  const reset = await readTransform();

  const failures = [];
  const tiltDeltaX = right.rotateYDeg - left.rotateYDeg;
  const tiltDeltaY = bottom.rotateXDeg - top.rotateXDeg;
  const magnetDeltaX = right.tx - left.tx;
  const magnetDeltaY = bottom.ty - top.ty;

  if (left.raw === right.raw) {
    failures.push(
      `pointer transform is identical at x=20% and x=80% (transform="${left.raw}"); frozen/static pointer response`,
    );
  }
  if (effect === 'tilt') {
    if (Math.abs(tiltDeltaX) < 0.05 && Math.abs(tiltDeltaY) < 0.05 && left.raw !== right.raw) {
      failures.push(
        `pointer tilt produced no measurable rotation change across sweep points (rotateY Δ=${round(tiltDeltaX, 2)}deg, rotateX Δ=${round(tiltDeltaY, 2)}deg)`,
      );
    }
  } else if (effect === 'magnetic') {
    if (Math.abs(magnetDeltaX) < 0.05 && Math.abs(magnetDeltaY) < 0.05 && left.raw !== right.raw) {
      failures.push(
        `pointer magnetic effect produced no measurable translation change across sweep points (tx Δ=${round(magnetDeltaX, 2)}px, ty Δ=${round(magnetDeltaY, 2)}px)`,
      );
    }
  }

  const refDirXFromPair = (pair, key, field) => {
    const p = pe[pair];
    const l = p?.left?.[field];
    const r = p?.right?.[field];
    if (Number.isFinite(Number(l)) && Number.isFinite(Number(r))) {
      return signOf(Number(r) - Number(l));
    }
    return signOf(Number(pe[key]) || 0);
  };
  const refDirYFromPair = (pair, key, field) => {
    const p = pe[pair];
    const t = p?.top?.[field];
    const b = p?.bottom?.[field];
    if (Number.isFinite(Number(t)) && Number.isFinite(Number(b))) {
      return signOf(Number(b) - Number(t));
    }
    return signOf(Number(pe[key]) || 0);
  };

  if (effect === 'tilt') {
    const refDirX = refDirXFromPair('horizontalPair', 'tiltDirX', 'rotateYDeg');
    const refDirY = refDirYFromPair('verticalPair', 'tiltDirY', 'rotateXDeg');
    if (refDirX !== 0) {
      const buildSign = signOf(tiltDeltaX, 0.05);
      if (buildSign === 0) {
        failures.push(
          `pointer tilt horizontal rotation did not change between 20% and 80% (expected sign ${refDirX}; rotateY Δ=${round(tiltDeltaX, 2)}deg)`,
        );
      } else if (buildSign !== refDirX) {
        failures.push(
          `pointer tilt direction mismatch: reference rotates horizontally with sign ${refDirX}, build rotateY Δ=${round(tiltDeltaX, 2)}deg (sign ${buildSign}, opposite direction)`,
        );
      }
    }
    if (refDirY !== 0) {
      const buildSign = signOf(tiltDeltaY, 0.05);
      if (buildSign === 0) {
        failures.push(
          `pointer tilt vertical rotation did not change between 20% and 80% (expected sign ${refDirY}; rotateX Δ=${round(tiltDeltaY, 2)}deg)`,
        );
      } else if (buildSign !== refDirY) {
        failures.push(
          `pointer tilt vertical direction mismatch: reference sign ${refDirY}, build rotateX Δ=${round(tiltDeltaY, 2)}deg (sign ${buildSign})`,
        );
      }
    }
  } else if (effect === 'magnetic') {
    const refDirX = refDirXFromPair('horizontalPair', 'magnetDirX', 'tx');
    const refDirY = refDirYFromPair('verticalPair', 'magnetDirY', 'ty');
    if (refDirX !== 0) {
      const buildSign = signOf(magnetDeltaX, 0.05);
      if (buildSign === 0) {
        failures.push(
          `pointer magnetic translation did not change between 20% and 80% (expected tx sign ${refDirX}; tx Δ=${round(magnetDeltaX, 2)}px)`,
        );
      } else if (buildSign !== refDirX) {
        failures.push(
          `pointer magnetic direction mismatch: reference translates horizontally with sign ${refDirX}, build tx Δ=${round(magnetDeltaX, 2)}px (sign ${buildSign}, opposite direction)`,
        );
      }
    }
    if (refDirY !== 0) {
      const buildSign = signOf(magnetDeltaY, 0.05);
      if (buildSign === 0) {
        failures.push(
          `pointer magnetic vertical translation did not change between 20% and 80% (expected ty sign ${refDirY}; ty Δ=${round(magnetDeltaY, 2)}px)`,
        );
      } else if (buildSign !== refDirY) {
        failures.push(
          `pointer magnetic vertical direction mismatch: reference sign ${refDirY}, build ty Δ=${round(magnetDeltaY, 2)}px (sign ${buildSign})`,
        );
      }
    }
  }

  const resetDx = reset.tx - rest.tx;
  const resetDy = reset.ty - rest.ty;
  const resetRotX = reset.rotateXDeg - rest.rotateXDeg;
  const resetRotY = reset.rotateYDeg - rest.rotateYDeg;
  const resetClean =
    reset.raw === rest.raw ||
    (Math.abs(resetDx) <= 1.5 &&
      Math.abs(resetDy) <= 1.5 &&
      Math.abs(resetRotX) <= 1.0 &&
      Math.abs(resetRotY) <= 1.0);
  if (!resetClean) {
    failures.push(
      `pointer effect did not reset after pointer moved outside the component (residual tx=${round(resetDx, 2)}px, ty=${round(resetDy, 2)}px, rotateX=${round(resetRotX, 2)}deg, rotateY=${round(resetRotY, 2)}deg)`,
    );
  }

  return {
    tested: true,
    referenceEffect: effect,
    sweepTransformVariesExpected: refPointer.sweepVaries === true,
    samples: {
      rest: { raw: rest.raw, tx: round(rest.tx, 2), ty: round(rest.ty, 2), rotateXDeg: round(rest.rotateXDeg, 2), rotateYDeg: round(rest.rotateYDeg, 2) },
      left: { raw: left.raw, tx: round(left.tx, 2), ty: round(left.ty, 2), rotateXDeg: round(left.rotateXDeg, 2), rotateYDeg: round(left.rotateYDeg, 2) },
      right: { raw: right.raw, tx: round(right.tx, 2), ty: round(right.ty, 2), rotateXDeg: round(right.rotateXDeg, 2), rotateYDeg: round(right.rotateYDeg, 2) },
      top: { raw: top.raw, tx: round(top.tx, 2), ty: round(top.ty, 2), rotateXDeg: round(top.rotateXDeg, 2), rotateYDeg: round(top.rotateYDeg, 2) },
      bottom: { raw: bottom.raw, tx: round(bottom.tx, 2), ty: round(bottom.ty, 2), rotateXDeg: round(bottom.rotateXDeg, 2), rotateYDeg: round(bottom.rotateYDeg, 2) },
      reset: { raw: reset.raw, tx: round(reset.tx, 2), ty: round(reset.ty, 2), rotateXDeg: round(reset.rotateXDeg, 2), rotateYDeg: round(reset.rotateYDeg, 2) },
    },
    deltas: {
      tiltDeltaX: round(tiltDeltaX, 2),
      tiltDeltaY: round(tiltDeltaY, 2),
      magnetDeltaX: round(magnetDeltaX, 2),
      magnetDeltaY: round(magnetDeltaY, 2),
    },
    resetClean,
    failures,
    passed: failures.length === 0,
  };
}

async function runStepperAudit(page, sel, refStepper = null) {
  const info = await page.evaluate(
    ({ targetSel }) => {
      const isVisible = (el) => {
        if (!(el instanceof Element)) return false;
        const st = getComputedStyle(el);
        const r = el.getBoundingClientRect();
        return (
          st.display !== 'none' &&
          st.visibility !== 'hidden' &&
          Number(st.opacity) > 0.02 &&
          r.width >= 2 &&
          r.height >= 2
        );
      };
      const root = document.querySelector(targetSel);
      if (!root) {
        return {
          found: false,
          outputCount: 0,
          hasTablist: false,
          tabCount: 0,
          radioCount: 0,
        };
      }
      const DEC = /^(?:[-−–—]\s*\d*\s*%?|decrease|decrement|minus|subtract|remove|lower)$/i;
      const INC = /^(?:\+\s*\d*\s*%?|increase|increment|plus|add|raise)$/i;
      const btns = [...root.querySelectorAll('button, [role="button"]')].filter(
        (b) =>
          isVisible(b) &&
          !b.disabled &&
          b.getAttribute('aria-disabled') !== 'true',
      );
      const matches = (b, re) => {
        const aria = (b.getAttribute('aria-label') || '').trim();
        const txt = (b.textContent || '').trim();
        return re.test(aria) || re.test(txt);
      };
      const outputs = [...root.querySelectorAll('output')].filter(isVisible);
      const nativeDisplays = [
        ...root.querySelectorAll('input[type="number"], [role="spinbutton"]'),
      ].filter(
        (el) =>
          isVisible(el) &&
          !el.disabled &&
          el.getAttribute('aria-disabled') !== 'true',
      );
      const allDisplays = [...outputs, ...nativeDisplays];
      let inc = btns.find((b) => matches(b, INC));
      let dec = btns.find((b) => matches(b, DEC));
      let display = allDisplays[0] || null;
      if (!display) {
        const cands = [
          ...root.querySelectorAll(
            'span, strong, b, em, div, p, code, kbd, [data-value], [aria-live], svg text',
          ),
        ].filter((el) => !el.closest('button') && !el.closest('output') && el.children.length === 0);
        for (const el of cands) {
          if (!isVisible(el) && el.tagName.toLowerCase() !== 'text') continue;
          const t = (el.textContent || '').trim();
          if (/^-?\d+(?:\.\d+)?\s*(?:%|[a-zA-Z]{1,4})?$/.test(t)) {
            display = el;
            break;
          }
        }
      }
      let usesRoot = false;
      if (!display && inc && dec && /\d/.test(root.textContent || '')) {
        display = root;
        usesRoot = true;
      }
      if (inc) inc.setAttribute('data-uui-vstep-inc', '1');
      if (dec) dec.setAttribute('data-uui-vstep-dec', '1');
      if (display && display !== root) display.setAttribute('data-uui-vstep-out', '1');
      const readVal = (el) => {
        if (!el) return '';
        const tag = el.tagName ? el.tagName.toLowerCase() : '';
        if (tag === 'input' || tag === 'textarea' || tag === 'select') {
          return String(el.value ?? '').trim();
        }
        if (el.getAttribute('role') === 'spinbutton') {
          const v = el.getAttribute('aria-valuenow') ?? el.value ?? el.textContent;
          return String(v ?? '').trim();
        }
        const txt = (el.textContent || '').replace(/\s+/g, ' ').trim();
        if (txt) return txt;
        return String(el.value ?? '').trim();
      };
      const hasTablist = Boolean(
        root.matches('[role="tablist"]') || root.querySelector('[role="tablist"]'),
      );
      return {
        found: Boolean(inc && dec && display),
        incFound: Boolean(inc),
        decFound: Boolean(dec),
        displayFound: Boolean(display),
        usesRoot,
        outputCount: allDisplays.length,
        hasTablist,
        tabCount: root.querySelectorAll('[role="tab"]').length,
        radioCount: root.querySelectorAll('[role="radio"], input[type="radio"]').length,
        initialText: display ? readVal(display) : '',
      };
    },
    { targetSel: sel },
  );

  if (!info.found) {
    if (!refStepper) return null;
    const refCount = refStepper.initialValue ?? refStepper.value ?? null;
    let msg;
    if (info.hasTablist || info.tabCount > 0) {
      msg = `reference is a numeric stepper${refCount !== null ? ` (initial value ${refCount})` : ''}, but build emitted role="tablist"/role="tab" (${info.tabCount} tabs, ${info.outputCount} <output>) instead of increment/decrement controls + numeric display`;
    } else if (info.radioCount > 0) {
      msg = `reference is a numeric stepper, but build emitted radio controls instead of increment/decrement controls + numeric display`;
    } else {
      msg = `reference is a numeric stepper, but build exposes no increment/decrement buttons and no <output>/numeric display (outputs=${info.outputCount})`;
    }
    return {
      tested: false,
      referenceCompared: true,
      outputCount: info.outputCount,
      incrementFound: Boolean(info.incFound),
      decrementFound: Boolean(info.decFound),
      failures: [msg],
      passed: false,
    };
  }

  const readValue = () =>
    page.evaluate(
      ({ targetSel, usesRoot }) => {
        const root = document.querySelector(targetSel);
        if (!root) return { text: '', num: null };
        let el = null;
        if (usesRoot) el = root;
        else
          el =
            document.querySelector('[data-uui-vstep-out="1"]') ||
            root.querySelector('output') ||
            root.querySelector('input[type="number"], [role="spinbutton"]');
        let text = '';
        if (el) {
          const tag = el.tagName ? el.tagName.toLowerCase() : '';
          if (tag === 'input' || tag === 'textarea' || tag === 'select') {
            text = String(el.value ?? '').trim();
          }
          if (!text) text = (el.textContent || '').replace(/\s+/g, ' ').trim();
          if (!text && (tag === 'output' || el.getAttribute('role') === 'spinbutton')) {
            text = String(el.value ?? el.getAttribute('aria-valuenow') ?? '').trim();
          }
        }
        if (!text) text = (root.innerText || root.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 400);
        const match = /(-?\d+(?:\.\d+)?)/.exec(text);
        return { text, num: match ? Number(match[1]) : null };
      },
      { targetSel: sel, usesRoot: info.usesRoot },
    );

  const failures = [];
  const initial = await readValue();
  if (initial.num === null) {
    failures.push(`stepper has no numeric value displayed (text="${initial.text}")`);
  }
  const refInitialValue = refStepper?.initialValue;
  if (
    initial.num !== null &&
    refInitialValue !== null &&
    refInitialValue !== undefined &&
    Number.isFinite(Number(refInitialValue)) &&
    Math.abs(initial.num - Number(refInitialValue)) > 1e-9
  ) {
    failures.push(
      `stepper initial value mismatch: reference ${refInitialValue}, build ${initial.num} (text="${initial.text}")`,
    );
  }
  await clickSelectorSafe(page, '[data-uui-vstep-inc="1"]');
  await sleep(150);
  const afterInc = await readValue();
  if (initial.num !== null) {
    if (afterInc.num === null) {
      failures.push('stepper increment removed/hid the numeric display');
    } else if (!(afterInc.num > initial.num)) {
      failures.push(
        `clicking stepper increment did not increase displayed numeric value (before ${initial.num}, after ${afterInc.num})`,
      );
    }
  }
  await clickSelectorSafe(page, '[data-uui-vstep-dec="1"]');
  await sleep(150);
  const afterDec = await readValue();
  if (afterInc.num !== null) {
    if (afterDec.num === null) {
      failures.push('stepper decrement removed/hid the numeric display');
    } else if (!(afterDec.num < afterInc.num)) {
      failures.push(
        `clicking stepper decrement did not decrease displayed numeric value (before ${afterInc.num}, after ${afterDec.num})`,
      );
    }
  }

  return {
    tested: true,
    referenceCompared: Boolean(refStepper),
    outputCount: info.outputCount,
    incrementFound: info.incFound,
    decrementFound: info.decFound,
    initialValue: initial.num,
    initialText: initial.text,
    afterIncrementValue: afterInc.num,
    afterIncrementText: afterInc.text,
    afterDecrementValue: afterDec.num,
    afterDecrementText: afterDec.text,
    referenceInitialValue: refStepper?.initialValue ?? refStepper?.value ?? null,
    failures,
    passed: failures.length === 0,
  };
}

async function runCheckboxAudit(page, sel, refCheckboxes = null) {
  const info = await page.evaluate((targetSel) => {
    const isVisible = (el) => {
      if (!(el instanceof Element)) return false;
      const st = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      return (
        st.display !== 'none' &&
        st.visibility !== 'hidden' &&
        Number(st.opacity) > 0.02 &&
        r.width >= 2 &&
        r.height >= 2
      );
    };
    const root = document.querySelector(targetSel);
    if (!root) return { items: [] };
    let raw = [...root.querySelectorAll('input[type="checkbox"], [role="checkbox"]')];
    if (root.matches('input[type="checkbox"], [role="checkbox"]')) raw.unshift(root);
    raw = [...new Set(raw)];
    const items = [];
    for (const el of raw) {
      let labelVisible = false;
      try {
        if (el.labels && [...el.labels].some(isVisible)) labelVisible = true;
      } catch {}
      if (!labelVisible && el.closest('label') && isVisible(el.closest('label'))) {
        labelVisible = true;
      }
      if (!labelVisible && el.id) {
        try {
          const l = document.querySelector(`label[for="${CSS.escape(el.id)}"]`);
          if (l && isVisible(l)) labelVisible = true;
        } catch {}
      }
      const visible = isVisible(el) || labelVisible;
      if (!visible) continue;
      const idx = items.length;
      el.setAttribute('data-uui-vcb', String(idx));
      const isInput = el.tagName.toLowerCase() === 'input';
      let inputLabelsLength = null;
      let associatedLabel = null;
      if (isInput) {
        try {
          inputLabelsLength = el.labels ? el.labels.length : 0;
        } catch {
          inputLabelsLength = 0;
        }
        if (el.labels && el.labels.length) associatedLabel = el.labels[0];
      }
      if (!associatedLabel) associatedLabel = el.closest('label') || null;
      if (!associatedLabel && el.id) {
        try {
          associatedLabel = document.querySelector(`label[for="${CSS.escape(el.id)}"]`);
        } catch {}
      }
      if (!associatedLabel && el.getAttribute('aria-labelledby')) {
        try {
          associatedLabel = document.getElementById(el.getAttribute('aria-labelledby'));
        } catch {}
      }
      let nearbyLabel = null;
      if (associatedLabel) {
        associatedLabel.setAttribute('data-uui-vcb-label', String(idx));
      } else {
        const parent = el.parentElement;
        if (parent) {
          nearbyLabel = [...parent.querySelectorAll('label')].find((l) => !l.contains(el)) || null;
          if (!nearbyLabel && parent.tagName.toLowerCase() === 'label') nearbyLabel = parent;
        }
        if (!nearbyLabel && el.previousElementSibling?.tagName === 'LABEL') nearbyLabel = el.previousElementSibling;
        if (!nearbyLabel && el.nextElementSibling?.tagName === 'LABEL') nearbyLabel = el.nextElementSibling;
        if (nearbyLabel) nearbyLabel.setAttribute('data-uui-vcb-nearby-label', String(idx));
      }
      const checked = isInput ? Boolean(el.checked) : el.getAttribute('aria-checked') === 'true';
      const disabled =
        Boolean(el.disabled) || el.getAttribute('aria-disabled') === 'true';
      items.push({
        index: idx,
        isInput,
        id: el.id || null,
        checked,
        disabled,
        inputLabelsLength,
        hasAssociatedLabel: Boolean(associatedLabel),
        hasNearbyLabel: Boolean(nearbyLabel),
        labelText:
          (associatedLabel
            ? associatedLabel.textContent || ''
            : nearbyLabel
              ? nearbyLabel.textContent || ''
              : el.getAttribute('aria-label') || el.textContent || ''
          )
            .replace(/\s+/g, ' ')
            .trim()
            .slice(0, 120),
      });
    }
    return { items };
  }, sel);

  const refItems = Array.isArray(refCheckboxes?.items) ? refCheckboxes.items : [];
  if (info.items.length === 0) {
    if (refCheckboxes) {
      const refCount = refCheckboxes.count ?? refItems.length ?? null;
      return {
        tested: false,
        referenceCompared: true,
        count: 0,
        initialStates: [],
        labelTested: false,
        independentToggleTested: false,
        labelFailures: [],
        failures: [
          `reference has ${refCount || 'multiple'} checkbox control(s), but build exposes 0 checkbox controls (input[type=checkbox] or role=checkbox)`,
        ],
        passed: false,
      };
    }
    return null;
  }

  const failures = [];
  const labelFailures = [];
  const addLabelFailure = (msg) => {
    failures.push(msg);
    labelFailures.push(msg);
  };
  const readStates = () =>
    page.evaluate((targetSel) => {
      const root = document.querySelector(targetSel);
      if (!root) return [];
      let els = [...root.querySelectorAll('[data-uui-vcb]')];
      if (root.matches('[data-uui-vcb]')) els.unshift(root);
      return els.map((el) => ({
        idx: Number(el.getAttribute('data-uui-vcb')),
        checked:
          el.tagName.toLowerCase() === 'input'
            ? Boolean(el.checked)
            : el.getAttribute('aria-checked') === 'true',
      }));
    }, sel);

  const buildInitial = info.items.map((it) => it.checked);
  if (refCheckboxes) {
    const refCount =
      refCheckboxes.count ?? (refItems.length > 0 ? refItems.length : null);
    if (refCount != null && info.items.length !== refCount) {
      failures.push(
        `checkbox count mismatch: reference ${refCount}, build ${info.items.length}`,
      );
    }
    if (refItems.length > 0 && refItems.length === buildInitial.length) {
      const refInitial = refItems.map((it) => Boolean(it.checked));
      if (refInitial.some((v, i) => v !== buildInitial[i])) {
        failures.push(
          `checkbox initial checked states mismatch: reference [${refInitial.join(', ')}], build [${buildInitial.join(', ')}]`,
        );
      }
    }
  }

  // Label association: when reference had labels, clicking the label must toggle checked state.
  const shouldTestLabels = Boolean(
    (refCheckboxes && (refCheckboxes.hadLabels || refCheckboxes.labelTogglesInput !== null)) ||
      info.items.some((it) => it.hasAssociatedLabel || it.hasNearbyLabel),
  );
  let labelTested = false;
  let labelTogglesInput = null;
  if (shouldTestLabels) {
    let allLabelsWorked = true;
    const maxItems = Math.min(info.items.length, 6);
    for (let i = 0; i < maxItems; i += 1) {
      const item = info.items[i];
      // Disabled checkboxes keep being counted/initial-state checked, but cannot be toggled.
      if (item.disabled) continue;
      const labelTag = await page.evaluate((idx) => {
        if (document.querySelector(`[data-uui-vcb-label="${idx}"]`)) {
          return { sel: `[data-uui-vcb-label="${idx}"]`, associated: true };
        }
        if (document.querySelector(`[data-uui-vcb-nearby-label="${idx}"]`)) {
          return { sel: `[data-uui-vcb-nearby-label="${idx}"]`, associated: false };
        }
        return null;
      }, item.index);
      if (!labelTag) {
        if (refCheckboxes?.hadLabels) {
          addLabelFailure(
            `checkbox "${item.labelText || `#${item.index + 1}`}" has no associated or nearby <label> element (input.labels.length=${item.inputLabelsLength})`,
          );
          allLabelsWorked = false;
        }
        continue;
      }
      labelTested = true;
      const beforeAll = await readStates();
      const before = beforeAll.find((s) => s.idx === item.index)?.checked;
      await clickSelectorSafe(page, labelTag.sel);
      await sleep(150);
      const afterAll = await readStates();
      const after = afterAll.find((s) => s.idx === item.index)?.checked;
      const changed = before !== after;
      const othersChanged = afterAll
        .filter((s) => s.idx !== item.index)
        .filter((s) => s.checked !== beforeAll.find((b) => b.idx === s.idx)?.checked)
        .map((s) => s.idx);
      if (!changed) {
        addLabelFailure(
          `clicking <label> for checkbox "${item.labelText || `#${item.index + 1}`}" did not toggle checked state (input.labels.length=${item.inputLabelsLength}, associated=${labelTag.associated})`,
        );
        allLabelsWorked = false;
      }
      if (othersChanged.length > 0) {
        addLabelFailure(
          `clicking <label> for checkbox #${item.index} unexpectedly changed checkbox(es) [${othersChanged.join(', ')}]`,
        );
        allLabelsWorked = false;
      }
      if (changed) {
        await clickSelectorSafe(page, labelTag.sel);
        await sleep(120);
      }
    }
    labelTogglesInput = labelTested ? allLabelsWorked : null;
  }

  // Independent toggling: toggling the first enabled checkbox must not alter any other checkbox.
  let independentToggleTested = false;
  let independentTogglePassed = null;
  const firstEnabledItem = info.items.find((it) => !it.disabled) || null;
  if (firstEnabledItem) {
    const targetIdx = firstEnabledItem.index;
    const before = await readStates();
    await page.evaluate(
      ({ targetSel, targetIdx }) => {
        const root = document.querySelector(targetSel);
        if (!root) return;
        const sel = `[data-uui-vcb="${targetIdx}"]`;
        const el = (root.matches(sel) ? root : null) || root.querySelector(sel);
        if (!el) return;
        if (typeof el.click === 'function') el.click();
        else el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
      },
      { targetSel: sel, targetIdx },
    );
    await sleep(150);
    const after = await readStates();
    independentToggleTested = true;
    const before0 = before.find((s) => s.idx === targetIdx)?.checked;
    const after0 = after.find((s) => s.idx === targetIdx)?.checked;
    const othersChanged = after
      .filter((s) => s.idx !== targetIdx)
      .filter((s) => s.checked !== before.find((b) => b.idx === s.idx)?.checked)
      .map((s) => s.idx);
    if (after0 === before0) {
      failures.push(
        `toggling checkbox "${firstEnabledItem.labelText || `#${targetIdx + 1}`}" directly did not change checked state`,
      );
    }
    if (othersChanged.length > 0) {
      failures.push(
        `toggling checkbox #${targetIdx} unexpectedly changed checkbox(es) [${othersChanged.join(', ')}] (non-independent group)`,
      );
    }
    independentTogglePassed = after0 !== before0 && othersChanged.length === 0;
    if (after0 !== before0) {
      await page.evaluate(
        ({ targetSel, targetIdx }) => {
          const root = document.querySelector(targetSel);
          if (!root) return;
          const sel = `[data-uui-vcb="${targetIdx}"]`;
          const el = (root.matches(sel) ? root : null) || root.querySelector(sel);
          el?.click?.();
        },
        { targetSel: sel, targetIdx },
      );
      await sleep(120);
    }
  }

  return {
    tested: true,
    referenceCompared: Boolean(refCheckboxes),
    count: info.items.length,
    expectedCount: refCheckboxes?.count ?? (refItems.length || null),
    initialStates: buildInitial,
    referenceInitialStates: refItems.length > 0 ? refItems.map((it) => Boolean(it.checked)) : null,
    items: info.items.map((it, i) => ({
      index: i,
      label: it.labelText,
      checkedInitial: buildInitial[i],
      inputLabelsLength: it.inputLabelsLength,
      hasAssociatedLabel: it.hasAssociatedLabel,
      hasNearbyLabel: it.hasNearbyLabel,
    })),
    labelTested,
    labelTogglesInput,
    labelFailures,
    independentToggleTested,
    independentTogglePassed,
    failures,
    passed: failures.length === 0,
  };
}

async function runRadioAudit(page, sel, refRadio = null) {
  const info = await page.evaluate((targetSel) => {
    const isVisible = (el) => {
      if (!(el instanceof Element)) return false;
      const st = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      return (
        st.display !== 'none' &&
        st.visibility !== 'hidden' &&
        Number(st.opacity) > 0.02 &&
        r.width >= 2 &&
        r.height >= 2
      );
    };
    const root = document.querySelector(targetSel);
    if (!root) {
      return {
        items: [],
        hasRadiogroup: false,
        inputCount: 0,
        roleRadioCount: 0,
        hasTablist: false,
        tabCount: 0,
        orientation: null,
      };
    }
    const visibleish = (el) =>
      isVisible(el) ||
      Boolean(el.closest('label') && isVisible(el.closest('label'))) ||
      Boolean(el.labels && [...el.labels].some(isVisible));
    let raw = [...root.querySelectorAll('[role="radio"], input[type="radio"]')];
    if (root.matches('[role="radio"], input[type="radio"]')) raw.unshift(root);
    raw = [...new Set(raw)];
    const items = [];
    for (const el of raw) {
      if (!visibleish(el)) continue;
      const idx = items.length;
      el.setAttribute('data-uui-vrad', String(idx));
      const isInput = el.tagName.toLowerCase() === 'input';
      let label = null;
      try {
        if (isInput && el.labels && el.labels.length) label = el.labels[0];
      } catch {}
      if (!label) label = el.closest('label') || null;
      if (!label && el.id) {
        try {
          label = document.querySelector(`label[for="${CSS.escape(el.id)}"]`);
        } catch {}
      }
      items.push({
        index: idx,
        isInput,
        id: el.id || null,
        name: el.getAttribute('name') || null,
        checked: isInput ? Boolean(el.checked) : el.getAttribute('aria-checked') === 'true',
        label:
          (label ? label.textContent || '' : el.getAttribute('aria-label') || el.textContent || '')
            .replace(/\s+/g, ' ')
            .trim()
            .slice(0, 80) || `Option ${idx + 1}`,
        disabled: Boolean(el.disabled || el.getAttribute('aria-disabled') === 'true'),
      });
    }
    const radiogroupEl = root.matches('[role="radiogroup"]')
      ? root
      : root.querySelector('[role="radiogroup"]') ||
        raw[0]?.closest('[role="radiogroup"], fieldset, form') ||
        null;
    const tablist = root.matches('[role="tablist"]') ? root : root.querySelector('[role="tablist"]');
    return {
      items,
      hasRadiogroup: Boolean(radiogroupEl),
      inputCount: items.filter((it) => it.isInput).length,
      roleRadioCount: items.filter((it) => !it.isInput).length,
      hasTablist: Boolean(tablist),
      tabCount: root.querySelectorAll('[role="tab"]').length,
      orientation: radiogroupEl?.getAttribute('aria-orientation') || null,
    };
  }, sel);

  if (info.items.length === 0) {
    if (refRadio) {
      const refCount = refRadio.count || refRadio.items?.length || null;
      const msg =
        info.hasTablist || info.tabCount > 0
          ? `reference is a radiogroup (${refCount || 'multiple'} options), but build emitted role="tablist"/role="tab" (${info.tabCount} tabs) instead of role="radiogroup"/radio controls`
          : `reference is a radiogroup (${refCount || 'multiple'} options), but build exposes 0 radio controls (input[type=radio] or role=radio)`;
      return {
        tested: false,
        referenceCompared: true,
        count: 0,
        items: [],
        failures: [msg],
        passed: false,
      };
    }
    return null;
  }

  const failures = [];
  const initialCheckedIdx = info.items.findIndex((it) => it.checked);
  if (refRadio) {
    if (info.inputCount === 0 && info.roleRadioCount > 0 && !info.hasRadiogroup) {
      failures.push('role="radio" controls are not wrapped in a role="radiogroup" container');
    }
    const refCount = refRadio.count || (refRadio.items?.length || null);
    if (refCount != null && info.items.length !== refCount) {
      failures.push(
        `radiogroup option count mismatch: reference ${refCount}, build ${info.items.length}`,
      );
    }
    const checkedIdxs = info.items.filter((it) => it.checked).map((it) => it.index);
    if (refRadio.initialIndex >= 0) {
      if (checkedIdxs.length === 0) {
        failures.push(
          `radiogroup has no initially checked radio (reference option #${refRadio.initialIndex + 1} is checked)`,
        );
      } else if (checkedIdxs.length > 1) {
        failures.push(
          `radiogroup has ${checkedIdxs.length} radios checked simultaneously at rest`,
        );
      } else if (checkedIdxs[0] !== refRadio.initialIndex) {
        failures.push(
          `radiogroup initial checked option mismatch: reference #${refRadio.initialIndex + 1}${refRadio.items?.[refRadio.initialIndex]?.label ? ` (${refRadio.items[refRadio.initialIndex].label})` : ''}, build #${checkedIdxs[0] + 1}${info.items[checkedIdxs[0]]?.label ? ` (${info.items[checkedIdxs[0]].label})` : ''}`,
        );
      }
    } else if (checkedIdxs.length > 1) {
      failures.push(
        `radiogroup has ${checkedIdxs.length} radios checked simultaneously at rest`,
      );
    }
  } else if (info.items.filter((it) => it.checked).length > 1) {
    failures.push('radiogroup has multiple radios checked simultaneously at rest');
  }

  const readStates = () =>
    page.evaluate((targetSel) => {
      const root = document.querySelector(targetSel);
      if (!root) return { states: [], focusedIdx: -1 };
      let els = [...root.querySelectorAll('[data-uui-vrad]')];
      if (root.matches('[data-uui-vrad]')) els.unshift(root);
      const states = els.map((el) => ({
        idx: Number(el.getAttribute('data-uui-vrad')),
        checked:
          el.tagName.toLowerCase() === 'input'
            ? Boolean(el.checked)
            : el.getAttribute('aria-checked') === 'true',
      }));
      const active = document.activeElement;
      let focusedIdx = -1;
      if (active) {
        for (const el of els) {
          if (el === active || el.contains(active)) {
            focusedIdx = Number(el.getAttribute('data-uui-vrad'));
            break;
          }
        }
      }
      return { states, focusedIdx };
    }, sel);

  const clickRadio = async (idx) => {
    await clickSelectorSafe(page, `[data-uui-vrad="${idx}"]`);
    await sleep(150);
  };

  let clickedIndex = null;
  let selectedAfterClick = null;
  let selectionExclusive = null;
  if (info.items.length >= 2) {
    const enabled = info.items.filter((it) => !it.disabled);
    const target =
      enabled.find((it) => !it.checked) ||
      enabled.find((it) => it.index !== initialCheckedIdx) ||
      enabled[0] ||
      info.items[0];
    clickedIndex = target.index;
    await clickRadio(clickedIndex);
    const after = await readStates();
    const checkedAfter = after.states.filter((s) => s.checked).map((s) => s.idx);
    selectionExclusive = checkedAfter.length === 1;
    selectedAfterClick = checkedAfter.length > 0 ? checkedAfter[0] : -1;
    if (!selectionExclusive) {
      failures.push(
        `clicking radio option "${target.label}" left ${checkedAfter.length} radios checked simultaneously (expected exclusive selection of 1: [${checkedAfter.join(', ')}])`,
      );
    } else if (checkedAfter[0] !== clickedIndex) {
      failures.push(
        `clicking radio option "${target.label}" did not select it (selected index ${checkedAfter[0]}, expected ${clickedIndex})`,
      );
    }
    if (initialCheckedIdx >= 0 && initialCheckedIdx !== clickedIndex) {
      await clickRadio(initialCheckedIdx);
    }
  }

  let keyboardTested = false;
  let keyboardPassed = null;
  let keyboardMethod = null;
  let keyboardTargetLabel = null;
  if (info.items.length >= 2) {
    keyboardTested = true;
    const cur = await readStates();
    let currentIdx = cur.states.find((s) => s.checked)?.idx;
    if (currentIdx === undefined || currentIdx < 0) currentIdx = initialCheckedIdx >= 0 ? initialCheckedIdx : 0;
    await page
      .locator(`[data-uui-vrad="${currentIdx}"]`)
      .first()
      .focus()
      .catch(() => {});
    await sleep(50);
    let postFocus = await readStates();
    if (postFocus.focusedIdx !== currentIdx) {
      await page.evaluate((idx) => {
        document.querySelector(`[data-uui-vrad="${idx}"]`)?.focus?.();
      }, currentIdx);
      await sleep(40);
      postFocus = await readStates();
    }
    if (postFocus.focusedIdx !== currentIdx) {
      keyboardPassed = false;
      failures.push(
        `keyboard focus failed: radio option "${info.items[currentIdx]?.label || currentIdx + 1}" is not keyboard-focusable`,
      );
    } else {
      const pattern = String(refRadio?.keyboardPattern || '').toLowerCase();
      const keys = pattern.includes('horizontal')
        ? ['ArrowRight', 'ArrowDown', 'ArrowLeft']
        : pattern.includes('vertical')
          ? ['ArrowDown', 'ArrowRight', 'ArrowUp']
          : ['ArrowRight', 'ArrowDown', 'ArrowLeft'];
      let passed = false;
      for (const key of keys) {
        await page.evaluate(
          ({ idx }) => {
            document.querySelector(`[data-uui-vrad="${idx}"]`)?.focus?.();
          },
          { idx: currentIdx },
        );
        await sleep(40);
        await page.keyboard.press(key);
        await sleep(140);
        const afterKey = await readStates();
        const checkedNow = afterKey.states.filter((s) => s.checked);
        const selectedIdx = checkedNow.length === 1 ? checkedNow[0].idx : -1;
        const movedSelection = selectedIdx >= 0 && selectedIdx !== currentIdx;
        const movedFocus = afterKey.focusedIdx >= 0 && afterKey.focusedIdx !== currentIdx;
        if (movedSelection && checkedNow.length === 1) {
          passed = true;
          keyboardMethod = `${key}-select`;
          keyboardTargetLabel = info.items[selectedIdx]?.label || `#${selectedIdx + 1}`;
          break;
        }
        if (movedFocus && checkedNow.length <= 1) {
          await page.keyboard.press(' ');
          await sleep(120);
          let afterAct = await readStates();
          let checkedAct = afterAct.states.filter((s) => s.checked);
          if (checkedAct.length === 1 && checkedAct[0].idx === afterKey.focusedIdx) {
            passed = true;
            keyboardMethod = `${key}+Space`;
            keyboardTargetLabel =
              info.items[afterKey.focusedIdx]?.label || `#${afterKey.focusedIdx + 1}`;
            break;
          }
          await page.keyboard.press('Enter');
          await sleep(120);
          afterAct = await readStates();
          checkedAct = afterAct.states.filter((s) => s.checked);
          if (checkedAct.length === 1 && checkedAct[0].idx === afterKey.focusedIdx) {
            passed = true;
            keyboardMethod = `${key}+Enter`;
            keyboardTargetLabel =
              info.items[afterKey.focusedIdx]?.label || `#${afterKey.focusedIdx + 1}`;
            break;
          }
        }
      }
      keyboardPassed = passed;
      if (!keyboardPassed) {
        failures.push(
          `radio keyboard ArrowRight/ArrowDown navigation did not move selection/focus from option "${info.items[currentIdx]?.label || currentIdx + 1}"`,
        );
      }
    }
    const finalState = await readStates();
    const finalChecked = finalState.states.find((s) => s.checked)?.idx;
    if (initialCheckedIdx >= 0 && finalChecked !== initialCheckedIdx) {
      await clickRadio(initialCheckedIdx);
    }
  }

  return {
    tested: true,
    referenceCompared: Boolean(refRadio),
    count: info.items.length,
    expectedCount: refRadio?.count ?? (refRadio?.items?.length || null),
    items: info.items.map((it) => ({
      index: it.index,
      label: it.label,
      checkedInitial: it.checked,
      isInput: it.isInput,
      name: it.name,
    })),
    hasRadiogroup: info.hasRadiogroup,
    initialCheckedIndex: initialCheckedIdx,
    referenceInitialIndex: refRadio?.initialIndex ?? null,
    clickedIndex,
    selectedAfterClick,
    selectionExclusive,
    keyboardTested,
    keyboardPassed,
    keyboardMethod,
    keyboardTargetLabel,
    failures,
    passed: failures.length === 0,
  };
}

async function runDropdownAudit(page, sel, refDropdown = null) {
  const meta = await page.evaluate((targetSel) => {
    const isVisible = (el) => {
      if (!(el instanceof Element)) return false;
      const st = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      return (
        st.display !== 'none' &&
        st.visibility !== 'hidden' &&
        Number(st.opacity) > 0.02 &&
        r.width >= 2 &&
        r.height >= 2
      );
    };
    const root = document.querySelector(targetSel);
    if (!root) return { found: false };
    const resolveMenu = (trigger) => {
      const cid = trigger.getAttribute('aria-controls');
      if (cid) {
        try {
          const m = document.getElementById(cid);
          if (m) return m;
        } catch {}
      }
      if (
        trigger.nextElementSibling &&
        trigger.nextElementSibling.matches('[role="menu"], [role="listbox"]')
      ) {
        return trigger.nextElementSibling;
      }
      if (trigger.parentElement) {
        const m = trigger.parentElement.querySelector('[role="menu"], [role="listbox"]');
        if (m) return m;
      }
      return null;
    };
    let triggers = [
      ...root.querySelectorAll('[aria-haspopup], [aria-controls], [aria-expanded], [role="button"]'),
    ];
    if (root.matches('[aria-haspopup], [aria-controls], [aria-expanded], [role="button"]')) {
      triggers.unshift(root);
    }
    triggers = [...new Set(triggers)];
    let chosen = null;
    let menu = null;
    for (const el of triggers) {
      if (!isVisible(el)) continue;
      if (el.disabled || el.getAttribute('aria-disabled') === 'true') continue;
      const ha = (el.getAttribute('aria-haspopup') || '').toLowerCase();
      const hasPopup = ha === 'menu' || ha === 'listbox' || ha === 'true';
      const candMenu = resolveMenu(el);
      const cid = el.getAttribute('aria-controls');
      let controlsMenu = false;
      if (cid) {
        try {
          const t = document.getElementById(cid);
          controlsMenu = Boolean(t && t.matches('[role="menu"], [role="listbox"]'));
        } catch {}
      }
      if (
        hasPopup ||
        controlsMenu ||
        (candMenu && el.hasAttribute('aria-expanded') && candMenu.matches('[role="menu"], [role="listbox"]'))
      ) {
        chosen = el;
        menu = candMenu || (hasPopup ? root.querySelector('[role="menu"], [role="listbox"]') : null);
        break;
      }
    }
    if (!chosen) return { found: false };
    chosen.setAttribute('data-uui-vdd-trigger', '1');
    if (menu) {
      menu.setAttribute('data-uui-vdd-menu', '1');
      const itemEls = [
        ...menu.querySelectorAll(
          '[role="menuitem"], [role="option"], [role="menuitemcheckbox"], [role="menuitemradio"], button, a[href]',
        ),
      ].filter((el, i, arr) => arr.indexOf(el) === i);
      itemEls.forEach((el, i) => el.setAttribute('data-uui-vdd-item', String(i)));
    }
    const itemEls = menu ? [...menu.querySelectorAll('[data-uui-vdd-item]')] : [];
    return {
      found: true,
      triggerLabel:
        (chosen.getAttribute('aria-label') || chosen.textContent || '')
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 80) || 'menu',
      hasPopupAttr: chosen.hasAttribute('aria-haspopup'),
      hasExpandedAttr: chosen.hasAttribute('aria-expanded'),
      initialExpandedAttr: chosen.getAttribute('aria-expanded'),
      menuFound: Boolean(menu),
      itemCount: itemEls.length,
      hasTablist: Boolean(root.matches('[role="tablist"]') || root.querySelector('[role="tablist"]')),
      tabCount: root.querySelectorAll('[role="tab"]').length,
    };
  }, sel);

  if (!meta.found) {
    if (refDropdown) {
      const refItems = refDropdown.itemCount || (refDropdown.items?.length || 0);
      const msg =
        meta.hasTablist || meta.tabCount > 0
          ? `reference is a dropdown menu ("${refDropdown.triggerLabel || 'Menu'}", ${refItems} items), but build emitted role="tablist"/role="tab" (${meta.tabCount} tabs) instead of a dropdown trigger + menu`
          : `reference is a dropdown menu ("${refDropdown.triggerLabel || 'Menu'}", ${refItems} items), but build exposes no dropdown trigger/menu (aria-haspopup / role="menu" / role="listbox")`;
      return {
        tested: false,
        referenceCompared: true,
        triggerLabel: null,
        failures: [msg],
        passed: false,
      };
    }
    return null;
  }

  const readState = () =>
    page.evaluate((targetSel) => {
      const isVisible = (el) => {
        if (!(el instanceof Element)) return false;
        const st = getComputedStyle(el);
        const r = el.getBoundingClientRect();
        return (
          st.display !== 'none' &&
          st.visibility !== 'hidden' &&
          Number(st.opacity) > 0.02 &&
          r.width >= 1 &&
          r.height >= 1
        );
      };
      const trigger = document.querySelector('[data-uui-vdd-trigger="1"]');
      if (!trigger) return { exists: false };
      let menu = document.querySelector('[data-uui-vdd-menu="1"]');
      if (!menu) {
        const cid = trigger.getAttribute('aria-controls');
        if (cid) {
          try {
            menu = document.getElementById(cid);
          } catch {}
        }
      }
      if (!menu && trigger.parentElement) {
        menu = trigger.parentElement.querySelector('[role="menu"], [role="listbox"]');
      }
      const expandedAttr = trigger.getAttribute('aria-expanded');
      let menuVisible = false;
      if (menu) {
        const st = getComputedStyle(menu);
        const r = menu.getBoundingClientRect();
        menuVisible =
          !menu.hidden &&
          st.display !== 'none' &&
          st.visibility !== 'hidden' &&
          Number(st.opacity) > 0.02 &&
          r.width >= 1 &&
          r.height >= 1;
      }
      const itemEls = menu
        ? [
            ...new Set([
              ...menu.querySelectorAll('[data-uui-vdd-item]'),
              ...menu.querySelectorAll(
                '[role="menuitem"], [role="option"], button, a[href]',
              ),
            ]),
          ]
        : [];
      const active = document.activeElement;
      let focusedItemIdx = -1;
      if (menu && active && menu.contains(active)) {
        const tagged = [...menu.querySelectorAll('[data-uui-vdd-item]')];
        focusedItemIdx = tagged.findIndex((el) => el === active || el.contains(active));
      }
      return {
        exists: true,
        hasExpandedAttr: trigger.hasAttribute('aria-expanded'),
        expandedAttr,
        expandedBool: expandedAttr === 'true',
        menuVisible,
        visibleItems: itemEls.filter(isVisible).length,
        visibleItemLabels: itemEls
          .filter(isVisible)
          .map((el) => (el.textContent || '').replace(/\s+/g, ' ').trim())
          .filter(Boolean),
        itemCount: itemEls.length,
        focusedItemIdx,
      };
    }, sel);

  const failures = [];
  const before = await readState();
  await clickSelectorSafe(page, '[data-uui-vdd-trigger="1"]');
  await sleep(170);
  const after = await readState();

  if (!before.hasExpandedAttr || !after.hasExpandedAttr) {
    failures.push(
      `dropdown trigger is missing aria-expanded attribute (before=${before.expandedAttr}, after=${after.expandedAttr})`,
    );
  } else if (before.expandedAttr === after.expandedAttr) {
    failures.push(
      `clicking dropdown trigger did not toggle aria-expanded (stayed "${before.expandedAttr}")`,
    );
  }
  if (before.menuVisible === after.menuVisible) {
    failures.push(
      `clicking dropdown trigger did not toggle menu visibility (stayed ${before.menuVisible ? 'visible' : 'hidden'})`,
    );
  }

  const isOpenState = (st) => st.expandedBool || st.menuVisible;
  let openState = null;
  let closedState = null;
  if (isOpenState(after) && !isOpenState(before)) {
    openState = after;
    closedState = before;
  } else if (isOpenState(before) && !isOpenState(after)) {
    openState = before;
    closedState = after;
  } else if (isOpenState(after)) {
    openState = after;
    closedState = null;
  } else if (isOpenState(before)) {
    openState = before;
    closedState = after;
  } else {
    openState = after;
    closedState = before;
  }

  if (!openState.menuVisible) {
    failures.push(
      `dropdown menu is not visible when open (aria-expanded="${openState.expandedAttr}", menuVisible=false)`,
    );
  } else if (openState.visibleItems < 1) {
    failures.push(
      `dropdown menu opened but no menu items are visible (visibleItems=0, itemCount=${openState.itemCount})`,
    );
  }
  if (refDropdown && refDropdown.itemCount > 0) {
    if (openState.itemCount < refDropdown.itemCount) {
      failures.push(
        `dropdown item count mismatch: reference ${refDropdown.itemCount}, build open menu has ${openState.itemCount}`,
      );
    }
    const norm = (s) => String(s || '').trim().replace(/\s+/g, ' ').toLowerCase();
    const refLabels = (Array.isArray(refDropdown.items) ? refDropdown.items : [])
      .map((it) => (typeof it === 'string' ? it : it?.label ?? it?.text ?? ''))
      .map((s) => String(s).trim())
      .filter(Boolean);
    if (refLabels.length > 0) {
      const actualLabels = Array.isArray(openState.visibleItemLabels)
        ? openState.visibleItemLabels
        : [];
      const actualNorm = actualLabels.map(norm);
      const missingLabels = refLabels.filter((lbl) => {
        const n = norm(lbl);
        return !actualNorm.some((a) => a === n || a.includes(n) || n.includes(a));
      });
      if (missingLabels.length > 0) {
        failures.push(
          `dropdown visible item labels mismatch reference: missing [${missingLabels.join(', ')}], found [${actualLabels.join(', ')}]`,
        );
      }
    }
  }
  if (closedState && (closedState.menuVisible || closedState.visibleItems > 0)) {
    failures.push(
      `dropdown menu remains visible while closed (menuVisible=${closedState.menuVisible}, visibleItems=${closedState.visibleItems})`,
    );
  }

  let keyboardTested = false;
  let keyboardPassed = null;
  let keyboardMethod = null;
  let cur = await readState();
  if (!(cur.expandedBool && cur.menuVisible)) {
    await clickSelectorSafe(page, '[data-uui-vdd-trigger="1"]');
    await sleep(150);
    cur = await readState();
  }
  keyboardTested = true;
  await page.locator('[data-uui-vdd-trigger="1"]').first().focus().catch(() => {});
  await sleep(40);
  await page.keyboard.press('Escape');
  await sleep(150);
  const afterEsc = await readState();
  const escapeClosed = !afterEsc.expandedBool && !afterEsc.menuVisible;
  if (escapeClosed) {
    keyboardPassed = true;
    keyboardMethod = 'escape';
  } else {
    await page.locator('[data-uui-vdd-trigger="1"]').first().focus().catch(() => {});
    await sleep(30);
    await page.keyboard.press('ArrowDown');
    await sleep(150);
    const afterArrow = await readState();
    if (afterArrow.focusedItemIdx >= 0) {
      keyboardPassed = true;
      keyboardMethod = 'arrowdown';
    } else if (!cur.menuVisible && afterArrow.menuVisible) {
      keyboardPassed = true;
      keyboardMethod = 'arrowdown-open';
    } else {
      keyboardPassed = false;
      failures.push(
        'dropdown keyboard Escape did not close the open menu and ArrowDown did not navigate menu items',
      );
    }
  }

  // Restore initial open/closed state.
  const initialOpen = isOpenState(before);
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const st = await readState();
    if (isOpenState(st) === initialOpen) break;
    await clickSelectorSafe(page, '[data-uui-vdd-trigger="1"]');
    await sleep(120);
  }

  return {
    tested: true,
    referenceCompared: Boolean(refDropdown),
    triggerLabel: meta.triggerLabel,
    menuFound: meta.menuFound,
    itemCount: meta.itemCount,
    openVisibleItems: openState.visibleItems,
    toggledAriaExpanded: before.expandedAttr !== after.expandedAttr,
    toggledMenuVisibility: before.menuVisible !== after.menuVisible,
    keyboardTested,
    keyboardPassed,
    keyboardMethod,
    failures,
    passed: failures.length === 0,
  };
}

// ─── MAIN VERIFICATION EXECUTION ───
let tempServer = null;
let browser = null;
let buildUrl = positionalBuildUrl;
let isRemoteBuild = false;
let selectorUsed = null;

const consoleErrors = [];
const pageErrors = [];
const failedRequests = [];
const externalRequests = [];
const frameResults = [];
const triptychItems = [];
const capturedShots = [];

let renderAtSupported = false;
let renderAtDeterministic = null;
let renderAtReseekMae = null;
let renderAtReseekMismatch = null;
let renderAtHoldMae = null;
let renderAtHoldMismatch = null;
let renderAtError = null;

let framesVary = false;
let buildMotionMaxMae = null;
let buildMotionMaxMismatchPercent = null;
let buildHasActualMotion = false;

let liveAudit = null;
let tabAudit = null;
let switchAudit = null;
let accordionAudit = null;
let rangeAudit = null;
let pointerAudit = null;
let stepperAudit = null;
let checkboxAudit = null;
let radioAudit = null;
let dropdownAudit = null;

const pushUnique = (arr, item) => {
  if (!arr.includes(item)) arr.push(item);
};

const attachListeners = (targetPage, originUrl, { ignoreAbortedNonGet = false } = {}) => {
  targetPage.on('console', (msg) => {
    if (msg.type() === 'error') pushUnique(consoleErrors, msg.text().slice(0, 240));
  });
  targetPage.on('pageerror', (err) => {
    pushUnique(pageErrors, String(err.message || err).slice(0, 240));
  });
  targetPage.on('requestfailed', (req) => {
    const reason = req.failure()?.errorText || 'failed';
    if (ignoreAbortedNonGet && req.method() !== 'GET' && req.method() !== 'HEAD' && reason === 'net::ERR_FAILED') {
      return;
    }
    const url = req.url();
    if (!failedRequests.some((r) => r.url === url && r.reason === reason)) {
      failedRequests.push({ url, reason });
    }
  });
  targetPage.on('request', (req) => {
    try {
      const u = new URL(req.url());
      if (
        (u.protocol === 'http:' || u.protocol === 'https:') &&
        u.origin !== originUrl.origin &&
        !isPrivateHost(u.hostname) &&
        u.hostname !== '::1'
      ) {
        externalRequests.push(req.url());
      }
    } catch {}
  });
};

try {
  if (serveDirPath) {
    previewConsistency = await checkPreviewConsistency(serveDirPath);
    tempServer = await serveDirectory(serveDirPath, values.entry.trim(), { autoBundleReact: true });
    const servedUrl = new URL(tempServer.url);
    if (!servedUrl.searchParams.has('bare')) {
      servedUrl.searchParams.set('bare', '1');
    }
    buildUrl = parseHttpUrl(servedUrl.href, 'Build URL');
  }
  isRemoteBuild = !(isPrivateHost(buildUrl.hostname) || buildUrl.hostname === '::1');
  if (!serveDirPath) {
    previewConsistency = {
      status: isRemoteBuild ? 'UNVERIFIED' : 'NOT_APPLICABLE',
      observed: false,
      details: isRemoteBuild
        ? 'Remote build: local preview bundle consistency unavailable'
        : 'No --serve directory: local preview bundle consistency not evaluated',
      reason: null,
      error: null,
    };
  }

  browser = await launchBrowser();
  const context = await browser.newContext({ viewport, deviceScaleFactor: 1 });
  const page = await context.newPage();
  attachListeners(page, buildUrl);

  process.stdout.write(`Verifying ${buildUrl.href} ... `);
  let navResp;
  try {
    navResp = await page.goto(buildUrl.href, { waitUntil: 'load', timeout: 60000 });
  } catch (err) {
    throw new CliError(`could not load ${buildUrl.href}: ${String(err.message || err).split('\n')[0]}`);
  }
  if (navResp && navResp.status() >= 400) {
    throw new CliError(`build URL ${buildUrl.href} returned HTTP ${navResp.status()}`);
  }
  await page.waitForLoadState('networkidle', { timeout: 6000 }).catch(() => {});
  await sleep(300);

  selectorUsed = await resolveTargetSelector(page, explicitSelector, buildUrl.href);
  await page.locator(selectorUsed).first().scrollIntoViewIfNeeded().catch(() => {});
  await sleep(80);

  renderAtSupported = await page.evaluate(() => typeof window.renderAt === 'function');

  const screenshotTarget = async (outPath = null) => {
    const { clip, box } = await getTargetClip(page, selectorUsed, viewport, buildUrl.href);
    const opts = { clip, type: 'png' };
    if (outPath) opts.path = outPath;
    const buf = await page.screenshot(opts);
    return { buf, hash: sha1(buf), box, clip };
  };

  const shotHashes = new Set();

  if (refPairs.length > 0) {
    for (let i = 0; i < refPairs.length; i += 1) {
      const pair = refPairs[i];
      if (renderAtSupported) {
        const res = await invokeRenderAt(page, pair.t, renderParams);
        if (!res.ok) {
          renderAtError = renderAtError || res.error;
          pushUnique(pageErrors, `window.renderAt(${pair.t}) threw: ${res.error}`.slice(0, 240));
        }
      } else if (i > 0) {
        // Wait matching reference timestamp delta instead of taking identical instantaneous screenshots!
        const dtMs = Math.round((pair.t - refPairs[i - 1].t) * 1000);
        await sleep(Math.min(2000, Math.max(80, dtMs)));
      }
      const buildPng = join(outDir, 'frames', `frame-${String(i + 1).padStart(2, '0')}.png`);
      const diffPng = join(outDir, 'diffs', `diff-${String(i + 1).padStart(2, '0')}.png`);
      const triPng = join(outDir, 'diffs', `triptych-${String(i + 1).padStart(2, '0')}.png`);
      const { buf, hash } = await screenshotTarget(buildPng);
      shotHashes.add(hash);
      capturedShots.push({ t: pair.t, buf, hash });

      const metrics = await compareImagePair(pair.refImagePath, buildPng, { diffOut: diffPng, triptychOut: triPng });
      triptychItems.push({ label: pair.label, buffer: metrics.triptychBuffer });
      frameResults.push({
        index: i + 1,
        label: pair.label,
        t: pair.t,
        refFile: pair.refImagePath,
        buildFile: `frames/frame-${String(i + 1).padStart(2, '0')}.png`,
        diffFile: `diffs/diff-${String(i + 1).padStart(2, '0')}.png`,
        refSize: metrics.refSize,
        buildSize: metrics.buildSize,
        sizeMismatch: metrics.sizeMismatch,
        aspectDelta: metrics.aspectDelta,
        sizeDelta: metrics.sizeDelta,
        mismatchPercent: metrics.mismatchPercent,
        mae: metrics.mae,
        rmse: metrics.rmse,
        foregroundMae: metrics.foregroundMae,
        foregroundMismatchPercent: metrics.foregroundMismatchPercent,
        foregroundCoverage: metrics.foregroundCoverage,
        channelMae: metrics.channelMae,
        diagnostics: metrics.diagnostics,
      });
    }
  } else {
    const times = explicitTimes.length ? explicitTimes : [0, 0.35, 0.75];
    for (let i = 0; i < times.length; i += 1) {
      const t = times[i];
      if (renderAtSupported) {
        const res = await invokeRenderAt(page, t, renderParams);
        if (!res.ok) {
          renderAtError = renderAtError || res.error;
          pushUnique(pageErrors, `window.renderAt(${t}) threw: ${res.error}`.slice(0, 240));
        }
      } else if (i > 0) {
        const dtMs = Math.round((t - times[i - 1]) * 1000);
        await sleep(Math.min(1500, Math.max(120, dtMs)));
      }
      const buildPng = join(outDir, 'frames', `frame-${String(i + 1).padStart(2, '0')}.png`);
      const { buf, hash } = await screenshotTarget(buildPng);
      shotHashes.add(hash);
      capturedShots.push({ t, buf, hash });
      triptychItems.push({ label: `t=${t}s`, buffer: buf });
      frameResults.push({ index: i + 1, label: `t=${t}s`, t, buildFile: `frames/frame-${String(i + 1).padStart(2, '0')}.png` });
    }
  }

  framesVary = shotHashes.size > 1;
  if (capturedShots.length >= 2) {
    const buildMotion = await measureSequenceMotion(capturedShots);
    buildMotionMaxMae = buildMotion.maxMae;
    buildMotionMaxMismatchPercent = buildMotion.maxMismatchPercent;
    buildHasActualMotion = framesVary && (buildMotionMaxMae >= 0.25 || buildMotionMaxMismatchPercent >= 0.05);
  } else {
    buildMotionMaxMae = 0;
    buildMotionMaxMismatchPercent = 0;
    buildHasActualMotion = false;
  }

  // Deterministic window.renderAt(t, params) audit: re-seek determinism + pause/hold stability.
  if (renderAtSupported) {
    if (renderAtError) {
      renderAtDeterministic = false;
    } else if (capturedShots.length >= 2) {
      const probeIdx =
        refMaxDiffFromFirstIdx > 0 && refMaxDiffFromFirstIdx < capturedShots.length
          ? refMaxDiffFromFirstIdx
          : capturedShots.length - 1;
      const otherIdx = probeIdx === 0 ? 1 : 0;

      const seekOther = await invokeRenderAt(page, capturedShots[otherIdx].t, renderParams);
      if (!seekOther.ok) {
        renderAtError = seekOther.error;
        renderAtDeterministic = false;
      } else {
        await sleep(120);
        const seekBack = await invokeRenderAt(page, capturedShots[probeIdx].t, renderParams);
        if (!seekBack.ok) {
          renderAtError = seekBack.error;
          renderAtDeterministic = false;
        } else {
          const reseekShot = await screenshotTarget();
          const reseekDiff = await compareBuffersFast(
            capturedShots[probeIdx].buf,
            reseekShot.buf,
            capturedShots[probeIdx].hash,
            reseekShot.hash,
          );
          renderAtReseekMae = reseekDiff.mae;
          renderAtReseekMismatch = reseekDiff.mismatchPercent;

          await sleep(160);
          const holdShot = await screenshotTarget();
          const holdDiff = await compareBuffersFast(reseekShot.buf, holdShot.buf, reseekShot.hash, holdShot.hash);
          renderAtHoldMae = holdDiff.mae;
          renderAtHoldMismatch = holdDiff.mismatchPercent;

          renderAtDeterministic =
            !reseekDiff.sizeMismatch &&
            !holdDiff.sizeMismatch &&
            renderAtReseekMae <= 0.5 &&
            renderAtReseekMismatch <= 0.2 &&
            renderAtHoldMae <= 0.5 &&
            renderAtHoldMismatch <= 0.2;
        }
      }
    } else if (capturedShots.length === 1) {
      await sleep(140);
      const holdShot = await screenshotTarget();
      const holdDiff = await compareBuffersFast(
        capturedShots[0].buf,
        holdShot.buf,
        capturedShots[0].hash,
        holdShot.hash,
      );
      renderAtHoldMae = holdDiff.mae;
      renderAtHoldMismatch = holdDiff.mismatchPercent;

      const seekAgain = await invokeRenderAt(page, capturedShots[0].t, renderParams);
      if (!seekAgain.ok) {
        renderAtError = seekAgain.error;
        renderAtDeterministic = false;
      } else {
        const reseekShot = await screenshotTarget();
        const reseekDiff = await compareBuffersFast(
          capturedShots[0].buf,
          reseekShot.buf,
          capturedShots[0].hash,
          reseekShot.hash,
        );
        renderAtReseekMae = reseekDiff.mae;
        renderAtReseekMismatch = reseekDiff.mismatchPercent;

        renderAtDeterministic =
          !reseekDiff.sizeMismatch &&
          !holdDiff.sizeMismatch &&
          renderAtReseekMae <= 0.5 &&
          renderAtReseekMismatch <= 0.2 &&
          renderAtHoldMae <= 0.5 &&
          renderAtHoldMismatch <= 0.2;
      }
    }
    await page.evaluate(() => window.resumeLoop?.()).catch(() => {});
  }

  if (triptychItems.length > 0) {
    await contactSheet(triptychItems, join(outDir, 'contact-sheet.png'), { columns: 1, cellWidth: 960 });
  }

  // Copy frame-0 comparison artifacts into outDir for immediate inspection & workbench sync.
  if (frameResults.length > 0 && refPairs.length > 0) {
    const firstBuild = join(outDir, 'frames', 'frame-01.png');
    const firstTri = join(outDir, 'diffs', 'triptych-01.png');
    if (existsSync(refPairs[0].refImagePath)) {
      await copyFile(refPairs[0].refImagePath, join(outDir, 'ref-0.png')).catch(() => {});
    }
    if (existsSync(firstBuild)) {
      await copyFile(firstBuild, join(outDir, 'build-0.png')).catch(() => {});
    }
    if (existsSync(firstTri)) {
      await copyFile(firstTri, join(outDir, 'comparison.png')).catch(() => {});
    }
  }

  if (values['no-live']) {
    if (expectedTabs.length > 0) {
      tabAudit = await runTabAudit(page, selectorUsed, viewport, buildUrl, expectedTabs, {
        interactive: false,
        skipReason: 'live interaction audit skipped (--no-live)',
      });
    }
  } else {
    const livePage = await context.newPage();
    if (isRemoteBuild) {
      await livePage.route('**/*', (route) => {
        const method = route.request().method();
        if (method !== 'GET' && method !== 'HEAD') return route.abort();
        return route.continue();
      });
    }
    attachListeners(livePage, buildUrl, { ignoreAbortedNonGet: isRemoteBuild });

    await livePage.goto(buildUrl.href, { waitUntil: 'load', timeout: 60000 });
    await livePage.waitForLoadState('networkidle', { timeout: 3000 }).catch(() => {});
    await sleep(220);
    await livePage.locator(selectorUsed).first().scrollIntoViewIfNeeded().catch(() => {});
    await sleep(80);

    // Multi-instance SVG ID uniqueness check
    const svgIdInfo = await checkDuplicateSvgIds(livePage);

    // 1. Expected / discovered interactive DOM controls & keyboard verification
    tabAudit = await runTabAudit(livePage, selectorUsed, viewport, buildUrl, expectedTabs, {
      interactive: !isRemoteBuild,
      skipReason: isRemoteBuild ? 'remote build: unsafe click/keyboard interactions skipped' : null,
    });

    let hoverPixelsChanged = null;
    let pressPixelsChanged = null;
    let pointerSweepReacts = null;
    let dragPixelsChanged = null;
    let clockFrozenForProbes = false;
    let autonomousAnimationDetected = false;

    if (!isRemoteBuild) {
      switchAudit = await runSwitchAudit(livePage, selectorUsed);
      accordionAudit = await runAccordionAudit(livePage, selectorUsed, getRefAccordion());
      rangeAudit = await runRangeAudit(livePage, selectorUsed);
      checkboxAudit = await runCheckboxAudit(livePage, selectorUsed, getRefCheckboxes());
      radioAudit = await runRadioAudit(livePage, selectorUsed, getRefRadio());
      stepperAudit = await runStepperAudit(livePage, selectorUsed, getRefStepper());
      dropdownAudit = await runDropdownAudit(livePage, selectorUsed, getRefDropdown());

      const liveHasRenderAt = await livePage.evaluate(() => typeof window.renderAt === 'function');
      const clipInfo = await getTargetClipSafe(livePage, selectorUsed, viewport);

      if (clipInfo) {
        const { clip, box } = clipInfo;
        const cx = Math.min(viewport.width - 2, Math.max(2, box.x + box.width / 2));
        const cy = Math.min(viewport.height - 2, Math.max(2, box.y + box.height / 2));
        const hashClip = async () => {
          const fresh = await getTargetClipSafe(livePage, selectorUsed, viewport);
          if (!fresh) return null;
          return sha1(await livePage.screenshot({ clip: fresh.clip, type: 'png' }));
        };

        // Freeze clock via renderAt(0) if supported; otherwise detect autonomous animation with a 160ms idle baseline!
        if (liveHasRenderAt) {
          const frozen = await invokeRenderAt(livePage, 0, renderParams);
          clockFrozenForProbes = frozen.ok;
        }
        if (!clockFrozenForProbes) {
          await livePage.mouse.move(2, 2);
          await sleep(60);
          const idle1 = await hashClip();
          await sleep(160);
          const idle2 = await hashClip();
          autonomousAnimationDetected = idle1 !== null && idle2 !== null && idle1 !== idle2;
        }

        const readStyleSig = () =>
          livePage.evaluate((sel) => {
            const el = document.querySelector(sel);
            if (!el) return '';
            const st = getComputedStyle(el);
            const r = el.getBoundingClientRect();
            return `${st.transform}|${st.boxShadow}|${st.backgroundColor}|${st.borderColor}|${Math.round(r.x)},${Math.round(r.y)}`;
          }, selectorUsed);

        await livePage.mouse.move(2, 2);
        await sleep(100);
        const restHash = await hashClip();
        const restSig = await readStyleSig();

        await livePage.mouse.move(cx, cy, { steps: 5 });
        await sleep(140);
        const hoverHash = await hashClip();
        const hoverSig = await readStyleSig();

        await livePage.mouse.down();
        await sleep(120);
        const pressHash = await hashClip();
        const pressSig = await readStyleSig();
        await livePage.mouse.up();
        await sleep(100);

        // Real 5-point pointer sweep matching documented spec!
        const sweepHashes = new Set();
        const sweepSigs = new Set();
        const sweepPoints = [
          [0.15, 0.2],
          [0.85, 0.2],
          [0.5, 0.5],
          [0.85, 0.8],
          [0.15, 0.8],
        ];
        for (const [fx, fy] of sweepPoints) {
          const px = Math.min(viewport.width - 2, Math.max(2, clip.x + clip.width * fx));
          const py = Math.min(viewport.height - 2, Math.max(2, clip.y + clip.height * fy));
          await livePage.mouse.move(px, py, { steps: 4 });
          await sleep(100);
          const h = await hashClip();
          if (h) sweepHashes.add(h);
          sweepSigs.add(await readStyleSig());
        }

        // Fresh pre-drag hash immediately BEFORE mouse.down()!
        await livePage.mouse.move(cx, cy);
        await sleep(80);
        const preDragHash = await hashClip();
        const preDragSig = await readStyleSig();
        await livePage.mouse.down();
        await livePage.mouse.move(
          Math.min(viewport.width - 10, cx + 45),
          Math.min(viewport.height - 10, cy + 25),
          { steps: 6 },
        );
        await sleep(120);
        const dragHash = await hashClip();
        const dragSig = await readStyleSig();
        await livePage.mouse.up();

        if (clockFrozenForProbes || !autonomousAnimationDetected) {
          hoverPixelsChanged = restHash !== null && hoverHash !== null ? restHash !== hoverHash : false;
          pressPixelsChanged = hoverHash !== null && pressHash !== null ? hoverHash !== pressHash : false;
          pointerSweepReacts = sweepHashes.size > 1;
          dragPixelsChanged = preDragHash !== null && dragHash !== null ? preDragHash !== dragHash : false;
        } else {
          // Autonomous animation is running without renderAt pause: only count real DOM/style/layout reactivity,
          // never false-positive pixel drift from elapsed wall-clock time!
          hoverPixelsChanged = restSig !== hoverSig;
          pressPixelsChanged = hoverSig !== pressSig;
          pointerSweepReacts = sweepSigs.size > 1;
          dragPixelsChanged = preDragSig !== dragSig;
        }

        if (clockFrozenForProbes) {
          await livePage.evaluate(() => window.resumeLoop?.()).catch(() => {});
        }
      }

      pointerAudit = await runPointerAudit(
        livePage,
        selectorUsed,
        viewport,
        getRefPointerRequirement(),
      );
    }

    await livePage.close();

    // 3. Real prefers-reduced-motion audit: capture two screenshots 350ms apart and verify stability.
    const rmCtx = await browser.newContext({ viewport, deviceScaleFactor: 1, reducedMotion: 'reduce' });
    let rmMatches = false;
    let rmPageErrors = 0;
    let rmConsoleErrors = 0;
    let rmTargetFound = false;
    let rmHashEqual = false;
    let rmStable = false;
    let rmMaxMae = null;
    let rmMaxMismatchPercent = null;
    let rmMaxBoxShift = null;
    const rmSpanMs = 350;

    try {
      const rmPage = await rmCtx.newPage();
      if (isRemoteBuild) {
        await rmPage.route('**/*', (route) => {
          const method = route.request().method();
          if (method !== 'GET' && method !== 'HEAD') return route.abort();
          return route.continue();
        });
      }
      rmPage.on('pageerror', () => { rmPageErrors += 1; });
      rmPage.on('console', (msg) => { if (msg.type() === 'error') rmConsoleErrors += 1; });

      await rmPage.goto(buildUrl.href, { waitUntil: 'load', timeout: 30000 });
      await rmPage.waitForLoadState('networkidle', { timeout: 3000 }).catch(() => {});
      await sleep(250);

      rmMatches = await rmPage.evaluate(() => window.matchMedia('(prefers-reduced-motion: reduce)').matches);
      await rmPage.locator(selectorUsed).first().scrollIntoViewIfNeeded().catch(() => {});
      await sleep(60);

      const rmClip0 = await getTargetClipSafe(rmPage, selectorUsed, viewport);
      if (rmClip0) {
        rmTargetFound = true;
        const fixedClip = rmClip0.clip;
        const rmBox0 = rmClip0.box;

        const buf1 = await rmPage.screenshot({ clip: fixedClip, type: 'png' });
        const rmHash1 = sha1(buf1);

        await sleep(rmSpanMs);

        const buf2 = await rmPage.screenshot({ clip: fixedClip, type: 'png' });
        const rmHash2 = sha1(buf2);
        const rmBox1 = await rmPage.locator(selectorUsed).first().boundingBox().catch(() => null);

        rmHashEqual = rmHash1 === rmHash2;
        const rmDiff = await compareBuffersFast(buf1, buf2, rmHash1, rmHash2);
        rmMaxMae = rmDiff.mae;
        rmMaxMismatchPercent = rmDiff.mismatchPercent;

        const maxShift = rmBox1
          ? Math.max(
              Math.abs(rmBox1.x - rmBox0.x),
              Math.abs(rmBox1.y - rmBox0.y),
              Math.abs(rmBox1.width - rmBox0.width),
              Math.abs(rmBox1.height - rmBox0.height),
            )
          : Infinity;
        rmMaxBoxShift = Number.isFinite(maxShift) ? round(maxShift, 2) : null;
        rmStable =
          (rmHashEqual ||
            (typeof rmMaxMae === 'number' &&
              Number.isFinite(rmMaxMae) &&
              rmMaxMae <= 0.25 &&
              typeof rmMaxMismatchPercent === 'number' &&
              Number.isFinite(rmMaxMismatchPercent) &&
              rmMaxMismatchPercent <= 0.1)) &&
          maxShift <= 1;
      }
    } finally {
      await rmCtx.close();
    }

    const reducedMotionSupported =
      rmMatches && rmTargetFound && rmPageErrors === 0 && rmConsoleErrors === 0 && rmStable;

    const controlsDetected = [];
    if (tabAudit) controlsDetected.push('tab');
    if (switchAudit) controlsDetected.push('switch');
    if (accordionAudit) controlsDetected.push('accordion');
    if (rangeAudit) controlsDetected.push('range');
    if (checkboxAudit) controlsDetected.push('checkbox');
    if (radioAudit) controlsDetected.push('radio');
    if (stepperAudit) controlsDetected.push('stepper');
    if (dropdownAudit) controlsDetected.push('dropdown');
    if (pointerAudit) controlsDetected.push('pointer');

    const kbdAudits = [
      tabAudit,
      switchAudit,
      accordionAudit,
      rangeAudit,
      radioAudit,
      dropdownAudit,
    ].filter((a) => a && a.keyboardTested);
    const keyboardTested = kbdAudits.length > 0;
    const keyboardPassed = keyboardTested ? kbdAudits.every((a) => a.keyboardPassed === true) : null;

    liveAudit = {
      selector: selectorUsed,
      remoteBuild: isRemoteBuild,
      unsafeInteractionsSkipped: isRemoteBuild,
      clockFrozenForProbes,
      autonomousAnimationDetected,
      hoverPixelsChanged,
      pressPixelsChanged,
      pointerSweepReacts,
      dragPixelsChanged,
      reducedMotionSupported,
      reducedMotionHashEqual: rmHashEqual,
      reducedMotionStable: rmStable,
      reducedMotionMaxMae: rmMaxMae,
      reducedMotionMaxMismatchPercent: rmMaxMismatchPercent,
      reducedMotionMaxBoxShift: rmMaxBoxShift,
      reducedMotionSamples: 2,
      reducedMotionSpanMs: rmSpanMs,
      reducedMotionPageErrors: rmPageErrors,
      reducedMotionConsoleErrors: rmConsoleErrors,
      controlsDetected,
      keyboardTested,
      keyboardPassed,
      svgIdUnique: svgIdInfo.duplicates.length === 0,
      duplicateSvgIds: svgIdInfo.duplicates,
      tabs: tabAudit,
      switches: switchAudit,
      accordions: accordionAudit,
      ranges: rangeAudit,
      checkboxes: checkboxAudit,
      radios: radioAudit,
      steppers: stepperAudit,
      dropdowns: dropdownAudit,
      pointer: pointerAudit,
    };
    await writeJson(join(outDir, 'live-probe.json'), liveAudit);
  }

  console.log('done');
} catch (err) {
  if (err instanceof CliError) {
    if (browser) await browser.close().catch(() => {});
    if (tempServer) await tempServer.close().catch(() => {});
    fail(err.message, err.code);
  }
  throw err;
} finally {
  if (browser) await browser.close().catch(() => {});
  if (tempServer) await tempServer.close().catch(() => {});
}

// ─── AGGREGATION, FAILURE REASONING & HONEST VERDICT ───
const uniqueExternalRequests = [...new Set(externalRequests)];
const compared = frameResults.filter((f) => typeof f.mae === 'number');
const sizeMismatchFrames = compared.filter((f) => f.sizeMismatch || (typeof f.aspectDelta === 'number' && f.aspectDelta > 0.02));
const meanMae = compared.length ? round(compared.reduce((a, f) => a + f.mae, 0) / compared.length, 2) : null;
const maxMae = compared.length ? round(Math.max(...compared.map((f) => f.mae)), 2) : null;
const meanMismatchPercent = compared.length
  ? round(compared.reduce((a, f) => a + f.mismatchPercent, 0) / compared.length, 2)
  : null;
const meanForegroundMae = compared.length
  ? round(compared.reduce((a, f) => a + (f.foregroundMae ?? f.mae), 0) / compared.length, 2)
  : null;
const meanForegroundMismatchPercent = compared.length
  ? round(compared.reduce((a, f) => a + (f.foregroundMismatchPercent ?? f.mismatchPercent), 0) / compared.length, 2)
  : null;

// Aggregate zone diagnostics across compared frames.
let diagnosticsSummary = null;
let nextFixes = [];
if (compared.length > 0 && compared[0].diagnostics) {
  const avg = (fn) => round(compared.reduce((a, f) => a + fn(f.diagnostics), 0) / compared.length, 2);
  const validIoUs = compared.map((f) => f.diagnostics.silhouetteIoU).filter((v) => typeof v === 'number');
  const meanIoU = validIoUs.length > 0 ? round(validIoUs.reduce((a, v) => a + v, 0) / validIoUs.length, 3) : null;
  diagnosticsSummary = {
    silhouetteIoU: meanIoU,
    boxShift: { dx: avg((d) => d.boxShift.dx), dy: avg((d) => d.boxShift.dy) },
    refBorderHex: compared[0].diagnostics.refBorderHex || null,
    buildBorderHex: compared[0].diagnostics.buildBorderHex || null,
    foregroundCoverage: round(compared.reduce((a, f) => a + (f.foregroundCoverage ?? 0), 0) / compared.length, 4),
    foregroundMae: meanForegroundMae,
    foregroundMismatchPercent: meanForegroundMismatchPercent,
    zones: {
      backgroundMae: avg((d) => d.zones.backgroundMae),
      interiorMae: avg((d) => d.zones.interiorMae),
      bevelMae: avg((d) => d.zones.bevelMae),
      rimMae: avg((d) => d.zones.rimMae),
    },
    rimLumaBias: {
      topLeft: avg((d) => d.rimLumaBias.topLeft),
      topRight: avg((d) => d.rimLumaBias.topRight),
      bottomLeft: avg((d) => d.rimLumaBias.bottomLeft),
      bottomRight: avg((d) => d.rimLumaBias.bottomRight),
    },
    lumaBias: avg((d) => d.lumaBias),
    contrastDelta: avg((d) => d.contrastDelta),
    chromaticFringeDelta: avg((d) => d.chromaticFringeDelta),
  };
  const firstSizeMismatch = sizeMismatchFrames[0] || null;
  nextFixes = buildNextFixes(diagnosticsSummary, meanMae, {
    sizeMismatch: sizeMismatchFrames.length > 0,
    aspectDelta: firstSizeMismatch?.aspectDelta ?? 0,
    refSize: firstSizeMismatch?.refSize ?? null,
    buildSize: firstSizeMismatch?.buildSize ?? null,
    foregroundMae: meanForegroundMae,
  });
}

// Runtime health (reported separately so UNVERIFIED builds still clearly surface preview health).
const healthIssues = [];
if (consoleErrors.length > 0) healthIssues.push(`${consoleErrors.length} console error(s): ${consoleErrors[0]}`);
if (pageErrors.length > 0) healthIssues.push(`${pageErrors.length} page error(s): ${pageErrors[0]}`);
if (failedRequests.length > 0) {
  healthIssues.push(`${failedRequests.length} failed request(s): ${failedRequests[0].url} (${failedRequests[0].reason})`);
}
if (uniqueExternalRequests.length > 0) {
  healthIssues.push(`${uniqueExternalRequests.length} external request(s): ${uniqueExternalRequests[0]}`);
}
const previewHealth = healthIssues.length === 0 ? 'PASS' : 'FAIL';
const health = {
  status: previewHealth,
  ok: healthIssues.length === 0,
  consoleErrors: consoleErrors.length,
  pageErrors: pageErrors.length,
  failedRequests: failedRequests.length,
  externalRequests: uniqueExternalRequests.length,
  issues: healthIssues,
};

// Collect all hard blockers with explicit failure reasoning.
const blockers = [...healthIssues];

const compilationStatus =
  compileCheck.status || (compileCheck.ran ? (compileCheck.passed ? 'PASS' : 'FAIL') : 'NOT_APPLICABLE');

if (compilationStatus === 'FAIL' || (compileCheck.ran && compileCheck.passed === false)) {
  blockers.push(
    `TypeScript compilation failed (${compileCheck.errorCount} error(s)): ${compileCheck.diagnostics[0] || 'tsc error'}`,
  );
}

const previewCheck = {
  status: previewConsistency.status || 'UNVERIFIED',
  observed: Boolean(previewConsistency.observed),
  details: previewConsistency.details || 'preview bundle consistency not evaluated',
  reason: previewConsistency.reason || null,
  error: previewConsistency.error || null,
  rebuilt: Boolean(previewConsistency.rebuilt),
};
if (previewCheck.status === 'FAIL') {
  blockers.push(`preview consistency failed: ${previewCheck.details}`);
}

if (sizeMismatchFrames.length > 0) {
  const first = sizeMismatchFrames[0];
  blockers.push(
    `size mismatch on ${sizeMismatchFrames.length}/${compared.length} frame(s) (e.g. ${first.label}: ref ${first.refSize.width}x${first.refSize.height} vs build ${first.buildSize.width}x${first.buildSize.height}, aspectDelta=${first.aspectDelta})`,
  );
}

const visualWithinStrict =
  compared.length > 0 &&
  meanMae <= 8 &&
  meanMismatchPercent <= 5 &&
  (meanForegroundMae === null || meanForegroundMae <= 12);
const visualWithinSubstitutions =
  compared.length > 0 &&
  sizeMismatchFrames.length === 0 &&
  meanMae <= 18 &&
  meanMismatchPercent <= 15 &&
  (meanForegroundMae === null || meanForegroundMae <= 26);

if (compared.length > 0 && !visualWithinSubstitutions) {
  blockers.push(
    `visual diff exceeds threshold (meanMAE=${meanMae}/255 [max 18], fgMAE=${meanForegroundMae}/255 [max 26], meanMismatch=${meanMismatchPercent}% [max 15%])`,
  );
}

if (renderAtError) {
  blockers.push(`window.renderAt(t, params) threw an error: ${renderAtError}`);
}

const changingVideoRequiresMotion = referenceMode === 'video' && refVideoChanges === true;
const motionOk =
  !changingVideoRequiresMotion ||
  (buildHasActualMotion && (!renderAtSupported || renderAtDeterministic !== false));
if (changingVideoRequiresMotion) {
  if (!renderAtSupported && !buildHasActualMotion) {
    blockers.push('animated video reference produced stationary build frames and window.renderAt(t) is not supported');
  } else if (renderAtSupported && renderAtDeterministic === false) {
    blockers.push(
      `window.renderAt(t, params) is not deterministic (reseekMAE=${renderAtReseekMae}, holdMAE=${renderAtHoldMae})`,
    );
  }
  if (!buildHasActualMotion) {
    blockers.push(
      `animated video reference produced stationary build frames (framesVary=${framesVary}, maxBuildMAE=${buildMotionMaxMae}, maxBuildMismatch=${buildMotionMaxMismatchPercent}%)`,
    );
  }
}

if (liveAudit && !liveAudit.reducedMotionSupported) {
  if (liveAudit.reducedMotionPageErrors > 0 || liveAudit.reducedMotionConsoleErrors > 0) {
    blockers.push(
      `prefers-reduced-motion audit threw runtime errors (pageErrors=${liveAudit.reducedMotionPageErrors}, consoleErrors=${liveAudit.reducedMotionConsoleErrors})`,
    );
  } else if (!liveAudit.reducedMotionStable) {
    blockers.push(
      `prefers-reduced-motion failed: component kept changing over ${liveAudit.reducedMotionSpanMs}ms (hashEqual=${liveAudit.reducedMotionHashEqual}, maxMAE=${liveAudit.reducedMotionMaxMae}, mismatch=${liveAudit.reducedMotionMaxMismatchPercent}%, maxBoxShift=${liveAudit.reducedMotionMaxBoxShift}px)`,
    );
  } else {
    blockers.push('prefers-reduced-motion check failed');
  }
}

if (liveAudit && liveAudit.svgIdUnique === false) {
  blockers.push(`duplicate SVG filter/clipPath IDs detected: ${liveAudit.duplicateSvgIds.join(', ')}`);
}

if (tabAudit && !tabAudit.passed) {
  for (const reason of tabAudit.failures) {
    blockers.push(`tab control failed: ${reason}`);
  }
}
if (switchAudit && !switchAudit.passed) {
  for (const reason of switchAudit.failures) {
    blockers.push(`switch control failed: ${reason}`);
  }
}
if (accordionAudit && !accordionAudit.passed) {
  for (const reason of accordionAudit.failures) {
    blockers.push(`accordion control failed: ${reason}`);
  }
}
if (rangeAudit && !rangeAudit.passed) {
  for (const reason of rangeAudit.failures) {
    blockers.push(`range control failed: ${reason}`);
  }
}
if (pointerAudit && !pointerAudit.passed) {
  for (const reason of pointerAudit.failures || []) {
    blockers.push(`pointer interaction failed: ${reason}`);
  }
}
if (stepperAudit && !stepperAudit.passed) {
  for (const reason of stepperAudit.failures || []) {
    blockers.push(`stepper control failed: ${reason}`);
  }
}
if (checkboxAudit && !checkboxAudit.passed) {
  for (const reason of checkboxAudit.failures || []) {
    blockers.push(`checkbox control failed: ${reason}`);
  }
}
if (radioAudit && !radioAudit.passed) {
  for (const reason of radioAudit.failures || []) {
    blockers.push(`radio group control failed: ${reason}`);
  }
}
if (dropdownAudit && !dropdownAudit.passed) {
  for (const reason of dropdownAudit.failures || []) {
    blockers.push(`dropdown control failed: ${reason}`);
  }
}

// ─── INTEGRATION READINESS (exports/package/svg IDs/external requests/compile) ───
const integrationFailures = [];
if (compilationStatus === 'FAIL') integrationFailures.push('TypeScript compilation failed');
if (uniqueExternalRequests.length > 0) {
  integrationFailures.push(`${uniqueExternalRequests.length} external request(s) detected`);
}
if (liveAudit && liveAudit.svgIdUnique === false) {
  integrationFailures.push(`duplicate SVG IDs: ${(liveAudit.duplicateSvgIds || []).join(', ')}`);
}
if (serveDirPath) {
  const pkgPath = join(serveDirPath, 'package.json');
  if (existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(await readFile(pkgPath, 'utf8'));
      if (!pkg || typeof pkg !== 'object' || Array.isArray(pkg)) {
        integrationFailures.push('package.json is not a JSON object');
      } else if (!pkg.name) {
        integrationFailures.push('package.json is missing "name"');
      }
    } catch (err) {
      integrationFailures.push(`package.json is invalid JSON: ${String(err.message || err).split('\n')[0]}`);
    }
  }
  let topEntries = [];
  try {
    topEntries = readdirSync(serveDirPath, { withFileTypes: true }).filter((e) => e.isFile());
  } catch {}
  const componentTsx = topEntries.filter(
    (e) =>
      extname(e.name).toLowerCase() === '.tsx' &&
      e.name !== 'preview-entry.tsx' &&
      e.name !== 'Example.tsx',
  );
  if (componentTsx.length > 0) {
    let hasDefaultExport = false;
    for (const e of componentTsx) {
      const src = await readFile(join(serveDirPath, e.name), 'utf8').catch(() => '');
      if (/export\s+default\b/.test(src)) {
        hasDefaultExport = true;
        break;
      }
    }
    if (!hasDefaultExport) {
      integrationFailures.push(
        `no default export found in component .tsx (${componentTsx.map((e) => e.name).join(', ')})`,
      );
    }
  } else {
    const jsSources = topEntries.filter(
      (e) =>
        ['.js', '.mjs'].includes(extname(e.name).toLowerCase()) &&
        !e.name.startsWith('preview.bundle'),
    );
    if (jsSources.length > 0) {
      let hasExport = false;
      for (const e of jsSources) {
        const src = await readFile(join(serveDirPath, e.name), 'utf8').catch(() => '');
        if (/export\s+(?:default|\{|function|const|class)/.test(src)) {
          hasExport = true;
          break;
        }
      }
      if (!hasExport) {
        integrationFailures.push(
          `no export statement found in emitted JS (${jsSources.map((e) => e.name).join(', ')})`,
        );
      }
    }
  }
}
for (const issue of integrationFailures) {
  blockers.push(`integration readiness failed: ${issue}`);
}

// ─── EXPLICIT CHECK BREAKDOWN ───
const visualCheck =
  compared.length === 0
    ? {
        status: 'UNVERIFIED',
        observed: false,
        details: 'No explicit reference provided; visual fidelity unverified',
        substitutions: false,
      }
    : sizeMismatchFrames.length > 0 || !visualWithinSubstitutions
      ? {
          status: 'FAIL',
          observed: true,
          details: `meanMAE=${meanMae}/255, fgMAE=${meanForegroundMae}/255, mismatch=${meanMismatchPercent}%, sizeMismatches=${sizeMismatchFrames.length}`,
          substitutions: false,
        }
      : {
          status: 'PASS',
          observed: true,
          substitutions: !visualWithinStrict,
          details: `meanMAE=${meanMae}/255, fgMAE=${meanForegroundMae}/255, mismatch=${meanMismatchPercent}%${
            visualWithinStrict ? '' : ' (within substitutions band, not strict band)'
          }`,
        };

const geometryCheck =
  compared.length === 0
    ? {
        status: 'UNVERIFIED',
        observed: false,
        details: 'No explicit reference provided; geometry/size unverified',
      }
    : sizeMismatchFrames.length > 0
      ? {
          status: 'FAIL',
          observed: true,
          details: `size mismatch on ${sizeMismatchFrames.length}/${compared.length} frame(s)`,
        }
      : {
          status: 'PASS',
          observed: true,
          details: `Reference and build dimensions matched on ${compared.length} frame(s)`,
        };

const compilationCheck = {
  status: compilationStatus,
  observed: compilationStatus === 'PASS' || compilationStatus === 'FAIL',
  details:
    compilationStatus === 'PASS'
      ? `tsc --noEmit --strict passed (${compileCheck.filesChecked.length} file(s): ${compileCheck.filesChecked.join(', ')})`
      : compilationStatus === 'FAIL'
        ? `tsc failed with ${compileCheck.errorCount} error(s): ${compileCheck.diagnostics?.[0] || 'error'}`
        : compilationStatus === 'SKIPPED'
          ? `TypeScript compilation skipped (${compileCheck.reason || '--skip-typecheck'})`
          : compilationStatus === 'NOT_APPLICABLE'
            ? 'No .tsx sources (plain HTML/static target)'
            : `TypeScript compilation unverified (${compileCheck.reason || 'unavailable'})`,
  reason: compileCheck.reason || null,
  filesChecked: compileCheck.filesChecked || [],
  errorCount: compileCheck.errorCount || 0,
  skipped: compilationStatus === 'SKIPPED',
};

const runtimeHealthCheck = {
  status: previewHealth,
  observed: true,
  details: healthIssues.length > 0 ? healthIssues.join('; ') : 'No console, page, network, or external-request errors',
};

const motionCheck = changingVideoRequiresMotion
  ? {
      status: motionOk ? 'PASS' : 'FAIL',
      observed: true,
      details: `framesVary=${framesVary}, actualMotion=${buildHasActualMotion}, renderAtSupported=${renderAtSupported}, renderAtDeterministic=${renderAtDeterministic}`,
    }
  : {
      status: 'NOT_APPLICABLE',
      observed: false,
      details:
        referenceMode === 'video'
          ? 'Reference video is stationary; no animation motion required'
          : 'No animated-video reference; motion check not applicable',
    };

const reducedMotionCheck = values['no-live']
  ? {
      status: 'SKIPPED',
      observed: false,
      details: 'Skipped via --no-live',
    }
  : !liveAudit
    ? {
        status: 'SKIPPED',
        observed: false,
        details: 'Live reduced-motion audit unavailable',
      }
    : liveAudit.reducedMotionSupported
      ? {
          status: 'PASS',
          observed: true,
          details: `Stable for ${liveAudit.reducedMotionSpanMs}ms under prefers-reduced-motion (hashEqual=${liveAudit.reducedMotionHashEqual}, maxMAE=${liveAudit.reducedMotionMaxMae})`,
        }
      : {
          status: 'FAIL',
          observed: true,
          details: `prefers-reduced-motion failed (hashEqual=${liveAudit.reducedMotionHashEqual}, maxMAE=${liveAudit.reducedMotionMaxMae}, maxBoxShift=${liveAudit.reducedMotionMaxBoxShift})`,
        };

const refRequires = {
  tabs: expectedTabs.length > 0,
  accordion: Boolean(getRefAccordion()),
  stepper: Boolean(getRefStepper()),
  checkbox: Boolean(getRefCheckboxes()),
  radio: Boolean(getRefRadio()),
  dropdown: Boolean(getRefDropdown()),
  pointer: Boolean(getRefPointerRequirement().required),
};
const refHasBehavior = Object.values(refRequires).some(Boolean);
const auditEntries = [
  ['tabs', tabAudit, refRequires.tabs],
  ['switch', switchAudit, false],
  ['accordion', accordionAudit, refRequires.accordion],
  ['range', rangeAudit, false],
  ['checkbox', checkboxAudit, refRequires.checkbox],
  ['radio', radioAudit, refRequires.radio],
  ['stepper', stepperAudit, refRequires.stepper],
  ['dropdown', dropdownAudit, refRequires.dropdown],
  ['pointer', pointerAudit, refRequires.pointer],
];
const presentAudits = auditEntries.filter(([, audit]) => audit);
const failedAudits = presentAudits.filter(([, audit]) => audit.passed === false);
const missingRequiredAudits = auditEntries
  .filter(([, audit, required]) => required && !audit)
  .map(([key]) => key);

let functionalStatus = 'NOT_APPLICABLE';
let functionalObserved = false;
let functionalDetails = 'No interactive controls or behavioral reference requirements detected';
if (failedAudits.length > 0) {
  functionalStatus = 'FAIL';
  functionalObserved = true;
  const firstFailure = failedAudits[0][1]?.failures?.[0] || 'audit failed';
  functionalDetails = `Failed audit(s): ${failedAudits
    .map(([key, audit]) => `${key} (${audit.failures?.[0] || 'failed'})`)
    .join('; ')}`;
  void firstFailure;
} else if (values['no-live']) {
  functionalStatus = 'SKIPPED';
  functionalDetails = refHasBehavior
    ? 'Reference requires behavioral checks, but live interaction audit was skipped (--no-live)'
    : 'Live interaction audit skipped (--no-live)';
} else if (isRemoteBuild) {
  functionalStatus = 'UNVERIFIED';
  functionalDetails = 'Remote build origin: interactive functional audits skipped';
} else if (presentAudits.length > 0) {
  functionalStatus = 'PASS';
  functionalObserved = true;
  functionalDetails = `Passed functional audits: ${presentAudits.map(([key]) => key).join(', ')}`;
} else if (missingRequiredAudits.length > 0) {
  functionalStatus = 'UNVERIFIED';
  functionalDetails = `Required functional audits did not run: ${missingRequiredAudits.join(', ')}`;
}

const accessibilityFailures = [];
for (const [key, audit] of [
  ['tabs', tabAudit],
  ['switch', switchAudit],
  ['accordion', accordionAudit],
  ['range', rangeAudit],
  ['radio', radioAudit],
  ['dropdown', dropdownAudit],
]) {
  if (audit && audit.keyboardTested && audit.keyboardPassed === false) {
    accessibilityFailures.push(`${key} keyboard navigation failed`);
  }
}
if (checkboxAudit && Array.isArray(checkboxAudit.labelFailures) && checkboxAudit.labelFailures.length > 0) {
  accessibilityFailures.push(`checkbox label association failed: ${checkboxAudit.labelFailures[0]}`);
}
if (liveAudit && liveAudit.svgIdUnique === false) {
  accessibilityFailures.push(`duplicate SVG IDs: ${(liveAudit.duplicateSvgIds || []).join(', ')}`);
}
const hasInteractiveControls = Boolean(
  tabAudit ||
    switchAudit ||
    accordionAudit ||
    rangeAudit ||
    checkboxAudit ||
    radioAudit ||
    stepperAudit ||
    dropdownAudit,
);
let accessibilityStatus = 'NOT_APPLICABLE';
let accessibilityObserved = false;
let accessibilityDetails = 'No interactive controls with keyboard/ARIA/label semantics';
if (values['no-live']) {
  accessibilityStatus = 'SKIPPED';
  accessibilityDetails = 'Skipped via --no-live';
} else if (isRemoteBuild) {
  accessibilityStatus = 'SKIPPED';
  accessibilityDetails = 'Remote build: keyboard/ARIA/label probes skipped';
} else if (accessibilityFailures.length > 0) {
  accessibilityStatus = 'FAIL';
  accessibilityObserved = true;
  accessibilityDetails = accessibilityFailures.join('; ');
} else if (hasInteractiveControls) {
  accessibilityStatus = 'PASS';
  accessibilityObserved = true;
  accessibilityDetails = `Keyboard/ARIA/label checks passed for: ${presentAudits
    .filter(([key]) => !['pointer'].includes(key))
    .map(([key]) => key)
    .join(', ')}`;
}
if (accessibilityFailures.length > 0) {
  blockers.push(`accessibility failed: ${accessibilityFailures.join('; ')}`);
}

const integrationReadinessCheck = {
  status:
    integrationFailures.length > 0
      ? 'FAIL'
      : compilationStatus === 'SKIPPED' || compilationStatus === 'UNVERIFIED'
        ? 'UNVERIFIED'
        : 'PASS',
  observed: true,
  details:
    integrationFailures.length > 0
      ? integrationFailures.join('; ')
      : compilationStatus === 'SKIPPED' || compilationStatus === 'UNVERIFIED'
        ? `Compilation status is ${compilationStatus}; integration compile check unverified`
        : `Clean exports/package, unique SVG IDs, zero external requests, compilation=${compilationStatus}`,
};

const checks = {
  visual: visualCheck,
  geometry: geometryCheck,
  compilation: compilationCheck,
  runtimeHealth: runtimeHealthCheck,
  previewConsistency: previewCheck,
  motion: motionCheck,
  reducedMotion: reducedMotionCheck,
  functionalBehavior: {
    status: functionalStatus,
    observed: functionalObserved,
    inferred: Boolean(refHasBehavior && !functionalObserved),
    details: functionalDetails,
  },
  accessibility: {
    status: accessibilityStatus,
    observed: accessibilityObserved,
    details: accessibilityDetails,
  },
  integrationReadiness: integrationReadinessCheck,
};

const observedChecks = Object.entries(checks)
  .filter(([, check]) => check.status === 'PASS')
  .map(([key]) => key);
const unverifiedChecks = Object.entries(checks)
  .filter(([, check]) => check.status === 'UNVERIFIED')
  .map(([key]) => key);
const skippedChecks = Object.entries(checks)
  .filter(([, check]) => check.status === 'SKIPPED')
  .map(([key]) => key);
const failedChecks = Object.entries(checks)
  .filter(([, check]) => check.status === 'FAIL')
  .map(([key]) => key);

let verdict = 'UNVERIFIED';
const verdictReasons = [];

if (blockers.length > 0 || failedChecks.length > 0) {
  verdict = 'NOT READY';
  verdictReasons.push(...blockers);
  if (blockers.length === 0) {
    verdictReasons.push(...failedChecks.map((key) => `${key} check failed: ${checks[key].details}`));
  }
} else {
  const unverifiedReasons = [];
  const addUnverifiedReason = (msg) => {
    if (msg && !unverifiedReasons.includes(msg)) unverifiedReasons.push(msg);
  };
  if (compared.length === 0) {
    addUnverifiedReason(
      'No explicit reference provided (--ref-url, --ref-video, or --ref-image); visual fidelity is unverified',
    );
  }
  if (values['no-live']) {
    addUnverifiedReason('Live interaction and reduced-motion audit skipped (--no-live); cannot mark READY');
  }
  if (isRemoteBuild) {
    addUnverifiedReason(
      'Unsafe interactive probes skipped on remote build origin; live interaction readiness is unverified',
    );
  }
  for (const key of unverifiedChecks) {
    if (key === 'compilation') {
      addUnverifiedReason(
        `TypeScript compilation unverified: ${compileCheck.reason || 'tsc unavailable'}`,
      );
    } else if (key === 'visual' || key === 'geometry') {
      if (compared.length > 0) addUnverifiedReason(`${key} unverified: ${checks[key].details}`);
    } else {
      addUnverifiedReason(`${key} unverified: ${checks[key].details}`);
    }
  }
  if (checks.compilation.status === 'SKIPPED') {
    addUnverifiedReason(
      `TypeScript compilation skipped: ${compileCheck.reason || '--skip-typecheck'}`,
    );
  }
  for (const key of skippedChecks) {
    if (['reducedMotion', 'functionalBehavior', 'accessibility'].includes(key)) {
      if (!values['no-live'] && !isRemoteBuild) {
        addUnverifiedReason(`${key} skipped: ${checks[key].details}`);
      }
    } else {
      addUnverifiedReason(`${key} skipped: ${checks[key].details}`);
    }
  }
  if (unverifiedReasons.length > 0) {
    verdict = 'UNVERIFIED';
    verdictReasons.push(...unverifiedReasons);
  } else {
    const nonPassing = Object.entries(checks).filter(
      ([, check]) => !['PASS', 'NOT_APPLICABLE'].includes(check.status),
    );
    if (nonPassing.length > 0) {
      verdict = 'NOT READY';
      verdictReasons.push(
        ...nonPassing.map(([key, check]) => `${key} check is ${check.status}: ${check.details}`),
      );
    } else if (
      checks.visual.status === 'PASS' &&
      !checks.visual.substitutions &&
      visualWithinStrict
    ) {
      verdict = 'READY';
      verdictReasons.push(`All observed checks passed: ${observedChecks.join(', ')}`);
    } else if (checks.visual.status === 'PASS' && visualWithinSubstitutions) {
      verdict = 'READY WITH SUBSTITUTIONS';
      verdictReasons.push(
        `Visual diff within substitutions band (meanMAE=${meanMae}/255 [target <=8], fgMAE=${meanForegroundMae}/255 [target <=12], meanMismatch=${meanMismatchPercent}% [target <=5%])`,
      );
      verdictReasons.push(
        `All observed non-visual checks passed: ${observedChecks
          .filter((key) => key !== 'visual')
          .join(', ')}`,
      );
      verdictReasons.push('Cosmetic visual differences explicitly documented in diagnostics/nextFixes');
    } else {
      verdict = 'NOT READY';
      verdictReasons.push(
        'Visual check did not meet READY or READY WITH SUBSTITUTIONS thresholds',
      );
    }
  }
}

const visualStatus =
  visualCheck.status === 'PASS' && visualCheck.substitutions
    ? 'PASS_WITH_SUBSTITUTIONS'
    : visualCheck.status;

const liveStatus = values['no-live']
  ? 'SKIPPED'
  : isRemoteBuild
    ? liveAudit?.reducedMotionSupported === false || (tabAudit && !tabAudit.passed)
      ? 'FAIL'
      : 'RESTRICTED_REMOTE'
    : liveAudit?.reducedMotionSupported &&
        liveAudit?.svgIdUnique !== false &&
        (!tabAudit || tabAudit.passed) &&
        (!switchAudit || switchAudit.passed) &&
        (!accordionAudit || accordionAudit.passed) &&
        (!rangeAudit || rangeAudit.passed) &&
        (!checkboxAudit || checkboxAudit.passed) &&
        (!radioAudit || radioAudit.passed) &&
        (!stepperAudit || stepperAudit.passed) &&
        (!dropdownAudit || dropdownAudit.passed) &&
        (!pointerAudit || pointerAudit.passed)
      ? 'PASS'
      : 'FAIL';

const compileSummary =
  compilationStatus === 'PASS'
    ? ', tsc=PASS'
    : compilationStatus === 'FAIL'
      ? ', tsc=FAIL'
      : compilationStatus === 'SKIPPED'
        ? ', tsc=SKIPPED'
        : '';
const summaryLine =
  compared.length > 0
    ? `meanMAE=${meanMae}/255, fgMAE=${meanForegroundMae}/255, mismatch=${meanMismatchPercent}%, health=${previewHealth}${compileSummary}`
    : `No reference compared; previewHealth=${previewHealth}${compileSummary}`;

const report = {
  buildUrl: buildUrl.href,
  verifiedAt: new Date().toISOString(),
  selector: selectorUsed,
  strict: values.strict,
  noLive: values['no-live'],
  isRemoteBuild,
  previewHealth,
  summary: summaryLine,
  verdict,
  verdictReasons,
  checks,
  observedChecks,
  unverifiedChecks,
  skippedChecks,
  compileCheck,
  previewConsistency: previewCheck,
  reference: {
    mode: referenceMode,
    source: referenceSource,
    autoSelected: false,
    videoChanges: refVideoChanges,
    videoMotionMaxMae: refMotionMaxMae,
    videoMotionMaxMismatchPercent: refMotionMaxMismatchPercent,
    endpointsIncluded: videoEndpointsIncluded,
  },
  renderAtSupported,
  renderAtAudit: {
    supported: renderAtSupported,
    deterministic: renderAtDeterministic,
    reseekMae: renderAtReseekMae,
    reseekMismatchPercent: renderAtReseekMismatch,
    holdMae: renderAtHoldMae,
    holdMismatchPercent: renderAtHoldMismatch,
    error: renderAtError,
  },
  framesTested: frameResults.length,
  framesCompared: compared.length,
  framesVary,
  motionAudit: {
    framesVary,
    actualMotion: buildHasActualMotion,
    buildMotionMaxMae,
    buildMotionMaxMismatchPercent,
    requiredByVideo: changingVideoRequiresMotion,
    passed: changingVideoRequiresMotion ? buildHasActualMotion : null,
  },
  sizeMismatchCount: sizeMismatchFrames.length,
  meanMae,
  maxMae,
  meanMismatchPercent,
  meanForegroundMae,
  meanForegroundMismatchPercent,
  visualStatus,
  liveStatus,
  health,
  diagnostics: diagnosticsSummary,
  nextFixes,
  consoleErrors,
  pageErrors,
  failedRequests,
  externalRequests: uniqueExternalRequests,
  liveAudit,
  tabAudit,
  switchAudit,
  accordionAudit,
  rangeAudit,
  pointerAudit,
  stepperAudit,
  checkboxAudit,
  radioAudit,
  dropdownAudit,
  frames: frameResults,
  blockers,
  failureReasons: [...blockers],
};

await writeJson(join(outDir, 'report.json'), report);

// Sync verification summary & frame-0 images into <serveDir>/verification/ so preview.html displays live results!
const shouldSyncPreview =
  Boolean(serveDirPath) &&
  !values['no-sync-preview'] &&
  (values['sync-preview'] || existsSync(join(serveDirPath, 'preview.html')));

if (shouldSyncPreview) {
  const realServeDir = await realpath(serveDirPath);
  const previewVerifyDir = join(serveDirPath, 'verification');
  let verifyDirStat = null;
  try {
    verifyDirStat = await lstat(previewVerifyDir);
  } catch (err) {
    if (err?.code !== 'ENOENT') throw err;
  }
  if (verifyDirStat?.isSymbolicLink()) {
    fail(
      `refusing to sync verification artifacts: ${previewVerifyDir} is a symlink`,
    );
  }
  if (verifyDirStat && !verifyDirStat.isDirectory()) {
    fail(
      `refusing to sync verification artifacts: ${previewVerifyDir} is not a directory`,
    );
  }
  await mkdir(previewVerifyDir, { recursive: true });
  let realPreviewVerifyDir;
  try {
    realPreviewVerifyDir = await realpath(previewVerifyDir);
  } catch (err) {
    fail(
      `cannot resolve verification sync directory ${previewVerifyDir}: ${err.message}`,
    );
  }
  if (!isPathContained(realServeDir, realPreviewVerifyDir)) {
    fail(
      `refusing to sync verification artifacts outside --serve directory: ${previewVerifyDir}`,
    );
  }
  const assertSafeSyncTarget = async (targetPath, label) => {
    const parentReal = await realpath(dirname(targetPath));
    if (!isPathContained(realServeDir, parentReal)) {
      fail(
        `refusing to write verification artifact "${label}" outside --serve directory`,
      );
    }
    let targetStat = null;
    try {
      targetStat = await lstat(targetPath);
    } catch (err) {
      if (err?.code !== 'ENOENT') throw err;
    }
    if (targetStat?.isSymbolicLink()) {
      fail(
        `refusing to write verification artifact "${label}" through a symlink`,
      );
    }
  };
  await assertSafeSyncTarget(join(previewVerifyDir, 'report.json'), 'report.json');
  await writeJson(join(previewVerifyDir, 'report.json'), report);
  for (const fname of ['comparison.png', 'ref-0.png', 'build-0.png']) {
    const src = join(outDir, fname);
    const dst = join(previewVerifyDir, fname);
    if (existsSync(src)) {
      await assertSafeSyncTarget(dst, fname);
      await copyFile(src, dst).catch(() => {});
    } else {
      // Remove stale copied artifact if this run did not produce a fresh one.
      await unlink(dst).catch(() => {});
    }
  }
}

console.log(`Verification report saved to ${outDir}/report.json`);
console.log(
  `- Verdict: ${verdict} | previewHealth: ${previewHealth} | renderAt(t): ${renderAtSupported}${renderAtDeterministic !== null ? ` (deterministic=${renderAtDeterministic})` : ''} | framesVary: ${framesVary}`,
);
if (compileCheck.ran) {
  console.log(
    `- TypeScript check: ${compileCheck.passed ? 'PASS' : `FAIL (${compileCheck.errorCount} error(s))`} [${compileCheck.filesChecked.join(', ')}]`,
  );
} else if (compilationStatus === 'SKIPPED') {
  console.log(`- TypeScript check: SKIPPED (${compileCheck.reason || '--skip-typecheck'})`);
} else if (compilationStatus === 'UNVERIFIED') {
  console.log(`- TypeScript check: UNVERIFIED (${compileCheck.reason || 'unavailable'})`);
}
console.log(
  `- Checks: ${Object.entries(checks)
    .map(([key, value]) => `${key}=${value.status}`)
    .join(' | ')}`,
);
if (previewCheck.status === 'FAIL') {
  console.log(`- Preview consistency: FAIL (${previewCheck.details})`);
}
if (compared.length > 0) {
  console.log(
    `- Frame diff (${compared.length} frames, ${referenceMode}): meanMAE=${meanMae}/255, fgMAE=${meanForegroundMae}/255, maxMAE=${maxMae}/255, meanMismatch=${meanMismatchPercent}%, sizeMismatches=${sizeMismatchFrames.length}`,
  );
  if (diagnosticsSummary) {
    const z = diagnosticsSummary.zones;
    console.log(
      `- Zones: IoU=${diagnosticsSummary.silhouetteIoU ?? 'null'} | bg=${z.backgroundMae}, interior=${z.interiorMae}, bevel=${z.bevelMae}, rim=${z.rimMae} | contrastDelta=${diagnosticsSummary.contrastDelta}`,
    );
  }
  if (nextFixes.length > 0) {
    console.log(`- Top fix: ${nextFixes[0]}`);
  }
}
console.log(
  `- Runtime health (${previewHealth}): consoleErrors=${consoleErrors.length}, pageErrors=${pageErrors.length}, failedReq=${failedRequests.length}, externalReq=${uniqueExternalRequests.length}`,
);
if (liveAudit) {
  console.log(
    `- Live audit: hover=${liveAudit.hoverPixelsChanged}, press=${liveAudit.pressPixelsChanged}, sweep=${liveAudit.pointerSweepReacts}, drag=${liveAudit.dragPixelsChanged}, reducedMotion=${liveAudit.reducedMotionSupported} (hashEqual=${liveAudit.reducedMotionHashEqual}, maxMAE=${liveAudit.reducedMotionMaxMae ?? 'n/a'})`,
  );
  if (liveAudit.controlsDetected.length > 0) {
    console.log(
      `- Controls: [${liveAudit.controlsDetected.join(', ')}] | keyboardTested=${liveAudit.keyboardTested} | keyboardPassed=${liveAudit.keyboardPassed} | svgIdUnique=${liveAudit.svgIdUnique}`,
    );
  }
}
if (verdictReasons.length > 0 && verdict !== 'READY') {
  console.log(`- Reasons: ${verdictReasons.join(' ; ')}`);
}

if (values.strict && verdict !== 'READY') {
  fail(`--strict failed: verdict is ${verdict} (${verdictReasons.join('; ')})`);
}
if (!values['no-fail-exit'] && (verdict === 'NOT READY' || previewHealth === 'FAIL')) {
  process.exit(1);
}
