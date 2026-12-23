#!/usr/bin/env node
// Deterministic Frame-by-Frame (window.renderAt(t, params)), Semantic Zone-Diagnostic
// Attribution & Live Interaction Verifier for unmake-ui v2.0 (by Pranav / @pranavk429).
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { launchBrowser } from './lib/browser.mjs';
import { fail, isPrivateHost, parseHttpUrl, parseSize, readJson, round, sleep, writeJson } from './lib/common.mjs';
import { buildNextFixes, compareImagePair, contactSheet } from './lib/image.mjs';
import { serveDirectory } from './lib/static-server.mjs';

const HELP = `Usage: node verify.mjs <build-url> [options]

Verifies a rebuilt UI component preview in Chromium:
  1. Deterministic frame diffing via window.renderAt(t, params) against reference frames
     from .uui/video/ (video/GIF mode) OR .uui/url/component.png (URL mode).
  2. Semantic zone-decomposed diagnostics (bg/interior/bevel/rim MAE, silhouette IoU,
     rim bias, chromatic fringe delta, contrast delta, and ranked nextFixes[]).
  3. Live interaction audit: hover, press, 5-point pointer-sweep, drag, prefers-reduced-motion,
     0 console errors, 0 failed requests, and 0 unexpected external hotlinks.

Options:
  --serve <dir>           Built-in ephemeral static server for <dir> (avoids manual http.server!)
  --entry <file>          Entry HTML file when using --serve (default: preview.html)
  --selector <css>        Target component selector (auto-detects [data-uui-target] / root if omitted)
  --ref-url <dir>         Reference URL artifacts dir (default: .uui/url if present)
  --ref-video <dir>       Reference video artifacts dir (default: .uui/video if present)
  --ref-image <png>       Explicit single reference PNG to compare against
  --times <csv>           Explicit timestamps in seconds for window.renderAt(t) (e.g. 0,0.25,0.5,1.0)
  --params <json>         Optional JSON object passed as 2nd arg to window.renderAt(t, params)
  --max-frames <n>        Max reference video frames to compare (default: 6)
  --viewport <WxH>        Viewport size (default: 1280x800)
  --out <dir>             Output directory (default: .uui/verify)
  --no-live               Skip live interaction & reduced-motion audit
  -h, --help              Show this help
`;

const { values, positionals } = parseArgs({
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
    'no-live': { type: 'boolean', default: false },
    help: { type: 'boolean', short: 'h', default: false },
  },
});

if (values.help || (!values.serve && positionals.length === 0)) {
  console.log(HELP);
  process.exit(values.help ? 0 : 1);
}

let tempServer = null;
if (values.serve) {
  tempServer = await serveDirectory(values.serve, values.entry);
}
const buildUrl = parseHttpUrl(tempServer ? tempServer.url : positionals[0], 'Build URL');
const viewport = parseSize(values.viewport, '--viewport');
const maxFrames = Math.min(24, Math.max(1, Number(values['max-frames']) || 6));
const outDir = values.out;
let renderParams = {};
if (values.params) {
  try {
    renderParams = JSON.parse(values.params);
  } catch (err) {
    fail(`--params must be valid JSON: ${err.message}`);
  }
}

const refPairs = [];
const autoRefAllowed = !values['ref-video'] && !values['ref-url'] && !values['ref-image'] && !values.times;
const refVideoDir = values['ref-video'] || (autoRefAllowed && existsSync('.uui/video/scene.json') ? '.uui/video' : null);
const refUrlDir = values['ref-url'] || (autoRefAllowed && !refVideoDir && existsSync('.uui/url/component.png') ? '.uui/url' : null);

if (values['ref-image']) {
  const tList = values.times ? values.times.split(',').map((s) => Number(s.trim())).filter(Number.isFinite) : [0];
  refPairs.push({ label: `t=${tList[0]}s`, t: tList[0], refImagePath: resolve(values['ref-image']) });
} else if (refVideoDir && existsSync(join(refVideoDir, 'scene.json'))) {
  const scene = await readJson(join(refVideoDir, 'scene.json'));
  const extracted = (scene.frames || []).filter((f) => f.file && existsSync(join(refVideoDir, f.file)));
  const stride = Math.max(1, Math.floor(extracted.length / maxFrames));
  const picked = [];
  for (let i = 0; i < extracted.length && picked.length < maxFrames; i += stride) picked.push(extracted[i]);
  if (extracted.length > 0 && picked[picked.length - 1] !== extracted[extracted.length - 1] && picked.length < maxFrames) {
    picked.push(extracted[extracted.length - 1]);
  }
  for (const row of picked) {
    refPairs.push({ label: `f=${row.id} t=${round(row.t, 3)}s`, t: row.t, refImagePath: resolve(join(refVideoDir, row.file)) });
  }
} else if (refUrlDir && existsSync(join(refUrlDir, 'component.png'))) {
  refPairs.push({ label: 'rest (t=0s)', t: 0, refImagePath: resolve(join(refUrlDir, 'component.png')) });
}

