#!/usr/bin/env node
// Semantic reconstruction acceptance suite for unmake-ui v3.0 emit.mjs.
// Captures real local fixtures -> emits React AND HTML -> mounts real output in Chromium ->
// verifies semantics, keyboard/pointer interaction, strict TypeScript, and multi-instance IDs.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const TEST_DIR = dirname(fileURLToPath(import.meta.url));
const SCRIPTS_DIR = dirname(TEST_DIR);
const FIXTURES_DIR = join(TEST_DIR, 'fixtures');
const SCRIPTS_NODE_MODULES = join(SCRIPTS_DIR, 'node_modules');
const { launchBrowser } = await import(join(SCRIPTS_DIR, 'lib/browser.mjs'));
const { serveDirectory } = await import(join(SCRIPTS_DIR, 'lib/static-server.mjs'));
const { createDefaultIr, validateIr } = await import(join(SCRIPTS_DIR, 'lib/ir.mjs'));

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
const runPy = (scriptPath, args, cwd, opts) => runProcess('python3', [scriptPath, ...args], cwd, opts);

const CUSTOM_HTML = `<!doctype html>
<html><head><meta charset="utf-8"><style>
*{box-sizing:border-box}
body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0b1020;font-family:system-ui,sans-serif}
.card{background:#111827;color:#f8fafc;border:1px solid #334155;border-radius:12px;padding:14px 16px;display:flex;flex-direction:column;gap:10px;width:300px}
.row{display:flex;align-items:center;gap:12px}
.btn{appearance:none;border:1px solid #334155;background:#1e293b;color:#f8fafc;border-radius:8px;padding:6px 12px;cursor:pointer;font-weight:600}
.stepper{width:200px;justify-content:space-between}
.out{font-size:16px;font-weight:700;min-width:24px;text-align:center}
.field{display:flex;flex-direction:column;gap:6px}
label{font-size:13px;color:#cbd5e1}
input[type=search],input[type=text]{background:#0f172a;border:1px solid #334155;border-radius:8px;padding:8px 10px;color:#f8fafc;font-size:14px}
.acc-trigger{width:100%;display:flex;justify-content:space-between;background:#1e293b;border:0;color:#f8fafc;padding:10px 12px;font-weight:600;cursor:pointer}
.acc-panel{padding:10px 12px;color:#cbd5e1;font-size:13px}
.acc-item{border:1px solid #334155;border-radius:8px;overflow:hidden}
.anim-tab{animation: tabPulse 1.4s ease-in-out infinite alternate;animation-delay: 0.2s}
@keyframes tabPulse{from{opacity:1}to{opacity:0.7}}
</style></head><body>
<div id="mount"></div>
<script>
var params = new URLSearchParams(location.search);
var c = params.get('case') || 'stepper';
var mount = document.getElementById('mount');
if (c === 'stepper') {
  mount.innerHTML = '<div id="target" data-uui-target class="card"><div class="row stepper">'
    + '<button id="dec" type="button" class="btn" aria-label="Decrease">−</button>'
    + '<output id="out" class="out">2</output>'
    + '<button id="inc" type="button" class="btn" aria-label="Increase">+</button></div></div>';
  var v = 2; var outEl = document.getElementById('out');
  document.getElementById('dec').addEventListener('click', function () { v = Math.max(0, Math.min(10, v - 1)); outEl.textContent = String(v); });
  document.getElementById('inc').addEventListener('click', function () { v = Math.max(0, Math.min(10, v + 1)); outEl.textContent = String(v); });
} else if (c === 'search') {
  mount.innerHTML = '<form id="target" data-uui-target class="card" style="width:320px">'
    + '<div class="field"><label for="q" style="font-size:13px;color:#cbd5e1;font-weight:600">Search docs</label>'
    + '<input id="q" name="q" type="search" placeholder="Search components..." required pattern="[A-Za-z0-9 ]+" style="background:#0f172a;border:1px solid #334155;border-radius:8px;padding:8px 10px;color:#f8fafc;font-size:14px" /></div>'
    + '<button id="go" type="submit" class="btn" style="align-self:flex-start">Search</button></form>';
  document.getElementById('target').addEventListener('submit', function (e) { e.preventDefault(); });
} else if (c === 'checkboxesDisabled') {
  mount.innerHTML = '<div id="target" data-uui-target class="card"><fieldset style="border:0;padding:0;margin:0;display:flex;flex-direction:column;gap:10px">'
    + '<label for="cd1" style="display:flex;align-items:center;gap:10px;font-size:13px;color:#e2e8f0;cursor:pointer"><input id="cd1" type="checkbox" checked /> Alerts</label>'
    + '<label for="cd2" style="display:flex;align-items:center;gap:10px;font-size:13px;color:#94a3b8;cursor:not-allowed"><input id="cd2" type="checkbox" disabled /> Locked</label>'
    + '<label for="cd3" style="display:flex;align-items:center;gap:10px;font-size:13px;color:#e2e8f0;cursor:pointer"><input id="cd3" type="checkbox" /> Digest</label>'
    + '</fieldset></div>';
} else if (c === 'accordionMulti') {
  mount.innerHTML = '<div id="target" data-uui-target class="card" style="width:340px;gap:6px">'
    + '<div class="acc-item"><button type="button" class="acc-trigger" aria-expanded="true" aria-controls="p1"><span>Question one?</span><span>−</span></button><div id="p1" class="acc-panel">Answer one is unique.</div></div>'
    + '<div class="acc-item"><button type="button" class="acc-trigger" aria-expanded="false" aria-controls="p2"><span>Question two?</span><span>+</span></button><div id="p2" class="acc-panel" hidden>Answer two is distinct.</div></div>'
    + '<div class="acc-item"><button type="button" class="acc-trigger" aria-expanded="false" aria-controls="p3"><span>Question three?</span><span>+</span></button><div id="p3" class="acc-panel" hidden>Answer three is different.</div></div>'
    + '</div>';
  var tms = Array.prototype.slice.call(document.querySelectorAll('.acc-trigger'));
  tms.forEach(function (btn) {
    btn.addEventListener('click', function () {
      var open = btn.getAttribute('aria-expanded') === 'true';
      btn.setAttribute('aria-expanded', String(!open));
      var p = document.getElementById(btn.getAttribute('aria-controls'));
      var ic = btn.lastElementChild;
      if (ic) ic.textContent = open ? '+' : '−';
      p.hidden = open;
    });
  });
} else if (c === 'accordionSingle') {
  mount.innerHTML = '<div id="target" data-uui-target class="card" style="width:340px;gap:6px">'
    + '<div class="acc-item"><button type="button" class="acc-trigger" aria-expanded="true" aria-controls="s1"><span>First?</span><span>−</span></button><div id="s1" class="acc-panel">First answer.</div></div>'
    + '<div class="acc-item"><button type="button" class="acc-trigger" aria-expanded="false" aria-controls="s2"><span>Second?</span><span>+</span></button><div id="s2" class="acc-panel" hidden>Second answer.</div></div>'
    + '</div>';
  var tm1 = Array.prototype.slice.call(document.querySelectorAll('.acc-trigger'));
  tm1.forEach(function (btn) {
    btn.addEventListener('click', function () {
      var open = btn.getAttribute('aria-expanded') === 'true';
      if (!open) {
        tm1.forEach(function (o) {
          o.setAttribute('aria-expanded', 'false');
          document.getElementById(o.getAttribute('aria-controls')).hidden = true;
        });
      }
      btn.setAttribute('aria-expanded', String(!open));
      document.getElementById(btn.getAttribute('aria-controls')).hidden = open;
    });
  });
} else if (c === 'nested') {
  mount.innerHTML = '<div id="target" data-uui-target class="card" style="width:300px">'
    + '<div style="font-weight:700;font-size:14px">Filters</div>'
    + '<label for="cb1" style="display:flex;align-items:center;gap:8px;font-size:13px;color:#e2e8f0;cursor:pointer"><input id="cb1" type="checkbox" checked style="accent-color:#38bdf8" /> Include archived</label>'
    + '<label for="cb2" style="display:flex;align-items:center;gap:8px;font-size:13px;color:#e2e8f0;cursor:pointer"><input id="cb2" type="checkbox" style="accent-color:#38bdf8" /> Pinned only</label>'
    + '<label for="q" style="display:flex;flex-direction:column;gap:4px;font-size:12px;color:#cbd5e1">Query'
    + '<input id="q" type="text" placeholder="Type..." style="background:#0f172a;border:1px solid #334155;border-radius:8px;padding:7px 9px;color:#f8fafc" /></label>'
    + '<input id="rng" type="range" min="0" max="100" value="40" aria-label="Limit" style="width:100%" />'
    + '<div style="display:flex;gap:8px"><button id="b1" type="button" class="btn">Reset</button><button id="b2" type="button" class="btn">Apply</button></div>'
    + '</div>';
  window.__clicks = 0;
  document.getElementById('b1').addEventListener('click', function () { window.__clicks += 1; });
  document.getElementById('b2').addEventListener('click', function () { window.__clicks += 1; });
} else if (c === 'buttonGroup') {
  mount.innerHTML = '<div id="target" data-uui-target class="card" style="flex-direction:row;width:360px">'
    + '<button id="b1" type="button" class="btn">Copy</button>'
    + '<button id="b2" type="button" class="btn">Share</button>'
    + '<button id="b3" type="button" class="btn">Delete</button></div>';
  window.__clicks = 0;
  Array.prototype.forEach.call(document.querySelectorAll('#target button'), function (b) {
    b.addEventListener('click', function () { window.__clicks += 1; b.setAttribute('data-clicked', 'true'); });
  });
} else if (c === 'dropdownClosed') {
  mount.innerHTML = '<div id="target" data-uui-target style="position:relative;display:inline-flex;flex-direction:column;gap:8px;width:210px;font-family:system-ui">'
    + '<button id="dd-btn" type="button" style="display:flex;justify-content:space-between;align-items:center;padding:10px 14px;border-radius:10px;background:#1e293b;border:1px solid #334155;color:#f8fafc;cursor:pointer" aria-haspopup="menu" aria-expanded="false" aria-controls="dd-menu"><span>Export</span><span>▾</span></button>'
    + '<div id="dd-menu" role="menu" hidden style="position:absolute;top:46px;left:0;width:210px;display:flex;flex-direction:column;gap:2px;padding:6px;border-radius:10px;background:#111827;border:1px solid #334155">'
    + '<button type="button" role="menuitem" style="text-align:left;padding:8px 10px;border:0;background:transparent;color:#e2e8f0;border-radius:6px">React TSX</button>'
    + '<button type="button" role="menuitem" style="text-align:left;padding:8px 10px;border:0;background:transparent;color:#e2e8f0;border-radius:6px">Vanilla ESM</button>'
    + '<button type="button" role="menuitem" style="text-align:left;padding:8px 10px;border:0;background:transparent;color:#e2e8f0;border-radius:6px">Vue SFC</button>'
    + '</div></div>';
  var ddBtn = document.getElementById('dd-btn');
  var ddMenu = document.getElementById('dd-menu');
  ddBtn.addEventListener('click', function () {
    var open = ddBtn.getAttribute('aria-expanded') === 'true';
    ddBtn.setAttribute('aria-expanded', String(!open));
    ddMenu.hidden = open;
  });
} else if (c === 'selectOnly') {
  mount.innerHTML = '<div id="target" data-uui-target class="card" style="width:260px">'
    + '<label for="framework" style="font-size:13px;color:#cbd5e1">Framework</label>'
    + '<select id="framework" name="framework" style="background:#0f172a;border:1px solid #334155;border-radius:8px;padding:8px 10px;color:#f8fafc;font-size:14px">'
    + '<option value="react" selected>React</option>'
    + '<option value="vue">Vue</option>'
    + '<option value="svelte" disabled>Svelte</option>'
    + '</select></div>';
} else if (c === 'animatedTabs') {
  mount.innerHTML = '<div id="target" data-uui-target role="tablist" class="card" style="flex-direction:row;width:340px;padding:6px">'
    + '<button type="button" role="tab" aria-selected="true" class="anim-tab" style="padding:8px 12px;border:0;border-radius:8px;background:#2563eb;color:#fff;cursor:pointer">Overview</button>'
    + '<button type="button" role="tab" aria-selected="false" class="anim-tab" style="padding:8px 12px;border:0;border-radius:8px;background:#1e293b;color:#cbd5e1;cursor:pointer">Activity</button>'
    + '<button type="button" role="tab" aria-selected="false" class="anim-tab" style="padding:8px 12px;border:0;border-radius:8px;background:#1e293b;color:#cbd5e1;cursor:pointer">Settings</button></div>';
  var animTabs = Array.prototype.slice.call(document.querySelectorAll('#target [role="tab"]'));
  animTabs.forEach(function (btn) {
    btn.addEventListener('click', function () {
      animTabs.forEach(function (t) { t.setAttribute('aria-selected', String(t === btn)); });
    });
  });
} else if (c === 'dropdownConditional') {
  mount.innerHTML = '<div id="target" data-uui-target class="card" style="width:220px;position:relative">'
    + '<button id="cdd-btn" type="button" aria-haspopup="menu" aria-expanded="false" style="display:flex;justify-content:space-between;align-items:center;padding:10px 14px;border-radius:10px;background:#1e293b;border:1px solid #334155;color:#f8fafc;cursor:pointer"><span>Actions</span><span>▾</span></button></div>';
  var cddRoot = document.getElementById('target');
  var cddBtn = document.getElementById('cdd-btn');
  cddBtn.addEventListener('click', function () {
    var open = cddBtn.getAttribute('aria-expanded') === 'true';
    if (open) {
      var old = cddRoot.querySelector('[role="menu"]');
      if (old) old.remove();
      cddBtn.setAttribute('aria-expanded', 'false');
      cddBtn.removeAttribute('aria-controls');
      return;
    }
    var menu = document.createElement('div');
    menu.id = 'cdd-menu';
    menu.setAttribute('role', 'menu');
    menu.style.cssText = 'position:absolute;top:46px;left:0;width:100%;display:flex;flex-direction:column;gap:2px;padding:6px;border-radius:10px;background:#111827;border:1px solid #334155';
    ['Duplicate', 'Archive', 'Delete'].forEach(function (label) {
      var b = document.createElement('button');
      b.type = 'button';
      b.setAttribute('role', 'menuitem');
      b.textContent = label;
      b.style.cssText = 'text-align:left;padding:8px 10px;border:0;background:transparent;color:#e2e8f0;border-radius:6px';
      menu.appendChild(b);
    });
    cddRoot.appendChild(menu);
    cddBtn.setAttribute('aria-expanded', 'true');
    cddBtn.setAttribute('aria-controls', 'cdd-menu');
  });
} else if (c === 'mixedAccordion') {
  mount.innerHTML = '<div id="target" data-uui-target class="card" style="width:320px;gap:8px">'
    + '<button id="ma-btn" type="button" aria-expanded="false" aria-controls="ma-panel" style="width:100%;display:flex;justify-content:space-between;background:#1e293b;border:0;color:#f8fafc;padding:10px 12px;font-weight:600;cursor:pointer"><span>Advanced settings</span><span>+</span></button>'
    + '<div id="ma-panel" hidden style="padding:10px 12px;color:#cbd5e1;font-size:13px">Hidden mixed disclosure content</div>'
    + '<label for="ma-input" style="font-size:13px;color:#cbd5e1">Name</label>'
    + '<input id="ma-input" type="text" style="background:#0f172a;border:1px solid #334155;border-radius:8px;padding:8px 10px;color:#f8fafc" /></div>';
  var maBtn = document.getElementById('ma-btn');
  var maPanel = document.getElementById('ma-panel');
  maBtn.addEventListener('click', function () {
    var open = maBtn.getAttribute('aria-expanded') === 'true';
    maBtn.setAttribute('aria-expanded', String(!open));
    maPanel.hidden = open;
    maBtn.lastElementChild.textContent = open ? '+' : '−';
  });
} else if (c === 'roleCheckbox') {
  mount.innerHTML = '<div id="target" data-uui-target class="card" style="width:260px">'
    + '<div id="rc" role="checkbox" aria-checked="false" tabindex="0" aria-label="Accept terms" style="display:flex;align-items:center;gap:10px;font-size:14px;color:#e2e8f0;cursor:pointer"><span style="width:18px;height:18px;border:1px solid #475569;border-radius:4px;display:inline-block"></span><span>Accept terms</span></div></div>';
  var rc = document.getElementById('rc');
  rc.addEventListener('click', function () { rc.setAttribute('aria-checked', String(rc.getAttribute('aria-checked') !== 'true')); });
} else if (c === 'twoRadioGroups') {
  mount.innerHTML = '<div id="target" data-uui-target class="card" style="width:300px;gap:12px">'
    + '<fieldset style="border:1px solid #334155;border-radius:8px;padding:10px;display:flex;flex-direction:column;gap:6px"><legend>Plan</legend>'
    + '<label><input type="radio" name="plan" value="free" checked /> Free</label>'
    + '<label><input type="radio" name="plan" value="pro" /> Pro</label></fieldset>'
    + '<fieldset style="border:1px solid #334155;border-radius:8px;padding:10px;display:flex;flex-direction:column;gap:6px"><legend>Billing</legend>'
    + '<label><input type="radio" name="billing" value="monthly" checked /> Monthly</label>'
    + '<label><input type="radio" name="billing" value="annual" /> Annual</label></fieldset></div>';
} else if (c === 'sliderRange') {
  mount.innerHTML = '<div id="target" data-uui-target class="card" style="width:260px">'
    + '<label for="rng" style="font-size:13px;color:#cbd5e1">Range limit</label>'
    + '<input id="rng" type="range" min="10" max="50" step="5" value="25" style="width:100%" /></div>';
}
</script></body></html>`;

