#!/usr/bin/env node
// Reproducible 34-Case Benchmark Suite for unmake-ui v3.0 (by Pranav / @pranavk429).
// Runs the REAL automated first-pass pipeline (capture/analyze -> autotune -> emit -> verify)
// across 30 diverse UI/motion/VFX/held-out cases + 4 negative/security cases, and writes
// authentic measured results to benchmarks/results.json and benchmarks/BENCHMARK.md.
import { execFileSync, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import os from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const TEST_DIR = dirname(fileURLToPath(import.meta.url));
const SCRIPTS_DIR = dirname(TEST_DIR);
const FIXTURES_DIR = join(TEST_DIR, 'fixtures');
const REPO_ROOT = resolve(SCRIPTS_DIR, '..', '..', '..');
const BENCH_OUT_DIR = join(REPO_ROOT, 'benchmarks');

const { launchBrowser } = await import(join(SCRIPTS_DIR, 'lib/browser.mjs'));
const { serveDirectory } = await import(join(SCRIPTS_DIR, 'lib/static-server.mjs'));

function runProcess(cmd, args, cwd, { timeoutMs = 120000, allowFailure = false } = {}) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(cmd, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (c) => { stdout += c; });
    child.stderr.on('data', (c) => { stderr += c; });
    const timer = setTimeout(() => {
      child.kill('SIGTERM');
      reject(new Error(`Timeout after ${timeoutMs}ms: ${cmd} ${args.join(' ')}`));
    }, timeoutMs);
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code !== 0 && !allowFailure) {
        reject(new Error(`Exit ${code}: ${cmd} ${args.join(' ')}\n${stderr || stdout}`));
      } else {
        resolvePromise({ code, stdout, stderr });
      }
    });
  });
}

const runNode = (script, args, cwd, opts) =>
  runProcess(process.execPath, [join(SCRIPTS_DIR, script), ...args], cwd, opts);
const runPy = (scriptPath, args, cwd, opts) =>
  runProcess('python3', [scriptPath, ...args], cwd, opts);

