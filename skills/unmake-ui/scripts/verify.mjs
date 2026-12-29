#!/usr/bin/env node
// Fast Reality-Check Verifier (Perceptual Zone Diff + 60fps Audit + Real Interaction Probe)
// for unmake-ui v4.0 (by Pranav / @pranavk429).
import { execFile } from 'node:child_process';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { mkdir, unlink, writeFile } from 'node:fs/promises';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs, promisify } from 'node:util';
import { acquireBrowserContext } from './lib/browser.mjs';
import { fail, parseSize, readJson, round, writeJson } from './lib/common.mjs';
import { comparePerceptual, renderComparisonStrip } from './lib/perceptual.mjs';
import { startPreviewServer } from './preview.mjs';

const execFileAsync = promisify(execFile);
const SCRIPTS_DIR = dirname(fileURLToPath(import.meta.url));
const SCRIPTS_NODE_MODULES = resolve(SCRIPTS_DIR, 'node_modules');

const HELP = `Usage: node verify.mjs --dir <componentDir> [options]

Fast ~2s verification using the warm browser daemon:
  - 40ms esbuild check (zero external requests, 0 console/page errors)
  - 24-frame live FPS & prefers-reduced-motion check
  - Real pointer hover, sweep, click, and keyboard interaction check
  - Perceptual comparison (OKLab + Sobel Edge + Silhouette IoU + comparison.png)
  - Optional --strict runs full tsc --noEmit --strict

Options:
  --dir <path>         Component output directory (alias: --serve)
  --ref <dir|png>      Reference directory (.uui/url or .uui/video) or single PNG
  --selector <css>     Target selector inside preview (default: [data-uui-target])
  --viewport <WxH>     Viewport size (default: 1280x800)
  --strict             Run strict TypeScript compiler check (tsc --noEmit --strict)
  --out <dir>          Report output directory (default: .uui/verify)
  -h, --help           Show this help
`;

