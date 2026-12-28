#!/usr/bin/env node
// Bounded Automated Emit -> Verify -> Diagnose -> Fix Improvement Loop
// with Best-Result Snapshot Preservation for unmake-ui v3.0 (by Pranav / @pranavk429).
//
// Safety invariants:
//   1. All inputs (IR + reference) are validated BEFORE any file is touched.
//   2. Existing user builds in --out are never overwritten by Iteration 0; they are
//      verified in isolation to establish the baseline.
//   3. Every candidate iteration runs in a fresh mkdtemp() directory with a fresh
//      empty verify dir, so stale reports/artifacts can never leak into a run.
//   4. verify.mjs exit codes + fresh report.json + reference.source match are enforced.
//   5. Live IR/out/verify directories are only updated on baseline population or a
//      strictly-better, non-regressing iteration. Promotion is crash-safe with full
//      snapshot rollback on error/SIGINT/SIGTERM.
import { execFile } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import {
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  unlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import {
  basename,
  dirname,
  extname,
  isAbsolute,
  join,
  parse,
  relative,
  resolve,
  sep,
} from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import {
  assertContainedRealpath,
  fail,
  isPathContained,
  round,
  toInt,
  writeJson,
} from './lib/common.mjs';
import { createDefaultIr, validateIr } from './lib/ir.mjs';
import { isShaderArchetype } from './lib/shader-kernels.mjs';

const SCRIPTS_DIR = dirname(fileURLToPath(import.meta.url));
const EMIT_SCRIPT = resolve(SCRIPTS_DIR, 'emit.mjs');
const VERIFY_SCRIPT = resolve(SCRIPTS_DIR, 'verify.mjs');
const AUTOTUNE_SCRIPT = resolve(SCRIPTS_DIR, 'autotune.mjs');

const HELP = `Usage: node improve.mjs [options]

Bounded automated improvement loop for unmake-ui v3.0:
  1. Validates IR + reference inputs before touching any file.
  2. Verifies an existing build in --out first (in isolation) or emits into a staged
     directory if --out has no build yet.
  3. Stops immediately if verdict is READY.
  4. Applies targeted, safe IR fixes from ranked verification diagnostics:
     - Size mismatch -> aligns ir.geometry.width/height (and stageWidth/stageHeight) to reference.
     - Background mismatch -> aligns ir.domSlots.background to measured reference border hex.
     - Built-in shader optical error -> invokes autotune.mjs (preserving captured shaders).
  5. Re-emits, re-verifies in fresh isolated temp dirs, and compares composite score.
  6. Only promotes a snapshot that strictly improves score without regressing compile/functional
     checks; restores the exact previous snapshot on rollback/failure/interruption.
  7. Saves iteration history to .uui/improve/history.json (or alongside --ir).

Options:
  --ir <path>             Path to Component IR JSON (default: .uui/component.ir.json)
  --target <react|html>   Target format to emit & verify (default: react)
  --out <dir>             Output component directory (default: ./output)
  --ref-url <dir>         Reference URL artifacts directory
  --ref-video <dir>       Reference video artifacts directory
  --ref-image <file>      Reference PNG image file
  --max-iterations <n>    Max improvement iterations, 1..8 (default: 3)
  --allow-local           Passed through for local references (no-op for file refs)
  --history <path>        Override history JSON output path
  -h, --help              Show this help
`;

let parsed;
try {
  parsed = parseArgs({
    options: {
      ir: { type: 'string', default: '.uui/component.ir.json' },
      target: { type: 'string', default: 'react' },
      out: { type: 'string', default: './output' },
      'ref-url': { type: 'string' },
      'ref-video': { type: 'string' },
      'ref-image': { type: 'string' },
      'max-iterations': { type: 'string', default: '3' },
      'allow-local': { type: 'boolean', default: false },
      history: { type: 'string' },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });
} catch (err) {
  fail(err.message);
}

const { values } = parsed;
if (values.help) {
  console.log(HELP);
  process.exit(0);
}

if (!['react', 'html'].includes(values.target)) {
  fail(`--target must be "react" or "html", got "${values.target}"`);
}
if (!values.out || !values.out.trim()) {
  fail('--out must not be empty');
}
if (!values.ir || !values.ir.trim()) {
  fail('--ir must not be empty');
}

const irPath = resolve(values.ir.trim());
const outDir = resolve(values.out.trim());
const maxIterations = toInt(values['max-iterations'], '--max-iterations', 1, 8);
const uuiBaseDir = dirname(irPath);
const verifyOutDir = join(uuiBaseDir, 'verify');
const historyPath = values.history
  ? resolve(values.history)
  : join(uuiBaseDir, 'improve', 'history.json');

class ImproveError extends Error {
  constructor(message, code = 1) {
    super(message);
    this.exitCode = code;
  }
}

const die = (message, code = 1) => {
  throw new ImproveError(message, code);
};

function validateOutDirSafety() {
  const resolvedCwd = resolve(process.cwd());
  if (outDir === resolvedCwd) {
    die(`--out must not be the current working directory: ${outDir}`);
  }
  if (outDir === parse(outDir).root) {
    die(`--out must not be the filesystem root: ${outDir}`);
  }
  if (isPathContained(outDir, irPath)) {
    die(`--out must not equal or contain the Component IR path (${irPath}): ${outDir}`);
  }
  if (isPathContained(outDir, verifyOutDir) || outDir === verifyOutDir) {
    die(`--out must not equal or contain the verify output directory (${verifyOutDir}): ${outDir}`);
  }
  if (isPathContained(verifyOutDir, outDir)) {
    die(`--out must not be inside the verify output directory (${verifyOutDir}): ${outDir}`);
  }
  if (isPathContained(outDir, historyPath)) {
    die(`--out must not equal or contain the history path (${historyPath}): ${outDir}`);
  }
  if (existsSync(outDir)) {
    let st;
    try {
      st = statSync(outDir);
    } catch (err) {
      die(`cannot inspect --out (${outDir}): ${err.message}`);
    }
    if (!st.isDirectory()) {
      die(`--out exists and is not a directory: ${outDir}`);
    }
  }
}

let tempRoot = null;
let activeChild = null;
let interruptedSignal = null;
let inPromotion = false;
let promotionAbort = false;

function handleSignal(sig) {
  if (interruptedSignal) return;
  interruptedSignal = sig;
  if (inPromotion) {
    promotionAbort = true;
    return;
  }
  if (activeChild && !activeChild.killed) {
    try {
      activeChild.kill(sig);
    } catch {
      // ignore
    }
  }
}
process.on('SIGINT', () => handleSignal('SIGINT'));
process.on('SIGTERM', () => handleSignal('SIGTERM'));

function checkInterrupted() {
  if (interruptedSignal) {
    throw new ImproveError(
      `interrupted by ${interruptedSignal}`,
      interruptedSignal === 'SIGINT' ? 130 : 143,
    );
  }
  if (inPromotion && promotionAbort) {
    throw new ImproveError(
      `interrupted by ${interruptedSignal || 'signal'}`,
      interruptedSignal === 'SIGTERM' ? 143 : 130,
    );
  }
}

function runNode(scriptPath, args) {
  return new Promise((resolvePromise) => {
    const child = execFile(
      process.execPath,
      [scriptPath, ...args],
      { maxBuffer: 10 * 1024 * 1024, cwd: process.cwd() },
      (err, stdout, stderr) => {
        if (activeChild === child) activeChild = null;
        if (err) {
          const code = typeof err.code === 'number' ? err.code : 1;
          resolvePromise({
            code,
            stdout: stdout || '',
            stderr: stderr || err.message || '',
          });
        } else {
          resolvePromise({ code: 0, stdout: stdout || '', stderr: stderr || '' });
        }
      },
    );
    activeChild = child;
  });
}

function assertNonEmptyFileSync(filePath, label) {
  if (!existsSync(filePath)) die(`${label} not found: ${filePath}`);
  let st;
  try {
    st = statSync(filePath);
  } catch (err) {
    die(`cannot inspect ${label} (${filePath}): ${err.message}`);
  }
  if (!st.isFile() || st.size === 0) {
    die(`${label} is empty or not a regular file: ${filePath}`);
  }
}

function assertDirectorySync(dirPath, label) {
  if (!existsSync(dirPath)) die(`${label} not found: ${dirPath}`);
  let st;
  try {
    st = statSync(dirPath);
  } catch (err) {
    die(`cannot inspect ${label} (${dirPath}): ${err.message}`);
  }
  if (!st.isDirectory()) die(`${label} is not a directory: ${dirPath}`);
}

/**
 * Lower score is better. Combines verdict tier, structural/runtime blockers,
 * foreground-cropped MAE, and global MAE monotonically.
 */
const ALL_AUDIT_KEYS = [
  'tabAudit',
  'switchAudit',
  'accordionAudit',
  'rangeAudit',
  'stepperAudit',
  'checkboxAudit',
  'radioAudit',
  'dropdownAudit',
  'pointerAudit',
];

function computeCompositeScore(report) {
  const tierPenalty =
    report.verdict === 'READY'
      ? 0
      : report.verdict === 'READY WITH SUBSTITUTIONS'
        ? 20
        : report.verdict === 'UNVERIFIED'
          ? 60
          : 120;

  let penalty = tierPenalty;
  if (report.compileCheck?.ran && !report.compileCheck.passed) penalty += 100;
  if (report.previewHealth === 'FAIL') penalty += 50;
  if (report.checks?.previewConsistency?.status === 'FAIL') penalty += 50;
  if ((report.sizeMismatchCount || 0) > 0) penalty += 40;
  if (report.liveAudit && report.liveAudit.reducedMotionSupported === false) penalty += 30;
  if (report.liveAudit && report.liveAudit.svgIdUnique === false) penalty += 30;
  for (const key of ALL_AUDIT_KEYS) {
    if (report[key] && !report[key].passed) penalty += 30;
  }
  if (report.motionAudit?.requiredByVideo && !report.motionAudit.passed) penalty += 40;

  const fgMae =
    typeof report.meanForegroundMae === 'number' ? report.meanForegroundMae : report.meanMae ?? 50;
  const gMae = typeof report.meanMae === 'number' ? report.meanMae : 50;
  penalty += 0.6 * fgMae + 0.4 * gMae;
  return round(penalty, 3);
}

function hasFunctionalRegression(bestReport, nextReport) {
  if (!bestReport || !nextReport) return true;
  if (bestReport.compileCheck?.passed === true) {
    if (!nextReport.compileCheck?.ran || nextReport.compileCheck?.passed !== true) return true;
  }
  if (bestReport.previewHealth === 'PASS' && nextReport.previewHealth !== 'PASS') return true;
  if (
    bestReport.checks?.previewConsistency?.status !== 'FAIL' &&
    nextReport.checks?.previewConsistency?.status === 'FAIL'
  ) {
    return true;
  }
  if (
    bestReport.liveAudit?.reducedMotionSupported === true &&
    nextReport.liveAudit?.reducedMotionSupported !== true
  ) {
    return true;
  }
  if (
    bestReport.liveAudit?.svgIdUnique !== false &&
    nextReport.liveAudit?.svgIdUnique === false
  ) {
    return true;
  }
  for (const key of ALL_AUDIT_KEYS) {
    if (bestReport[key]?.passed === true && nextReport[key]?.passed !== true) return true;
  }
  if (
    bestReport.motionAudit?.requiredByVideo &&
    bestReport.motionAudit?.passed === true &&
    nextReport.motionAudit?.passed !== true
  ) {
    return true;
  }
  return false;
}

async function snapshotDirFiles(dirPath) {
  const files = new Map();
  let st;
  try {
    st = await stat(dirPath);
  } catch {
    return files;
  }
  if (!st.isDirectory()) return files;
  const realRoot = await realpath(dirPath);
  const walk = async (curDir, prefix = '') => {
    const entries = await readdir(curDir, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      const full = join(curDir, entry.name);
      let lst;
      try {
        lst = await lstat(full);
      } catch {
        continue;
      }
      if (lst.isSymbolicLink()) {
        let realTarget;
        try {
          realTarget = await realpath(full);
        } catch {
          // ignore dangling links
          continue;
        }
        if (!isPathContained(realRoot, realTarget)) {
          throw new ImproveError(
            `refusing symlink "${rel}" in ${dirPath}: target escapes directory (${realTarget})`,
          );
        }
        let targetLst;
        try {
          targetLst = await lstat(realTarget);
        } catch {
          continue;
        }
        if (targetLst.isFile()) {
          files.set(rel, await readFile(realTarget));
        }
        continue;
      }
      if (lst.isDirectory()) {
        await walk(full, rel);
      } else if (lst.isFile()) {
        files.set(rel, await readFile(full));
      }
    }
  };
  await walk(dirPath);
  return files;
}

async function snapshotDirState(dirPath) {
  let exists = false;
  let isDir = false;
  try {
    const st = await stat(dirPath);
    exists = true;
    isDir = st.isDirectory();
  } catch {
    exists = false;
  }
  if (!exists || !isDir) {
    return { exists, isDir, files: new Map() };
  }
  return { exists, isDir, files: await snapshotDirFiles(dirPath) };
}

function normalizeRel(rel) {
  return rel.split('/').join(sep);
}

async function writeDirFiles(dirPath, filesMap) {
  await mkdir(dirPath, { recursive: true });
  for (const [rel, buf] of filesMap.entries()) {
    const dest = join(dirPath, normalizeRel(rel));
    await mkdir(dirname(dest), { recursive: true });
    await writeFile(dest, buf);
  }
}

async function replaceDirWithFiles(dirPath, filesMap, { shouldExist = true } = {}) {
  await rm(dirPath, { recursive: true, force: true });
  if (!shouldExist) return;
  await writeDirFiles(dirPath, filesMap);
}

async function atomicWriteFile(filePath, data) {
  await mkdir(dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  try {
    await writeFile(tmpPath, data);
    await rename(tmpPath, filePath);
  } catch (err) {
    await unlink(tmpPath).catch(() => {});
    throw err;
  }
}

function mapHasExistingBuild(filesMap) {
  // Any pre-existing file content means the directory is protected and must never
  // be blindly wiped (even if it only holds .css/images/README/user files).
  return filesMap.size > 0;
}

function isRecognizableUnmakeBuild(filesMap) {
  for (const rel of filesMap.keys()) {
    const baseName = basename(rel);
    if (baseName === 'preview.html' || baseName === 'preview-entry.tsx') return true;
    const ext = extname(baseName).toLowerCase();
    if (ext === '.tsx' || ext === '.ts' || ext === '.jsx' || ext === '.js') return true;
  }
  return false;
}

function isGeneratedBuildArtifact(rel, componentName = '') {
  const parts = rel.split('/');
  const baseName = parts[parts.length - 1];
  if (parts[0] === 'verification') return true;
  if (parts.length > 1 && parts[0] === 'shaders') return true;
  const fixedNames = new Set([
    'preview.html',
    'preview-entry.tsx',
    'preview.bundle.js',
    'preview.bundle.css',
    'preview.bundle.js.map',
    'Example.tsx',
    'README.md',
  ]);
  if (fixedNames.has(baseName)) return true;
  if (baseName.startsWith('_preview-')) return true;
  const compName = String(componentName || '').trim();
  if (compName) {
    for (const ext of ['.tsx', '.js', '.css', '.vue', '.svelte', '.swift', '.metal', '.dart', '.html']) {
      if (baseName === `${compName}${ext}`) return true;
    }
    if (baseName === `${compName}View.swift`) return true;
  }
  return false;
}

function posixPath(p) {
  return p.split(sep).join('/');
}

function parseJsonBuffer(buf) {
  try {
    return JSON.parse(buf.toString('utf8'));
  } catch {
    return null;
  }
}

function reportsSemanticallyEquivalent(a, b) {
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  const checkStatuses = (report) => {
    const out = {};
    if (report.checks && typeof report.checks === 'object') {
      for (const [key, value] of Object.entries(report.checks)) {
        out[key] = value && typeof value === 'object' ? value.status ?? null : value ?? null;
      }
    }
    return out;
  };
  const auditPass = (report) => {
    const out = {};
    for (const key of ALL_AUDIT_KEYS) {
      if (report[key]) out[key] = Boolean(report[key].passed);
    }
    return out;
  };
  const liveStable = (live) =>
    live
      ? {
          reducedMotionSupported: live.reducedMotionSupported,
          svgIdUnique: live.svgIdUnique,
          controlsDetected: live.controlsDetected,
          keyboardTested: live.keyboardTested,
          keyboardPassed: live.keyboardPassed,
        }
      : null;
  const compile = (report) =>
    report.compileCheck
      ? {
          status: report.compileCheck.status,
          passed: report.compileCheck.passed,
          filesChecked: report.compileCheck.filesChecked,
        }
      : null;
  const frameKeys = (report) =>
    Array.isArray(report.frames)
      ? report.frames.map((frame) => ({
          index: frame.index,
          t: frame.t,
          sizeMismatch: frame.sizeMismatch,
        }))
      : null;
  const stable = (report) =>
    JSON.stringify({
      reference: report.reference ?? null,
      verdict: report.verdict ?? null,
      sizeMismatchCount: report.sizeMismatchCount ?? null,
      framesTested: report.framesTested ?? null,
      checks: checkStatuses(report),
      compileCheck: compile(report),
      previewConsistencyStatus: report.previewConsistency?.status ?? null,
      motionAudit: report.motionAudit
        ? {
            requiredByVideo: report.motionAudit.requiredByVideo,
            passed: report.motionAudit.passed,
          }
        : null,
      audits: auditPass(report),
      liveAudit: liveStable(report.liveAudit),
      frameKeys: frameKeys(report),
    });
  if (stable(a) !== stable(b)) return false;
  const near = (x, y, tol) => {
    if (x === y) return true;
    if (x === null || x === undefined || y === null || y === undefined) return false;
    if (typeof x === 'number' && typeof y === 'number') return Math.abs(x - y) <= tol;
    return false;
  };
  if (
    !near(a.meanMae, b.meanMae, 2) ||
    !near(a.meanForegroundMae, b.meanForegroundMae, 2) ||
    !near(a.meanMismatchPercent, b.meanMismatchPercent, 1) ||
    !near(a.maxMae, b.maxMae, 2)
  ) {
    return false;
  }
  const framesA = Array.isArray(a.frames) ? a.frames : [];
  const framesB = Array.isArray(b.frames) ? b.frames : [];
  if (framesA.length !== framesB.length) return false;
  for (let i = 0; i < framesA.length; i += 1) {
    const fa = framesA[i];
    const fb = framesB[i];
    if (
      !near(fa.mae, fb.mae, 2) ||
      !near(fa.foregroundMae, fb.foregroundMae, 2) ||
      !near(fa.mismatchPercent, fb.mismatchPercent, 1) ||
      !near(fa.aspectDelta, fb.aspectDelta, 0.01)
    ) {
      return false;
    }
  }
  return true;
}

/**
 * Refresh verifyOutDir cleanly from a fresh baseline verification directory, without
 * touching any component source files in outDir. If the existing verifyOutDir already
 * holds a semantically identical baseline state with the same artifact set, leave the
 * existing files byte-for-byte intact.
 */
async function syncVerifyOutDirFromFreshBaseline(freshVerifyDir) {
  const freshFiles = await snapshotDirFiles(freshVerifyDir);
  if (freshFiles.size === 0) return;
  const existingState = await snapshotDirState(verifyOutDir);
  if (existingState.exists && existingState.isDir) {
    const sameKeys =
      existingState.files.size === freshFiles.size &&
      [...freshFiles.keys()].every((rel) => existingState.files.has(rel));
    const existingReportBuf = existingState.files.get('report.json');
    const freshReportBuf = freshFiles.get('report.json');
    if (sameKeys && existingReportBuf && freshReportBuf) {
      const existingReport = parseJsonBuffer(existingReportBuf);
      const freshReport = parseJsonBuffer(freshReportBuf);
      if (reportsSemanticallyEquivalent(existingReport, freshReport)) {
        return;
      }
    }
  }
  await replaceDirWithFiles(verifyOutDir, freshFiles);
}

/**
 * Stage a copy of the IR + local shader files referenced by ir.passes, preserving
 * relative directory layout around the IR so emit.mjs loadContainedShaderFile works.
 */
async function stageIrWithShaders(sourceIrObj, destRoot, destIrName) {
  const staged = structuredClone(sourceIrObj);
  const sourceIrDir = dirname(irPath);
  const passes = Array.isArray(staged?.passes) ? staged.passes : [];

  for (const pass of passes) {
    if (!pass || typeof pass !== 'object') continue;
    for (const key of ['fragmentFile', 'vertexFile']) {
      const rawValue = pass[key];
      if (typeof rawValue !== 'string' || !rawValue.trim()) continue;
      const raw = rawValue.trim();
      let candidateRels = [];
      let rewriteTo = null;

      if (isAbsolute(raw)) {
        if (!isPathContained(sourceIrDir, raw)) continue;
        const rel = relative(sourceIrDir, resolve(raw));
        if (!rel || rel === '.' || rel.startsWith('..') || isAbsolute(rel)) continue;
        candidateRels = [posixPath(rel)];
        rewriteTo = posixPath(rel);
      } else {
        const direct = posixPath(raw);
        const inUrl = posixPath(join('url', raw));
        candidateRels = [...new Set([direct, inUrl])];
      }

      for (const rel of candidateRels) {
        if (!rel || rel === '.' || rel.startsWith('..') || isAbsolute(rel)) continue;
        const src = resolve(sourceIrDir, rel);
        if (!isPathContained(sourceIrDir, src)) continue;
        if (!existsSync(src)) continue;
        let safeSrc;
        try {
          safeSrc = await assertContainedRealpath(sourceIrDir, src);
        } catch (err) {
          die(
            `shader path "${raw}" escapes IR directory "${sourceIrDir}": ${err.message}`,
          );
        }
        let srcStat;
        try {
          srcStat = await stat(safeSrc);
        } catch {
          continue;
        }
        if (!srcStat.isFile()) continue;
        const dst = resolve(destRoot, rel);
        if (!isPathContained(destRoot, dst)) continue;
        await mkdir(dirname(dst), { recursive: true });
        await copyFile(safeSrc, dst);
      }
      if (rewriteTo) pass[key] = rewriteTo;
    }
  }

  await mkdir(destRoot, { recursive: true });
  const stagedIrPath = join(destRoot, destIrName);
  await writeFile(stagedIrPath, `${JSON.stringify(staged, null, 2)}\n`, 'utf8');
  return { stagedIrPath, stagedIr: staged };
}

async function emitStaged(stagedIrPath, stagedOutDir, label) {
  const res = await runNode(EMIT_SCRIPT, [
    '--ir',
    stagedIrPath,
    '--target',
    values.target,
    '--out',
    stagedOutDir,
  ]);
  checkInterrupted();
  if (res.code !== 0) {
    die(
      `emit.mjs failed for ${label} (exit ${res.code}):\n${(res.stderr || res.stdout || 'no output').trim()}`,
    );
  }
  if (!existsSync(stagedOutDir)) {
    die(`emit.mjs did not create output directory for ${label}: ${stagedOutDir}`);
  }
  return res;
}

function validateReportReference(report, label) {
  if (!report || typeof report !== 'object') {
    die(`verify.mjs produced an invalid report for ${label}`);
  }
  if (!report.reference || typeof report.reference !== 'object') {
    die(`verify.mjs report is missing reference metadata for ${label}`);
  }
  if (refMode !== 'none') {
    const actualSource = report.reference.source;
    if (
      report.reference.mode !== refMode ||
      typeof actualSource !== 'string' ||
      resolve(actualSource) !== refPath
    ) {
      die(
        `verify.mjs report reference mismatch for ${label}: expected ${refMode} ${refPath}, got ${report.reference.mode} ${actualSource}`,
      );
    }
  } else if (report.reference.mode !== 'none' || report.reference.source !== null) {
    die(
      `verify.mjs report unexpectedly used a reference for ${label}: ${report.reference.mode} ${report.reference.source}`,
    );
  }
}

async function runVerifyForStage(stagedOutDir, stagedVerifyDir, label) {
  await mkdir(stagedVerifyDir, { recursive: true });
  const reportPath = join(stagedVerifyDir, 'report.json');
  if (existsSync(reportPath)) {
    // Defense in depth: a candidate verify dir must always start empty.
    await unlink(reportPath).catch(() => {});
  }
  const verifyRes = await runNode(VERIFY_SCRIPT, [
    '--serve',
    stagedOutDir,
    '--out',
    stagedVerifyDir,
    '--no-fail-exit',
    ...refArgs,
  ]);
  checkInterrupted();
  if (verifyRes.code !== 0) {
    die(
      `verify.mjs failed for ${label} (exit ${verifyRes.code}):\n${(verifyRes.stderr || verifyRes.stdout || 'no output').trim()}`,
    );
  }
  if (!existsSync(reportPath)) {
    die(
      `verify.mjs did not produce a fresh report.json for ${label} (${reportPath}):\n${(
        verifyRes.stderr ||
        verifyRes.stdout ||
        'no output'
      ).trim()}`,
    );
  }
  let report;
  try {
    report = JSON.parse(await readFile(reportPath, 'utf8'));
  } catch (err) {
    die(`verify.mjs produced invalid report.json for ${label}: ${err.message}`);
  }
  validateReportReference(report, label);
  return { report, score: computeCompositeScore(report), verifyRes };
}

async function captureLiveState() {
  let irExists = false;
  let irBuf = null;
  try {
    irBuf = await readFile(irPath);
    irExists = true;
  } catch {
    irExists = false;
  }
  return {
    ir: { exists: irExists, buf: irBuf },
    out: await snapshotDirState(outDir),
    verify: await snapshotDirState(verifyOutDir),
  };
}

async function restoreLiveState(state) {
  if (state.out.exists) {
    if (state.out.isDir) {
      await replaceDirWithFiles(outDir, state.out.files);
    } else {
      await rm(outDir, { recursive: true, force: true });
    }
  } else {
    await rm(outDir, { recursive: true, force: true });
  }

  if (state.verify.exists) {
    if (state.verify.isDir) {
      await replaceDirWithFiles(verifyOutDir, state.verify.files);
    } else {
      await rm(verifyOutDir, { recursive: true, force: true });
    }
  } else {
    await rm(verifyOutDir, { recursive: true, force: true });
  }

  if (state.ir.exists) {
    await atomicWriteFile(irPath, state.ir.buf);
  } else {
    await unlink(irPath).catch(() => {});
  }
}

async function promoteSnapshot(snapshot) {
  const previous = await captureLiveState();
  const stamp = `${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const outParent = dirname(outDir);
  const outBase = basename(outDir);
  const verifyParent = dirname(verifyOutDir);
  const verifyBase = basename(verifyOutDir);
  const tempOut = join(outParent, `.${outBase}.uui-promote-${stamp}`);
  const tempVerify = join(verifyParent, `.${verifyBase}.uui-promote-${stamp}`);
  const tempIr = `${irPath}.uui-promote-${stamp}.tmp`;
  const backupOut = join(outParent, `.${outBase}.uui-backup-${stamp}`);
  const backupVerify = join(verifyParent, `.${verifyBase}.uui-backup-${stamp}`);
  const backupIr = `${irPath}.uui-backup-${stamp}.tmp`;
  let outBackedUp = false;
  let outSwapped = false;
  let verifyBackedUp = false;
  let verifySwapped = false;
  let irBackedUp = false;
  let irSwapped = false;

  inPromotion = true;
  promotionAbort = false;
  try {
    // Prepare all replacement payloads in sibling temp paths first (live dirs untouched).
    await mkdir(outParent, { recursive: true });
    await mkdir(verifyParent, { recursive: true });
    const mergedOutFiles = new Map(snapshot.preservedFiles || []);
    for (const [rel, buf] of snapshot.outFiles || []) mergedOutFiles.set(rel, buf);
    await writeDirFiles(tempOut, mergedOutFiles);
    await writeDirFiles(tempVerify, snapshot.verifyFiles);
    await mkdir(dirname(irPath), { recursive: true });
    await writeFile(tempIr, snapshot.irText, 'utf8');
    checkInterrupted();

    // Swap directories atomically via sibling renames, checking for interruption between steps.
    if (existsSync(outDir)) {
      await rename(outDir, backupOut);
      outBackedUp = true;
    }
    await rename(tempOut, outDir);
    outSwapped = true;
    checkInterrupted();

    if (existsSync(verifyOutDir)) {
      await rename(verifyOutDir, backupVerify);
      verifyBackedUp = true;
    }
    await rename(tempVerify, verifyOutDir);
    verifySwapped = true;
    checkInterrupted();

    if (existsSync(irPath)) {
      await rename(irPath, backupIr);
      irBackedUp = true;
    }
    await rename(tempIr, irPath);
    irSwapped = true;
    checkInterrupted();

    await rm(backupOut, { recursive: true, force: true }).catch(() => {});
    await rm(backupVerify, { recursive: true, force: true }).catch(() => {});
    await unlink(backupIr).catch(() => {});
  } catch (err) {
    let rollbackErr = null;
    try {
      // Restore directly from on-disk backup directories via rename (lossless, no memory rewrite).
      if (outBackedUp || outSwapped) {
        if (outSwapped) await rm(outDir, { recursive: true, force: true });
        if (outBackedUp && existsSync(backupOut)) await rename(backupOut, outDir);
        else if (!previous.out.exists) await rm(outDir, { recursive: true, force: true });
      }
      if (verifyBackedUp || verifySwapped) {
        if (verifySwapped) await rm(verifyOutDir, { recursive: true, force: true });
        if (verifyBackedUp && existsSync(backupVerify)) await rename(backupVerify, verifyOutDir);
        else if (!previous.verify.exists) await rm(verifyOutDir, { recursive: true, force: true });
      }
      if (irBackedUp || irSwapped) {
        if (irSwapped) await unlink(irPath).catch(() => {});
        if (irBackedUp && existsSync(backupIr)) await rename(backupIr, irPath);
        else if (!previous.ir.exists) await unlink(irPath).catch(() => {});
      }
    } catch (e) {
      rollbackErr = e;
    }
    if (rollbackErr) {
      try {
        await restoreLiveState(previous);
      } catch (restoreErr) {
        throw new ImproveError(
          `promotion failed (${err.message}) and rollback failed (${restoreErr.message})`,
          err.exitCode || 1,
        );
      }
    }
    await rm(backupOut, { recursive: true, force: true }).catch(() => {});
    await rm(backupVerify, { recursive: true, force: true }).catch(() => {});
    await unlink(backupIr).catch(() => {});
    throw err;
  } finally {
    inPromotion = false;
    promotionAbort = false;
    await rm(tempOut, { recursive: true, force: true }).catch(() => {});
    await rm(tempVerify, { recursive: true, force: true }).catch(() => {});
    await unlink(tempIr).catch(() => {});
  }
}

let refMode = 'none';
let refPath = null;
const refArgs = [];

try {
  checkInterrupted();

  // ─── 1. UPFRONT INPUT VALIDATION (before touching any file) ───
  validateOutDirSafety();
  if (!existsSync(irPath)) die(`Component IR not found: ${irPath}`);
  let irFileStat;
  try {
    irFileStat = statSync(irPath);
  } catch (err) {
    die(`cannot inspect Component IR (${irPath}): ${err.message}`);
  }
  if (!irFileStat.isFile()) die(`Component IR is not a file: ${irPath}`);

  const originalIrBuf = await readFile(irPath);
  const originalIrText = originalIrBuf.toString('utf8');
  let irRaw;
  try {
    irRaw = JSON.parse(originalIrText);
  } catch (err) {
    die(`Component IR is not valid JSON (${irPath}): ${err.message}`);
  }
  if (!irRaw || typeof irRaw !== 'object' || Array.isArray(irRaw)) {
    die(`Component IR must be a JSON object: ${irPath}`);
  }
  let normalizedIr;
  try {
    normalizedIr = createDefaultIr(irRaw);
  } catch (err) {
    die(`Invalid Component IR (${irPath}): ${err.message}`);
  }
  const irValidation = validateIr(normalizedIr);
  if (!irValidation.valid) {
    die(`Invalid Component IR (${irPath}): ${irValidation.errors.join('; ')}`);
  }

  const providedRefFlags = [
    values['ref-url'] !== undefined ? '--ref-url' : null,
    values['ref-video'] !== undefined ? '--ref-video' : null,
    values['ref-image'] !== undefined ? '--ref-image' : null,
  ].filter(Boolean);
  if (providedRefFlags.length > 1) {
    die(
      `ambiguous reference options (${providedRefFlags.join(', ')}): pass at most one of --ref-url, --ref-video, or --ref-image`,
    );
  }

  if (values['ref-url'] !== undefined) {
    if (!values['ref-url'].trim()) die('--ref-url must not be empty');
    const dir = resolve(values['ref-url'].trim());
    assertDirectorySync(dir, '--ref-url directory');
    assertNonEmptyFileSync(join(dir, 'component.png'), '--ref-url component.png');
    refMode = 'url';
    refPath = dir;
    refArgs.push('--ref-url', dir);
  } else if (values['ref-video'] !== undefined) {
    if (!values['ref-video'].trim()) die('--ref-video must not be empty');
    const dir = resolve(values['ref-video'].trim());
    assertDirectorySync(dir, '--ref-video directory');
    const scenePath = join(dir, 'scene.json');
    assertNonEmptyFileSync(scenePath, '--ref-video scene.json');
    let scene;
    try {
      scene = JSON.parse(await readFile(scenePath, 'utf8'));
    } catch (err) {
      die(`--ref-video scene.json is not valid JSON: ${err.message}`);
    }
    if (!scene || typeof scene !== 'object' || !Array.isArray(scene.frames)) {
      die(`--ref-video scene.json must contain a "frames" array: ${scenePath}`);
    }
    let existingFrames = 0;
    for (let idx = 0; idx < scene.frames.length; idx += 1) {
      const row = scene.frames[idx];
      if (!row || typeof row !== 'object') {
        die(`--ref-video scene.json frames[${idx}] must be an object`);
      }
      if (row.file === null || row.file === undefined || row.file === '') continue;
      if (typeof row.file !== 'string') {
        die(`--ref-video scene.json frames[${idx}].file must be a string`);
      }
      const tVal = Number(row.t);
      if (!Number.isFinite(tVal) || tVal < 0) {
        die(`--ref-video scene.json frames[${idx}].t must be a non-negative finite number`);
      }
      const framePath = resolve(dir, row.file);
      if (!isPathContained(dir, framePath)) {
        die(`--ref-video scene.json frames[${idx}].file escapes reference directory: ${row.file}`);
      }
      let realFramePath = framePath;
      if (existsSync(framePath)) {
        try {
          realFramePath = await assertContainedRealpath(dir, row.file);
        } catch (err) {
          die(
            `--ref-video scene.json frames[${idx}].file is invalid or escapes reference directory (${row.file}): ${err.message}`,
          );
        }
      }
      assertNonEmptyFileSync(realFramePath, `--ref-video frame (${row.file})`);
      existingFrames += 1;
    }
    if (existingFrames === 0) {
      die(`--ref-video "${dir}" has no existing extracted frame files in scene.json`);
    }
    refMode = 'video';
    refPath = dir;
    refArgs.push('--ref-video', dir);
  } else if (values['ref-image'] !== undefined) {
    if (!values['ref-image'].trim()) die('--ref-image must not be empty');
    const imgPath = resolve(values['ref-image'].trim());
    assertNonEmptyFileSync(imgPath, '--ref-image');
    refMode = 'image';
    refPath = imgPath;
    refArgs.push('--ref-image', imgPath);
  }

  checkInterrupted();

  // Snapshot original live state (IR + out + verify) before any work/promotion.
  const originalOutState = await snapshotDirState(outDir);
  const originalVerifyState = await snapshotDirState(verifyOutDir);
  let outDirHasEntries = originalOutState.files.size > 0;
  if (!outDirHasEntries && originalOutState.exists && originalOutState.isDir) {
    try {
      outDirHasEntries = (await readdir(outDir)).length > 0;
    } catch {
      outDirHasEntries = false;
    }
  }
  const hasRecognizableBuild = isRecognizableUnmakeBuild(originalOutState.files);
  if (outDirHasEntries && !hasRecognizableBuild) {
    die(
      `--out exists and is non-empty but does not contain an unmake-ui build; refusing to overwrite user files: ${outDir}`,
    );
  }
  // Any existing non-empty build directory is protected (never blindly wiped).
  const hadExistingBuild = outDirHasEntries;
  const originalIrName = String(irRaw?.name || '');
  const preservedUserFiles = new Map();
  if (hadExistingBuild) {
    for (const [rel, buf] of originalOutState.files) {
      if (!isGeneratedBuildArtifact(rel, originalIrName)) {
        preservedUserFiles.set(rel, buf);
      }
    }
  }

  // ─── 2. ISOLATED TEMP WORKSPACE ───
  tempRoot = await mkdtemp(join(tmpdir(), 'uui-improve-'));
  const startedAt = Date.now();

  // ─── ITERATION 0: BASELINE ───
  const baselineRoot = join(tempRoot, 'baseline');
  const baselineOutDir = join(baselineRoot, 'out');
  const baselineVerifyDir = join(baselineRoot, 'verify');
  let baselineResult;

  if (hadExistingBuild) {
    // Protect user-customized code: NEVER emit over an existing --out for baseline.
    // Verify a byte-exact staged copy of the existing build in isolation.
    await writeDirFiles(baselineOutDir, originalOutState.files);
    baselineResult = await runVerifyForStage(baselineOutDir, baselineVerifyDir, 'baseline');
  } else {
    // No existing build: emit baseline into isolated staging dir.
    const baselineIrRoot = join(baselineRoot, 'ir');
    const { stagedIrPath } = await stageIrWithShaders(
      irRaw,
      baselineIrRoot,
      basename(irPath),
    );
    await emitStaged(stagedIrPath, baselineOutDir, 'baseline');
    baselineResult = await runVerifyForStage(baselineOutDir, baselineVerifyDir, 'baseline');
  }

  let bestSnapshot = {
    iteration: 0,
    irText: originalIrText,
    outFiles: hadExistingBuild ? originalOutState.files : await snapshotDirFiles(baselineOutDir),
    verifyFiles: hadExistingBuild
      ? await snapshotDirFiles(baselineVerifyDir)
      : await snapshotDirFiles(baselineVerifyDir),
    preservedFiles: preservedUserFiles,
    baselineVerifyDir,
    verifyReport: baselineResult.report,
    score: baselineResult.score,
    // Baseline existing build is preserved as-is unless a strictly better candidate wins.
    promotable: !hadExistingBuild,
  };

  const history = {
    version: '3.0',
    irPath,
    target: values.target,
    outDir,
    refArgs,
    maxIterations,
    startedAt: new Date(startedAt).toISOString(),
    iterations: [
      {
        iteration: 0,
        kind: 'baseline',
        appliedFixes: [],
        verdict: baselineResult.report.verdict,
        meanMae: baselineResult.report.meanMae,
        meanForegroundMae: baselineResult.report.meanForegroundMae,
        meanMismatchPercent: baselineResult.report.meanMismatchPercent,
        sizeMismatchCount: baselineResult.report.sizeMismatchCount,
        compilePassed: baselineResult.report.compileCheck?.passed ?? null,
        score: baselineResult.score,
        kept: true,
        rolledBack: false,
      },
    ],
    bestIteration: 0,
    finalVerdict: baselineResult.report.verdict,
    stopReason: null,
  };

  let autotuneAttempted = false;

  if (baselineResult.report.verdict === 'READY') {
    history.stopReason = 'baseline-already-ready';
  } else if (refArgs.length === 0) {
    history.stopReason = 'no-reference-provided';
  } else {
    for (let iter = 1; iter <= maxIterations; iter += 1) {
      checkInterrupted();
      const currentReport = bestSnapshot.verifyReport;
      const irRawCurrent = JSON.parse(bestSnapshot.irText);
      let ir = createDefaultIr(irRawCurrent);
      const appliedFixes = [];

      // Fix 1: Size mismatch -> align ir.geometry.width/height (+ stageWidth/stageHeight) to reference dimensions.
      const firstSizeMismatch = (currentReport.frames || []).find(
        (f) => f.sizeMismatch || (typeof f.aspectDelta === 'number' && f.aspectDelta > 0.02),
      );
      if (firstSizeMismatch?.refSize?.width && firstSizeMismatch?.refSize?.height) {
        const rw = Math.round(firstSizeMismatch.refSize.width);
        const rh = Math.round(firstSizeMismatch.refSize.height);
        if (ir.geometry.width !== rw || ir.geometry.height !== rh) {
          ir.geometry.width = rw;
          ir.geometry.height = rh;
          ir.geometry.aspect = round(rw / Math.max(1, rh), 3);
          if (ir.geometry.stageWidth !== undefined || ir.archetype === 'kinetic-dom') {
            ir.geometry.stageWidth = rw;
          }
          if (ir.geometry.stageHeight !== undefined || ir.archetype === 'kinetic-dom') {
            ir.geometry.stageHeight = rh;
          }
          ir.geometry.radius = Math.min(ir.geometry.radius, Math.floor(Math.min(rw, rh) / 2));
          ir.provenance['geometry.size'] = 'measured';
          appliedFixes.push(`align-geometry-size(${rw}x${rh})`);
        }
      }

      // Fix 2: High background MAE -> align domSlots.background toward measured reference border hex.
      const bgMae = currentReport.diagnostics?.zones?.backgroundMae ?? 0;
      const refBorderHex = currentReport.diagnostics?.refBorderHex;
      if (
        bgMae > 12 &&
        refBorderHex &&
        /^#[0-9a-f]{6}$/i.test(refBorderHex) &&
        String(ir.domSlots?.background || '').toLowerCase() !== refBorderHex.toLowerCase()
      ) {
        ir.domSlots.background = refBorderHex;
        ir.provenance['domSlots.background'] = 'autotuned';
        appliedFixes.push(`align-background(${refBorderHex})`);
      }

      if (appliedFixes.length > 0) {
        const check = validateIr(ir);
        if (!check.valid) {
          ir = createDefaultIr(irRawCurrent);
          appliedFixes.length = 0;
        }
      }

      // Fresh isolated candidate workspace for EVERY iteration.
      const iterRoot = join(tempRoot, `iter-${iter}`);
      const iterIrRoot = join(iterRoot, 'ir');
      const candidateOutDir = join(iterRoot, 'out');
      const candidateVerifyDir = join(iterRoot, 'verify');
      const { stagedIrPath: candidateIrPath } = await stageIrWithShaders(
        ir,
        iterIrRoot,
        basename(irPath),
      );

      // Fix 3: Shader archetype (NOT captured-glsl) with high optical MAE -> run autotune.mjs.
      const hasCapturedGlsl =
        (Array.isArray(ir.passes) && ir.passes.some((p) => p?.kind === 'captured-glsl')) ||
        ir.archetype === 'captured-shader' ||
        ir.archetype === 'custom-shader';
      const isDomOrSvg =
        ir.strategy?.renderMode === 'dom' ||
        ir.strategy?.renderMode === 'svg-displacement' ||
        ir.optics?.renderMode === 'dom' ||
        ir.optics?.renderMode === 'svg-displacement';
      const opticalErrorHigh =
        (typeof currentReport.meanMae === 'number' && currentReport.meanMae > 8) ||
        (typeof currentReport.meanForegroundMae === 'number' &&
          currentReport.meanForegroundMae > 12);

      if (
        !autotuneAttempted &&
        !hasCapturedGlsl &&
        !isDomOrSvg &&
        isShaderArchetype(ir.archetype) &&
        opticalErrorHigh
      ) {
        autotuneAttempted = true;
        const atRes = await runNode(AUTOTUNE_SCRIPT, ['--ir', candidateIrPath, ...refArgs]);
        checkInterrupted();
        if (atRes.code !== 0) {
          die(
            `autotune.mjs failed for iteration ${iter} (exit ${atRes.code}):\n${(
              atRes.stderr ||
              atRes.stdout ||
              'no output'
            ).trim()}`,
          );
        }
        let afterAtIr;
        try {
          afterAtIr = JSON.parse(await readFile(candidateIrPath, 'utf8'));
        } catch (err) {
          die(`autotune.mjs produced invalid IR for iteration ${iter}: ${err.message}`);
        }
        if (afterAtIr.autotune?.ran && afterAtIr.autotune?.keptResult) {
          appliedFixes.push(
            `autotune-optics(${afterAtIr.autotune.lossBefore}->${afterAtIr.autotune.lossAfter})`,
          );
        }
      }

      if (appliedFixes.length === 0) {
        history.stopReason = 'no-applicable-automated-fixes';
        break;
      }

      await emitStaged(candidateIrPath, candidateOutDir, `iteration ${iter}`);
      const step = await runVerifyForStage(
        candidateOutDir,
        candidateVerifyDir,
        `iteration ${iter}`,
      );

      const prevBestReport = bestSnapshot.verifyReport;
      const prevBestScore = bestSnapshot.score;
      const prevBestMae = prevBestReport.meanMae ?? 0;
      const prevBestFgMae = prevBestReport.meanForegroundMae ?? prevBestMae;
      const newMae = step.report.meanMae ?? 0;
      const newFgMae = step.report.meanForegroundMae ?? newMae;

      const functionalRegression = hasFunctionalRegression(prevBestReport, step.report);
      const strictlyBetter =
        !functionalRegression &&
        (step.score < prevBestScore - 1e-3 ||
          (step.report.verdict === 'READY' && prevBestReport.verdict !== 'READY'));

      if (strictlyBetter) {
        const maeGain = prevBestMae - newMae;
        const fgMaeGain = prevBestFgMae - newFgMae;
        const fixedStructural =
          (prevBestReport.sizeMismatchCount || 0) > (step.report.sizeMismatchCount || 0) ||
          prevBestReport.verdict !== step.report.verdict;

        bestSnapshot = {
          iteration: iter,
          irText: await readFile(candidateIrPath, 'utf8'),
          outFiles: await snapshotDirFiles(candidateOutDir),
          verifyFiles: await snapshotDirFiles(candidateVerifyDir),
          preservedFiles: preservedUserFiles,
          verifyReport: step.report,
          score: step.score,
          promotable: true,
        };

        history.iterations.push({
          iteration: iter,
          kind: 'fix',
          appliedFixes,
          verdict: step.report.verdict,
          meanMae: step.report.meanMae,
          meanForegroundMae: step.report.meanForegroundMae,
          meanMismatchPercent: step.report.meanMismatchPercent,
          sizeMismatchCount: step.report.sizeMismatchCount,
          compilePassed: step.report.compileCheck?.passed ?? null,
          score: step.score,
          kept: true,
          rolledBack: false,
        });
        history.bestIteration = iter;
        history.finalVerdict = step.report.verdict;

        if (step.report.verdict === 'READY') {
          history.stopReason = 'reached-ready';
          break;
        }
        if (!fixedStructural && maeGain < 0.5 && fgMaeGain < 0.5) {
          history.stopReason = 'converged-below-0.5-mae';
          break;
        }
      } else {
        // Regression or zero gain: best snapshot remains untouched; candidate temp is discarded.
        history.iterations.push({
          iteration: iter,
          kind: 'fix',
          appliedFixes,
          verdict: step.report.verdict,
          meanMae: step.report.meanMae,
          meanForegroundMae: step.report.meanForegroundMae,
          meanMismatchPercent: step.report.meanMismatchPercent,
          sizeMismatchCount: step.report.sizeMismatchCount,
          compilePassed: step.report.compileCheck?.passed ?? null,
          score: step.score,
          kept: false,
          rolledBack: true,
        });
        history.stopReason = 'rolled-back-to-best-snapshot';
        break;
      }
    }

    if (!history.stopReason) {
      history.stopReason = 'max-iterations-reached';
    }
  }

  history.finalVerdict = bestSnapshot.verifyReport.verdict;
  history.finalMeanMae = bestSnapshot.verifyReport.meanMae;
  history.finalForegroundMae = bestSnapshot.verifyReport.meanForegroundMae;
  history.bestScore = bestSnapshot.score;

  // ─── 3. PROMOTION (only baseline population or strictly-better candidates) ───
  checkInterrupted();
  if (bestSnapshot.promotable) {
    await promoteSnapshot(bestSnapshot);
  } else if (hadExistingBuild && bestSnapshot.iteration === 0) {
    // Existing build preserved as baseline: refresh verification artifacts from the fresh
    // isolated baseline verification without touching component source files in outDir.
    await syncVerifyOutDirFromFreshBaseline(baselineVerifyDir);
  }

  history.finishedAt = new Date().toISOString();
  history.elapsedMs = Date.now() - startedAt;

  await writeJson(historyPath, history);

  console.log(
    `Improvement loop finished in ${history.elapsedMs}ms (${history.iterations.length - 1} fix iteration(s))`,
  );
  console.log(
    `- Final verdict: ${history.finalVerdict} | bestIteration=${history.bestIteration} | meanMAE=${history.finalMeanMae ?? 'n/a'} | fgMAE=${history.finalForegroundMae ?? 'n/a'} | stopReason=${history.stopReason}`,
  );
  console.log(`- History saved to ${historyPath}`);
} catch (err) {
  if (interruptedSignal) {
    console.error(`error: interrupted by ${interruptedSignal}`);
    process.exitCode = interruptedSignal === 'SIGINT' ? 130 : 143;
  } else {
    console.error(`error: ${err?.message || err}`);
    process.exitCode = err?.exitCode || 1;
  }
} finally {
  if (tempRoot) {
    await rm(tempRoot, { recursive: true, force: true }).catch(() => {});
  }
}