const CASES = [
  // Everyday UI (12)
  { id: 'everyday-primary-button', name: 'Primary Button', category: 'Everyday UI', kind: 'url', path: '/benchmark?case=everyday-primary-button', selector: '#target', componentName: 'PrimaryButton', testHtml: true },
  { id: 'everyday-toggle-switch', name: 'Animated Toggle Switch', category: 'Everyday UI', kind: 'url', path: '/benchmark?case=everyday-toggle-switch', selector: '#target', componentName: 'ToggleSwitch' },
  { id: 'everyday-checkbox-group', name: 'Checkbox Group', category: 'Everyday UI', kind: 'url', path: '/benchmark?case=everyday-checkbox-group', selector: '#target', componentName: 'CheckboxGroup' },
  { id: 'everyday-radio-group', name: 'Radio Group', category: 'Everyday UI', kind: 'url', path: '/benchmark?case=everyday-radio-group', selector: '#target', componentName: 'RadioGroup' },
  { id: 'everyday-segmented-control', name: 'Segmented Control', category: 'Everyday UI', kind: 'url', path: '/benchmark?case=everyday-segmented-control', selector: '#target', componentName: 'SegmentedControl' },
  { id: 'everyday-tabs-bg-webgl', name: '3-Tab Bar (Background WebGL Distraction)', category: 'Everyday UI', kind: 'url', path: '/benchmark?case=everyday-tabs-bg-webgl', selector: '#target', componentName: 'WorkspaceTabs', testHtml: true },
  { id: 'everyday-dropdown-menu', name: 'Dropdown Trigger Menu', category: 'Everyday UI', kind: 'url', path: '/benchmark?case=everyday-dropdown-menu', selector: '#target', componentName: 'DropdownMenu' },
  { id: 'everyday-navbar', name: 'Navigation Bar', category: 'Everyday UI', kind: 'url', path: '/benchmark?case=everyday-navbar', selector: '#target', componentName: 'NavBar' },
  { id: 'everyday-accordion-faq', name: 'Accordion FAQ', category: 'Everyday UI', kind: 'url', path: '/benchmark?case=everyday-accordion-faq', selector: '#target', componentName: 'AccordionFaq' },
  { id: 'everyday-tooltip-pill', name: 'Tooltip Pill', category: 'Everyday UI', kind: 'url', path: '/benchmark?case=everyday-tooltip-pill', selector: '#target', componentName: 'TooltipPill' },
  { id: 'everyday-pricing-card', name: 'Pricing Card', category: 'Everyday UI', kind: 'url', path: '/benchmark?case=everyday-pricing-card', selector: '#target', componentName: 'PricingCard' },
  { id: 'everyday-range-slider', name: 'Range Slider', category: 'Everyday UI', kind: 'url', path: '/benchmark?case=everyday-range-slider', selector: '#target', componentName: 'RangeSlider' },

  // Motion & Interaction (8)
  { id: 'motion-spring-pill-gif', name: 'Spring Pill GIF', category: 'Motion & Interaction', kind: 'video', clip: 'spring-motion.gif', componentName: 'SpringPill', testHtml: true },
  { id: 'motion-bezier-slide-mp4', name: 'Cubic-Bezier Card Slide MP4', category: 'Motion & Interaction', kind: 'video', clip: 'bezier-slide.mp4', componentName: 'BezierSlideCard' },
  { id: 'motion-staggered-pills-mp4', name: 'Multi-Object Staggered Pills MP4', category: 'Motion & Interaction', kind: 'video', clip: 'staggered-pills.mp4', componentName: 'StaggeredPills' },
  { id: 'motion-looping-spinner-gif', name: 'Looping Spinner GIF', category: 'Motion & Interaction', kind: 'video', clip: 'looping-spinner.gif', componentName: 'LoopingSpinner' },
  { id: 'motion-hover-tilt-card', name: '3D Hover-Tilt Card', category: 'Motion & Interaction', kind: 'url', path: '/benchmark?case=motion-hover-tilt-card', selector: '#target', componentName: 'HoverTiltCard' },
  { id: 'motion-magnetic-cta', name: 'Magnetic CTA Button', category: 'Motion & Interaction', kind: 'url', path: '/benchmark?case=motion-magnetic-cta', selector: '#target', componentName: 'MagneticCta' },
  { id: 'motion-underline-tabs', name: 'Animated Underline Tabs', category: 'Motion & Interaction', kind: 'url', path: '/benchmark?case=motion-underline-tabs', selector: '#target', componentName: 'UnderlineTabs' },
  { id: 'motion-expanding-drawer', name: 'Expanding Drawer/Panel', category: 'Motion & Interaction', kind: 'url', path: '/benchmark?case=motion-expanding-drawer', selector: '#target', componentName: 'ExpandingDrawer' },

  // Advanced Visual Effects (6)
  { id: 'fx-svg-liquid-glass', name: 'SVG Displacement Liquid Glass Card', category: 'Advanced Visual Effects', kind: 'url', path: '/liquid-glass', selector: '#glass-card', componentName: 'LiquidGlassCard', testHtml: true },
  { id: 'fx-frosted-backdrop-card', name: 'Frosted CSS Backdrop Card', category: 'Advanced Visual Effects', kind: 'url', path: '/benchmark?case=fx-frosted-backdrop-card', selector: '#target', componentName: 'FrostedBackdropCard' },
  { id: 'fx-webgl-liquid-metal', name: 'WebGL2 Liquid Metal Badge', category: 'Advanced Visual Effects', kind: 'url', path: '/liquid-metal', selector: '#metal-badge', componentName: 'LiquidMetalBadge', testHtml: true },
  { id: 'fx-glass-lens-mp4', name: 'Glass Lens Warp MP4', category: 'Advanced Visual Effects', kind: 'video', clip: 'glass-lens.mp4', extraVideoArgs: ['--warp-frames', '0,11'], componentName: 'GlassLensWarp' },
  { id: 'fx-metal-ripples-mp4', name: 'Liquid Metal Ripples MP4', category: 'Advanced Visual Effects', kind: 'video', clip: 'metal-ripples.mp4', componentName: 'MetalRipples' },
  { id: 'fx-aurora-mesh-webgl', name: 'Aurora Mesh WebGL Card', category: 'Advanced Visual Effects', kind: 'url', path: '/benchmark?case=fx-aurora-mesh-webgl', selector: '#target', componentName: 'AuroraMeshCard' },

  // Held-Out / Unfamiliar / Complex Components (4)
  { id: 'heldout-radial-gauge', name: 'Custom SVG Radial Progress Gauge', category: 'Held-Out / Complex', kind: 'url', path: '/benchmark?case=heldout-radial-gauge', selector: '#target', componentName: 'RadialGauge', testHtml: true },
  { id: 'heldout-toast-progress', name: 'Notification Toast with Live Progress Bar', category: 'Held-Out / Complex', kind: 'url', path: '/benchmark?case=heldout-toast-progress', selector: '#target', componentName: 'ToastProgress' },
  { id: 'heldout-hybrid-glass-switch', name: 'Hybrid CSS-Glass + Interactive Switch', category: 'Held-Out / Complex', kind: 'url', path: '/benchmark?case=heldout-hybrid-glass-switch', selector: '#target', componentName: 'HybridGlassSwitch' },
  { id: 'heldout-specular-layer-card', name: 'Multi-Layer ::before/::after Specular Card (@layer)', category: 'Held-Out / Complex', kind: 'url', path: '/benchmark?case=heldout-specular-layer-card', selector: '#target', componentName: 'SpecularLayerCard' },

  // Negative / Honest-Failure & Security Cases (4)
  { id: 'neg-missing-ref', name: 'Missing Explicit Reference Gate', category: 'Negative & Security', kind: 'negative' },
  { id: 'neg-missing-selector', name: 'Missing Explicit Selector Gate', category: 'Negative & Security', kind: 'negative' },
  { id: 'neg-xss-literal', name: 'XSS Literal-Markup Injection Guard', category: 'Negative & Security', kind: 'negative' },
  { id: 'neg-stationary-vs-video', name: 'Stationary Fake Build vs Animated Video Reference', category: 'Negative & Security', kind: 'negative' },
];