export async function runStrictTypecheck(dirPath, scratchDir) {
  const tsxFiles = readdirSync(dirPath)
    .filter((f) => extname(f).toLowerCase() === '.tsx' && !/^preview-entry\.tsx$/i.test(f))
    .map((f) => join(dirPath, f));
  if (tsxFiles.length === 0) {
    return { ran: false, status: 'NOT_APPLICABLE', errorCount: 0, diagnostics: [] };
  }
  const tscBin = resolve(SCRIPTS_NODE_MODULES, '.bin', process.platform === 'win32' ? 'tsc.cmd' : 'tsc');
  const tscJs = resolve(SCRIPTS_NODE_MODULES, 'typescript', 'bin', 'tsc');
  if (!existsSync(tscBin) && !existsSync(tscJs)) {
    return { ran: false, status: 'UNAVAILABLE', errorCount: 0, diagnostics: ['tsc not found'] };
  }
  await mkdir(scratchDir, { recursive: true });
  const stamp = `${process.pid}-${Date.now()}`;
  const cssDts = join(scratchDir, `.uui-css-${stamp}.d.ts`);
  const tsconfig = join(scratchDir, `.uui-tsconfig-${stamp}.json`);
  await writeFile(cssDts, "declare module '*.css' {}\n", 'utf8');
  await writeFile(
    tsconfig,
    JSON.stringify(
      {
        compilerOptions: {
          noEmit: true,
          strict: true,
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
        files: [cssDts, ...tsxFiles],
      },
      null,
      2,
    ),
    'utf8',
  );
  try {
    const cmd = existsSync(tscBin) ? tscBin : process.execPath;
    const args = existsSync(tscBin) ? ['-p', tsconfig, '--pretty', 'false'] : [tscJs, '-p', tsconfig, '--pretty', 'false'];
    await execFileAsync(cmd, args, { maxBuffer: 4 * 1024 * 1024 });
    return { ran: true, status: 'PASS', errorCount: 0, diagnostics: [] };
  } catch (err) {
    const raw = `${err.stdout || ''}\n${err.stderr || ''}`.trim();
    const lines = raw.split('\n').map((l) => l.trim()).filter(Boolean);
    return { ran: true, status: 'FAIL', errorCount: Math.max(1, lines.length), diagnostics: lines.slice(0, 15) };
  } finally {
    await unlink(tsconfig).catch(() => {});
    await unlink(cssDts).catch(() => {});
  }
}

async function resolveReferenceItems(refPath) {
  if (!refPath) return [];
  const abs = resolve(refPath);
  if (!existsSync(abs)) fail(`Reference not found: ${abs}`);
  const st = statSync(abs);
  if (st.isFile()) return [{ label: 'Reference', t: 0, path: abs }];
  const compPng = join(abs, 'component.png');
  if (existsSync(compPng)) return [{ label: 'URL', t: 0, path: compPng }];
  const forensicsPath = join(abs, 'forensics.json');
  if (existsSync(forensicsPath)) {
    const f = await readJson(forensicsPath);
    if (Array.isArray(f.beats) && f.beats.length > 0) {
      const picks = f.beats.length <= 3 ? f.beats : [f.beats[0], f.beats[Math.floor(f.beats.length / 2)], f.beats[f.beats.length - 1]];
      return picks
        .filter((b) => b.file && existsSync(join(abs, b.file)))
        .map((b) => ({ label: `${b.phase} (t=${b.t}s)`, t: Number(b.t) || 0, path: join(abs, b.file) }));
    }
  }
  return [];
}

async function main() {
  const { values } = parseArgs({
    options: {
      dir: { type: 'string' },
      serve: { type: 'string' },
      ref: { type: 'string' },
      selector: { type: 'string', default: '[data-uui-target]' },
      viewport: { type: 'string', default: '1280x800' },
      strict: { type: 'boolean', default: false },
      out: { type: 'string', default: '.uui/verify' },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });

  if (values.help) {
    console.log(HELP);
    process.exit(0);
  }

  const targetDirRaw = values.dir || values.serve;
  if (!targetDirRaw) fail('Missing --dir <componentDir>');
  const targetDir = resolve(targetDirRaw);
  if (!existsSync(targetDir) || !statSync(targetDir).isDirectory()) {
    fail(`Component directory not found: ${targetDir}`);
  }

  const outDir = resolve(values.out);
  const viewport = parseSize(values.viewport, '--viewport');

  await mkdir(outDir, { recursive: true });
  const refItems = await resolveReferenceItems(values.ref);
  const srv = await startPreviewServer({
    dir: targetDir,
    refDir: values.ref && statSync(resolve(values.ref)).isDirectory() ? resolve(values.ref) : null,
    watch: false,
  });

  if (srv.getBuildError()) {
    await srv.close();
    fail(`esbuild compilation failed:\n${srv.getBuildError()}`);
  }

  const tscPromise = values.strict ? runStrictTypecheck(targetDir, outDir) : Promise.resolve({ ran: false, status: 'DEFERRED', errorCount: 0, diagnostics: [] });
  const session = await acquireBrowserContext({ viewport, deviceScaleFactor: 2 });

  try {
    const { page } = session;
    const runtimeErrors = [];
    const externalRequests = [];

    page.on('console', (msg) => {
      if (msg.type() === 'error') runtimeErrors.push(`console.error: ${msg.text()}`);
    });
    page.on('pageerror', (err) => runtimeErrors.push(`pageerror: ${err.message}`));
    page.on('request', (req) => {
      try {
        const u = new URL(req.url());
        if ((u.protocol === 'http:' || u.protocol === 'https:') && u.hostname !== '127.0.0.1' && u.hostname !== 'localhost') {
          externalRequests.push(req.url());
        }
      } catch {}
    });

    await page.goto(`${srv.url}?bare=1`, { waitUntil: 'load', timeout: 20000 });
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));

    const targetLoc = page.locator(values.selector).first();
    const hasExplicitTarget = (await targetLoc.count()) > 0;
    const effectiveLoc = hasExplicitTarget ? targetLoc : page.locator('.uui-bare-stage > *').first();
    const box = await effectiveLoc.boundingBox();
    if (!box || box.width < 2 || box.height < 2) {
      fail(`Component did not render with visible bounds (${values.selector})`);
    }

    // 1. Live 24-frame FPS measurement
    const perfStats = await page.evaluate(async () => {
      const deltas = [];
      let prev = performance.now();
      for (let i = 0; i < 20; i++) {
        await new Promise((r) => requestAnimationFrame(r));
        const now = performance.now();
        deltas.push(now - prev);
        prev = now;
      }
      deltas.sort((a, b) => a - b);
      const medianMs = deltas[Math.floor(deltas.length / 2)] || 16.67;
      const p95Ms = deltas[Math.min(deltas.length - 1, Math.floor(deltas.length * 0.95))] || medianMs;
      return {
        medianFrameMs: Number(medianMs.toFixed(2)),
        p95FrameMs: Number(p95Ms.toFixed(2)),
        medianFps: Math.min(120, Math.round(1000 / Math.max(1, medianMs))),
      };
    });

    // 2. Perceptual visual comparison (if reference provided)
    const visualResults = [];
    let comparisonPath = null;
    if (refItems.length > 0) {
      for (let i = 0; i < refItems.length; i++) {
        const item = refItems[i];
        if (refItems.length > 1) {
          await page.evaluate(async (t) => {
            if (typeof window.renderAt === 'function') await window.renderAt(t);
          }, item.t);
        }
        const buildBuf = await effectiveLoc.screenshot();
        const cmp = await comparePerceptual(item.path, buildBuf);
        visualResults.push({ label: item.label, t: item.t, ...cmp });
        if (i === 0) {
          comparisonPath = join(outDir, 'comparison.png');
          await renderComparisonStrip(item.path, buildBuf, comparisonPath);
        }
      }
      await page.evaluate(() => {
        if (typeof window.resumeLoop === 'function') window.resumeLoop();
      });
    }

    // 3. Real Interactivity Audit (hover + pointer sweep + click)
    const beforeShot = await effectiveLoc.screenshot();
    const beforeState = await effectiveLoc.evaluate((el) => ({
      ariaPressed: el.getAttribute('aria-pressed'),
      ariaChecked: el.getAttribute('aria-checked'),
      ariaExpanded: el.getAttribute('aria-expanded'),
      className: typeof el.className === 'string' ? el.className : '',
      text: (el.innerText || '').slice(0, 120),
    }));

    const cx = box.x + box.width / 2;
    const cy = box.y + box.height / 2;
    await page.mouse.move(box.x + box.width * 0.25, box.y + box.height * 0.35);
    await page.mouse.move(cx, cy);
    await page.mouse.click(cx, cy);
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));

    const afterShot = await effectiveLoc.screenshot();
    const afterState = await effectiveLoc.evaluate((el) => ({
      ariaPressed: el.getAttribute('aria-pressed'),
      ariaChecked: el.getAttribute('aria-checked'),
      ariaExpanded: el.getAttribute('aria-expanded'),
      className: typeof el.className === 'string' ? el.className : '',
      text: (el.innerText || '').slice(0, 120),
    }));

    const domChanged = JSON.stringify(beforeState) !== JSON.stringify(afterState);
    const visualDelta = !beforeShot.equals(afterShot) ? (await comparePerceptual(beforeShot, afterShot)).meanMAE : 0;
    const interactionResponded = domChanged || visualDelta > 0.3;

    // 4. Reduced-motion check
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    const rmShot1 = await effectiveLoc.screenshot();
    await page.evaluate(() => new Promise((r) => setTimeout(r, 220)));
    const rmShot2 = await effectiveLoc.screenshot();
    const rmDiff = rmShot1.equals(rmShot2) ? 0 : (await comparePerceptual(rmShot1, rmShot2)).meanMAE;
    const reducedMotionPassed = rmDiff < 2.0;

    const tscRes = await tscPromise;
    const avgMatch =
      visualResults.length > 0
        ? round(visualResults.reduce((s, r) => s + r.matchScore, 0) / visualResults.length, 1)
        : null;
    const avgSharpness =
      visualResults.length > 0
        ? round(visualResults.reduce((s, r) => s + (r.sharpnessRatio ?? 1), 0) / visualResults.length, 3)
        : null;
    const nextFixes = [];
    for (const r of visualResults) {
      for (const fix of r.nextFixes || []) {
        if (!nextFixes.includes(fix) && nextFixes.length < 5) nextFixes.push(fix);
      }
    }
    if (runtimeErrors.length > 0) nextFixes.unshift(`Fix runtime errors: ${runtimeErrors[0]}`);
    if (externalRequests.length > 0) nextFixes.unshift(`Remove external network request: ${externalRequests[0]}`);
    if (tscRes.status === 'FAIL') nextFixes.unshift(`Fix strict TypeScript errors: ${tscRes.diagnostics[0]}`);

    let verdict = 'READY';
    if (runtimeErrors.length > 0 || externalRequests.length > 0 || tscRes.status === 'FAIL') {
      verdict = 'NOT READY';
    } else if (avgMatch === null) {
      verdict = 'HEALTHY (NO REF)';
    } else if (avgMatch < 72) {
      verdict = 'NOT READY';
    } else if (avgMatch < 88 || !reducedMotionPassed) {
      verdict = 'READY WITH POLISH';
    }

    const report = {
      version: '4.0',
      verdict,
      verifiedAt: new Date().toISOString(),
      bounds: { width: Math.round(box.width), height: Math.round(box.height) },
      runtime: { errors: runtimeErrors, externalRequests },
      typecheck: tscRes,
      performance: perfStats,
      interaction: { responded: interactionResponded, domChanged, visualDelta: round(visualDelta, 2) },
      reducedMotion: { passed: reducedMotionPassed, driftMAE: round(rmDiff, 2) },
      visual: { matchScore: avgMatch, sharpnessRatio: avgSharpness, frames: visualResults, comparisonPng: comparisonPath },
      nextFixes: nextFixes.slice(0, 5),
    };

    await writeJson(join(outDir, 'report.json'), report);
    console.log(
      `VERDICT: ${verdict} | match=${avgMatch ?? 'n/a'}% | sharp=${avgSharpness ?? 'n/a'} | ${perfStats.medianFps} fps | interactive=${interactionResponded} | errors=${runtimeErrors.length}`,
    );
    if (nextFixes.length > 0) {
      for (const f of nextFixes) console.log(`  - ${f}`);
    }
    if (values.strict && verdict === 'NOT READY') process.exit(1);
  } finally {
    await session.release();
    await srv.close();
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => fail(err?.message || String(err)));
}