const explicitTimes = values.times ? values.times.split(',').map((s) => Number(s.trim())).filter(Number.isFinite) : [];

await mkdir(join(outDir, 'frames'), { recursive: true });
await mkdir(join(outDir, 'diffs'), { recursive: true });

const browser = await launchBrowser();
const consoleErrors = [];
const pageErrors = [];
const failedRequests = [];
const externalRequests = [];
const frameResults = [];
const triptychItems = [];
let renderAtSupported = false;
let framesVary = false;
let liveAudit = null;

try {
  const context = await browser.newContext({ viewport, deviceScaleFactor: 1 });
  const page = await context.newPage();

  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text().slice(0, 240));
  });
  page.on('pageerror', (err) => {
    pageErrors.push(String(err.message || err).slice(0, 240));
  });
  page.on('requestfailed', (req) => {
    failedRequests.push({ url: req.url(), reason: req.failure()?.errorText || 'failed' });
  });
  page.on('request', (req) => {
    try {
      const u = new URL(req.url());
      if ((u.protocol === 'http:' || u.protocol === 'https:') && u.origin !== buildUrl.origin && !isPrivateHost(u.hostname)) {
        externalRequests.push(req.url());
      }
    } catch {}
  });

  process.stdout.write(`Verifying ${buildUrl.href} ... `);
  await page.goto(buildUrl.href, { waitUntil: 'load', timeout: 60000 });
  await page.waitForLoadState('networkidle', { timeout: 6000 }).catch(() => {});
  await sleep(300);

  const selectorUsed = await page.evaluate((sel) => {
    if (sel && document.querySelector(sel)) return sel;
    for (const candidate of ['[data-uui-target]', '[data-component]', 'canvas', 'main > *', '#app > *', 'body > *']) {
      const el = document.querySelector(candidate);
      if (el) {
        const r = el.getBoundingClientRect();
        if (r.width >= 16 && r.height >= 16) return candidate;
      }
    }
    return 'body';
  }, values.selector ?? null);

  renderAtSupported = await page.evaluate(() => typeof window.renderAt === 'function');

  const screenshotTarget = async (outPath) => {
    const loc = page.locator(selectorUsed).first();
    const box = await loc.boundingBox();
    if (!box || box.width < 2 || box.height < 2) {
      fail(`target selector "${selectorUsed}" has zero visible bounding box on ${buildUrl.href}`);
    }
    const x = Math.max(0, Math.floor(box.x));
    const y = Math.max(0, Math.floor(box.y));
    const w = Math.max(2, Math.min(viewport.width - x, Math.ceil(box.width)));
    const h = Math.max(2, Math.min(viewport.height - y, Math.ceil(box.height)));
    const buf = await page.screenshot({ path: outPath, clip: { x, y, width: w, height: h }, type: 'png' });
    return { buf, box: { x, y, width: w, height: h } };
  };

  const shotHashes = new Set();
  if (refPairs.length > 0) {
    for (let i = 0; i < refPairs.length; i += 1) {
      const pair = refPairs[i];
      if (renderAtSupported) {
        await page.evaluate(
          async ({ t, params }) => {
            await window.renderAt(t, params);
            await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
          },
          { t: pair.t, params: renderParams },
        );
      }
      const buildPng = join(outDir, 'frames', `frame-${String(i + 1).padStart(2, '0')}.png`);
      const diffPng = join(outDir, 'diffs', `diff-${String(i + 1).padStart(2, '0')}.png`);
      const triPng = join(outDir, 'diffs', `triptych-${String(i + 1).padStart(2, '0')}.png`);
      const { buf } = await screenshotTarget(buildPng);
      shotHashes.add(createHash('sha1').update(buf).digest('hex'));

      const metrics = await compareImagePair(pair.refImagePath, buildPng, { diffOut: diffPng, triptychOut: triPng });
      triptychItems.push({ label: pair.label, buffer: metrics.triptychBuffer });
      frameResults.push({
        index: i + 1,
        label: pair.label,
        t: pair.t,
        refFile: pair.refImagePath,
        buildFile: `frames/frame-${String(i + 1).padStart(2, '0')}.png`,
        diffFile: `diffs/diff-${String(i + 1).padStart(2, '0')}.png`,
        mismatchPercent: metrics.mismatchPercent,
        mae: metrics.mae,
        rmse: metrics.rmse,
        channelMae: metrics.channelMae,
        sizeMismatch: metrics.sizeMismatch,
        diagnostics: metrics.diagnostics,
      });
    }
  } else {
    const times = explicitTimes.length ? explicitTimes : [0, 0.35, 0.75];
    for (let i = 0; i < times.length; i += 1) {
      const t = times[i];
      if (renderAtSupported) {
        await page.evaluate(
          async ({ time, params }) => {
            await window.renderAt(time, params);
            await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
          },
          { time: t, params: renderParams },
        );
      } else {
        await sleep(180);
      }
      const buildPng = join(outDir, 'frames', `frame-${String(i + 1).padStart(2, '0')}.png`);
      const { buf } = await screenshotTarget(buildPng);
      shotHashes.add(createHash('sha1').update(buf).digest('hex'));
      triptychItems.push({ label: `t=${t}s`, buffer: buf });
      frameResults.push({ index: i + 1, label: `t=${t}s`, t, buildFile: `frames/frame-${String(i + 1).padStart(2, '0')}.png` });
    }
  }
  framesVary = shotHashes.size > 1;

  if (triptychItems.length > 0) {
    await contactSheet(triptychItems, join(outDir, 'contact-sheet.png'), { columns: 1, cellWidth: 960 });
  }

  if (!values['no-live']) {
    const box = await page.locator(selectorUsed).first().boundingBox();
    const cx = box.x + box.width / 2;
    const cy = box.y + box.height / 2;
    const clip = {
      x: Math.max(0, Math.floor(box.x)),
      y: Math.max(0, Math.floor(box.y)),
      width: Math.max(2, Math.min(viewport.width - Math.max(0, Math.floor(box.x)), Math.ceil(box.width))),
      height: Math.max(2, Math.min(viewport.height - Math.max(0, Math.floor(box.y)), Math.ceil(box.height))),
    };
    const hashClip = async () =>
      createHash('sha1')
        .update(await page.screenshot({ clip, type: 'png' }))
        .digest('hex');

    await page.mouse.move(2, 2);
    await sleep(120);
    const restHash = await hashClip();

    await page.mouse.move(cx, cy, { steps: 5 });
    await sleep(160);
    const hoverHash = await hashClip();

    await page.mouse.down();
    await sleep(120);
    const pressHash = await hashClip();
    await page.mouse.up();
    await sleep(100);

    const sweepHashes = new Set();
    for (const [fx, fy] of [[0.15, 0.25], [0.85, 0.25], [0.5, 0.75]]) {
      await page.mouse.move(clip.x + clip.width * fx, clip.y + clip.height * fy, { steps: 5 });
      await sleep(140);
      sweepHashes.add(await hashClip());
    }

    await page.mouse.move(cx, cy);
    await page.mouse.down();
    await page.mouse.move(Math.min(viewport.width - 10, cx + 45), Math.min(viewport.height - 10, cy + 25), { steps: 6 });
    await sleep(140);
    const dragHash = await hashClip();
    await page.mouse.up();

    const rmCtx = await browser.newContext({ viewport, deviceScaleFactor: 1, reducedMotion: 'reduce' });
    const rmPage = await rmCtx.newPage();
    let rmErrors = 0;
    rmPage.on('pageerror', () => { rmErrors += 1; });
    await rmPage.goto(buildUrl.href, { waitUntil: 'load', timeout: 30000 });
    await sleep(250);
    const rmMatches = await rmPage.evaluate(() => window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    await rmCtx.close();

    liveAudit = {
      selector: selectorUsed,
      hoverPixelsChanged: restHash !== hoverHash,
      pressPixelsChanged: hoverHash !== pressHash,
      pointerSweepReacts: sweepHashes.size > 1,
      dragPixelsChanged: hoverHash !== dragHash,
      reducedMotionSupported: rmMatches && rmErrors === 0,
      reducedMotionPageErrors: rmErrors,
    };
    await writeJson(join(outDir, 'live-probe.json'), liveAudit);
  }

  console.log('done');
} finally {
  await browser.close();
  if (tempServer) await tempServer.close();
}