const server = createServer(async (req, res) => {
  const u = new URL(req.url || '/', 'http://127.0.0.1');
  try {
    if (u.pathname === '/semantic') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(CUSTOM_HTML);
      return;
    }
    const file = u.pathname === '/benchmark' ? 'benchmark-cases.html' : 'benchmark-cases.html';
    const html = await readFile(join(FIXTURES_DIR, file), 'utf8');
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(html);
  } catch (err) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end(err.message);
  }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const { port } = server.address();
const baseUrl = `http://127.0.0.1:${port}`;

const workDir = await mkdtemp(join(tmpdir(), 'uui-semantics-'));
const browser = await launchBrowser();

let passed = 0;
const failures = [];
const test = async (name, fn) => {
  process.stdout.write(`  [semantics] ${name} ... `);
  try {
    await fn();
    passed += 1;
    console.log('ok');
  } catch (err) {
    failures.push({ name, error: err });
    console.log(`FAIL\n    ${String(err?.stack || err?.message || err).split('\n').join('\n    ')}`);
  }
};

const tscPassedDirs = new Set();
async function runStrictTsc(outDir, componentName) {
  if (tscPassedDirs.has(outDir)) return;
  const tscBin = join(SCRIPTS_NODE_MODULES, '.bin', process.platform === 'win32' ? 'tsc.cmd' : 'tsc');
  const tsconfigPath = join(outDir, '.uui-sem-tsconfig.json');
  const cssDeclPath = join(outDir, '.uui-sem-css.d.ts');
  await writeFile(cssDeclPath, "declare module '*.css';\n", 'utf8');
  await writeFile(
    tsconfigPath,
    JSON.stringify(
      {
        compilerOptions: {
          target: 'ES2020',
          module: 'ESNext',
          moduleResolution: 'bundler',
          jsx: 'react-jsx',
          strict: true,
          noUnusedLocals: true,
          noUnusedParameters: true,
          noEmit: true,
          skipLibCheck: true,
          esModuleInterop: true,
          allowSyntheticDefaultImports: true,
          lib: ['ES2020', 'DOM', 'DOM.Iterable'],
          typeRoots: [join(SCRIPTS_NODE_MODULES, '@types')],
          baseUrl: '.',
          paths: {
            react: [join(SCRIPTS_NODE_MODULES, '@types/react/index.d.ts')],
            'react/*': [join(SCRIPTS_NODE_MODULES, '@types/react/*')],
            'react-dom': [join(SCRIPTS_NODE_MODULES, '@types/react-dom/index.d.ts')],
            'react-dom/*': [join(SCRIPTS_NODE_MODULES, '@types/react-dom/*')],
          },
        },
        files: [
          cssDeclPath,
          join(outDir, `${componentName}.tsx`),
          join(outDir, 'Example.tsx'),
          join(outDir, 'preview-entry.tsx'),
        ],
      },
      null,
      2,
    ),
    'utf8',
  );
  try {
    await runProcess(tscBin, ['--project', tsconfigPath, '--noEmit'], outDir, { timeoutMs: 120000 });
  } finally {
    await rm(tsconfigPath, { force: true }).catch(() => {});
    await rm(cssDeclPath, { force: true }).catch(() => {});
  }
  tscPassedDirs.add(outDir);
}

