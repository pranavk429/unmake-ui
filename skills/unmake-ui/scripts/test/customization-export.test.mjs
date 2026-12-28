#!/usr/bin/env node
// Customization effectiveness, package/export integrity, atomic ZIP and multi-instance React/HTML tests.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const TEST_DIR = dirname(fileURLToPath(import.meta.url));
const SCRIPTS_DIR = dirname(TEST_DIR);
const SCRIPTS_NODE_MODULES = join(SCRIPTS_DIR, 'node_modules');
const { launchBrowser } = await import(join(SCRIPTS_DIR, 'lib/browser.mjs'));
const { serveDirectory } = await import(join(SCRIPTS_DIR, 'lib/static-server.mjs'));
const { createDefaultIr, validateIr } = await import(join(SCRIPTS_DIR, 'lib/ir.mjs'));
const esbuild = await import('esbuild');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function runProcess(cmd, args, cwd, { timeoutMs = 180000, allowFailure = false } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (c) => { stdout += c; });
    child.stderr.on('data', (c) => { stderr += c; });
    const timer = setTimeout(() => {
      child.kill('SIGTERM');
      reject(new Error(`${cmd} ${args.join(' ')} timed out\nSTDOUT:\n${stdout}\nSTDERR:\n${stderr}`));
    }, timeoutMs);
    child.on('error', (err) => { clearTimeout(timer); reject(err); });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code !== 0 && !allowFailure) {
        reject(new Error(`${cmd} ${args.join(' ')} exited ${code}\nSTDOUT:\n${stdout}\nSTDERR:\n${stderr}`));
      } else {
        resolve({ code, stdout, stderr });
      }
    });
  });
}
const runNode = (script, args, cwd, opts) =>
  runProcess(process.execPath, [join(SCRIPTS_DIR, script), ...args], cwd, opts);

const workDir = await mkdtemp(join(tmpdir(), 'uui-custom-export-'));
const browser = await launchBrowser();

let passed = 0;
const failures = [];
const test = async (name, fn) => {
  process.stdout.write(`  [custom-export] ${name} ... `);
  try {
    await fn();
    passed += 1;
    console.log('ok');
  } catch (err) {
    failures.push({ name, error: err });
    console.log(`FAIL\n    ${String(err?.stack || err?.message || err).split('\n').join('\n    ')}`);
  }
};

async function openPreview(dir, suffix = '') {
  const srv = await serveDirectory(dir, 'preview.html');
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(`console: ${m.text()}`);
  });
  await page.goto(`${srv.url}${suffix}`, { waitUntil: 'networkidle' });
  await page.waitForTimeout(250);
  return {
    srv,
    page,
    errors,
    async close() {
      await page.close();
      await srv.close();
    },
  };
}

async function openStaticDir(dir, entry = 'index.html') {
  const srv = await serveDirectory(dir, entry, { autoBundleReact: false });
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(`console: ${m.text()}`);
  });
  await page.goto(srv.url, { waitUntil: 'networkidle' });
  await page.waitForTimeout(200);
  return {
    srv,
    page,
    errors,
    async close() {
      await page.close();
      await srv.close();
    },
  };
}

async function zipEntries(zipPath) {
  const script = `import sys, json, zipfile\nwith zipfile.ZipFile(sys.argv[1]) as z:\n    print(json.dumps(sorted(z.namelist())))\n`;
  const { stdout } = await runProcess('python3', ['-c', script, zipPath], workDir);
  return JSON.parse(stdout.trim());
}

async function extractZip(zipPath, targetDir) {
  const script = `import sys, zipfile\nzipfile.ZipFile(sys.argv[1]).extractall(sys.argv[2])\n`;
  await runProcess('python3', ['-c', script, zipPath, targetDir], workDir);
}