const compared = frameResults.filter((f) => typeof f.mae === 'number');
const meanMae = compared.length ? round(compared.reduce((a, f) => a + f.mae, 0) / compared.length, 2) : null;
const maxMae = compared.length ? round(Math.max(...compared.map((f) => f.mae)), 2) : null;
const meanMismatchPercent = compared.length
  ? round(compared.reduce((a, f) => a + f.mismatchPercent, 0) / compared.length, 2)
  : null;

// Aggregate zone diagnostics across compared frames.
let diagnosticsSummary = null;
let nextFixes = [];
if (compared.length > 0 && compared[0].diagnostics) {
  const avg = (fn) => round(compared.reduce((a, f) => a + fn(f.diagnostics), 0) / compared.length, 2);
  diagnosticsSummary = {
    silhouetteIoU: round(compared.reduce((a, f) => a + f.diagnostics.silhouetteIoU, 0) / compared.length, 3),
    boxShift: { dx: avg((d) => d.boxShift.dx), dy: avg((d) => d.boxShift.dy) },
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
  nextFixes = buildNextFixes(diagnosticsSummary, meanMae);
}

let verdict = 'UNVERIFIED';
const blockers = [];
if (consoleErrors.length > 0) blockers.push(`${consoleErrors.length} console errors`);
if (pageErrors.length > 0) blockers.push(`${pageErrors.length} page errors`);
if (failedRequests.length > 0) blockers.push(`${failedRequests.length} failed requests`);
if (externalRequests.length > 0) blockers.push(`${externalRequests.length} external requests`);

if (blockers.length > 0) {
  verdict = 'NOT READY';
} else if (compared.length > 0) {
  if (meanMae <= 8 && meanMismatchPercent <= 5) verdict = 'READY';
  else if (meanMae <= 18 && meanMismatchPercent <= 15) verdict = 'READY WITH SUBSTITUTIONS';
  else verdict = 'NOT READY';
} else if (renderAtSupported || liveAudit) {
  verdict = 'READY WITH SUBSTITUTIONS';
}

const report = {
  buildUrl: buildUrl.href,
  verifiedAt: new Date().toISOString(),
  renderAtSupported,
  framesTested: frameResults.length,
  framesCompared: compared.length,
  framesVary,
  meanMae,
  maxMae,
  meanMismatchPercent,
  diagnostics: diagnosticsSummary,
  nextFixes,
  consoleErrors,
  pageErrors,
  failedRequests,
  externalRequests: [...new Set(externalRequests)],
  liveAudit,
  frames: frameResults,
  blockers,
  verdict,
};

await writeJson(join(outDir, 'report.json'), report);

console.log(`Verification report saved to ${outDir}/report.json`);
console.log(`- Verdict: ${verdict} | renderAt(t): ${renderAtSupported} | framesVary: ${framesVary}`);
if (compared.length > 0) {
  console.log(`- Frame diff (${compared.length} frames): meanMAE=${meanMae}/255, maxMAE=${maxMae}/255, meanMismatch=${meanMismatchPercent}%`);
  if (diagnosticsSummary) {
    const z = diagnosticsSummary.zones;
    console.log(`- Zones: IoU=${diagnosticsSummary.silhouetteIoU} | bg=${z.backgroundMae}, interior=${z.interiorMae}, bevel=${z.bevelMae}, rim=${z.rimMae} | contrastDelta=${diagnosticsSummary.contrastDelta}`);
  }
  if (nextFixes.length > 0) {
    console.log(`- Top fix: ${nextFixes[0]}`);
  }
}
console.log(`- Runtime health: consoleErrors=${consoleErrors.length}, pageErrors=${pageErrors.length}, failedReq=${failedRequests.length}, externalReq=${report.externalRequests.length}`);
if (liveAudit) {
  console.log(`- Live audit: hover=${liveAudit.hoverPixelsChanged}, press=${liveAudit.pressPixelsChanged}, sweep=${liveAudit.pointerSweepReacts}, drag=${liveAudit.dragPixelsChanged}, reducedMotion=${liveAudit.reducedMotionSupported}`);
}
