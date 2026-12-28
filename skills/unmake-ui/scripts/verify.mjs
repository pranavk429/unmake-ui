#!/usr/bin/env node
// Deterministic Frame-by-Frame (window.renderAt(t, params)), Strict TypeScript Compile Check,
// Foreground-Cropped Semantic Zone Diagnostics, Real Reduced-Motion Freeze Audit,
// Clock-Frozen Pointer/Keyboard/Multi-Instance Verifier for unmake-ui v3.0 (by Pranav / @pranavk429).
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, statSync } from 'node:fs';
import { copyFile, mkdir, readdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs, promisify } from 'node:util';
import { launchBrowser } from './lib/browser.mjs';
import {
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
import { serveDirectory } from './lib/static-server.mjs';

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

/**
 * Runs strict TypeScript compilation check on all .tsx files inside serveDirPath
 * using the local scripts/node_modules/.bin/tsc and a temporary tsconfig inside outDir.
 */
async function runTypeScriptCompileCheck(serveDirPath, outDirPath) {
  let entries;
  try {
    entries = await readdir(serveDirPath, { withFileTypes: true });
  } catch {
    return { ran: false, passed: null, errorCount: 0, diagnostics: [], filesChecked: [] };
  }

  const tsxFiles = entries
    .filter((e) => e.isFile() && extname(e.name).toLowerCase() === '.tsx')
    .map((e) => resolve(serveDirPath, e.name))
    .sort();

  if (tsxFiles.length === 0) {
    return { ran: false, passed: null, errorCount: 0, diagnostics: [], filesChecked: [] };
  }

  const tscBin = resolve(SCRIPTS_NODE_MODULES, '.bin', process.platform === 'win32' ? 'tsc.cmd' : 'tsc');
  const tscJs = resolve(SCRIPTS_NODE_MODULES, 'typescript', 'bin', 'tsc');
  if (!existsSync(tscBin) && !existsSync(tscJs)) {
    return {
      ran: false,
      passed: null,
      errorCount: 0,
      diagnostics: ['local TypeScript compiler (tsc) not found in scripts/node_modules'],
      filesChecked: tsxFiles.map((f) => f.split('/').pop()),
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
    files: [tmpCssDts, ...tsxFiles],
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
      errorCount: 0,
      diagnostics: [],
      filesChecked: tsxFiles.map((f) => f.split('/').pop()),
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
      errorCount: Math.max(1, lines.length || fallbackLines.length),
      diagnostics: fallbackLines.slice(0, 20),
      filesChecked: tsxFiles.map((f) => f.split('/').pop()),
    };
  } finally {
    await unlink(tmpTsconfig).catch(() => {});
    await unlink(tmpCssDts).catch(() => {});
  }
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
    await assertValidImageFile(fullFramePath, `--ref-video frame (${row.file})`);
    extracted.push({ id: row.id ?? idx, t: tVal, file: row.file, refImagePath: fullFramePath, origIdx: idx });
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

const expectedTabs = await loadExpectedTabs(refUrlDir);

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

await mkdir(join(outDir, 'frames'), { recursive: true });
await mkdir(join(outDir, 'diffs'), { recursive: true });

// ─── STRICT TYPESCRIPT COMPILATION CHECK ───
let compileCheck = { ran: false, passed: null, errorCount: 0, diagnostics: [], filesChecked: [] };
if (serveDirPath && !values['skip-typecheck']) {
  compileCheck = await runTypeScriptCompileCheck(serveDirPath, outDir);
}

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

async function runAccordionAudit(page, sel) {
  const buttons = await page.evaluate((targetSel) => {
    const root = document.querySelector(targetSel);
    if (!root) return [];
    const isRoot = root.matches('button[aria-expanded]');
    const raw = isRoot ? [root] : [...root.querySelectorAll('button[aria-expanded]')];
    const out = [];
    for (let domIndex = 0; domIndex < raw.length && out.length < 2; domIndex += 1) {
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
        label: (el.getAttribute('aria-label') || el.innerText || el.textContent || '').trim() || `accordion#${domIndex + 1}`,
      });
    }
    return out;
  }, sel);

  if (buttons.length === 0) return null;

  const failures = [];
  for (const btn of buttons) {
    const loc = btn.isRoot
      ? page.locator(sel).first()
      : page.locator(sel).first().locator('button[aria-expanded]').nth(btn.domIndex);
    const before = await loc.getAttribute('aria-expanded');
    try {
      await loc.click({ timeout: 2500 });
      await sleep(140);
    } catch (err) {
      failures.push(`clicking accordion button "${btn.label}" failed: ${String(err.message || err).split('\n')[0]}`);
      continue;
    }
    const afterClick = await loc.getAttribute('aria-expanded');
    if (afterClick === before) {
      failures.push(`clicking accordion button "${btn.label}" did not toggle aria-expanded (stayed "${before}")`);
      continue;
    }
    await loc.focus().catch(() => {});
    await sleep(40);
    await page.keyboard.press('Enter');
    await sleep(140);
    let afterKey = await loc.getAttribute('aria-expanded');
    if (afterKey === afterClick) {
      await page.keyboard.press(' ');
      await sleep(140);
      afterKey = await loc.getAttribute('aria-expanded');
    }
    if (afterKey === afterClick) {
      failures.push(`keyboard Enter/Space did not toggle accordion button "${btn.label}"`);
    }
  }

  return {
    testedCount: buttons.length,
    keyboardTested: true,
    keyboardPassed: failures.length === 0,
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
      failures.push(`keyboard ArrowRight/ArrowLeft did not change range input "${rng.label}" (stayed "${before}")`);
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
    tempServer = await serveDirectory(serveDirPath, values.entry.trim(), { autoBundleReact: true });
    const servedUrl = new URL(tempServer.url);
    if (!servedUrl.searchParams.has('bare')) {
      servedUrl.searchParams.set('bare', '1');
    }
    buildUrl = parseHttpUrl(servedUrl.href, 'Build URL');
  }
  isRemoteBuild = !(isPrivateHost(buildUrl.hostname) || buildUrl.hostname === '::1');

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
      accordionAudit = await runAccordionAudit(livePage, selectorUsed);
      rangeAudit = await runRangeAudit(livePage, selectorUsed);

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

    const kbdAudits = [tabAudit, switchAudit, accordionAudit, rangeAudit].filter((a) => a && a.keyboardTested);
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

if (compileCheck.ran && !compileCheck.passed) {
  blockers.push(
    `TypeScript compilation failed (${compileCheck.errorCount} error(s)): ${compileCheck.diagnostics[0] || 'tsc error'}`,
  );
}

if (sizeMismatchFrames.length > 0) {
  const first = sizeMismatchFrames[0];
  blockers.push(
    `size mismatch on ${sizeMismatchFrames.length}/${compared.length} frame(s) (e.g. ${first.label}: ref ${first.refSize.width}x${first.refSize.height} vs build ${first.buildSize.width}x${first.buildSize.height}, aspectDelta=${first.aspectDelta})`,
  );
}

if (compared.length > 0 && (meanMae > 18 || meanMismatchPercent > 15 || (meanForegroundMae !== null && meanForegroundMae > 26))) {
  blockers.push(
    `visual diff exceeds threshold (meanMAE=${meanMae}/255 [max 18], fgMAE=${meanForegroundMae}/255 [max 26], meanMismatch=${meanMismatchPercent}% [max 15%])`,
  );
}

if (renderAtError) {
  blockers.push(`window.renderAt(t, params) threw an error: ${renderAtError}`);
}

const changingVideoRequiresMotion = referenceMode === 'video' && refVideoChanges === true;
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

let verdict = 'UNVERIFIED';
const verdictReasons = [];

if (blockers.length > 0) {
  verdict = 'NOT READY';
  verdictReasons.push(...blockers);
} else if (compared.length === 0) {
  verdict = 'UNVERIFIED';
  verdictReasons.push('No explicit reference provided (--ref-url, --ref-video, or --ref-image); visual fidelity is unverified');
  if (values['no-live']) {
    verdictReasons.push('Live interaction and reduced-motion audit skipped (--no-live)');
  } else if (isRemoteBuild) {
    verdictReasons.push('Remote build origin: unsafe interactive probes skipped');
  }
} else if (values['no-live']) {
  verdict = 'UNVERIFIED';
  verdictReasons.push('Live interaction and reduced-motion audit skipped (--no-live); cannot mark READY');
} else if (isRemoteBuild) {
  verdict = 'UNVERIFIED';
  verdictReasons.push('Unsafe interactive probes skipped on remote build origin; live interaction readiness is unverified');
} else if (meanMae <= 8 && meanMismatchPercent <= 5 && (meanForegroundMae === null || meanForegroundMae <= 12)) {
  verdict = 'READY';
  verdictReasons.push('All visual, foreground, size, TypeScript, runtime health, reduced-motion, and control checks passed');
} else {
  verdict = 'READY WITH SUBSTITUTIONS';
  verdictReasons.push(
    `Visual diff within substitutions band (meanMAE=${meanMae}/255 [target <=8], fgMAE=${meanForegroundMae}/255 [target <=12], meanMismatch=${meanMismatchPercent}% [target <=5%])`,
  );
}

const visualStatus =
  compared.length === 0
    ? 'UNVERIFIED'
    : sizeMismatchFrames.length > 0 || meanMae > 18 || meanMismatchPercent > 15
      ? 'FAIL'
      : meanMae <= 8 && meanMismatchPercent <= 5 && (meanForegroundMae === null || meanForegroundMae <= 12)
        ? 'PASS'
        : 'PASS_WITH_SUBSTITUTIONS';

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
        (!rangeAudit || rangeAudit.passed)
      ? 'PASS'
      : 'FAIL';

const summaryLine =
  compared.length > 0
    ? `meanMAE=${meanMae}/255, fgMAE=${meanForegroundMae}/255, mismatch=${meanMismatchPercent}%, health=${previewHealth}${compileCheck.ran ? `, tsc=${compileCheck.passed ? 'PASS' : 'FAIL'}` : ''}`
    : `No reference compared; previewHealth=${previewHealth}${compileCheck.ran ? `, tsc=${compileCheck.passed ? 'PASS' : 'FAIL'}` : ''}`;

const report = {
  buildUrl: buildUrl.href,
  verifiedAt: new Date().toISOString(),
  selector: selectorUsed,
  strict: values.strict,
  noLive: values['no-live'],
  isRemoteBuild,
  previewHealth,
  summary: summaryLine,
  compileCheck,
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
  frames: frameResults,
  blockers,
  failureReasons: [...blockers],
  verdictReasons,
  verdict,
};

await writeJson(join(outDir, 'report.json'), report);

// Sync verification summary & frame-0 images into <serveDir>/verification/ so preview.html displays live results!
const shouldSyncPreview =
  Boolean(serveDirPath) &&
  !values['no-sync-preview'] &&
  (values['sync-preview'] || existsSync(join(serveDirPath, 'preview.html')));

if (shouldSyncPreview) {
  const previewVerifyDir = join(serveDirPath, 'verification');
  await mkdir(previewVerifyDir, { recursive: true });
  await writeJson(join(previewVerifyDir, 'report.json'), report);
  for (const fname of ['comparison.png', 'ref-0.png', 'build-0.png']) {
    const src = join(outDir, fname);
    if (existsSync(src)) {
      await copyFile(src, join(previewVerifyDir, fname)).catch(() => {});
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