const fixtureCache = new Map();
async function getFixture(key, { urlPath, componentName, expectControlKind }) {
  if (fixtureCache.has(key)) return fixtureCache.get(key);
  const captureDir = join(workDir, 'capture', key);
  const irPath = join(workDir, 'capture', `${key}.ir.json`);
  await runNode(
    'capture-url.mjs',
    [`${baseUrl}${urlPath}`, '--allow-local', '--selector', '#target', '--out', captureDir, '--ir', irPath, '--wait', '250'],
    workDir,
  );
  const ir = JSON.parse(await readFile(irPath, 'utf8'));
  if (expectControlKind) {
    const kinds = (ir.structure?.controls || []).map((c) => c.kind);
    assert.ok(kinds.includes(expectControlKind), `${key}: expected control kind ${expectControlKind}, got ${JSON.stringify(kinds)}`);
  }
  const reactDir = join(workDir, 'out', `${componentName}-react`);
  const htmlDir = join(workDir, 'out', `${componentName}-html`);
  await runNode('emit.mjs', ['--ir', irPath, '--target', 'react', '--name', componentName, '--out', reactDir], workDir);
  await runNode('emit.mjs', ['--ir', irPath, '--target', 'html', '--name', componentName, '--out', htmlDir], workDir);
  assert.ok(existsSync(join(reactDir, `${componentName}.tsx`)));
  assert.ok(existsSync(join(htmlDir, `${componentName}.js`)));
  await runStrictTsc(reactDir, componentName);
  const fixture = { ir, irPath, reactDir, htmlDir, componentName };
  fixtureCache.set(key, fixture);
  return fixture;
}