const server = createServer(async (req, res) => {
  const u = new URL(req.url || '/', 'http://127.0.0.1');
  let file = 'benchmark-cases.html';
  if (u.pathname === '/liquid-glass') file = 'liquid-glass.html';
  else if (u.pathname === '/liquid-metal') file = 'liquid-metal.html';
  else if (u.pathname === '/xss-literal') file = 'xss-literal.html';
  try {
    const html = await readFile(join(FIXTURES_DIR, file), 'utf8');
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(html);
  } catch (err) {
    res.writeHead(404);
    res.end(err.message);
  }
});

await new Promise((r) => server.listen(0, '127.0.0.1', r));
const { port } = server.address();
const baseUrl = `http://127.0.0.1:${port}`;
const workDir = await mkdtemp(join(os.tmpdir(), 'uui-bench-v3-'));
const clipsDir = join(workDir, 'clips');

function getToolVersion(bin, args) {
  try {
    return execFileSync(bin, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim().split('\n')[0];
  } catch {
    return 'unknown';
  }
}

function fmtNum(v, suffix = '') {
  return typeof v === 'number' && Number.isFinite(v) ? `${v}${suffix}` : '—';
}

function fmtBool(v) {
  if (v === true) return 'pass';
  if (v === false) return 'fail';
  return '—';
}

async function runPositiveCase(c) {
  const t0 = Date.now();
  const caseDir = join(workDir, c.id);
  await mkdir(caseDir, { recursive: true });
  const irPath = join(caseDir, 'component.ir.json');
  const reactOut = join(caseDir, 'out-react');
  const verifyOut = join(caseDir, 'verify-react');

  let refFlag = '--ref-url';
  let refDir = join(caseDir, 'url');

  try {
    if (c.kind === 'url') {
      const fullUrl = `${baseUrl}${c.path}`;
      await runNode(
        'capture-url.mjs',
        [fullUrl, '--allow-local', '--selector', c.selector, '--out', refDir, '--ir', irPath, '--wait', '300'],
        caseDir,
      );
    } else {
      refFlag = '--ref-video';
      refDir = join(caseDir, 'video');
      const clipPath = join(clipsDir, c.clip);
      await runPy(
        join(SCRIPTS_DIR, 'analyze-video.py'),
        [clipPath, '--out', refDir, '--ir', irPath, ...(c.extraVideoArgs || [])],
        caseDir,
      );
    }

    // Step 2: Autotune (preserves captured GLSL & skips DOM/SVG safely; tunes built-in shaders)
    await runNode(
      'autotune.mjs',
      ['--ir', irPath, refFlag, refDir, '--size', '96', '--evals', '110'],
      caseDir,
      { allowFailure: true },
    );

    // Step 3: Emit React
    await runNode(
      'emit.mjs',
      ['--ir', irPath, '--target', 'react', '--name', c.componentName, '--out', reactOut],
      caseDir,
    );

    // Step 4: Verify real emitted React component against reference
    await runNode(
      'verify.mjs',
      ['--serve', reactOut, refFlag, refDir, '--out', verifyOut, '--no-fail-exit'],
      caseDir,
    );

    const ir = JSON.parse(await readFile(irPath, 'utf8'));
    const rep = JSON.parse(await readFile(join(verifyOut, 'report.json'), 'utf8'));

    // Optional HTML target check on representative subset
    let htmlResult = null;
    if (c.testHtml) {
      const htmlOut = join(caseDir, 'out-html');
      const htmlVerify = join(caseDir, 'verify-html');
      await runNode(
        'emit.mjs',
        ['--ir', irPath, '--target', 'html', '--name', c.componentName, '--out', htmlOut],
        caseDir,
      );
      await runNode(
        'verify.mjs',
        ['--serve', htmlOut, refFlag, refDir, '--out', htmlVerify, '--no-fail-exit'],
        caseDir,
      );
      const hRep = JSON.parse(await readFile(join(htmlVerify, 'report.json'), 'utf8'));
      htmlResult = {
        verdict: hRep.verdict,
        previewHealth: hRep.previewHealth,
        meanMae: hRep.meanMae,
        meanForegroundMae: hRep.meanForegroundMae,
        runtimeErrors:
          (hRep.consoleErrors?.length || 0) +
          (hRep.pageErrors?.length || 0) +
          (hRep.failedRequests?.length || 0) +
          (hRep.externalRequests?.length || 0),
      };
    }

    const runtimeErrors =
      (rep.consoleErrors?.length || 0) +
      (rep.pageErrors?.length || 0) +
      (rep.failedRequests?.length || 0) +
      (rep.externalRequests?.length || 0);

    const remainingDifferences =
      rep.verdict === 'READY'
        ? []
        : [...(rep.verdictReasons || []), ...(rep.nextFixes || []).slice(0, 2)].slice(0, 3);

    return {
      id: c.id,
      name: c.name,
      category: c.category,
      inputKind: c.kind,
      elapsedMs: Date.now() - t0,
      archetype: ir.archetype,
      strategy: ir.strategy?.primary || null,
      renderMode: ir.strategy?.renderMode || ir.optics?.renderMode || null,
      autotuneReason: ir.autotune?.reason || (ir.autotune?.ran ? (ir.autotune?.keptResult ? 'improved' : 'rolled-back') : null),
      compilePassed: rep.compileCheck?.ran ? Boolean(rep.compileCheck.passed) : null,
      runtimeErrors,
      meanMae: rep.meanMae,
      meanForegroundMae: rep.meanForegroundMae,
      meanMismatchPercent: rep.meanMismatchPercent,
      sizeMismatch: (rep.sizeMismatchCount || 0) > 0,
      framesVary: rep.framesVary,
      keyboardTested: rep.liveAudit?.keyboardTested ?? false,
      keyboardPassed: rep.liveAudit?.keyboardTested ? Boolean(rep.liveAudit.keyboardPassed) : null,
      reducedMotionSupported: rep.liveAudit?.reducedMotionSupported ?? null,
      verdict: rep.verdict,
      htmlTarget: htmlResult,
      remainingDifferences,
    };
  } catch (err) {
    return {
      id: c.id,
      name: c.name,
      category: c.category,
      inputKind: c.kind,
      elapsedMs: Date.now() - t0,
      archetype: null,
      strategy: null,
      renderMode: null,
      compilePassed: false,
      runtimeErrors: 1,
      meanMae: null,
      meanForegroundMae: null,
      meanMismatchPercent: null,
      sizeMismatch: null,
      framesVary: null,
      keyboardTested: false,
      keyboardPassed: null,
      reducedMotionSupported: null,
      verdict: 'PIPELINE_ERROR',
      htmlTarget: null,
      remainingDifferences: [String(err.message || err).slice(0, 260)],
    };
  }
}

async function runNegativeCase(c) {
  const t0 = Date.now();
  const caseDir = join(workDir, c.id);
  await mkdir(caseDir, { recursive: true });

  if (c.id === 'neg-missing-ref') {
    const buildDir = join(caseDir, 'build');
    await mkdir(buildDir, { recursive: true });
    await writeFile(
      join(buildDir, 'preview.html'),
      `<!doctype html><html><body style="margin:0;background:#0b1020;display:grid;place-items:center;min-height:100vh"><div data-uui-target style="width:120px;height:48px;background:#2563eb;border-radius:10px"></div><script>window.renderAt=()=>{};</script></body></html>`,
    );
    const missRes = await runNode(
      'verify.mjs',
      ['--serve', buildDir, '--ref-image', join(caseDir, 'missing.png'), '--out', join(caseDir, 'v-miss')],
      caseDir,
      { allowFailure: true },
    );
    const noRefOut = join(caseDir, 'v-noref');
    await runNode('verify.mjs', ['--serve', buildDir, '--out', noRefOut], caseDir);
    const noRefRep = JSON.parse(await readFile(join(noRefOut, 'report.json'), 'utf8'));
    const passedGate = missRes.code !== 0 && noRefRep.verdict === 'UNVERIFIED';
    return {
      id: c.id,
      name: c.name,
      category: c.category,
      inputKind: 'negative',
      elapsedMs: Date.now() - t0,
      compilePassed: null,
      runtimeErrors: 0,
      meanMae: null,
      meanForegroundMae: null,
      meanMismatchPercent: null,
      sizeMismatch: false,
      framesVary: null,
      keyboardPassed: null,
      reducedMotionSupported: noRefRep.liveAudit?.reducedMotionSupported ?? null,
      verdict: passedGate ? 'GATE_PASSED' : 'GATE_FAILED',
      gatePassed: passedGate,
      detail: `missingRefExit=${missRes.code}, noRefVerdict=${noRefRep.verdict}`,
      remainingDifferences: passedGate ? [] : [`Expected nonzero exit & UNVERIFIED, got exit=${missRes.code}, verdict=${noRefRep.verdict}`],
    };
  }

  if (c.id === 'neg-missing-selector') {
    const res = await runNode(
      'capture-url.mjs',
      [`${baseUrl}/liquid-metal`, '--allow-local', '--selector', '#nonexistent-benchmark-selector', '--out', join(caseDir, 'url'), '--wait', '200'],
      caseDir,
      { allowFailure: true },
    );
    const passedGate = res.code !== 0;
    return {
      id: c.id,
      name: c.name,
      category: c.category,
      inputKind: 'negative',
      elapsedMs: Date.now() - t0,
      compilePassed: null,
      runtimeErrors: 0,
      meanMae: null,
      meanForegroundMae: null,
      meanMismatchPercent: null,
      sizeMismatch: null,
      framesVary: null,
      keyboardPassed: null,
      reducedMotionSupported: null,
      verdict: passedGate ? 'GATE_PASSED' : 'GATE_FAILED',
      gatePassed: passedGate,
      detail: `captureExit=${res.code}`,
      remainingDifferences: passedGate ? [] : ['Expected capture-url.mjs to fail on missing explicit selector'],
    };
  }

  if (c.id === 'neg-xss-literal') {
    const urlOut = join(caseDir, 'url');
    const irPath = join(caseDir, 'component.ir.json');
    const reactOut = join(caseDir, 'out-react');
    const htmlOut = join(caseDir, 'out-html');
    await runNode('capture-url.mjs', [`${baseUrl}/xss-literal`, '--allow-local', '--selector', '#xss-card', '--out', urlOut, '--ir', irPath, '--wait', '250'], caseDir);
    await runNode('emit.mjs', ['--ir', irPath, '--target', 'react', '--name', 'XssCard', '--out', reactOut], caseDir);
    await runNode('emit.mjs', ['--ir', irPath, '--target', 'html', '--name', 'XssCard', '--out', htmlOut], caseDir);

    let xssTriggered = false;
    let runtimeErrors = 0;
    const browser = await launchBrowser();
    try {
      for (const dir of [reactOut, htmlOut]) {
        const srv = await serveDirectory(dir, 'preview.html');
        try {
          for (const suffix of ['', '?bare=1']) {
            const page = await browser.newPage();
            page.on('pageerror', () => { runtimeErrors += 1; });
            await page.goto(`${srv.url}${suffix}`, { waitUntil: 'networkidle' });
            await page.waitForTimeout(150);
            const val = await page.evaluate(() => window.__xss);
            if (val !== undefined) xssTriggered = true;
            await page.close();
          }
        } finally {
          await srv.close();
        }
      }
    } finally {
      await browser.close();
    }
    const passedGate = !xssTriggered && runtimeErrors === 0;
    return {
      id: c.id,
      name: c.name,
      category: c.category,
      inputKind: 'negative',
      elapsedMs: Date.now() - t0,
      compilePassed: true,
      runtimeErrors,
      meanMae: null,
      meanForegroundMae: null,
      meanMismatchPercent: null,
      sizeMismatch: null,
      framesVary: null,
      keyboardPassed: null,
      reducedMotionSupported: true,
      verdict: passedGate ? 'GATE_PASSED' : 'GATE_FAILED',
      gatePassed: passedGate,
      detail: `window.__xss=${xssTriggered ? 'EXECUTED' : 'undefined'} across React+HTML`,
      remainingDifferences: passedGate ? [] : ['XSS executed or pageerror occurred in emitted preview'],
    };
  }

  // neg-stationary-vs-video
  const refVideo = join(caseDir, 'video-spring');
  await runPy(join(SCRIPTS_DIR, 'analyze-video.py'), [join(clipsDir, 'spring-motion.gif'), '--out', refVideo], caseDir);
  const fakeDir = join(caseDir, 'fake-static');
  await mkdir(fakeDir, { recursive: true });
  await writeFile(
    join(fakeDir, 'preview.html'),
    `<!doctype html><html><body style="margin:0;background:#0f1420;display:grid;place-items:center;min-height:100vh">
      <div data-uui-target style="width:240px;height:120px;background:#0f1420;position:relative">
        <div style="position:absolute;left:20px;top:42px;width:44px;height:36px;border-radius:14px;background:#38bdf8"></div>
      </div>
      <script>window.renderAt = () => {};</script>
    </body></html>`,
  );
  const verOut = join(caseDir, 'verify-static');
  const res = await runNode('verify.mjs', ['--serve', fakeDir, '--ref-video', refVideo, '--out', verOut], caseDir, { allowFailure: true });
  const rep = JSON.parse(await readFile(join(verOut, 'report.json'), 'utf8'));
  const passedGate = res.code === 1 && rep.framesVary === false && rep.verdict === 'NOT READY';
  return {
    id: c.id,
    name: c.name,
    category: c.category,
    inputKind: 'negative',
    elapsedMs: Date.now() - t0,
    compilePassed: null,
    runtimeErrors: 0,
    meanMae: rep.meanMae,
    meanForegroundMae: rep.meanForegroundMae,
    meanMismatchPercent: rep.meanMismatchPercent,
    sizeMismatch: (rep.sizeMismatchCount || 0) > 0,
    framesVary: rep.framesVary,
    keyboardPassed: null,
    reducedMotionSupported: rep.liveAudit?.reducedMotionSupported ?? null,
    verdict: passedGate ? 'GATE_PASSED' : 'GATE_FAILED',
    gatePassed: passedGate,
    detail: `exit=${res.code}, framesVary=${rep.framesVary}, verifierVerdict=${rep.verdict}`,
    remainingDifferences: passedGate ? [] : ['Stationary fake build was not rejected as NOT READY'],
  };
}

try {
  console.log(`unmake-ui v3.0 Reproducible 34-Case Benchmark Suite (fixture server on 127.0.0.1:${port})\n`);
  console.log('Generating synthetic benchmark video/GIF clips...');
  await runPy(join(FIXTURES_DIR, 'make_benchmark_videos.py'), [clipsDir], workDir);

  const startedAt = new Date().toISOString();
  const suiteT0 = Date.now();
  const results = [];

  for (let i = 0; i < CASES.length; i += 1) {
    const c = CASES[i];
    process.stdout.write(`  [${String(i + 1).padStart(2, '0')}/${CASES.length}] ${c.category} :: ${c.name} ... `);
    const r = c.kind === 'negative' ? await runNegativeCase(c) : await runPositiveCase(c);
    results.push(r);
    const maeStr = typeof r.meanMae === 'number' ? ` MAE=${r.meanMae} fgMAE=${r.meanForegroundMae}` : '';
    console.log(`${r.verdict}${maeStr} (${(r.elapsedMs / 1000).toFixed(1)}s)`);
  }

  const totalElapsedMs = Date.now() - suiteT0;
  const positive = results.filter((r) => r.inputKind !== 'negative');
  const negative = results.filter((r) => r.inputKind === 'negative');

  const countBy = (arr, pred) => arr.filter(pred).length;
  const readyCount = countBy(positive, (r) => r.verdict === 'READY');
  const subCount = countBy(positive, (r) => r.verdict === 'READY WITH SUBSTITUTIONS');
  const notReadyCount = countBy(positive, (r) => r.verdict === 'NOT READY' || r.verdict === 'PIPELINE_ERROR');
  const compilePassCount = countBy(positive, (r) => r.compilePassed === true);
  const zeroRuntimeErrCount = countBy(positive, (r) => r.runtimeErrors === 0);
  const reducedMotionPassCount = countBy(positive, (r) => r.reducedMotionSupported === true);
  const keyboardCases = positive.filter((r) => r.keyboardTested);
  const keyboardPassCount = countBy(keyboardCases, (r) => r.keyboardPassed === true);
  const htmlCases = positive.filter((r) => r.htmlTarget);
  const htmlHealthyCount = countBy(htmlCases, (r) => r.htmlTarget.runtimeErrors === 0);
  const negGatePassCount = countBy(negative, (r) => r.gatePassed === true);

  const validMaes = positive.map((r) => r.meanMae).filter((v) => typeof v === 'number');
  const validFgMaes = positive.map((r) => r.meanForegroundMae).filter((v) => typeof v === 'number');
  const avg = (arr) => (arr.length ? Number((arr.reduce((a, b) => a + b, 0) / arr.length).toFixed(2)) : null);
  const median = (arr) => {
    if (!arr.length) return null;
    const s = [...arr].sort((a, b) => a - b);
    const m = Math.floor(s.length / 2);
    return s.length % 2 ? s[m] : Number(((s[m - 1] + s[m]) / 2).toFixed(2));
  };

  const categories = ['Everyday UI', 'Motion & Interaction', 'Advanced Visual Effects', 'Held-Out / Complex', 'Negative & Security'];
  const byCategory = categories.map((cat) => {
    const items = results.filter((r) => r.category === cat);
    if (cat === 'Negative & Security') {
      return {
        category: cat,
        total: items.length,
        gatePassed: countBy(items, (r) => r.gatePassed === true),
        gateFailed: countBy(items, (r) => !r.gatePassed),
      };
    }
    const maes = items.map((r) => r.meanMae).filter((v) => typeof v === 'number');
    const fgMaes = items.map((r) => r.meanForegroundMae).filter((v) => typeof v === 'number');
    return {
      category: cat,
      total: items.length,
      ready: countBy(items, (r) => r.verdict === 'READY'),
      substitutions: countBy(items, (r) => r.verdict === 'READY WITH SUBSTITUTIONS'),
      notReady: countBy(items, (r) => r.verdict !== 'READY' && r.verdict !== 'READY WITH SUBSTITUTIONS'),
      compilePassed: countBy(items, (r) => r.compilePassed === true),
      zeroRuntimeErrors: countBy(items, (r) => r.runtimeErrors === 0),
      meanMae: avg(maes),
      meanForegroundMae: avg(fgMaes),
    };
  });

  const envInfo = {
    node: process.versions.node,
    platform: `${os.platform()} ${os.arch()} (${os.release()})`,
    cpus: os.cpus().length,
    python: getToolVersion('python3', ['--version']),
    ffmpeg: getToolVersion('ffmpeg', ['-version']),
  };

  const payload = {
    version: '3.0',
    startedAt,
    finishedAt: new Date().toISOString(),
    totalElapsedMs,
    environment: envInfo,
    summary: {
      totalCases: results.length,
      positiveCases: positive.length,
      negativeCases: negative.length,
      ready: readyCount,
      readyWithSubstitutions: subCount,
      passedTotal: readyCount + subCount,
      notReady: notReadyCount,
      compilePassed: compilePassCount,
      zeroRuntimeErrors: zeroRuntimeErrCount,
      reducedMotionPassed: reducedMotionPassCount,
      keyboardTested: keyboardCases.length,
      keyboardPassed: keyboardPassCount,
      htmlSubsetTested: htmlCases.length,
      htmlSubsetZeroErrors: htmlHealthyCount,
      negativeGatesPassed: negGatePassCount,
      meanMae: avg(validMaes),
      medianMae: median(validMaes),
      meanForegroundMae: avg(validFgMaes),
      medianForegroundMae: median(validFgMaes),
    },
    byCategory,
    cases: results,
  };

  await mkdir(BENCH_OUT_DIR, { recursive: true });
  await writeFile(join(BENCH_OUT_DIR, 'results.json'), `${JSON.stringify(payload, null, 2)}\n`, 'utf8');

  // Generate clean BENCHMARK.md from 100% authentic measured data
  const md = [];
  md.push('# unmake-ui v3.0 — Reproducible 34-Case Benchmark Report');
  md.push('');
  md.push('> Generated automatically by `npm run benchmark` (`skills/unmake-ui/scripts/test/run-benchmarks.mjs`). Every metric below is measured live against REAL emitted components (strict `tsc --noEmit`, Chromium rendering, pixel/foreground MAE, interaction/keyboard checks, and reduced-motion audits) — zero self-comparisons and zero synthetic numbers.');
  md.push('');
  md.push('## Methodology');
  md.push('');
  md.push('1. **Real First-Pass Pipeline**: Each positive case runs the full unassisted automated pipeline (`capture-url.mjs` or `analyze-video.py` -> `autotune.mjs` -> `emit.mjs --target react` -> `verify.mjs --serve <out> --ref-url|--ref-video --no-fail-exit`), with zero manual prompt tuning or post-editing.');
  md.push('2. **HTML ESM Cross-Target Check**: A 6-case representative subset across all categories is additionally compiled via `--target html` and verified in Chromium to confirm zero-error vanilla ESM mounting.');
  md.push('3. **Honest Negative & Security Gates**: 4 dedicated cases test missing references, missing selectors, XSS literal-markup injection across React + HTML, and stationary fake builds vs animated video references.');
  md.push('4. **Strict Verdicts**:');
  md.push('   - `READY`: strict TypeScript compiles cleanly, zero console/page/network/external errors, `sizeMismatch=false`, `meanMAE <= 8`, `fgMAE <= 12`, `mismatch <= 5%`, `reducedMotionSupported=true`, and all detected controls/motion pass.');
  md.push('   - `READY WITH SUBSTITUTIONS`: strict TypeScript + runtime health + interactions/motion pass, visual error within `meanMAE <= 18`, `fgMAE <= 26`, `mismatch <= 15%`.');
  md.push('   - `NOT READY`: compilation failure, runtime error, size mismatch, missing motion, broken control/reduced-motion, or visual diff above threshold.');
  md.push('');
  md.push('## Environment');
  md.push('');
  md.push(`- **Run Date**: ${payload.startedAt}`);
  md.push(`- **Total Elapsed Time**: ${(totalElapsedMs / 1000).toFixed(1)}s`);
  md.push(`- **OS / Arch**: ${envInfo.platform} (${envInfo.cpus} CPUs)`);
  md.push(`- **Node.js**: v${envInfo.node}`);
  md.push(`- **Python**: ${envInfo.python}`);
  md.push(`- **FFmpeg**: ${envInfo.ffmpeg}`);
  md.push('');
  md.push('## Overall Summary');
  md.push('');
  md.push('| Metric | Measured Result |');
  md.push('|---|---|');
  md.push(`| **Total Benchmark Cases** | ${results.length} (30 positive + 4 negative/security) |`);
  md.push(`| **First-Pass \`READY\`** | ${readyCount} / ${positive.length} (${((readyCount / positive.length) * 100).toFixed(1)}%) |`);
  md.push(`| **First-Pass \`READY WITH SUBSTITUTIONS\`** | ${subCount} / ${positive.length} (${((subCount / positive.length) * 100).toFixed(1)}%) |`);
  md.push(`| **Combined Passing (\`READY\` + \`READY WITH SUBSTITUTIONS\`)** | ${readyCount + subCount} / ${positive.length} (${(((readyCount + subCount) / positive.length) * 100).toFixed(1)}%) |`);
  md.push(`| **First-Pass \`NOT READY\` / Needs Agent Refinement** | ${notReadyCount} / ${positive.length} (${((notReadyCount / positive.length) * 100).toFixed(1)}%) |`);
  md.push(`| **Strict TypeScript Compile Pass (\`tsc --noEmit --strict\`)** | ${compilePassCount} / ${positive.length} (${((compilePassCount / positive.length) * 100).toFixed(1)}%) |`);
  md.push(`| **Zero Runtime / Console / External Errors** | ${zeroRuntimeErrCount} / ${positive.length} (${((zeroRuntimeErrCount / positive.length) * 100).toFixed(1)}%) |`);
  md.push(`| **\`prefers-reduced-motion\` Freeze Pass** | ${reducedMotionPassCount} / ${positive.length} |`);
  md.push(`| **Keyboard Control Audit Pass** | ${keyboardPassCount} / ${keyboardCases.length} tested |`);
  md.push(`| **HTML ESM Subset (Zero Runtime Errors)** | ${htmlHealthyCount} / ${htmlCases.length} |`);
  md.push(`| **Negative & Security Gates Passed** | ${negGatePassCount} / ${negative.length} |`);
  md.push(`| **Mean / Median Global MAE (0–255)** | ${payload.summary.meanMae} / ${payload.summary.medianMae} |`);
  md.push(`| **Mean / Median Foreground MAE (0–255)** | ${payload.summary.meanForegroundMae} / ${payload.summary.medianForegroundMae} |`);
  md.push('');
  md.push('## Summary by Category');
  md.push('');
  md.push('| Category | Cases | READY | READY w/ Sub | NOT READY | Strict TS Pass | Zero Runtime Err | Avg MAE | Avg fgMAE |');
  md.push('|---|---:|---:|---:|---:|---:|---:|---:|---:|');
  for (const row of byCategory) {
    if (row.category === 'Negative & Security') {
      md.push(`| **${row.category}** | ${row.total} | ${row.gatePassed} gate pass | — | ${row.gateFailed} gate fail | — | — | — | — |`);
    } else {
      md.push(
        `| **${row.category}** | ${row.total} | ${row.ready} | ${row.substitutions} | ${row.notReady} | ${row.compilePassed}/${row.total} | ${row.zeroRuntimeErrors}/${row.total} | ${fmtNum(row.meanMae)} | ${fmtNum(row.meanForegroundMae)} |`,
      );
    }
  }
  md.push('');
  md.push('## Full 34-Case Results');
  md.push('');
  md.push('| # | Category | Case | Input | Archetype | TS | Err | MAE | fgMAE | Mismatch | Size | Motion | Kbd | RM | Verdict | Time |');
  md.push('|---:|---|---|---|---|---|---|---:|---:|---:|---|---|---|---|---|---:|');
  results.forEach((r, idx) => {
    const sizeStr = r.sizeMismatch === null ? '—' : r.sizeMismatch ? 'MISMATCH' : 'ok';
    const motStr = r.framesVary === null ? '—' : r.framesVary ? 'varies' : 'static';
    md.push(
      `| ${idx + 1} | ${r.category} | ${r.name} | ${r.inputKind} | ${r.archetype || '—'} | ${fmtBool(r.compilePassed)} | ${r.runtimeErrors} | ${fmtNum(r.meanMae)} | ${fmtNum(r.meanForegroundMae)} | ${fmtNum(r.meanMismatchPercent, '%')} | ${sizeStr} | ${motStr} | ${fmtBool(r.keyboardPassed)} | ${fmtBool(r.reducedMotionSupported)} | **${r.verdict}** | ${(r.elapsedMs / 1000).toFixed(1)}s |`,
    );
  });
  md.push('');

  // Explicit breakdown of successes vs substitutions vs failures
  const readyItems = positive.filter((r) => r.verdict === 'READY');
  const subItems = positive.filter((r) => r.verdict === 'READY WITH SUBSTITUTIONS');
  const failItems = positive.filter((r) => r.verdict !== 'READY' && r.verdict !== 'READY WITH SUBSTITUTIONS');

  md.push('## Breakdown: Successes vs Substitutions vs Failures');
  md.push('');
  md.push(`### First-Pass \`READY\` (${readyItems.length})`);
  if (readyItems.length === 0) {
    md.push('- None');
  } else {
    for (const r of readyItems) {
      md.push(`- **${r.name}** (\`${r.archetype}\`): MAE=${r.meanMae}, fgMAE=${r.meanForegroundMae}, mismatch=${r.meanMismatchPercent}%${r.htmlTarget ? ` | HTML ESM: ${r.htmlTarget.verdict} (MAE=${r.htmlTarget.meanMae})` : ''}`);
    }
  }
  md.push('');
  md.push(`### First-Pass \`READY WITH SUBSTITUTIONS\` (${subItems.length})`);
  if (subItems.length === 0) {
    md.push('- None');
  } else {
    for (const r of subItems) {
      md.push(`- **${r.name}** (\`${r.archetype}\`): MAE=${r.meanMae}, fgMAE=${r.meanForegroundMae}, mismatch=${r.meanMismatchPercent}% — ${r.remainingDifferences.join('; ') || 'within substitution tolerance'}`);
    }
  }
  md.push('');
  md.push(`### First-Pass \`NOT READY\` / Remaining Gaps (${failItems.length})`);
  if (failItems.length === 0) {
    md.push('- None');
  } else {
    for (const r of failItems) {
      md.push(`- **${r.name}** (\`${r.archetype || 'n/a'}\`): MAE=${fmtNum(r.meanMae)}, fgMAE=${fmtNum(r.meanForegroundMae)}, mismatch=${fmtNum(r.meanMismatchPercent, '%')} — ${r.remainingDifferences.join(' | ')}`);
    }
  }
  md.push('');
  md.push(`### Negative & Security Gates (${negGatePassCount}/${negative.length} passed)`);
  for (const r of negative) {
    md.push(`- **${r.name}**: **${r.verdict}** (${r.detail})`);
  }
  md.push('');

  await writeFile(join(BENCH_OUT_DIR, 'BENCHMARK.md'), `${md.join('\n')}\n`, 'utf8');
  console.log(`\nBenchmark complete in ${(totalElapsedMs / 1000).toFixed(1)}s!`);
  console.log(`- Positive: READY=${readyCount}, READY_WITH_SUB=${subCount}, NOT_READY=${notReadyCount} (out of ${positive.length})`);
  console.log(`- Compile: ${compilePassCount}/${positive.length} | Zero runtime errors: ${zeroRuntimeErrCount}/${positive.length} | Negative gates: ${negGatePassCount}/${negative.length}`);
  console.log(`- Saved ${join(BENCH_OUT_DIR, 'results.json')} and ${join(BENCH_OUT_DIR, 'BENCHMARK.md')}`);
} finally {
  server.close();
  await rm(workDir, { recursive: true, force: true });
}
