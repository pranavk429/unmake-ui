#!/usr/bin/env node
// Bounded Automated Emit -> Verify -> Diagnose -> Fix Improvement Loop
// with Best-Result Snapshot Preservation for unmake-ui v3.0 (by Pranav / @pranavk429).
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs, promisify } from 'node:util';
import { fail, readJson, round, toInt, writeJson } from './lib/common.mjs';
import { createDefaultIr, validateIr } from './lib/ir.mjs';
import { isShaderArchetype } from './lib/shader-kernels.mjs';

const execFileAsync = promisify(execFile);
const SCRIPTS_DIR = dirname(fileURLToPath(import.meta.url));
const EMIT_SCRIPT = resolve(SCRIPTS_DIR, 'emit.mjs');
const VERIFY_SCRIPT = resolve(SCRIPTS_DIR, 'verify.mjs');
const AUTOTUNE_SCRIPT = resolve(SCRIPTS_DIR, 'autotune.mjs');

const HELP = `Usage: node improve.mjs [options]

Bounded automated improvement loop for unmake-ui v3.0:
  1. Emits component & runs strict verification to record a baseline snapshot.
  2. Stops immediately if verdict is READY.
  3. Applies targeted, safe IR fixes from ranked verification diagnostics:
     - Size mismatch -> aligns ir.geometry.width/height (and stageWidth/stageHeight) to reference.
     - Background mismatch -> aligns ir.domSlots.background to measured reference border hex.
     - Built-in shader optical error -> invokes autotune.mjs (preserving captured shaders).
  4. Re-emits, re-verifies, and compares composite score against best snapshot.
  5. Preserves best snapshot (restoring IR + output dir if an iteration regresses or fails to improve).
  6. Saves iteration history to .uui/improve/history.json (or alongside --ir).

Options:
  --ir <path>             Path to Component IR JSON (default: .uui/component.ir.json)
  --target <react|html>   Target format to emit & verify (default: react)
  --out <dir>             Output component directory (default: ./dist-component)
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
      out: { type: 'string', default: './dist-component' },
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

const irPath = resolve(values.ir);
if (!existsSync(irPath)) {
  fail(`Component IR not found: ${irPath}`);
}

const outDir = resolve(values.out);
const maxIterations = toInt(values['max-iterations'], '--max-iterations', 1, 8);
const uuiBaseDir = dirname(irPath);
const verifyOutDir = join(uuiBaseDir, 'verify');
const historyPath = values.history
  ? resolve(values.history)
  : join(uuiBaseDir, 'improve', 'history.json');

const refArgs = [];
if (values['ref-url']) refArgs.push('--ref-url', resolve(values['ref-url']));
else if (values['ref-video']) refArgs.push('--ref-video', resolve(values['ref-video']));
else if (values['ref-image']) refArgs.push('--ref-image', resolve(values['ref-image']));

async function runNode(scriptPath, args) {
  try {
    const { stdout, stderr } = await execFileAsync(process.execPath, [scriptPath, ...args], {
      maxBuffer: 10 * 1024 * 1024,
    });
    return { code: 0, stdout, stderr };
  } catch (err) {
    return {
      code: typeof err.code === 'number' ? err.code : 1,
      stdout: err.stdout || '',
      stderr: err.stderr || err.message || '',
    };
  }
}

/**
 * Lower score is better. Combines verdict tier, structural/runtime blockers,
 * foreground-cropped MAE, and global MAE monotonically.
 */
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
  if ((report.sizeMismatchCount || 0) > 0) penalty += 40;
  if (report.liveAudit && report.liveAudit.reducedMotionSupported === false) penalty += 30;
  if (report.tabAudit && !report.tabAudit.passed) penalty += 30;
  if (report.switchAudit && !report.switchAudit.passed) penalty += 30;
  if (report.motionAudit?.requiredByVideo && !report.motionAudit.passed) penalty += 40;

  const fgMae = typeof report.meanForegroundMae === 'number' ? report.meanForegroundMae : report.meanMae ?? 50;
  const gMae = typeof report.meanMae === 'number' ? report.meanMae : 50;
  penalty += 0.6 * fgMae + 0.4 * gMae;
  return round(penalty, 3);
}

async function snapshotDirFiles(dirPath) {
  const files = new Map();
  if (!existsSync(dirPath)) return files;
  const walk = async (curDir, prefix = '') => {
    const entries = await readdir(curDir, { withFileTypes: true });
    for (const entry of entries) {
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      const full = join(curDir, entry.name);
      if (entry.isDirectory()) {
        await walk(full, rel);
      } else if (entry.isFile()) {
        files.set(rel, await readFile(full));
      }
    }
  };
  await walk(dirPath);
  return files;
}

async function restoreDirFiles(dirPath, savedFiles) {
  await mkdir(dirPath, { recursive: true });
  // Remove any files created by the failed iteration that were not in the best snapshot.
  const current = await snapshotDirFiles(dirPath);
  for (const rel of current.keys()) {
    if (!savedFiles.has(rel)) {
      await unlink(join(dirPath, rel)).catch(() => {});
    }
  }
  for (const [rel, buf] of savedFiles.entries()) {
    const dest = join(dirPath, rel);
    await mkdir(dirname(dest), { recursive: true });
    await writeFile(dest, buf);
  }
}

async function emitAndVerify() {
  const emitRes = await runNode(EMIT_SCRIPT, ['--ir', irPath, '--target', values.target, '--out', outDir]);
  if (emitRes.code !== 0) {
    fail(`emit.mjs failed:\n${emitRes.stderr || emitRes.stdout}`);
  }

  const verifyArgs = ['--serve', outDir, '--out', verifyOutDir, '--no-fail-exit', ...refArgs];
  const verifyRes = await runNode(VERIFY_SCRIPT, verifyArgs);
  const reportPath = join(verifyOutDir, 'report.json');
  if (!existsSync(reportPath)) {
    fail(`verify.mjs did not produce ${reportPath}:\n${verifyRes.stderr || verifyRes.stdout}`);
  }
  const report = await readJson(reportPath, 'verification report');
  return { report, score: computeCompositeScore(report), emitRes, verifyRes };
}

// ─── ITERATION 0: BASELINE ───
const startedAt = Date.now();
const baseline = await emitAndVerify();

let bestSnapshot = {
  iteration: 0,
  irText: await readFile(irPath, 'utf8'),
  outFiles: await snapshotDirFiles(outDir),
  verifyReport: baseline.report,
  score: baseline.score,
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
      verdict: baseline.report.verdict,
      meanMae: baseline.report.meanMae,
      meanForegroundMae: baseline.report.meanForegroundMae,
      meanMismatchPercent: baseline.report.meanMismatchPercent,
      sizeMismatchCount: baseline.report.sizeMismatchCount,
      compilePassed: baseline.report.compileCheck?.passed ?? null,
      score: baseline.score,
      kept: true,
      rolledBack: false,
    },
  ],
  bestIteration: 0,
  finalVerdict: baseline.report.verdict,
  stopReason: null,
};

let autotuneAttempted = false;
let currentReport = baseline.report;

if (baseline.report.verdict === 'READY') {
  history.stopReason = 'baseline-already-ready';
} else if (refArgs.length === 0) {
  history.stopReason = 'no-reference-provided';
} else {
  for (let iter = 1; iter <= maxIterations; iter += 1) {
    const irRaw = await readJson(irPath, 'Component IR');
    const ir = createDefaultIr(irRaw);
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
      if (check.valid) {
        await writeJson(irPath, ir);
      } else {
        appliedFixes.length = 0;
      }
    }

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
      (typeof currentReport.meanForegroundMae === 'number' && currentReport.meanForegroundMae > 12);

    if (!autotuneAttempted && !hasCapturedGlsl && !isDomOrSvg && isShaderArchetype(ir.archetype) && opticalErrorHigh) {
      autotuneAttempted = true;
      const atRes = await runNode(AUTOTUNE_SCRIPT, ['--ir', irPath, ...refArgs]);
      if (atRes.code === 0) {
        const afterAtIr = await readJson(irPath, 'Component IR');
        if (afterAtIr.autotune?.ran && afterAtIr.autotune?.keptResult) {
          appliedFixes.push(`autotune-optics(${afterAtIr.autotune.lossBefore}->${afterAtIr.autotune.lossAfter})`);
        }
      }
    }

    if (appliedFixes.length === 0) {
      history.stopReason = 'no-applicable-automated-fixes';
      break;
    }

    const step = await emitAndVerify();
    const prevBestScore = bestSnapshot.score;
    const prevBestMae = bestSnapshot.verifyReport.meanMae ?? 0;
    const prevBestFgMae = bestSnapshot.verifyReport.meanForegroundMae ?? prevBestMae;
    const newMae = step.report.meanMae ?? 0;
    const newFgMae = step.report.meanForegroundMae ?? newMae;

    const strictlyBetter =
      step.score < prevBestScore - 1e-3 ||
      (step.report.verdict === 'READY' && bestSnapshot.verifyReport.verdict !== 'READY');

    if (strictlyBetter) {
      const maeGain = prevBestMae - newMae;
      const fgMaeGain = prevBestFgMae - newFgMae;
      const fixedStructural =
        (bestSnapshot.verifyReport.sizeMismatchCount || 0) > (step.report.sizeMismatchCount || 0) ||
        bestSnapshot.verifyReport.verdict !== step.report.verdict;

      bestSnapshot = {
        iteration: iter,
        irText: await readFile(irPath, 'utf8'),
        outFiles: await snapshotDirFiles(outDir),
        verifyReport: step.report,
        score: step.score,
      };
      currentReport = step.report;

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
      // Regression or zero gain: restore best snapshot (both IR and output directory)!
      await writeFile(irPath, bestSnapshot.irText, 'utf8');
      await restoreDirFiles(outDir, bestSnapshot.outFiles);
      await writeJson(join(verifyOutDir, 'report.json'), bestSnapshot.verifyReport);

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

history.finishedAt = new Date().toISOString();
history.elapsedMs = Date.now() - startedAt;
history.bestScore = bestSnapshot.score;
history.finalVerdict = bestSnapshot.verifyReport.verdict;
history.finalMeanMae = bestSnapshot.verifyReport.meanMae;
history.finalForegroundMae = bestSnapshot.verifyReport.meanForegroundMae;

await writeJson(historyPath, history);

console.log(`Improvement loop finished in ${history.elapsedMs}ms (${history.iterations.length - 1} fix iteration(s))`);
console.log(
  `- Final verdict: ${history.finalVerdict} | bestIteration=${history.bestIteration} | meanMAE=${history.finalMeanMae ?? 'n/a'} | fgMAE=${history.finalForegroundMae ?? 'n/a'} | stopReason=${history.stopReason}`,
);
console.log(`- History saved to ${historyPath}`);