async function openOutput(dir, { suffix = '?bare=1', reducedMotion = null } = {}) {
  const srv = await serveDirectory(dir, 'preview.html');
  const page = await browser.newPage({ viewport: { width: 960, height: 720 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(`console: ${m.text()}`);
  });
  if (reducedMotion) await page.emulateMedia({ reducedMotion });
  await page.goto(`${srv.url}${suffix}`, { waitUntil: 'networkidle' });
  await page.waitForTimeout(180);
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

async function withBothTargets(fixture, fn) {
  for (const [layer, dir] of [['react', fixture.reactDir], ['html', fixture.htmlDir]]) {
    const ctx = await openOutput(dir);
    try {
      await fn({ ...ctx, layer, root: ctx.page.locator('[data-uui-target]').first() });
      assert.deepEqual(ctx.errors, [], `${fixture.componentName} ${layer} runtime errors: ${ctx.errors.join('; ')}`);
    } finally {
      await ctx.close();
    }
  }
}

async function makeSyntheticAccordionIr() {
  const raw = {
    name: 'PlaceholderAccordion',
    archetype: 'interactive-dom',
    strategy: { primary: 'dom-css', renderMode: 'dom', confidence: 0.9, rationale: 'synthetic' },
    geometry: { width: 320, height: 120, radius: 12 },
    structure: {
      rootTag: 'div',
      layout: { display: 'flex', flexDirection: 'column', gap: '8px', padding: '12px' },
      controls: [
        {
          kind: 'accordion',
          labels: ['Alpha?', 'Beta?'],
          activeIndex: 0,
          allowMultiple: true,
          items: [
            { id: 't1', triggerId: 't1', panelId: 'p1', title: 'Alpha?', content: '', expanded: true },
            { id: 't2', triggerId: 't2', panelId: 'p2', title: 'Beta?', content: '', expanded: false },
          ],
        },
      ],
      nodes: [],
      states: {},
      svgFilters: [],
    },
    optics: { renderMode: 'dom', palette: ['#0f172a', '#2563eb', '#ffffff'] },
    kinematics: { durationS: 0.4, bezier: [0.22, 1, 0.36, 1] },
    domSlots: {
      title: 'Alpha?',
      subtitle: '',
      background: '#0b1020',
      surfaceBg: 'rgb(17, 24, 39)',
      textColor: 'rgb(248, 250, 252)',
      mutedTextColor: 'rgb(148, 163, 184)',
      accentColor: '#38bdf8',
      fontFamily: 'Arial',
      fontSize: '13px',
      fontWeight: '600',
      border: '1px solid rgb(51, 65, 85)',
      boxShadow: 'none',
    },
  };
  const ir = createDefaultIr(raw);
  assert.equal(validateIr(ir).valid, true, `synthetic accordion IR invalid: ${validateIr(ir).errors.join('; ')}`);
  return ir;
}

try {
  console.log(`unmake-ui v3.0 Semantic Reconstruction Acceptance Suite (fixtures on ${baseUrl})\n`);

  // 1. Counter / stepper
  await test('Counter/stepper (− / 2 / +): click + keyboard increments/decrements displayed number', async () => {
    const fx = await getFixture('stepper', { urlPath: '/semantic?case=stepper', componentName: 'StepperProbe', expectControlKind: 'stepper' });
    await withBothTargets(fx, async ({ layer, root, page }) => {
      const dec = root.locator('button[aria-label="Decrease"]');
      const inc = root.locator('button[aria-label="Increase"]');
      assert.equal(await dec.count(), 1, `${layer}: Decrease button missing`);
      assert.equal(await inc.count(), 1, `${layer}: Increase button missing`);
      assert.equal((await dec.innerText()).trim(), '−', `${layer}: decrement visible text`);
      assert.equal((await inc.innerText()).trim(), '+', `${layer}: increment visible text`);
      const outText = async () => (await root.locator('output').first().innerText()).trim();
      assert.equal(await outText(), '2', `${layer}: initial output value`);
      await inc.click();
      await page.waitForTimeout(30);
      assert.equal(await outText(), '3', `${layer}: increment click`);
      await inc.focus();
      await page.keyboard.press('Enter');
      await page.waitForTimeout(30);
      assert.equal(await outText(), '4', `${layer}: increment keyboard Enter`);
      await dec.click();
      await page.waitForTimeout(30);
      assert.equal(await outText(), '3', `${layer}: decrement click`);
      await dec.click();
      await page.waitForTimeout(30);
      assert.equal(await outText(), '2', `${layer}: second decrement click`);
    });
  });

  // 2. Checkbox group: initial multi-selection + label toggling + disabled
  await test('Checkbox group: multiple initial selections, label click toggles, disabled item stays locked', async () => {
    const fx = await getFixture('checkboxGroup', {
      urlPath: '/benchmark?case=everyday-checkbox-group',
      componentName: 'CheckboxGroupProbe',
      expectControlKind: 'checkbox-group',
    });
    await withBothTargets(fx, async ({ layer, root }) => {
      const states = () => root.locator('input[type="checkbox"]').evaluateAll((els) => els.map((e) => e.checked));
      assert.deepEqual(await states(), [true, false, true], `${layer}: initial checked state`);
      const labels = root.locator('label');
      await labels.filter({ hasText: 'Weekly digest' }).click();
      assert.deepEqual(await states(), [true, true, true], `${layer}: label click must toggle its checkbox`);
      await labels.filter({ hasText: 'Security notices' }).click();
      assert.deepEqual(await states(), [true, true, false], `${layer}: independent multi-selection`);
      await labels.filter({ hasText: 'Email alerts' }).click();
      assert.deepEqual(await states(), [false, true, false], `${layer}: toggle initial checked off`);
      // Every label must be linked to its input via matching id/for.
      const links = await root.evaluate((el) => {
        const labels = [...el.querySelectorAll('label')];
        return labels.map((l) => ({ forId: l.getAttribute('for'), inputId: l.querySelector('input')?.id || null }));
      });
      for (const link of links) {
        assert.ok(link.forId && link.inputId, `${layer}: label must have for + input id`);
        assert.equal(link.forId, link.inputId, `${layer}: label for must match input id`);
      }
    });
    const disabledFx = await getFixture('checkboxesDisabled', {
      urlPath: '/semantic?case=checkboxesDisabled',
      componentName: 'CheckboxDisabledProbe',
      expectControlKind: 'checkbox-group',
    });
    await withBothTargets(disabledFx, async ({ layer, root }) => {
      const boxes = root.locator('input[type="checkbox"]');
      assert.equal(await boxes.count(), 3);
      assert.equal(await boxes.nth(1).isDisabled(), true, `${layer}: disabled checkbox must be disabled`);
      const before = await boxes.evaluateAll((els) => els.map((e) => e.checked));
      await root.locator('label').filter({ hasText: 'Locked' }).click({ force: true });
      const afterDisabled = await boxes.evaluateAll((els) => els.map((e) => e.checked));
      assert.deepEqual(afterDisabled, before, `${layer}: disabled checkbox must not toggle`);
      await root.locator('label').filter({ hasText: 'Digest' }).click();
      const afterDigest = await boxes.evaluateAll((els) => els.map((e) => e.checked));
      assert.equal(afterDigest[2], true, `${layer}: enabled checkbox should toggle`);
    });
  });

  // 3. Radio group exclusive + arrow keys + not tablist
  await test('Radio group: role=radiogroup/radio (never tabs), exclusive selection, arrow keys + Space/Enter + roving tabIndex', async () => {
    const fx = await getFixture('radioGroup', {
      urlPath: '/benchmark?case=everyday-radio-group',
      componentName: 'RadioGroupProbe',
      expectControlKind: 'radiogroup',
    });
    await withBothTargets(fx, async ({ layer, root, page }) => {
      assert.equal(await root.getAttribute('role'), 'radiogroup', `${layer}: root role`);
      assert.equal(await root.locator('[role="tablist"], [role="tab"]').count(), 0, `${layer}: radiogroup must never be emitted as tabs`);
      const radios = root.locator('[role="radio"]');
      assert.equal(await radios.count(), 3, `${layer}: radio count`);
      const checked = () => radios.evaluateAll((els) => els.map((e) => e.getAttribute('aria-checked')));
      const tabs = () => radios.evaluateAll((els) => els.map((e) => e.tabIndex));
      assert.deepEqual(await checked(), ['true', 'false', 'false'], `${layer}: initial selected option`);
      assert.deepEqual(await tabs(), [0, -1, -1], `${layer}: roving tabIndex initial`);
      await radios.nth(1).click();
      assert.deepEqual(await checked(), ['false', 'true', 'false'], `${layer}: exclusive selection on click`);
      await radios.nth(1).focus();
      await page.keyboard.press('ArrowDown');
      assert.deepEqual(await checked(), ['false', 'false', 'true'], `${layer}: ArrowDown moves selection`);
      await page.keyboard.press('ArrowUp');
      assert.deepEqual(await checked(), ['false', 'true', 'false'], `${layer}: ArrowUp moves selection`);
      await page.keyboard.press('Home');
      assert.deepEqual(await checked(), ['true', 'false', 'false'], `${layer}: Home selects first`);
      await page.keyboard.press('End');
      assert.deepEqual(await checked(), ['false', 'false', 'true'], `${layer}: End selects last`);
      await page.keyboard.press(' ');
      assert.deepEqual(await checked(), ['false', 'false', 'true'], `${layer}: Space selects focused radio`);
      assert.deepEqual(await tabs(), [-1, -1, 0], `${layer}: roving tabIndex follows selection`);
      await radios.nth(0).focus();
      await page.keyboard.press('Enter');
      assert.deepEqual(await checked(), ['true', 'false', 'false'], `${layer}: Enter selects focused radio`);
    });
  });

  // 4. Search form
  await test('Search form: accessible label linkage, placeholder, required/pattern validation, single aria-label (strict tsc passes)', async () => {
    const fx = await getFixture('searchForm', {
      urlPath: '/semantic?case=search',
      componentName: 'SearchFormProbe',
      expectControlKind: 'form',
    });
    await withBothTargets(fx, async ({ layer, root, page }) => {
      assert.equal((await root.evaluate((e) => e.tagName.toLowerCase())), 'form', `${layer}: root tag form`);
      const label = root.locator('label');
      const input = root.locator('input[type="search"]');
      assert.equal(await label.count(), 1);
      assert.equal(await input.count(), 1);
      const forId = await label.getAttribute('for');
      const inputId = await input.getAttribute('id');
      assert.ok(forId && inputId && forId === inputId, `${layer}: label for must reference input id (${forId} vs ${inputId})`);
      assert.equal(await input.getAttribute('placeholder'), 'Search components...', `${layer}: placeholder preserved`);
      assert.notEqual(await input.getAttribute('required'), null, `${layer}: required preserved`);
      assert.equal(await input.getAttribute('pattern'), '[A-Za-z0-9 ]+', `${layer}: pattern preserved`);
      const dupAria = await root.evaluate((el) =>
        [...el.querySelectorAll('*')].some((node) => /<[^>]*aria-label=[^>]*aria-label=[^>]*>/.test(node.outerHTML)),
      );
      assert.equal(dupAria, false, `${layer}: duplicate aria-label attribute detected`);
      const inputAriaLabels = await input.evaluate((el) => (el.outerHTML.match(/aria-label=/g) || []).length);
      assert.ok(inputAriaLabels <= 1, `${layer}: input may have at most one aria-label`);
      await input.fill('bad!');
      assert.equal(await input.evaluate((el) => el.checkValidity()), false, `${layer}: invalid pattern must fail validation`);
      await input.fill('hello world');
      assert.equal(await input.evaluate((el) => el.checkValidity()), true, `${layer}: valid pattern passes validation`);
      await page.evaluate(() => {
        window.__submitCount = 0;
        window.__submitPrevented = false;
        window.addEventListener('submit', (e) => {
          window.__submitCount += 1;
          window.__submitPrevented = e.defaultPrevented;
        });
      });
      const submit = root.locator('button[type="submit"]');
      assert.equal(await submit.count(), 1, `${layer}: submit button must have type=submit`);
      assert.equal((await submit.innerText()).trim(), 'Search');
      await submit.click();
      await page.waitForTimeout(60);
      const submitInfo = await page.evaluate(() => ({ count: window.__submitCount, prevented: window.__submitPrevented }));
      assert.equal(submitInfo.count, 1, `${layer}: form submit event must fire once on valid input`);
      assert.equal(submitInfo.prevented, true, `${layer}: submit must be preventDefault'ed`);
      assert.ok(page.url().startsWith('http://127.0.0.1'), `${layer}: submit must not navigate away`);
    });
  });

  // 5. Accordion different answers + multi open
  await test('Accordion: distinct answer content per question and multiple panels stay open simultaneously', async () => {
    const fx = await getFixture('accordionMulti', {
      urlPath: '/semantic?case=accordionMulti',
      componentName: 'AccordionProbe',
      expectControlKind: 'accordion',
    });
    await withBothTargets(fx, async ({ layer, root, page }) => {
      const triggers = root.locator('button[aria-expanded]');
      assert.equal(await triggers.count(), 3, `${layer}: 3 accordion triggers`);
      const states = () => triggers.evaluateAll((els) => els.map((e) => e.getAttribute('aria-expanded')));
      assert.deepEqual(await states(), ['true', 'false', 'false'], `${layer}: initially expanded state`);
      const panelText = async () => root.locator('[role="region"]').allInnerTexts();
      assert.deepEqual(await panelText(), ['Answer one is unique.'], `${layer}: initial panel content`);
      await triggers.nth(1).click();
      await page.waitForTimeout(30);
      await triggers.nth(2).click();
      await page.waitForTimeout(30);
      assert.deepEqual(await states(), ['true', 'true', 'true'], `${layer}: allowMultiple must keep every opened panel open`);
      const panels = await panelText();
      assert.equal(panels.length, 3, `${layer}: 3 open panels`);
      assert.ok(panels[0].includes('Answer one is unique'), `${layer}: panel 1 answer`);
      assert.ok(panels[1].includes('Answer two is distinct'), `${layer}: panel 2 answer`);
      assert.ok(panels[2].includes('Answer three is different'), `${layer}: panel 3 answer`);
      assert.equal(new Set(panels).size, 3, `${layer}: answers must never be duplicated across questions`);
      // Keyboard Enter / Space toggling on a trigger.
      await triggers.nth(2).focus();
      await page.keyboard.press('Enter');
      await page.waitForTimeout(30);
      assert.equal(await triggers.nth(2).getAttribute('aria-expanded'), 'false', `${layer}: Enter toggles accordion`);
      await page.keyboard.press(' ');
      await page.waitForTimeout(30);
      assert.equal(await triggers.nth(2).getAttribute('aria-expanded'), 'true', `${layer}: Space toggles accordion`);
      // aria-controls + id linkage
      const linkInfo = await root.evaluate((el) => {
        const trig = el.querySelector('button[aria-expanded]');
        const controls = trig?.getAttribute('aria-controls');
        return { controls, panelExists: Boolean(controls && el.querySelector(`#${CSS.escape(controls)}`)) };
      });
      assert.ok(linkInfo.controls && linkInfo.panelExists === true, `${layer}: aria-controls must reference the open panel id`);
    });
  });

  await test('Accordion: allowMultiple=false enforces single-open behavior', async () => {
    const fx = await getFixture('accordionSingle', {
      urlPath: '/semantic?case=accordionSingle',
      componentName: 'AccordionSingleProbe',
      expectControlKind: 'accordion',
    });
    await withBothTargets(fx, async ({ layer, root }) => {
      const triggers = root.locator('button[aria-expanded]');
      assert.deepEqual(
        await triggers.evaluateAll((els) => els.map((e) => e.getAttribute('aria-expanded'))),
        ['true', 'false'],
        `${layer}: initial single-open state`,
      );
      await triggers.nth(1).click();
      assert.deepEqual(
        await triggers.evaluateAll((els) => els.map((e) => e.getAttribute('aria-expanded'))),
        ['false', 'true'],
        `${layer}: single-open closes previous panel`,
      );
      const text = await root.locator('[role="region"]').allInnerTexts();
      assert.equal(text.length, 1);
      assert.ok(text[0].includes('Second answer.'));
    });
  });

  await test('Accordion: unobserved panel content uses honest per-question placeholder (never duplicates another answer)', async () => {
    const ir = await makeSyntheticAccordionIr();
    const irPath = join(workDir, 'synthetic-accordion.ir.json');
    await writeFile(irPath, JSON.stringify(ir, null, 2), 'utf8');
    const outDir = join(workDir, 'synthetic-accordion-react');
    await runNode('emit.mjs', ['--ir', irPath, '--target', 'react', '--name', 'PlaceholderAccordion', '--out', outDir], workDir);
    const src = await readFile(join(outDir, 'PlaceholderAccordion.tsx'), 'utf8');
    assert.ok((src.match(/was not visible during capture\./g) || []).length >= 2, 'per-question placeholders missing from generated source');
    assert.ok(src.includes('Alpha?'), 'Alpha question title missing');
    assert.ok(src.includes('Beta?'), 'Beta question title missing');
    const ctx = await openOutput(outDir);
    try {
      const root = ctx.page.locator('[data-uui-target]').first();
      const triggers = root.locator('button[aria-expanded]');
      await triggers.nth(1).click();
      const panels = await root.locator('[role="region"]').allInnerTexts();
      assert.equal(panels.length, 2);
      assert.ok(panels[1].includes('Content for "Beta?" was not visible during capture.'));
      assert.ok(!panels[1].includes('Alpha?'), 'Beta panel must not reuse Alpha answer/placeholder');
      assert.deepEqual(ctx.errors, []);
    } finally {
      await ctx.close();
    }
  });

  // 6. Dropdown
  await test('Dropdown: initial open state, toggle click, ArrowDown item focus, Escape + outside click close (hidden IR items included)', async () => {
    const fxOpen = await getFixture('dropdownOpen', {
      urlPath: '/benchmark?case=everyday-dropdown-menu',
      componentName: 'DropdownProbe',
      expectControlKind: 'dropdown',
    });
    await withBothTargets(fxOpen, async ({ layer, root, page }) => {
      const trigger = root.locator('button[aria-haspopup]');
      assert.equal(await trigger.count(), 1);
      assert.equal(await trigger.getAttribute('aria-haspopup'), 'menu', `${layer}: aria-haspopup`);
      const visibleItems = () =>
        root.locator('[role="menuitem"]').evaluateAll((els) =>
          els
            .filter((e) => !e.closest('[hidden]') && e.offsetParent !== null && getComputedStyle(e).display !== 'none')
            .map((e) => e.textContent),
        );
      assert.equal(await trigger.getAttribute('aria-expanded'), 'true', `${layer}: initial open from control.expanded`);
      assert.deepEqual(await visibleItems(), ['React TSX', 'Vanilla ESM', 'Vue SFC'], `${layer}: menu items visible when open`);
      await trigger.click();
      assert.equal(await trigger.getAttribute('aria-expanded'), 'false', `${layer}: trigger click closes`);
      assert.deepEqual(await visibleItems(), [], `${layer}: menu items hidden when closed`);
      await trigger.click();
      assert.equal(await trigger.getAttribute('aria-expanded'), 'true', `${layer}: trigger click reopens`);
      assert.equal((await visibleItems()).length, 3);
      await trigger.focus();
      await page.keyboard.press('ArrowDown');
      await page.waitForTimeout(50);
      assert.equal(await page.evaluate(() => document.activeElement?.textContent), 'React TSX', `${layer}: ArrowDown focuses first menu item`);
      await page.keyboard.press('ArrowDown');
      assert.equal(await page.evaluate(() => document.activeElement?.textContent), 'Vanilla ESM', `${layer}: ArrowDown moves focus`);
      await page.keyboard.press('End');
      assert.equal(await page.evaluate(() => document.activeElement?.textContent), 'Vue SFC', `${layer}: End moves focus to last item`);
      await page.keyboard.press('Escape');
      await page.waitForTimeout(40);
      assert.equal(await trigger.getAttribute('aria-expanded'), 'false', `${layer}: Escape closes dropdown`);
    });
    const fxClosed = await getFixture('dropdownClosed', {
      urlPath: '/semantic?case=dropdownClosed',
      componentName: 'DropdownClosedProbe',
      expectControlKind: 'dropdown',
    });
    await withBothTargets(fxClosed, async ({ layer, root, page }) => {
      const trigger = root.locator('button[aria-haspopup]');
      const visibleItems = () =>
        root.locator('[role="menuitem"]').evaluateAll((els) =>
          els
            .filter((e) => !e.closest('[hidden]') && e.offsetParent !== null && getComputedStyle(e).display !== 'none')
            .map((e) => e.textContent),
        );
      assert.equal(await trigger.getAttribute('aria-expanded'), 'false', `${layer}: initial closed state`);
      assert.deepEqual(await visibleItems(), [], `${layer}: menu must be hidden before open`);
      await trigger.click();
      assert.equal(await trigger.getAttribute('aria-expanded'), 'true');
      assert.deepEqual(await visibleItems(), ['React TSX', 'Vanilla ESM', 'Vue SFC'], `${layer}: hidden items captured in IR must render when opened`);
      await trigger.focus();
      await page.keyboard.press('ArrowUp');
      await page.waitForTimeout(50);
      assert.equal(await page.evaluate(() => document.activeElement?.textContent), 'Vue SFC', `${layer}: ArrowUp opens and focuses last`);
      await page.keyboard.press('Escape');
      await page.waitForTimeout(30);
      assert.equal(await trigger.getAttribute('aria-expanded'), 'false', `${layer}: Escape closes`);
      await trigger.click();
      await page.mouse.click(8, 8);
      await page.waitForTimeout(40);
      assert.equal(await trigger.getAttribute('aria-expanded'), 'false', `${layer}: outside click closes dropdown`);
    });
  });

  // 7. Button group is NOT tabs
  await test('Button group: unrelated buttons preserve text/semantics and are NEVER role=tablist/tab', async () => {
    const fx = await getFixture('buttonGroup', {
      urlPath: '/semantic?case=buttonGroup',
      componentName: 'ButtonGroupProbe',
      expectControlKind: 'button-group',
    });
    await withBothTargets(fx, async ({ layer, root }) => {
      assert.equal(await root.locator('[role="tablist"], [role="tab"]').count(), 0, `${layer}: button group must not be tabs`);
      const btns = root.locator('button');
      assert.equal(await btns.count(), 3);
      assert.deepEqual(await btns.allInnerTexts(), ['Copy', 'Share', 'Delete'], `${layer}: exact button labels`);
      await btns.filter({ hasText: 'Share' }).click();
    });
  });

  // 8. Segmented selector
  await test('Segmented selector: role=group + aria-pressed exclusive toggle (not tablist)', async () => {
    const fx = await getFixture('segmented', {
      urlPath: '/benchmark?case=everyday-segmented-control',
      componentName: 'SegmentedProbe',
      expectControlKind: 'segmented',
    });
    await withBothTargets(fx, async ({ layer, root }) => {
      assert.equal(await root.getAttribute('role'), 'group', `${layer}: segmented root role=group`);
      assert.equal(await root.locator('[role="tablist"], [role="tab"]').count(), 0, `${layer}: segmented must not be tabs`);
      const btns = root.locator('button');
      assert.deepEqual(await btns.allInnerTexts(), ['Day', 'Week', 'Month']);
      const pressed = () => btns.evaluateAll((els) => els.map((e) => e.getAttribute('aria-pressed')));
      assert.deepEqual(await pressed(), ['true', 'false', 'false'], `${layer}: initial aria-pressed`);
      await btns.nth(1).click();
      assert.deepEqual(await pressed(), ['false', 'true', 'false'], `${layer}: exclusive aria-pressed`);
      await btns.nth(2).click();
      assert.deepEqual(await pressed(), ['false', 'false', 'true'], `${layer}: exclusive aria-pressed second click`);
    });
  });

  // 9. Nested interactive controls (mixed card)
  await test('Nested interactive card: checkboxes + text input + range + buttons all remain interactive and label-linked', async () => {
    const fx = await getFixture('nested', {
      urlPath: '/semantic?case=nested',
      componentName: 'NestedCardProbe',
    });
    const kinds = (fx.ir.structure.controls || []).map((c) => c.kind);
    assert.ok(kinds.includes('checkbox-group') && kinds.includes('slider') && kinds.includes('input'), `mixed controls expected, got ${JSON.stringify(kinds)}`);
    await withBothTargets(fx, async ({ layer, root, page }) => {
      assert.equal(await root.locator('[role="tablist"], [role="tab"]').count(), 0, `${layer}: nested card must not become tabs`);
      const boxes = root.locator('input[type="checkbox"]');
      assert.deepEqual(await boxes.evaluateAll((els) => els.map((e) => e.checked)), [true, false]);
      await root.locator('label').filter({ hasText: 'Pinned only' }).click();
      assert.deepEqual(await boxes.evaluateAll((els) => els.map((e) => e.checked)), [true, true], `${layer}: nested checkbox label toggle`);
      const text = root.locator('input[type="text"]');
      await text.fill('abc');
      assert.equal(await text.inputValue(), 'abc', `${layer}: text input controlled update`);
      const range = root.locator('input[type="range"]');
      assert.equal(await range.inputValue(), '40');
      await range.focus();
      await page.keyboard.press('ArrowRight');
      assert.equal(await range.inputValue(), '41', `${layer}: range keyboard interaction`);
      assert.equal(await root.locator('button').count(), 2);
      await root.locator('button').filter({ hasText: 'Apply' }).click();
      const links = await root.evaluate((el) =>
        [...el.querySelectorAll('label')].map((l) => ({
          forId: l.getAttribute('for'),
          target: l.getAttribute('for') ? Boolean(el.querySelector(`#${CSS.escape(l.getAttribute('for'))}`)) : false,
        })),
      );
      assert.ok(links.length >= 3);
      for (const l of links) {
        assert.ok(l.forId && l.target, `${layer}: every nested label must link to an input id`);
      }
    });
  });

  // 10. Tilt card pointer effect
  await test('Tilt card: opposite rotateY signs at x=20% vs x=80%, resets to none, disabled on prefers-reduced-motion', async () => {
    const fx = await getFixture('tiltCard', {
      urlPath: '/benchmark?case=motion-hover-tilt-card',
      componentName: 'TiltProbe',
    });
    const parseRotateY = (transform) => {
      const m = /rotateY\((-?[\d.]+)deg\)/.exec(transform || '');
      return m ? Number(m[1]) : null;
    };
    await withBothTargets(fx, async ({ layer, root, page }) => {
      const box = await root.boundingBox();
      assert.ok(box && box.width > 10 && box.height > 10);
      await page.mouse.move(box.x + box.width * 0.2, box.y + box.height * 0.5);
      await page.waitForTimeout(50);
      const tLeft = await root.evaluate((el) => el.style.transform);
      await page.mouse.move(box.x + box.width * 0.8, box.y + box.height * 0.5);
      await page.waitForTimeout(50);
      const tRight = await root.evaluate((el) => el.style.transform);
      const rLeft = parseRotateY(tLeft);
      const rRight = parseRotateY(tRight);
      assert.ok(tLeft.includes('perspective(700px)'), `${layer}: tilt transform must use perspective(700px): ${tLeft}`);
      assert.ok(rLeft !== null && rRight !== null, `${layer}: rotateY missing: ${tLeft} / ${tRight}`);
      assert.ok(rLeft < 0 && rRight > 0, `${layer}: rotateY must be opposite at 20% vs 80% (${rLeft} vs ${rRight})`);
      await page.mouse.move(8, 8);
      await page.waitForTimeout(50);
      assert.equal(await root.evaluate((el) => el.style.transform), 'none', `${layer}: pointerleave resets transform to none`);
    });
    const ctx = await openOutput(fx.reactDir, { reducedMotion: 'reduce' });
    try {
      const root = ctx.page.locator('[data-uui-target]').first();
      const box = await root.boundingBox();
      await ctx.page.mouse.move(box.x + box.width * 0.2, box.y + box.height * 0.5);
      await ctx.page.waitForTimeout(60);
      assert.equal(await root.evaluate((el) => el.style.transform), 'none', 'tilt must be disabled under prefers-reduced-motion');
      assert.deepEqual(ctx.errors, []);
    } finally {
      await ctx.close();
    }
  });

  // 11. Magnetic CTA pointer effect
  await test('Magnetic CTA: opposite translate3d X signs at x=20% vs x=80%, resets to none, reduced motion disabled', async () => {
    const fx = await getFixture('magneticCta', {
      urlPath: '/benchmark?case=motion-magnetic-cta',
      componentName: 'MagneticProbe',
    });
    const parseTranslateX = (transform) => {
      const m = /translate3d\((-?[\d.]+)px/.exec(transform || '');
      return m ? Number(m[1]) : null;
    };
    await withBothTargets(fx, async ({ layer, root, page }) => {
      const box = await root.boundingBox();
      await page.mouse.move(box.x + box.width * 0.2, box.y + box.height * 0.5);
      await page.waitForTimeout(50);
      const tLeft = await root.evaluate((el) => el.style.transform);
      await page.mouse.move(box.x + box.width * 0.8, box.y + box.height * 0.5);
      await page.waitForTimeout(50);
      const tRight = await root.evaluate((el) => el.style.transform);
      const xLeft = parseTranslateX(tLeft);
      const xRight = parseTranslateX(tRight);
      assert.ok(xLeft !== null && xRight !== null, `${layer}: translate3d missing: ${tLeft} / ${tRight}`);
      assert.ok(xLeft < 0 && xRight > 0, `${layer}: magnetic X must be opposite at 20% vs 80% (${xLeft} vs ${xRight})`);
      await page.mouse.move(8, 8);
      await page.waitForTimeout(50);
      assert.equal(await root.evaluate((el) => el.style.transform), 'none', `${layer}: pointerleave resets transform to none`);
    });
    const ctx = await openOutput(fx.htmlDir, { reducedMotion: 'reduce' });
    try {
      const root = ctx.page.locator('[data-uui-target]').first();
      const box = await root.boundingBox();
      await ctx.page.mouse.move(box.x + box.width * 0.2, box.y + box.height * 0.5);
      await ctx.page.waitForTimeout(60);
      assert.equal(await root.evaluate((el) => el.style.transform), 'none', 'magnetic CTA must be disabled under prefers-reduced-motion');
      assert.deepEqual(ctx.errors, []);
    } finally {
      await ctx.close();
    }
  });

  // 11b. Radial gauge stepper with SVG display + -10% / +10% buttons
  await test('Radial gauge (SVG + -10%/+10% buttons): preserves SVG, aria-labels and updates displayed percentage', async () => {
    const fx = await getFixture('radialGauge', {
      urlPath: '/benchmark?case=heldout-radial-gauge',
      componentName: 'RadialGaugeProbe',
      expectControlKind: 'stepper',
    });
    await withBothTargets(fx, async ({ layer, root, page }) => {
      assert.equal(await root.locator('svg').count(), 1, `${layer}: gauge SVG missing`);
      const dec = root.locator('button[aria-label="Decrease"]');
      const inc = root.locator('button[aria-label="Increase"]');
      assert.equal(await dec.count(), 1, `${layer}: gauge decrement button missing`);
      assert.equal(await inc.count(), 1, `${layer}: gauge increment button missing`);
      assert.equal((await dec.innerText()).trim(), '-10%');
      assert.equal((await inc.innerText()).trim(), '+10%');
      const text0 = await root.innerText();
      assert.ok(text0.includes('78%'), `${layer}: initial gauge value missing: ${text0}`);
      await inc.click();
      await page.waitForTimeout(40);
      const text1 = await root.innerText();
      assert.ok(text1.includes('88%') && !text1.includes('78%'), `${layer}: gauge +10% update failed: ${text1}`);
      await dec.click();
      await page.waitForTimeout(40);
      const text2 = await root.innerText();
      assert.ok(text2.includes('78%') && !text2.includes('88%'), `${layer}: gauge -10% update failed: ${text2}`);
    });
  });

  // 12. Spinner video trajectory (rotationalMotion / spinner-arc)
  await test('Rotational spinner trajectory: SVG ring + arc, rotationDeg keyframes evolve with renderAt(t)', async () => {
    const clipDir = join(workDir, 'spinner-clip');
    await mkdir(clipDir, { recursive: true });
    const gifPath = join(clipDir, 'spinner.gif');
    const genPy = `
import math
from pathlib import Path
from PIL import Image, ImageDraw
out = Path(${JSON.stringify(clipDir)})
w = h = 160
n = 24
cx = cy = 80.0
orbit_r = 44.0
frames = []
for i in range(n):
    angle = 2.0 * math.pi * (i / n)
    im = Image.new('RGB', (w, h), (15, 23, 42))
    d = ImageDraw.Draw(im)
    d.ellipse([cx - orbit_r - 5, cy - orbit_r - 5, cx + orbit_r + 5, cy + orbit_r + 5], outline=(38, 52, 74), width=4)
    px = cx + orbit_r * math.cos(angle)
    py = cy + orbit_r * math.sin(angle)
    d.ellipse([px - 11, py - 11, px + 11, py + 11], fill=(56, 189, 248))
    frames.append(im)
frames[0].save(out / 'spinner.gif', save_all=True, append_images=frames[1:], duration=40, loop=0)
`;
    const genPath = join(clipDir, 'gen.py');
    await writeFile(genPath, genPy, 'utf8');
    await runPy(genPath, [], clipDir, { timeoutMs: 120000 });
    const analysisDir = join(clipDir, 'analysis');
    const irPath = join(clipDir, 'component.ir.json');
    await runPy(
      join(SCRIPTS_DIR, 'analyze-video.py'),
      [gifPath, '--out', analysisDir, '--ir', irPath],
      workDir,
      { timeoutMs: 120000 },
    );
    const ir = JSON.parse(await readFile(irPath, 'utf8'));
    const tr = ir.kinematics?.trajectories?.[0];
    assert.ok(tr, 'spinner trajectory missing');
    assert.equal(tr.shape, 'spinner-arc');
    assert.ok(tr.rotationalMotion?.is_rotational === true, 'rotationalMotion metadata missing');
    const reactDir = join(workDir, 'out', 'SpinnerProbe-react');
    const htmlDir = join(workDir, 'out', 'SpinnerProbe-html');
    await runNode('emit.mjs', ['--ir', irPath, '--target', 'react', '--name', 'SpinnerProbe', '--out', reactDir], workDir);
    await runNode('emit.mjs', ['--ir', irPath, '--target', 'html', '--name', 'SpinnerProbe', '--out', htmlDir], workDir);
    await runStrictTsc(reactDir, 'SpinnerProbe');
    for (const [layer, dir] of [['react', reactDir], ['html', htmlDir]]) {
      const ctx = await openOutput(dir);
      try {
        const root = ctx.page.locator('[data-uui-target]').first();
        assert.equal(await root.locator('[data-uui-arc]').count(), 1, `${layer}: spinner arc circle missing`);
        assert.equal(await root.locator('circle').count(), 2, `${layer}: track + arc circles expected`);
        const attrs = await root.locator('[data-uui-arc]').first().evaluate((el) => ({
          dasharray: el.getAttribute('stroke-dasharray'),
          dashoffset: el.getAttribute('stroke-dashoffset'),
          linecap: el.getAttribute('stroke-linecap'),
          transform: el.getAttribute('transform'),
        }));
        assert.ok(attrs.dasharray && attrs.dashoffset && attrs.linecap === 'round', `${layer}: arc dash attrs missing: ${JSON.stringify(attrs)}`);
        await ctx.page.evaluate(() => window.renderAt(0));
        const t0 = await root.locator('[data-uui-arc]').first().getAttribute('transform');
        await ctx.page.evaluate(() => window.renderAt(0.35));
        const t35 = await root.locator('[data-uui-arc]').first().getAttribute('transform');
        assert.notEqual(t0, t35, `${layer}: spinner arc must rotate with renderAt(t)`);
        await ctx.page.evaluate(() => window.renderAt(0));
        const t0again = await root.locator('[data-uui-arc]').first().getAttribute('transform');
        assert.equal(t0again, t0, `${layer}: renderAt(t) must be deterministic`);
        assert.deepEqual(ctx.errors, []);
      } finally {
        await ctx.close();
      }
    }
  });

  // 13. Select-only component (options + state declared under strict tsc)
  await test('Select-only component: options preserved, change updates value, strict tsc passes', async () => {
    const fx = await getFixture('selectOnly', {
      urlPath: '/semantic?case=selectOnly',
      componentName: 'SelectOnlyProbe',
      expectControlKind: 'input',
    });
    await withBothTargets(fx, async ({ layer, root }) => {
      const select = root.locator('select');
      assert.equal(await select.count(), 1, `${layer}: select missing`);
      const opts = await select.locator('option').evaluateAll((els) =>
        els.map((e) => ({ value: e.value, text: e.textContent.trim(), disabled: e.disabled })),
      );
      assert.deepEqual(opts, [
        { value: 'react', text: 'React', disabled: false },
        { value: 'vue', text: 'Vue', disabled: false },
        { value: 'svelte', text: 'Svelte', disabled: true },
      ], `${layer}: option list`);
      await select.selectOption('vue');
      assert.equal(await select.inputValue(), 'vue', `${layer}: select update`);
      const label = root.locator('label');
      const selectId = await select.getAttribute('id');
      const forId = await label.getAttribute('for');
      assert.ok(selectId && forId === selectId, `${layer}: label for must match select id`);
    });
  });

  // 14. Measured toggle: no literal parens, track color follows checked state
  await test('Measured toggle: zero literal parentheses render, checked state switches track to captured selected color', async () => {
    const fx = await getFixture('toggleMeasured', {
      urlPath: '/benchmark?case=everyday-toggle-switch',
      componentName: 'ToggleMeasuredProbe',
      expectControlKind: 'toggle',
    });
    await withBothTargets(fx, async ({ layer, root }) => {
      const text = await root.innerText();
      assert.ok(!text.includes('(') && !text.includes(')'), `${layer}: literal parentheses leaked into rendered text: ${JSON.stringify(text)}`);
      const sw = root.locator('[role="switch"]');
      assert.equal(await sw.count(), 1, `${layer}: switch missing`);
      assert.ok(text.includes('Auto-save'), `${layer}: label missing: ${text}`);
      assert.equal(await sw.getAttribute('aria-checked'), 'false');
      const bgOff = await sw.evaluate((el) => getComputedStyle(el).backgroundColor);
      await sw.click();
      assert.equal(await sw.getAttribute('aria-checked'), 'true', `${layer}: switch toggles`);
      const bgOn = await sw.evaluate((el) => getComputedStyle(el).backgroundColor);
      assert.notEqual(bgOn, bgOff, `${layer}: checked track color must change (${bgOff} -> ${bgOn})`);
      assert.equal(bgOn, 'rgb(37, 99, 235)', `${layer}: checked track must be captured blue (got ${bgOn})`);
    });
  });

  // 15. CSS-animated tabs stay interactive-dom
  await test('CSS-animated tabs: archetype stays interactive-dom (not kinetic-dom), CSS animations preserved, tabs interact', async () => {
    const fx = await getFixture('animatedTabs', {
      urlPath: '/semantic?case=animatedTabs',
      componentName: 'AnimatedTabsProbe',
      expectControlKind: 'tabs',
    });
    assert.equal(fx.ir.archetype, 'interactive-dom', `animated interactive tabs must stay interactive-dom, got ${fx.ir.archetype}`);
    assert.ok((fx.ir.kinematics?.cssAnimations || []).length > 0, 'cssAnimations must be preserved on interactive-dom');
    await withBothTargets(fx, async ({ layer, root }) => {
      const tabs = root.locator('[role="tab"]');
      assert.equal(await tabs.count(), 3, `${layer}: tab count`);
      await tabs.nth(1).click();
      const selected = await tabs.evaluateAll((els) => els.map((e) => e.getAttribute('aria-selected')));
      assert.deepEqual(selected, ['false', 'true', 'false'], `${layer}: tabs stay interactive`);
    });
  });

  // 16. Conditionally-mounted dropdown items captured live on open
  await test('Conditionally-mounted dropdown: items mounted on open are captured into IR and rendered', async () => {
    const fx = await getFixture('dropdownConditional', {
      urlPath: '/semantic?case=dropdownConditional',
      componentName: 'DropdownConditionalProbe',
      expectControlKind: 'dropdown',
    });
    const dd = (fx.ir.structure.controls || []).find((c) => c.kind === 'dropdown');
    assert.deepEqual(
      (dd?.items || []).map((it) => it.label),
      ['Duplicate', 'Archive', 'Delete'],
      `conditionally-mounted menu items missing from IR: ${JSON.stringify(dd?.items)}`,
    );
    await withBothTargets(fx, async ({ layer, root }) => {
      const trigger = root.locator('button[aria-haspopup]');
      assert.equal(await trigger.getAttribute('aria-expanded'), 'false');
      await trigger.click();
      assert.equal(await trigger.getAttribute('aria-expanded'), 'true', `${layer}: opens`);
      const labels = await root.locator('[role="menuitem"]').allInnerTexts();
      assert.deepEqual(labels, ['Duplicate', 'Archive', 'Delete'], `${layer}: live items rendered`);
    });
  });

  // 17. Mixed accordion/disclosure hidden panels preserved + aria-controls id resolves
  await test('Mixed accordion/disclosure in general path: hidden controlled panel preserved, aria-controls resolves to real id', async () => {
    const fx = await getFixture('mixedAccordion', {
      urlPath: '/semantic?case=mixedAccordion',
      componentName: 'MixedAccordionProbe',
      expectControlKind: 'accordion',
    });
    const panelNode = (fx.ir.structure.nodes || []).find((n) => String(n.controlledById || ''));
    assert.ok(panelNode, 'hidden controlled panel node missing from IR');
    assert.equal(panelNode.hidden, true, 'panel should be preserved as hidden');
    assert.ok(String(panelNode.text || '').includes('Hidden mixed disclosure content'), `panel text lost: ${panelNode.text}`);
    await withBothTargets(fx, async ({ layer, root }) => {
      const trigger = root.locator('button[aria-controls]');
      assert.equal(await trigger.count(), 1, `${layer}: trigger aria-controls missing`);
      const controlsId = await trigger.getAttribute('aria-controls');
      assert.ok(controlsId, `${layer}: aria-controls empty`);
      const panelCount = await root.locator(`[id="${controlsId}"]`).count();
      assert.equal(panelCount, 1, `${layer}: aria-controls target id must exist in DOM (${controlsId})`);
      const panel = root.locator(`[id="${controlsId}"]`);
      await trigger.click();
      assert.equal(await trigger.getAttribute('aria-expanded'), 'true', `${layer}: expands`);
      assert.ok((await panel.innerText()).includes('Hidden mixed disclosure content'), `${layer}: hidden panel content must appear on open`);
      assert.equal(await panel.isVisible(), true, `${layer}: panel visible after open`);
    });
  });

  // 18. Single role=checkbox preserves checkbox semantics
  await test('Single custom role=checkbox: preserves role=checkbox (never role=switch) and toggles aria-checked', async () => {
    const fx = await getFixture('roleCheckbox', {
      urlPath: '/semantic?case=roleCheckbox',
      componentName: 'RoleCheckboxProbe',
      expectControlKind: 'checkbox',
    });
    await withBothTargets(fx, async ({ layer, root }) => {
      assert.equal(await root.locator('[role="switch"]').count(), 0, `${layer}: must not be role=switch`);
      const cb = root.locator('[role="checkbox"]');
      assert.equal(await cb.count(), 1, `${layer}: role=checkbox missing`);
      assert.equal(await cb.getAttribute('aria-checked'), 'false');
      await cb.click();
      assert.equal(await cb.getAttribute('aria-checked'), 'true', `${layer}: checkbox toggles`);
    });
  });

  // 19. Two independent radio groups
  await test('Two radio groups in one component: independent selection + per-group scoped input names', async () => {
    const fx = await getFixture('twoRadioGroups', {
      urlPath: '/semantic?case=twoRadioGroups',
      componentName: 'TwoRadioGroupsProbe',
      expectControlKind: 'radiogroup',
    });
    const radioGroups = (fx.ir.structure.controls || []).filter((c) => c.kind === 'radiogroup');
    assert.equal(radioGroups.length, 2, `expected 2 radiogroup controls, got ${radioGroups.length}`);
    await withBothTargets(fx, async ({ layer, root }) => {
      const radios = root.locator('input[type="radio"]');
      assert.equal(await radios.count(), 4, `${layer}: radio count`);
      const checked = () => radios.evaluateAll((els) => els.map((e) => e.checked));
      assert.deepEqual(await checked(), [true, false, true, false], `${layer}: initial groups`);
      await radios.nth(1).click();
      assert.deepEqual(await checked(), [false, true, true, false], `${layer}: group 1 selection independent`);
      await radios.nth(3).click();
      assert.deepEqual(await checked(), [false, true, false, true], `${layer}: group 2 selection independent`);
      const names = await radios.evaluateAll((els) => els.map((e) => e.getAttribute('name')));
      assert.ok(names[0] && names[1] && names[0] === names[1], `${layer}: group 1 inputs share one name: ${names}`);
      assert.ok(names[2] && names[3] && names[2] === names[3], `${layer}: group 2 inputs share one name: ${names}`);
      assert.notEqual(names[0], names[2], `${layer}: separate groups must use distinct scoped names: ${names}`);
    });
  });

  // 20. HTML & React slider preserve captured min/max/step/defaultValue
  await test('Slider range: captured min/max/step/defaultValue preserved in React and HTML targets', async () => {
    const fx = await getFixture('sliderRange', {
      urlPath: '/semantic?case=sliderRange',
      componentName: 'SliderRangeProbe',
      expectControlKind: 'slider',
    });
    await withBothTargets(fx, async ({ layer, root, page }) => {
      const slider = root.locator('[role="slider"]');
      assert.equal(await slider.getAttribute('aria-valuemin'), '10', `${layer}: min`);
      assert.equal(await slider.getAttribute('aria-valuemax'), '50', `${layer}: max`);
      assert.ok((await root.innerText()).includes('25'), `${layer}: default value`);
      await slider.focus();
      await page.keyboard.press('ArrowRight');
      assert.ok((await root.innerText()).includes('30'), `${layer}: step=5 ArrowRight`);
      const htmlSrc = await readFile(join(fx.htmlDir, 'SliderRangeProbe.js'), 'utf8');
      assert.ok(/min:\s*10/.test(htmlSrc) && /max:\s*50/.test(htmlSrc) && /step:\s*5/.test(htmlSrc), 'HTML ESM defaults must mirror captured min/max/step');
    });
  });

  if (failures.length > 0) {
    console.error(`\n${failures.length} semantic test(s) FAILED (${passed} passed):`);
    for (const f of failures) console.error(`  x ${f.name}`);
    process.exitCode = 1;
  } else {
    console.log(`\nAll ${passed} semantic reconstruction tests passed!`);
  }
} finally {
  await browser.close();
  server.close();
  await rm(workDir, { recursive: true, force: true });
}