function baseIr(name, overrides = {}) {
  const raw = {
    name,
    version: '3.0',
    source: { kind: 'custom', ref: `test:${name}` },
    strategy: { primary: 'dom-css', renderMode: 'dom', confidence: 0.95, rationale: 'Synthetic semantic test IR.' },
    archetype: 'interactive-dom',
    geometry: { width: 300, height: 46, radius: 12, borderRadiusCss: '12px' },
    structure: {
      rootTag: 'div',
      role: null,
      ariaLabel: null,
      layout: { display: 'inline-flex', flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-start', gap: '4px', padding: '5px', gridTemplateColumns: 'none' },
      controls: [],
      nodes: [],
      states: {},
      svgFilters: [],
    },
    optics: { renderMode: 'dom', palette: ['#0f172a', '#2563eb', '#ffffff'] },
    kinematics: { motionType: 'static', durationS: 0.45, stiffness: 260, damping: 22, bezier: [0.22, 1, 0.36, 1] },
    domSlots: {
      title: name,
      subtitle: '',
      background: '#0b1020',
      surfaceBg: 'rgb(17, 24, 39)',
      surfaceBackgroundImage: '',
      backdropFilter: '',
      textColor: 'rgb(248, 250, 252)',
      mutedTextColor: 'rgb(148, 163, 184)',
      accentColor: '#2563eb',
      fontFamily: 'Arial',
      fontSize: '13px',
      fontWeight: '600',
      border: '1px solid rgb(51, 65, 85)',
      boxShadow: 'none',
    },
    props: [],
    ...overrides,
  };
  const ir = createDefaultIr(raw);
  const valid = validateIr(ir);
  assert.equal(valid.valid, true, `${name}: invalid synthetic IR: ${valid.errors.join('; ')}`);
  return ir;
}

function makeTabsIr(name, labels = ['Week', 'Month', 'Year']) {
  const nodes = labels.map((label, idx) => ({
    id: `tab-${idx}`,
    tag: 'button',
    role: 'tab',
    text: label,
    ariaSelected: idx === 0,
    ariaPressed: null,
    ariaExpanded: null,
    ariaChecked: null,
    rect: { x: 6 + idx * 96, y: 6, w: 90, h: 33 },
    styles: {
      display: 'block',
      padding: '9px 18px',
      borderRadius: '8px',
      color: idx === 0 ? 'rgb(255, 255, 255)' : 'rgb(148, 163, 184)',
      ...(idx === 0 ? { backgroundColor: 'rgb(37, 99, 235)' } : {}),
      cursor: 'pointer',
      fontFamily: 'Arial',
      fontSize: '13px',
      fontWeight: '600',
      lineHeight: 'normal',
      textAlign: 'center',
    },
  }));
  return baseIr(name, {
    geometry: { width: 6 + labels.length * 96, height: 46, radius: 12, borderRadiusCss: '12px' },
    structure: {
      rootTag: 'div',
      role: 'tablist',
      ariaLabel: name,
      layout: { display: 'inline-flex', position: 'relative', flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-start', gap: '4px', padding: '5px', gridTemplateColumns: 'none' },
      controls: [{ kind: 'tabs', labels, activeIndex: 0, keyboardPattern: 'arrow-horizontal' }],
      nodes,
      states: {},
      svgFilters: [],
    },
  });
}

function makeCheckboxIr(name, labels = ['Alpha', 'Beta'], checked = [true, false]) {
  const nodes = [];
  const items = [];
  labels.forEach((label, idx) => {
    const inputId = `cb-${idx}`;
    const labelId = `cbl-${idx}`;
    items.push({ id: inputId, label, checked: Boolean(checked[idx]), disabled: false, labelNodeId: labelId, inputBased: true });
    nodes.push({
      id: labelId,
      tag: 'label',
      text: label,
      htmlFor: inputId,
      forNodeId: inputId,
      rect: { x: 14, y: 14 + idx * 28, w: 220, h: 22 },
      styles: { display: 'flex', flexDirection: 'row', alignItems: 'center', gap: '10px', color: 'rgb(226, 232, 240)', cursor: 'pointer', fontFamily: 'Arial', fontSize: '14px' },
    });
    nodes.push({
      id: inputId,
      tag: 'input',
      inputType: 'checkbox',
      checked: Boolean(checked[idx]),
      ariaChecked: Boolean(checked[idx]),
      labelNodeId: labelId,
      rect: { x: 16, y: 18 + idx * 28, w: 16, h: 16 },
      styles: { display: 'block', cursor: 'pointer' },
    });
  });
  return baseIr(name, {
    geometry: { width: 260, height: 120, radius: 14, borderRadiusCss: '14px' },
    structure: {
      rootTag: 'fieldset',
      role: null,
      ariaLabel: null,
      layout: { display: 'flex', flexDirection: 'column', alignItems: 'stretch', justifyContent: 'flex-start', gap: '10px', padding: '14px', gridTemplateColumns: 'none' },
      controls: [{ kind: 'checkbox-group', labels, activeIndex: 0, items, keyboardPattern: 'space-enter', labelTogglesInput: true }],
      nodes,
      states: {},
      svgFilters: [],
    },
  });
}

function makeRadioIr(name, labels = ['One', 'Two']) {
  const nodes = labels.map((label, idx) => ({
    id: `radio-${idx}`,
    tag: 'button',
    role: 'radio',
    text: label,
    ariaChecked: idx === 0,
    checked: idx === 0,
    rect: { x: 14, y: 14 + idx * 46, w: 220, h: 38 },
    styles: {
      display: 'flex',
      flexDirection: 'row',
      alignItems: 'center',
      padding: '10px 12px',
      borderRadius: '10px',
      color: idx === 0 ? 'rgb(255, 255, 255)' : 'rgb(226, 232, 240)',
      backgroundColor: idx === 0 ? 'rgba(37, 99, 235, 0.2)' : 'rgb(30, 41, 59)',
      border: idx === 0 ? '1px solid rgb(59, 130, 246)' : '1px solid rgb(51, 65, 85)',
      cursor: 'pointer',
      fontFamily: 'Arial',
      fontSize: '14px',
    },
  }));
  return baseIr(name, {
    geometry: { width: 260, height: 150, radius: 14, borderRadiusCss: '14px' },
    structure: {
      rootTag: 'div',
      role: 'radiogroup',
      ariaLabel: 'Choose option',
      layout: { display: 'flex', flexDirection: 'column', alignItems: 'stretch', justifyContent: 'flex-start', gap: '8px', padding: '14px', gridTemplateColumns: 'none' },
      controls: [
        {
          kind: 'radiogroup',
          labels,
          activeIndex: 0,
          items: labels.map((label, idx) => ({ id: `radio-${idx}`, label, checked: idx === 0, disabled: false, inputBased: false })),
          keyboardPattern: 'arrow-vertical',
          selectionExclusive: true,
        },
      ],
      nodes,
      states: {},
      svgFilters: [],
    },
  });
}

function makeStepperIr(name) {
  return baseIr(name, {
    geometry: { width: 210, height: 50, radius: 12, borderRadiusCss: '12px' },
    structure: {
      rootTag: 'div',
      role: null,
      ariaLabel: null,
      layout: { display: 'inline-flex', flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: '10px', padding: '10px 14px', gridTemplateColumns: 'none' },
      controls: [
        {
          kind: 'stepper',
          labels: ['Counter'],
          activeIndex: 0,
          value: 2,
          min: 0,
          max: 10,
          step: 1,
          unit: '',
          decrementLabel: 'Decrease',
          incrementLabel: 'Increase',
          decrementNodeId: 'dec',
          incrementNodeId: 'inc',
          outputNodeId: 'out',
          keyboardPattern: 'space-enter',
        },
      ],
      nodes: [],
      states: {},
      svgFilters: [],
    },
  });
}

function makeAccordionIr(name) {
  return baseIr(name, {
    geometry: { width: 320, height: 140, radius: 14, borderRadiusCss: '14px' },
    structure: {
      rootTag: 'div',
      role: null,
      ariaLabel: null,
      layout: { display: 'flex', flexDirection: 'column', alignItems: 'stretch', justifyContent: 'flex-start', gap: '8px', padding: '12px', gridTemplateColumns: 'none' },
      controls: [
        {
          kind: 'accordion',
          labels: ['Q1?', 'Q2?'],
          activeIndex: 0,
          allowMultiple: true,
          items: [
            { id: 'acc1', triggerId: 'acc1', panelId: 'accp1', title: 'Q1?', content: 'A1', expanded: true },
            { id: 'acc2', triggerId: 'acc2', panelId: 'accp2', title: 'Q2?', content: 'A2', expanded: false },
          ],
          keyboardPattern: 'space-enter',
        },
      ],
      nodes: [],
      states: {},
      svgFilters: [],
    },
  });
}

function makeMeasuredToggleIr(name) {
  return baseIr(name, {
    geometry: { width: 180, height: 48, radius: 12, borderRadiusCss: '12px' },
    structure: {
      rootTag: 'div',
      role: null,
      ariaLabel: null,
      layout: { display: 'inline-flex', position: 'relative', flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-start', gap: '12px', padding: '10px 14px', gridTemplateColumns: 'none' },
      controls: [
        {
          kind: 'toggle',
          labels: ['Auto-save'],
          activeIndex: 0,
          checked: false,
          nodeId: 'sw',
          keyboardPattern: 'space-enter',
        },
      ],
      nodes: [
        {
          id: 'sw',
          tag: 'button',
          role: 'switch',
          ariaChecked: false,
          checked: false,
          ariaLabel: 'Auto-save',
          rect: { x: 14, y: 10, w: 48, h: 28 },
          styles: {
            display: 'block',
            backgroundColor: 'rgb(51, 65, 85)',
            border: '1px solid rgb(71, 85, 105)',
            borderRadius: '999px',
            cursor: 'pointer',
          },
        },
        {
          id: 'thumb',
          tag: 'span',
          text: '',
          rect: { x: 17, y: 13, w: 22, h: 22 },
          styles: {
            display: 'block',
            backgroundColor: 'rgb(255, 255, 255)',
            borderRadius: '999px',
          },
        },
        {
          id: 'lbl',
          tag: 'span',
          text: 'Auto-save',
          rect: { x: 74, y: 14, w: 78, h: 20 },
          styles: {
            display: 'block',
            color: 'rgb(248, 250, 252)',
            fontFamily: 'Arial',
            fontSize: '14px',
            fontWeight: '600',
          },
        },
      ],
      states: {
        selectedControl: {
          backgroundColor: 'rgb(37, 99, 235)',
          border: '1px solid rgb(96, 165, 250)',
        },
        unselectedControl: {
          backgroundColor: 'rgb(51, 65, 85)',
          border: '1px solid rgb(71, 85, 105)',
        },
      },
      svgFilters: [],
    },
  });
}

function makeMeasuredStepperIr(name) {
  return baseIr(name, {
    geometry: { width: 220, height: 52, radius: 12, borderRadiusCss: '12px' },
    structure: {
      rootTag: 'div',
      role: null,
      ariaLabel: null,
      layout: { display: 'inline-flex', flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: '10px', padding: '10px 14px', gridTemplateColumns: 'none' },
      controls: [
        {
          kind: 'stepper',
          labels: ['Counter'],
          activeIndex: 0,
          value: 2,
          min: 0,
          max: 10,
          step: 1,
          unit: '',
          decrementLabel: 'Decrease',
          incrementLabel: 'Increase',
          decrementNodeId: 'dec',
          incrementNodeId: 'inc',
          outputNodeId: 'out',
          keyboardPattern: 'space-enter',
        },
      ],
      nodes: [
        {
          id: 'dec',
          tag: 'button',
          ariaLabel: 'Decrease',
          text: '−',
          rect: { x: 14, y: 12, w: 34, h: 28 },
          styles: { display: 'block', backgroundColor: 'rgb(30, 41, 59)', border: '1px solid rgb(51, 65, 85)', borderRadius: '8px', padding: '4px 8px', cursor: 'pointer' },
        },
        {
          id: 'out',
          tag: 'output',
          text: '2',
          rect: { x: 100, y: 14, w: 20, h: 24 },
          styles: { display: 'block', color: 'rgb(248, 250, 252)', fontSize: '16px', fontWeight: '700' },
        },
        {
          id: 'inc',
          tag: 'button',
          ariaLabel: 'Increase',
          text: '+',
          rect: { x: 172, y: 12, w: 34, h: 28 },
          styles: { display: 'block', backgroundColor: 'rgb(30, 41, 59)', border: '1px solid rgb(51, 65, 85)', borderRadius: '8px', padding: '4px 8px', cursor: 'pointer' },
        },
      ],
      states: {},
      svgFilters: [],
    },
  });
}

function makeKineticCssIr(name) {
  const floatStops = [
    { keyText: '0%', declarations: { transform: 'translateY(0px)', opacity: '1' } },
    { keyText: '100%', declarations: { transform: 'translateY(-6px)', opacity: '1' } },
  ];
  return baseIr(name, {
    source: { kind: 'url', ref: 'test:kinetic-css', selector: '#target' },
    strategy: { primary: 'dom-motion', renderMode: 'dom', confidence: 0.9, rationale: 'Synthetic CSS-animated DOM stage.' },
    archetype: 'kinetic-dom',
    kinematics: {
      motionType: 'static',
      durationS: 0.45,
      stiffness: 260,
      damping: 22,
      bezier: [0.22, 1, 0.36, 1],
      cssAnimations: [
        { name: 'floaty', durationMs: 1000, easing: 'ease', iterations: 'infinite', keyframes: floatStops, animationDirection: 'alternate', animationDelay: '0.2s' },
        { name: 'floaty', durationMs: 1000, easing: 'ease', iterations: 'infinite', keyframes: floatStops, animationDirection: 'alternate', animationDelay: '0.2s' },
      ],
    },
    structure: {
      rootTag: 'div',
      role: null,
      ariaLabel: null,
      layout: { display: 'flex', flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: '8px', padding: '10px', gridTemplateColumns: 'none' },
      controls: [],
      nodes: [
        {
          id: 'box',
          tag: 'div',
          text: 'Moving',
          rect: { x: 12, y: 12, w: 100, h: 44 },
          styles: {
            display: 'block',
            backgroundColor: 'rgb(37, 99, 235)',
            borderRadius: '10px',
            color: 'rgb(255, 255, 255)',
            fontFamily: 'Arial',
            fontSize: '13px',
            animation: 'floaty 1s ease infinite',
            animationDirection: 'alternate',
            animationDelay: '0.2s',
          },
        },
      ],
      states: {},
      svgFilters: [],
    },
  });
}

async function writeIr(dir, ir) {
  await mkdir(dir, { recursive: true });
  const irPath = join(dir, 'component.ir.json');
  await writeFile(irPath, JSON.stringify(ir, null, 2), 'utf8');
  return irPath;
}

async function emitReact(irPath, name, outDir, extraArgs = []) {
  await runNode('emit.mjs', ['--ir', irPath, '--target', 'react', '--name', name, '--out', outDir, ...extraArgs], workDir);
  return outDir;
}

async function buildReactApp(appDir, entrySource) {
  await mkdir(appDir, { recursive: true });
  const entryPath = join(appDir, 'app.tsx');
  await writeFile(entryPath, entrySource, 'utf8');
  await esbuild.build({
    entryPoints: [entryPath],
    bundle: true,
    format: 'esm',
    jsx: 'automatic',
    loader: { '.css': 'css' },
    outfile: join(appDir, 'app.js'),
    nodePaths: [SCRIPTS_NODE_MODULES],
    define: { 'process.env.NODE_ENV': '"production"' },
    absWorkingDir: appDir,
    logLevel: 'silent',
  });
  const cssTag = existsSync(join(appDir, 'app.css')) ? '<link rel="stylesheet" href="./app.css" />' : '';
  await writeFile(
    join(appDir, 'index.html'),
    `<!doctype html><html><head><meta charset="utf-8" />${cssTag}<style>body{margin:0;padding:16px;background:#0b1020;color:#f8fafc;font-family:system-ui}section{display:flex;flex-wrap:wrap;gap:16px;align-items:flex-start;margin-bottom:16px}</style></head><body><div id="root"></div><script type="module" src="./app.js"></script></body></html>`,
    'utf8',
  );
  assert.ok(existsSync(join(appDir, 'app.js')), 'esbuild app.js missing');
}

function relImport(fromDir, toFileNoExt) {
  let rel = relative(fromDir, toFileNoExt).split(sep).join('/');
  if (!rel.startsWith('.')) rel = `./${rel}`;
  return rel;
}

try {
  console.log('unmake-ui v3.0 Customization, Packaging & Multi-Instance Export Tests\n');

  // -------------------------------------------------------------------------
  // 1. React Period --package, live source edit, ZIP includes preview-entry + rebuilds
  // -------------------------------------------------------------------------
  await test('React Period --package: live Period.tsx edit updates preview & Code tab; ZIP contains preview-entry.tsx and rebuilds after extraction', async () => {
    const cleanDir = join(workDir, 'period-clean');
    const periodIr = makeTabsIr('PeriodProbe', ['Week', 'Month', 'Year']);
    const periodIrPath = await writeIr(join(cleanDir, 'ir'), periodIr);
    const periodOut = join(workDir, 'period-package');
    await mkdir(periodOut, { recursive: true });
    // Unrelated user file that must survive every emit/package operation.
    await writeFile(join(periodOut, 'user-notes.txt'), 'KEEP_ME_UNRELATED', 'utf8');
    await emitReact(periodIrPath, 'Period', periodOut, ['--package']);

    assert.ok(existsSync(join(periodOut, 'Period.tsx')));
    assert.ok(existsSync(join(periodOut, 'preview-entry.tsx')), 'React emit must write preview-entry.tsx');
    assert.ok(existsSync(join(periodOut, 'component.zip')), '--package must create component.zip');
    const zipPath = join(periodOut, 'component.zip');
    const names = await zipEntries(zipPath);
    const expectedNames = [
      'Example.tsx',
      'Period.css',
      'Period.tsx',
      'README.md',
      'preview-entry.tsx',
      'preview.bundle.css',
      'preview.bundle.js',
      'preview.html',
    ].sort();
    assert.deepEqual(names, expectedNames, `React ZIP contents mismatch: ${JSON.stringify(names)}`);
    assert.ok(names.includes('preview-entry.tsx'), 'React ZIP must include preview-entry.tsx');
    const leftovers = (await readdir(periodOut)).filter((f) => f.startsWith('.component-') || f.endsWith('.zip.tmp'));
    assert.deepEqual(leftovers, [], `temporary zip files must not remain: ${leftovers.join(', ')}`);
    assert.equal(await readFile(join(periodOut, 'user-notes.txt'), 'utf8'), 'KEEP_ME_UNRELATED');

    // Serve workbench, edit Period.tsx directly on disk -> preview + Code tab update.
    const ctx = await openPreview(periodOut);
    try {
      const root = ctx.page.locator('.uui-wb-viewport [data-uui-target]').first();
      assert.ok((await root.innerText()).includes('Month'), 'initial preview should show Month');
      await sleep(60);
      const tsxPath = join(periodOut, 'Period.tsx');
      const original = await readFile(tsxPath, 'utf8');
      assert.ok(original.includes('"Month"'), 'Period.tsx must embed default items directly');
      await writeFile(tsxPath, original.replace('"Month"', '"Quarter"'), 'utf8');
      await sleep(60);
      await ctx.page.reload({ waitUntil: 'networkidle' });
      await ctx.page.waitForTimeout(250);
      const editedRoot = ctx.page.locator('.uui-wb-viewport [data-uui-target]').first();
      const editedText = await editedRoot.innerText();
      assert.ok(editedText.includes('Quarter'), `preview did not rebuild after editing Period.tsx: ${editedText}`);
      assert.ok(!editedText.includes('Month'), `old tab label still visible: ${editedText}`);
      await ctx.page.locator('.uui-wb-tabs button', { hasText: 'Code' }).click();
      await ctx.page.waitForTimeout(150);
      const codeText = await ctx.page.locator('pre.uui-wb-code').innerText();
      assert.ok(codeText.includes('Quarter'), 'Code tab must show live edited Period.tsx');
      assert.deepEqual(ctx.errors, []);
    } finally {
      await ctx.close();
    }

    // Extract ZIP to empty directory, edit Period.tsx again -> extracted preview rebuilds (proves preview-entry bundled).
    const extractedDir = join(workDir, 'period-extracted');
    await mkdir(extractedDir, { recursive: true });
    await extractZip(zipPath, extractedDir);
    assert.ok(existsSync(join(extractedDir, 'preview-entry.tsx')), 'extracted ZIP missing preview-entry.tsx');
    assert.ok(existsSync(join(extractedDir, 'Period.tsx')), 'extracted ZIP missing Period.tsx');
    const extractedTsx = join(extractedDir, 'Period.tsx');
    const exOriginal = await readFile(extractedTsx, 'utf8');
    await writeFile(extractedTsx, exOriginal.replace('"Week"', '"Weekly"'), 'utf8');
    await sleep(60);
    const ctx2 = await openPreview(extractedDir);
    try {
      const root2 = ctx2.page.locator('.uui-wb-viewport [data-uui-target]').first();
      const txt = await root2.innerText();
      assert.ok(txt.includes('Weekly'), `extracted preview did not rebuild after edit: ${txt}`);
      await ctx2.page.locator('.uui-wb-tabs button', { hasText: 'Code' }).click();
      await ctx2.page.waitForTimeout(150);
      const code2 = await ctx2.page.locator('pre.uui-wb-code').innerText();
      assert.ok(code2.includes('Weekly'), 'extracted Code tab must show live edited source');
      assert.deepEqual(ctx2.errors, []);
    } finally {
      await ctx2.close();
    }
  });

  // -------------------------------------------------------------------------
  // 2. Customization effectiveness: preview vs independent React app
  // -------------------------------------------------------------------------
  await test('Customize items + accentColor="#ff00aa" in preview AND independent React app: pink accent visibly applies and matches', async () => {
    const ir = makeTabsIr('PeriodPink', ['Week', 'Month', 'Year']);
    const irPath = await writeIr(join(workDir, 'pink-ir'), ir);
    const pinkOut = join(workDir, 'pink-preview');
    await emitReact(irPath, 'Period', pinkOut);

    let previewPink = '';
    const ctx = await openPreview(pinkOut);
    try {
      const itemsField = ctx.page.locator('.uui-wb-field').filter({ hasText: 'items (comma-separated)' });
      const itemsInput = itemsField.locator('input.uui-wb-input');
      await itemsInput.fill('Week, Quarter, Year');
      const accentField = ctx.page
        .locator('.uui-wb-field')
        .filter({ has: ctx.page.locator('.uui-wb-label', { hasText: /^accentColor$/ }) });
      const colorText = accentField.locator('input.uui-wb-color-text');
      await colorText.fill('#ff00aa');
      await ctx.page.waitForTimeout(120);
      const root = ctx.page.locator('.uui-wb-viewport [data-uui-target]').first();
      const text = await root.innerText();
      assert.ok(text.includes('Quarter'), `preview items override did not update labels: ${text}`);
      const activeTab = root.locator('[role="tab"][aria-selected="true"]').first();
      previewPink = await activeTab.evaluate((el) => getComputedStyle(el).backgroundColor);
      assert.equal(previewPink, 'rgb(255, 0, 170)', `preview accentColor must visibly apply (got ${previewPink})`);
      assert.deepEqual(ctx.errors, []);
    } finally {
      await ctx.close();
    }

    // Independent React 19 + esbuild app importing the delivered component.
    const independentEmit = join(workDir, 'period-independent-emit');
    await emitReact(irPath, 'Period', independentEmit);
    const appDir = join(workDir, 'independent-app');
    const periodImport = relImport(appDir, join(independentEmit, 'Period'));
    await buildReactApp(
      appDir,
      `import { createRoot } from 'react-dom/client';
import { Period } from ${JSON.stringify(periodImport)};

function App() {
  return (
    <div>
      <div id="pink"><Period items={["Week", "Quarter", "Year"]} accentColor="#ff00aa" /></div>
      <div id="plain"><Period /></div>
    </div>
  );
}

createRoot(document.getElementById('root')!).render(<App />);
`,
    );
    const appCtx = await openStaticDir(appDir);
    try {
      const pinkRoot = appCtx.page.locator('#pink [data-uui-target]').first();
      const txt = await pinkRoot.innerText();
      assert.ok(txt.includes('Quarter'), `independent app items override failed: ${txt}`);
      const appPink = await pinkRoot
        .locator('[role="tab"][aria-selected="true"]')
        .first()
        .evaluate((el) => getComputedStyle(el).backgroundColor);
      assert.equal(appPink, previewPink, `independent app accent (${appPink}) must match preview (${previewPink})`);
      assert.equal(appPink, 'rgb(255, 0, 170)');
      const plainRoot = appCtx.page.locator('#plain [data-uui-target]').first();
      const defaultBg = await plainRoot
        .locator('[role="tab"][aria-selected="true"]')
        .first()
        .evaluate((el) => getComputedStyle(el).backgroundColor);
      assert.equal(defaultBg, 'rgb(37, 99, 235)', `default captured selected tab style must remain intact (got ${defaultBg})`);
      assert.deepEqual(appCtx.errors, []);
    } finally {
      await appCtx.close();
    }
  });

  // -------------------------------------------------------------------------
  // 3. Two React instances simultaneously + independent state + unmount/remount
  // -------------------------------------------------------------------------
  await test('Two simultaneous React instances: independent tabs/checkboxes/radios/stepper/accordion state, unique DOM IDs, unmount/remount zero errors', async () => {
    const componentsDir = join(workDir, 'multi-emit');
    const periodIr = makeTabsIr('Period', ['Week', 'Month', 'Year']);
    const periodIrPath = await writeIr(join(componentsDir, 'ir-period'), periodIr);
    await emitReact(periodIrPath, 'Period', join(componentsDir, 'period'));
    const cbIrPath = await writeIr(join(componentsDir, 'ir-cb'), makeCheckboxIr('MultiCheckbox'));
    await emitReact(cbIrPath, 'MultiCheckbox', join(componentsDir, 'checkbox'));
    const radioIrPath = await writeIr(join(componentsDir, 'ir-radio'), makeRadioIr('MultiRadio'));
    await emitReact(radioIrPath, 'MultiRadio', join(componentsDir, 'radio'));
    const stepperIrPath = await writeIr(join(componentsDir, 'ir-stepper'), makeStepperIr('MultiStepper'));
    await emitReact(stepperIrPath, 'MultiStepper', join(componentsDir, 'stepper'));
    const accordionIrPath = await writeIr(join(componentsDir, 'ir-acc'), makeAccordionIr('MultiAccordion'));
    await emitReact(accordionIrPath, 'MultiAccordion', join(componentsDir, 'accordion'));

    const appDir = join(workDir, 'multi-app');
    const imp = (p) => relImport(appDir, p);
    await buildReactApp(
      appDir,
      `import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Period } from ${JSON.stringify(imp(join(componentsDir, 'period', 'Period')))};
import { MultiCheckbox } from ${JSON.stringify(imp(join(componentsDir, 'checkbox', 'MultiCheckbox')))};
import { MultiRadio } from ${JSON.stringify(imp(join(componentsDir, 'radio', 'MultiRadio')))};
import { MultiStepper } from ${JSON.stringify(imp(join(componentsDir, 'stepper', 'MultiStepper')))};
import { MultiAccordion } from ${JSON.stringify(imp(join(componentsDir, 'accordion', 'MultiAccordion')))};

function Instance({ id }: { id: string }) {
  return (
    <section data-inst={id}>
      <div className="tabs-wrap"><Period /></div>
      <div className="cb-wrap"><MultiCheckbox /></div>
      <div className="radio-wrap"><MultiRadio /></div>
      <div className="stepper-wrap"><MultiStepper /></div>
      <div className="acc-wrap"><MultiAccordion /></div>
    </section>
  );
}

function App() {
  const [shown, setShown] = useState(true);
  return (
    <div>
      <button id="toggle-instances" type="button" onClick={() => setShown((s) => !s)}>toggle</button>
      {shown ? (
        <div id="instances">
          <Instance id="a" />
          <Instance id="b" />
        </div>
      ) : null}
    </div>
  );
}

createRoot(document.getElementById('root')!).render(<App />);
`,
    );
    const ctx = await openStaticDir(appDir);
    const sec = (id) => ctx.page.locator(`section[data-inst="${id}"]`);
    try {
      // Initial state in both instances.
      const tabSel = async (id) =>
        sec(id).locator('.tabs-wrap [role="tab"]').evaluateAll((els) => els.map((e) => e.getAttribute('aria-selected')));
      const cbStates = async (id) =>
        sec(id).locator('.cb-wrap input[type="checkbox"]').evaluateAll((els) => els.map((e) => e.checked));
      const radioStates = async (id) =>
        sec(id).locator('.radio-wrap [role="radio"]').evaluateAll((els) => els.map((e) => e.getAttribute('aria-checked')));
      const stepperValue = async (id) => (await sec(id).locator('.stepper-wrap output').first().innerText()).trim();
      const accStates = async (id) =>
        sec(id).locator('.acc-wrap button[aria-expanded]').evaluateAll((els) => els.map((e) => e.getAttribute('aria-expanded')));

      assert.deepEqual(await tabSel('a'), ['true', 'false', 'false']);
      assert.deepEqual(await tabSel('b'), ['true', 'false', 'false']);
      assert.deepEqual(await cbStates('a'), [true, false]);
      assert.deepEqual(await cbStates('b'), [true, false]);
      assert.deepEqual(await radioStates('a'), ['true', 'false']);
      assert.deepEqual(await radioStates('b'), ['true', 'false']);
      assert.equal(await stepperValue('a'), '2');
      assert.equal(await stepperValue('b'), '2');
      assert.deepEqual(await accStates('a'), ['true', 'false']);
      assert.deepEqual(await accStates('b'), ['true', 'false']);

      // Interact only with instance A.
      await sec('a').locator('.tabs-wrap [role="tab"]').nth(1).click();
      await sec('a').locator('.cb-wrap label').filter({ hasText: 'Beta' }).click();
      await sec('a').locator('.cb-wrap label').filter({ hasText: 'Alpha' }).click();
      await sec('a').locator('.radio-wrap [role="radio"]').nth(1).click();
      await sec('a').locator('.stepper-wrap button[aria-label="Increase"]').click();
      await sec('a').locator('.acc-wrap button[aria-expanded]').nth(1).click();
      await ctx.page.waitForTimeout(60);

      assert.deepEqual(await tabSel('a'), ['false', 'true', 'false'], 'A tabs state');
      assert.deepEqual(await tabSel('b'), ['true', 'false', 'false'], 'B tabs state must be independent');
      assert.deepEqual(await cbStates('a'), [false, true], 'A checkbox state');
      assert.deepEqual(await cbStates('b'), [true, false], 'B checkbox state must be independent');
      assert.deepEqual(await radioStates('a'), ['false', 'true'], 'A radio state');
      assert.deepEqual(await radioStates('b'), ['true', 'false'], 'B radio state must be independent');
      assert.equal(await stepperValue('a'), '3', 'A stepper value');
      assert.equal(await stepperValue('b'), '2', 'B stepper value must be independent');
      assert.deepEqual(await accStates('a'), ['true', 'true'], 'A accordion state');
      assert.deepEqual(await accStates('b'), ['true', 'false'], 'B accordion state must be independent');

      // All DOM IDs across both instances must be unique.
      const dupIds = await ctx.page.evaluate(() => {
        const counts = new Map();
        for (const el of document.querySelectorAll('[id]')) {
          const id = el.id;
          counts.set(id, (counts.get(id) || 0) + 1);
        }
        return [...counts.entries()].filter(([, c]) => c > 1).map(([id, c]) => `${id}x${c}`);
      });
      assert.deepEqual(dupIds, [], `duplicate DOM IDs across instances: ${dupIds.join(', ')}`);

      // Unmount everything, then remount: zero errors + fresh independent state.
      await ctx.page.locator('#toggle-instances').click();
      await ctx.page.waitForTimeout(100);
      assert.equal(await ctx.page.locator('section[data-inst]').count(), 0, 'unmount failed');
      await ctx.page.locator('#toggle-instances').click();
      await ctx.page.waitForTimeout(100);
      assert.equal(await ctx.page.locator('section[data-inst]').count(), 2, 'remount failed');
      assert.deepEqual(await tabSel('a'), ['true', 'false', 'false'], 'remounted tabs must reset');
      assert.deepEqual(await cbStates('a'), [true, false], 'remounted checkboxes must reset');
      assert.deepEqual(await radioStates('a'), ['true', 'false'], 'remounted radios must reset');
      assert.equal(await stepperValue('a'), '2', 'remounted stepper must reset');
      assert.deepEqual(await accStates('a'), ['true', 'false'], 'remounted accordion must reset');
      await sec('b').locator('.stepper-wrap button[aria-label="Increase"]').click();
      assert.equal(await stepperValue('b'), '3');
      assert.equal(await stepperValue('a'), '2');
      assert.deepEqual(ctx.errors, [], `runtime errors: ${ctx.errors.join('; ')}`);
    } finally {
      await ctx.close();
    }
  });

  // -------------------------------------------------------------------------
  // 4. HTML customization effectiveness (accent visibly applies in preview)
  // -------------------------------------------------------------------------
  await test('HTML target: accentColor="#ff00aa" visibly applies in workbench preview and standalone ESM mount', async () => {
    const ir = makeTabsIr('PeriodHtml', ['Week', 'Month', 'Year']);
    const irPath = await writeIr(join(workDir, 'html-pink-ir'), ir);
    const htmlOut = join(workDir, 'html-pink-out');
    await runNode('emit.mjs', ['--ir', irPath, '--target', 'html', '--name', 'PeriodHtml', '--out', htmlOut], workDir);
    const ctx = await openPreview(htmlOut);
    let previewPink = '';
    try {
      const accentField = ctx.page
        .locator('.uui-wb-field')
        .filter({ has: ctx.page.locator('.uui-wb-label', { hasText: /^accentColor$/ }) });
      await accentField.locator('input.uui-wb-color-text').fill('#ff00aa');
      await ctx.page.waitForTimeout(120);
      const root = ctx.page.locator('.uui-wb-viewport [data-uui-target]').first();
      const active = root.locator('button[aria-selected="true"]').first();
      previewPink = await active.evaluate((el) => getComputedStyle(el).backgroundColor);
      assert.equal(previewPink, 'rgb(255, 0, 170)', `HTML preview accent customization failed (got ${previewPink})`);
      assert.deepEqual(ctx.errors, []);
    } finally {
      await ctx.close();
    }
    // Standalone ESM mount with accentColor option.
    const appDir = join(workDir, 'html-pink-app');
    await mkdir(appDir, { recursive: true });
    await writeFile(join(appDir, 'PeriodHtml.js'), await readFile(join(htmlOut, 'PeriodHtml.js'), 'utf8'), 'utf8');
    await writeFile(join(appDir, 'PeriodHtml.css'), await readFile(join(htmlOut, 'PeriodHtml.css'), 'utf8'), 'utf8');
    await writeFile(
      join(appDir, 'index.html'),
      `<!doctype html><html><head><meta charset="utf-8" /><link rel="stylesheet" href="./PeriodHtml.css" /><style>body{margin:0;padding:16px;background:#0b1020}</style></head><body><div id="root"></div><script type="module">
import { mountPeriodHtml } from './PeriodHtml.js';
const handle = mountPeriodHtml(document.getElementById('root'), { accentColor: '#ff00aa' });
window.__handle = handle;
</script></body></html>`,
      'utf8',
    );
    const appCtx = await openStaticDir(appDir);
    try {
      const root = appCtx.page.locator('[data-uui-target]').first();
      const bg = await root.locator('button[aria-selected="true"]').first().evaluate((el) => getComputedStyle(el).backgroundColor);
      assert.equal(bg, previewPink, 'HTML standalone mount accent must match preview');
      // destroy() cleans up; remount fresh instance has default accent.
      const destroyed = await appCtx.page.evaluate(() => {
        window.__handle.destroy();
        return document.querySelectorAll('[data-uui-target]').length;
      });
      assert.equal(destroyed, 0, 'HTML destroy() must remove component DOM');
      assert.deepEqual(appCtx.errors, []);
    } finally {
      await appCtx.close();
    }
  });

  // -------------------------------------------------------------------------
  // 4b. HTML multi-instance isolation + destroy cleanup
  // -------------------------------------------------------------------------
  await test('HTML target: two simultaneous mounts have unique IDs, independent checkbox state, and destroy() removes DOM/listeners cleanly', async () => {
    const ir = makeCheckboxIr('HtmlCheck');
    const irPath = await writeIr(join(workDir, 'html-check-ir'), ir);
    const outDir = join(workDir, 'html-check-out');
    await runNode('emit.mjs', ['--ir', irPath, '--target', 'html', '--name', 'HtmlCheck', '--out', outDir], workDir);
    const appDir = join(workDir, 'html-multi-app');
    await mkdir(appDir, { recursive: true });
    await writeFile(join(appDir, 'HtmlCheck.js'), await readFile(join(outDir, 'HtmlCheck.js'), 'utf8'), 'utf8');
    await writeFile(join(appDir, 'HtmlCheck.css'), await readFile(join(outDir, 'HtmlCheck.css'), 'utf8'), 'utf8');
    await writeFile(
      join(appDir, 'index.html'),
      `<!doctype html><html><head><meta charset="utf-8" /><link rel="stylesheet" href="./HtmlCheck.css" /><style>body{margin:0;padding:16px;background:#0b1020}</style></head><body>
<div id="a"></div><div id="b"></div>
<script type="module">
import { mountHtmlCheck } from './HtmlCheck.js';
window.__hA = mountHtmlCheck(document.getElementById('a'), {});
window.__hB = mountHtmlCheck(document.getElementById('b'), {});
</script></body></html>`,
      'utf8',
    );
    const ctx = await openStaticDir(appDir);
    try {
      const dupIds = await ctx.page.evaluate(() => {
        const counts = new Map();
        for (const el of document.querySelectorAll('[id]')) counts.set(el.id, (counts.get(el.id) || 0) + 1);
        return [...counts.entries()].filter(([, c]) => c > 1).map(([id, c]) => `${id}x${c}`);
      });
      assert.deepEqual(dupIds, [], `HTML multi-instance duplicate IDs: ${dupIds.join(', ')}`);
      const states = (sel) =>
        ctx.page.locator(`${sel} input[type="checkbox"]`).evaluateAll((els) => els.map((e) => e.checked));
      assert.deepEqual(await states('#a'), [true, false]);
      assert.deepEqual(await states('#b'), [true, false]);
      await ctx.page.locator('#a label').filter({ hasText: 'Beta' }).click();
      assert.deepEqual(await states('#a'), [true, true], 'HTML instance A should toggle');
      assert.deepEqual(await states('#b'), [true, false], 'HTML instance B must remain untouched');
      const remaining = await ctx.page.evaluate(() => {
        window.__hA.destroy();
        window.__hB.destroy();
        return document.querySelectorAll('[data-uui-target]').length;
      });
      assert.equal(remaining, 0, 'HTML destroy() must remove both mounts');
      assert.deepEqual(ctx.errors, []);
    } finally {
      await ctx.close();
    }
  });

  // -------------------------------------------------------------------------
  // 5. Atomic ZIP replacement + unrelated files survive (React Period -> HTML Different)
  // -------------------------------------------------------------------------
  await test('Atomic fresh ZIP: emitting HTML Different into Period folder replaces component.zip with ONLY Different files, preserving unrelated user files', async () => {
    const outDir = join(workDir, 'zip-shared-dir');
    await mkdir(outDir, { recursive: true });
    const periodIr = makeTabsIr('Period', ['Week', 'Month', 'Year']);
    const periodIrPath = await writeIr(join(workDir, 'zip-period-ir'), periodIr);
    // First emit React Period with --package.
    await emitReact(periodIrPath, 'Period', outDir, ['--package']);
    await writeFile(join(outDir, 'unrelated-user-file.txt'), 'DO_NOT_DELETE', 'utf8');
    // Make sure zip has Period files before the second emit.
    const firstNames = await zipEntries(join(outDir, 'component.zip'));
    assert.ok(firstNames.some((n) => n.startsWith('Period.')), `first ZIP should contain Period files: ${JSON.stringify(firstNames)}`);

    // Second emit: HTML Different with --package into the SAME outDir.
    const diffIr = baseIr('Different', {
      structure: {
        rootTag: 'button',
        role: null,
        ariaLabel: null,
        layout: { display: 'inline-flex', flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: '8px', padding: '12px 20px', gridTemplateColumns: 'none' },
        controls: [{ kind: 'button', labels: ['Different Action'], activeIndex: 0, keyboardPattern: 'space-enter' }],
        nodes: [],
        states: {},
        svgFilters: [],
      },
      geometry: { width: 180, height: 44, radius: 10, borderRadiusCss: '10px' },
    });
    const diffIrPath = await writeIr(join(workDir, 'zip-diff-ir'), diffIr);
    await runNode('emit.mjs', ['--ir', diffIrPath, '--target', 'html', '--name', 'Different', '--out', outDir, '--package'], workDir);

    const names = await zipEntries(join(outDir, 'component.zip'));
    assert.deepEqual(
      names,
      ['Different.css', 'Different.js', 'README.md', 'preview.html'].sort(),
      `second ZIP must contain ONLY Different files, got ${JSON.stringify(names)}`,
    );
    assert.ok(!names.some((n) => n.startsWith('Period')), 'stale Period entries leaked into new ZIP');
    assert.ok(!names.some((n) => n.includes('.zip.tmp')), 'temp zip entries leaked');
    assert.ok(existsSync(join(outDir, 'Different.js')));
    assert.ok(existsSync(join(outDir, 'Different.css')));
    assert.equal(await readFile(join(outDir, 'unrelated-user-file.txt'), 'utf8'), 'DO_NOT_DELETE');
    assert.ok(existsSync(join(outDir, 'Period.tsx')), 'previous unrelated generated files in outDir must not be deleted');
    const leftovers = (await readdir(outDir)).filter((f) => f.startsWith('.component-') || f.endsWith('.zip.tmp'));
    assert.deepEqual(leftovers, [], `temp ZIP files left behind: ${leftovers.join(', ')}`);
  });

  // -------------------------------------------------------------------------
  // 6. Measured toggle: no literal parens, captured track colors, label prop + HTML update
  // -------------------------------------------------------------------------
  await test('Measured toggle React/HTML: zero literal parentheses, checked track color, label prop/update({label, checked})', async () => {
    const ir = makeMeasuredToggleIr('MeasuredToggle');
    const irPath = await writeIr(join(workDir, 'toggle-ir'), ir);
    const reactOut = join(workDir, 'toggle-react');
    const htmlOut = join(workDir, 'toggle-html');
    await emitReact(irPath, 'MeasuredToggle', reactOut);
    await runNode('emit.mjs', ['--ir', irPath, '--target', 'html', '--name', 'MeasuredToggle', '--out', htmlOut], workDir);
    const tsxSrc = await readFile(join(reactOut, 'MeasuredToggle.tsx'), 'utf8');
    assert.ok(tsxSrc.includes('const measuredInner = ('), 'React toggle must assign measuredInner expression');
    assert.ok(tsxSrc.includes('{measuredInner}'), 'React toggle must render {measuredInner} (no literal parens)');
    const appDir = join(workDir, 'toggle-app');
    const imp = relImport(appDir, join(reactOut, 'MeasuredToggle'));
    await buildReactApp(
      appDir,
      `import { createRoot } from 'react-dom/client';
import { MeasuredToggle } from ${JSON.stringify(imp)};
function App() {
  return (
    <div>
      <div id="def"><MeasuredToggle /></div>
      <div id="lbl"><MeasuredToggle label="Enable sync" /></div>
    </div>
  );
}
createRoot(document.getElementById('root')!).render(<App />);
`,
    );
    const appCtx = await openStaticDir(appDir);
    try {
      for (const sel of ['#def', '#lbl']) {
        const text = await appCtx.page.locator(`${sel} [data-uui-target]`).innerText();
        assert.ok(!text.includes('(') && !text.includes(')'), `React measured toggle rendered literal parentheses in ${sel}: ${JSON.stringify(text)}`);
      }
      const defRoot = appCtx.page.locator('#def [data-uui-target]').first();
      const defSwitch = defRoot.locator('[role="switch"]');
      assert.equal(await defSwitch.getAttribute('aria-checked'), 'false');
      const offBg = await defSwitch.evaluate((el) => getComputedStyle(el).backgroundColor);
      assert.equal(offBg, 'rgb(51, 65, 85)', `unchecked track color must be captured unselectedControl (got ${offBg})`);
      await defSwitch.click();
      assert.equal(await defSwitch.getAttribute('aria-checked'), 'true');
      const onBg = await defSwitch.evaluate((el) => getComputedStyle(el).backgroundColor);
      assert.equal(onBg, 'rgb(37, 99, 235)', `checked track color must be captured selectedControl (got ${onBg})`);
      const lblRoot = appCtx.page.locator('#lbl [data-uui-target]').first();
      assert.ok((await lblRoot.innerText()).includes('Enable sync'), `label prop must drive measured label node: ${await lblRoot.innerText()}`);
      assert.deepEqual(appCtx.errors, []);
    } finally {
      await appCtx.close();
    }

    const htmlAppDir = join(workDir, 'toggle-html-app');
    await mkdir(htmlAppDir, { recursive: true });
    await writeFile(join(htmlAppDir, 'MeasuredToggle.js'), await readFile(join(htmlOut, 'MeasuredToggle.js'), 'utf8'), 'utf8');
    await writeFile(join(htmlAppDir, 'MeasuredToggle.css'), await readFile(join(htmlOut, 'MeasuredToggle.css'), 'utf8'), 'utf8');
    await writeFile(
      join(htmlAppDir, 'index.html'),
      `<!doctype html><html><head><meta charset="utf-8" /><link rel="stylesheet" href="./MeasuredToggle.css" /><style>body{margin:0;padding:16px;background:#0b1020}</style></head><body><div id="root"></div><script type="module">
import { mountMeasuredToggle } from './MeasuredToggle.js';
window.__h = mountMeasuredToggle(document.getElementById('root'), { label: 'HTML Label', checked: true });
</script></body></html>`,
      'utf8',
    );
    const htmlCtx = await openStaticDir(htmlAppDir);
    try {
      const root = htmlCtx.page.locator('[data-uui-target]').first();
      assert.ok((await root.innerText()).includes('HTML Label'), `HTML initial label option failed: ${await root.innerText()}`);
      assert.ok(!(await root.innerText()).includes('(') && !(await root.innerText()).includes(')'), 'HTML toggle literal parens');
      const sw = root.locator('[role="switch"]');
      assert.equal(await sw.getAttribute('aria-checked'), 'true');
      assert.equal(await sw.evaluate((el) => getComputedStyle(el).backgroundColor), 'rgb(37, 99, 235)');
      await htmlCtx.page.evaluate(() => window.__h.update({ label: 'Renamed', checked: false }));
      assert.ok((await root.innerText()).includes('Renamed'), 'HTML update({label}) failed');
      assert.equal(await sw.getAttribute('aria-checked'), 'false', 'HTML update({checked}) failed');
      assert.equal(await sw.evaluate((el) => getComputedStyle(el).backgroundColor), 'rgb(51, 65, 85)');
      assert.deepEqual(htmlCtx.errors, []);
    } finally {
      await htmlCtx.close();
    }
  });

  // -------------------------------------------------------------------------
  // 7. Stepper accentColor applies to BOTH decrement and increment buttons
  // -------------------------------------------------------------------------
  await test('Measured stepper React: custom accentColor applies to both decrement and increment buttons', async () => {
    const ir = makeMeasuredStepperIr('AccentStepper');
    const irPath = await writeIr(join(workDir, 'stepper-accent-ir'), ir);
    const outDir = join(workDir, 'stepper-accent-react');
    await emitReact(irPath, 'AccentStepper', outDir);
    const appDir = join(workDir, 'stepper-accent-app');
    const imp = relImport(appDir, join(outDir, 'AccentStepper'));
    await buildReactApp(
      appDir,
      `import { createRoot } from 'react-dom/client';
import { AccentStepper } from ${JSON.stringify(imp)};
createRoot(document.getElementById('root')!).render(<AccentStepper accentColor="#ff00aa" />);
`,
    );
    const ctx = await openStaticDir(appDir);
    try {
      const root = ctx.page.locator('[data-uui-target]').first();
      const dec = root.locator('button[aria-label="Decrease"]');
      const inc = root.locator('button[aria-label="Increase"]');
      assert.equal(await dec.count(), 1);
      assert.equal(await inc.count(), 1);
      assert.equal(await dec.evaluate((el) => getComputedStyle(el).backgroundColor), 'rgb(255, 0, 170)', 'decrement accentColor');
      assert.equal(await inc.evaluate((el) => getComputedStyle(el).backgroundColor), 'rgb(255, 0, 170)', 'increment accentColor');
      assert.deepEqual(ctx.errors, []);
    } finally {
      await ctx.close();
    }
  });

  // -------------------------------------------------------------------------
  // 8. Kinetic CSS DOM: no literal parens, @keyframes deduped, direction/delay preserved
  // -------------------------------------------------------------------------
  await test('Kinetic CSS DOM React: renders measuredInner (no literal parens), dedupes @keyframes, preserves animationDirection/Delay', async () => {
    const ir = makeKineticCssIr('KineticCss');
    const irPath = await writeIr(join(workDir, 'kinetic-ir'), ir);
    const outDir = join(workDir, 'kinetic-react');
    await emitReact(irPath, 'KineticCss', outDir);
    const tsxSrc = await readFile(join(outDir, 'KineticCss.tsx'), 'utf8');
    const cssSrc = await readFile(join(outDir, 'KineticCss.css'), 'utf8');
    assert.ok(tsxSrc.includes('const measuredInner = ('), 'kinetic-dom must assign measuredInner');
    assert.ok(tsxSrc.includes('{measuredInner}'), 'kinetic-dom must render {measuredInner} (no literal parens)');
    assert.ok(tsxSrc.includes('animationDirection') || tsxSrc.includes('alternate'), 'animationDirection not preserved');
    assert.ok(tsxSrc.includes('animationDelay') && tsxSrc.includes('0.2s'), 'animationDelay not preserved');
    assert.equal((cssSrc.match(/@keyframes floaty/g) || []).length, 1, '@keyframes must be deduped by name');
    const appDir = join(workDir, 'kinetic-app');
    const imp = relImport(appDir, join(outDir, 'KineticCss'));
    await buildReactApp(
      appDir,
      `import { createRoot } from 'react-dom/client';
import { KineticCss } from ${JSON.stringify(imp)};
createRoot(document.getElementById('root')!).render(<KineticCss />);
`,
    );
    const ctx = await openStaticDir(appDir);
    try {
      const root = ctx.page.locator('[data-uui-target]').first();
      const text = await root.innerText();
      assert.ok(!text.includes('(') && !text.includes(')'), `kinetic-dom rendered literal parens: ${JSON.stringify(text)}`);
      assert.ok(text.includes('Moving'));
      assert.deepEqual(ctx.errors, []);
    } finally {
      await ctx.close();
    }
  });

  // -------------------------------------------------------------------------
  // 9. Non-React/HTML --package includes preview.html + preview JS/CSS
  // -------------------------------------------------------------------------
  await test('Vue --package: ZIP includes preview.html, preview JS/CSS and README', async () => {
    const ir = makeTabsIr('VueProbe', ['Week', 'Month', 'Year']);
    const irPath = await writeIr(join(workDir, 'vue-pack-ir'), ir);
    const outDir = join(workDir, 'vue-pack-out');
    await runNode('emit.mjs', ['--ir', irPath, '--target', 'vue', '--name', 'VueProbe', '--out', outDir, '--package'], workDir);
    assert.ok(existsSync(join(outDir, 'VueProbe.vue')));
    assert.ok(existsSync(join(outDir, 'preview.html')));
    assert.ok(existsSync(join(outDir, '_preview-vue-probe.js')));
    assert.ok(existsSync(join(outDir, '_preview-vue-probe.css')));
    const names = await zipEntries(join(outDir, 'component.zip'));
    assert.deepEqual(
      names,
      ['README.md', 'VueProbe.vue', '_preview-vue-probe.css', '_preview-vue-probe.js', 'preview.html'].sort(),
      `Vue ZIP contents mismatch: ${JSON.stringify(names)}`,
    );
  });

  // -------------------------------------------------------------------------
  // 10. CSS/SVG url() hardening: any external url() occurrence is rejected
  // -------------------------------------------------------------------------
  await test('CSS/SVG url() hardening: mixed internal+external url() values never emit external URL', async () => {
    const ir = baseIr('UrlHardening', {
      structure: {
        rootTag: 'div',
        role: null,
        ariaLabel: null,
        layout: { display: 'flex', flexDirection: 'column', alignItems: 'stretch', justifyContent: 'flex-start', gap: '8px', padding: '10px', gridTemplateColumns: 'none' },
        controls: [],
        nodes: [
          {
            id: 'evil-style',
            tag: 'div',
            text: 'Safe',
            rect: { x: 10, y: 10, w: 120, h: 40 },
            styles: {
              display: 'block',
              filter: 'url(https://evil.example/a.svg#x) url(#ok)',
              backgroundColor: 'rgb(30, 41, 59)',
            },
            svgMarkup: '<svg width="40" height="40" viewBox="0 0 40 40"><rect width="40" height="40" fill="#fff" filter="url(#ok) url(https://evil.example/b.svg#y)"/></svg>',
          },
        ],
        states: {},
        svgFilters: [],
      },
    });
    const irPath = await writeIr(join(workDir, 'url-hardening-ir'), ir);
    const outDir = join(workDir, 'url-hardening-out');
    await emitReact(irPath, 'UrlHardening', outDir);
    const tsxSrc = await readFile(join(outDir, 'UrlHardening.tsx'), 'utf8');
    const cssSrc = await readFile(join(outDir, 'UrlHardening.css'), 'utf8');
    assert.ok(!tsxSrc.includes('evil.example'), 'external url() leaked into emitted React source');
    assert.ok(!cssSrc.includes('evil.example'), 'external url() leaked into emitted CSS');
  });

  if (failures.length > 0) {
    console.error(`\n${failures.length} customization/export test(s) FAILED (${passed} passed):`);
    for (const f of failures) console.error(`  x ${f.name}`);
    process.exitCode = 1;
  } else {
    console.log(`\nAll ${passed} customization, packaging & multi-instance export tests passed!`);
  }
} catch (err) {
  console.error('\nFatal test harness error:', err);
  process.exitCode = 1;
} finally {
  await browser.close();
  await rm(workDir, { recursive: true, force: true });
}
