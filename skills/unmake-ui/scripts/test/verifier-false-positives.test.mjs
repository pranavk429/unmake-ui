#!/usr/bin/env node
// Negative / false-positive prevention regression suite for verify.mjs.
// Proves broken interactive builds, skipped TypeScript checks, stale bundles,
// missing motion/dimensions, wrong animations, etc. are NEVER reported READY.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const sharp = require('sharp');

const TEST_DIR = dirname(fileURLToPath(import.meta.url));
const SCRIPTS_DIR = dirname(TEST_DIR);
const VERIFY = join(SCRIPTS_DIR, 'verify.mjs');

function runProcess(cmd, args, cwd, { timeoutMs = 180000, allowFailure = false } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (c) => {
      stdout += c;
    });
    child.stderr.on('data', (c) => {
      stderr += c;
    });
    const timer = setTimeout(() => {
      child.kill('SIGTERM');
      reject(new Error(`${cmd} ${args.join(' ')} timed out\nSTDOUT:\n${stdout}\nSTDERR:\n${stderr}`));
    }, timeoutMs);
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code !== 0 && !allowFailure) {
        reject(
          new Error(
            `${cmd} ${args.join(' ')} exited ${code}\nSTDOUT:\n${stdout}\nSTDERR:\n${stderr}`,
          ),
        );
      } else {
        resolve({ code, stdout, stderr });
      }
    });
  });
}

const runVerify = (args, cwd, opts = { allowFailure: true }) =>
  runProcess(process.execPath, [VERIFY, ...args], cwd, opts);

const workRoot = await mkdtemp(join(tmpdir(), 'unmake-ui-verify-neg-'));

const BASE_CSS = `
* { box-sizing: border-box; }
html, body { margin: 0; padding: 0; background: #0b1020; }
#target { width: 320px; height: 200px; background: #2563eb; position: relative; overflow: hidden; }
.uui-i {
  color: transparent; background: transparent; border: 0; padding: 0; margin: 0;
  display: block; width: 140px; height: 22px; appearance: none; font-size: 12px;
  text-align: left; cursor: pointer;
}
.uui-btn {
  color: transparent; background: transparent; border: 0; padding: 0; margin: 0;
  display: inline-block; width: 34px; height: 22px; appearance: none; font-size: 12px; cursor: pointer;
}
.uui-panel { color: transparent; background: transparent; font-size: 12px; display: block; width: 200px; height: 20px; padding: 0; margin: 0; }
.uui-panel[hidden] { display: none; }
.uui-row { display: flex; align-items: center; height: 22px; width: 170px; }
.uui-label { color: transparent; display: block; width: 140px; height: 22px; cursor: pointer; font-size: 12px; }
.uui-input {
  position: absolute; width: 14px; height: 14px; opacity: 0.03; margin: 0; padding: 0;
  appearance: none; background: transparent; border: 0;
}
.uui-out { color: transparent; display: inline-block; width: 34px; height: 22px; font-size: 12px; vertical-align: middle; }
.uui-menu { position: absolute; left: 0; top: 22px; background: transparent; color: transparent; padding: 0; margin: 0; }
.uui-menu[hidden] { display: none; }
.uui-menu-item {
  color: transparent; background: transparent; border: 0; padding: 0; margin: 0;
  display: block; width: 100px; height: 20px; appearance: none; font-size: 12px; text-align: left; cursor: pointer;
}
`;
const htmlPage = (body, extraCss = '', script = '') => `<!doctype html>
<html><head><meta charset="utf-8"><style>${BASE_CSS}${extraCss}</style></head>
<body><div id="target" data-uui-target>${body}</div>
<script>${script}</script></body></html>`;

function makeProbe({ behavioralEvidence = {}, pointerEffect = null, pointerSweep = [] } = {}) {
  return {
    idleBaseline: null,
    hover: [],
    focus: [],
    press: [],
    pointerSweep,
    drag: null,
    widgets: [],
    animations: [],
    waapiAnimations: [],
    behavioralEvidence: {
      ...behavioralEvidence,
      ...(pointerEffect ? { pointerEffect } : {}),
    },
    pointerEffect,
    states: {},
  };
}

function makeBlueprint({ controls = [], elements = [], width = 320, height = 200 } = {}) {
  return {
    controls,
    elements,
    root: { selector: '#target', rect: { width, height } },
    states: {},
  };
}

async function writeRefDir(
  dir,
  {
    width = 320,
    height = 200,
    color = { r: 37, g: 99, b: 235 },
    probe = null,
    blueprint = null,
  } = {},
) {
  await mkdir(dir, { recursive: true });
  await sharp({
    create: {
      width,
      height,
      channels: 4,
      background: { ...color, alpha: 1 },
    },
  })
    .png()
    .toFile(join(dir, 'component.png'));
  if (probe) await writeFile(join(dir, 'probe.json'), JSON.stringify(probe, null, 2), 'utf8');
  if (blueprint) {
    await writeFile(join(dir, 'blueprint.json'), JSON.stringify(blueprint, null, 2), 'utf8');
  }
  return dir;
}

async function setupCase(name, html, refOptions = null) {
  const caseDir = join(workRoot, name);
  const buildDir = join(caseDir, 'build');
  const outDir = join(caseDir, 'out');
  const refDir = join(caseDir, 'ref');
  await mkdir(buildDir, { recursive: true });
  await writeFile(join(buildDir, 'preview.html'), html, 'utf8');
  if (refOptions) await writeRefDir(refDir, refOptions);
  return { caseDir, buildDir, outDir, refDir };
}

async function runCase(name, html, refOptions, extraArgs = []) {
  const dirs = await setupCase(name, html, refOptions);
  const args = [
    '--serve',
    dirs.buildDir,
    '--out',
    dirs.outDir,
    ...(refOptions ? ['--ref-url', dirs.refDir] : []),
    ...extraArgs,
  ];
  const res = await runVerify(args, dirs.caseDir);
  const reportPath = join(dirs.outDir, 'report.json');
  const report = existsSync(reportPath)
    ? JSON.parse(await readFile(reportPath, 'utf8'))
    : null;
  return { ...dirs, res, report, reportPath };
}

function assertVisualPassedForIsolation(report, label) {
  assert.ok(report, `${label}: report.json missing`);
  assert.equal(
    report.checks?.visual?.status,
    'PASS',
    `${label}: visual check must PASS in this fixture to isolate the functional gate (got ${JSON.stringify(report.checks?.visual)})`,
  );
  assert.equal(report.checks?.geometry?.status, 'PASS', `${label}: geometry must PASS`);
}

function assertHasBlocker(report, regex, label) {
  const reasons = [...(report?.blockers || []), ...(report?.verdictReasons || [])];
  assert.ok(
    reasons.some((r) => regex.test(String(r))),
    `${label}: expected blocker matching ${regex}; blockers=${JSON.stringify(report?.blockers)}`,
  );
}

const ACCORDION_REF_ITEMS = [
  { label: 'Question 1', title: 'Question 1', content: 'Answer 1', expanded: false },
  { label: 'Question 2', title: 'Question 2', content: 'Answer 2', expanded: false },
  { label: 'Question 3', title: 'Question 3', content: 'Answer 3', expanded: false },
];

function accordionHtml({ allowMultiple = true, wrongAnswer = false } = {}) {
  const p1 = wrongAnswer ? 'Answer 1' : 'Answer 2';
  return htmlPage(
    `
    <button class="uui-i" aria-expanded="false" aria-controls="p0">Question 1</button>
    <div class="uui-panel" id="p0" role="region" hidden>Answer 1</div>
    <button class="uui-i" aria-expanded="false" aria-controls="p1">Question 2</button>
    <div class="uui-panel" id="p1" role="region" hidden>${p1}</div>
    <button class="uui-i" aria-expanded="false" aria-controls="p2">Question 3</button>
    <div class="uui-panel" id="p2" role="region" hidden>Answer 3</div>
  `,
    '',
    `
    const allowMultiple = ${allowMultiple ? 'true' : 'false'};
    const btns = [...document.querySelectorAll('#target button[aria-expanded]')];
    btns.forEach((btn) => {
      btn.addEventListener('click', () => {
        const wasOpen = btn.getAttribute('aria-expanded') === 'true';
        if (!allowMultiple) {
          for (const other of btns) {
            if (other === btn) continue;
            other.setAttribute('aria-expanded', 'false');
            document.getElementById(other.getAttribute('aria-controls')).hidden = true;
          }
        }
        btn.setAttribute('aria-expanded', String(!wasOpen));
        document.getElementById(btn.getAttribute('aria-controls')).hidden = wasOpen;
      });
    });
  `,
  );
}

const accordionRefOptions = (allowMultiple) => ({
  probe: makeProbe({
    behavioralEvidence: {
      accordion: {
        kind: 'accordion',
        labels: ['Question 1', 'Question 2', 'Question 3'],
        items: ACCORDION_REF_ITEMS,
        allowMultiple,
        probedItems: ACCORDION_REF_ITEMS,
      },
    },
  }),
  blueprint: makeBlueprint({
    controls: [
      {
        kind: 'accordion',
        labels: ['Question 1', 'Question 2', 'Question 3'],
        items: ACCORDION_REF_ITEMS,
        allowMultiple,
        keyboardPattern: 'space-enter',
      },
    ],
  }),
});

const TILT_EFFECT = {
  kind: 'tilt',
  effect: 'tilt',
  pointerEffect: 'tilt',
  tiltDegrees: 12,
  tiltDirX: 1,
  tiltDirY: 0,
  tiltRangeDeg: { x: 20, y: 0 },
  magnetDirX: 0,
  magnetDirY: 0,
  restTransform: 'none',
  horizontalPair: {
    left: { tx: 0, ty: 0, rotateXDeg: 0, rotateYDeg: -10 },
    right: { tx: 0, ty: 0, rotateXDeg: 0, rotateYDeg: 10 },
  },
  verticalPair: {
    top: { tx: 0, ty: 0, rotateXDeg: 0, rotateYDeg: 0 },
    bottom: { tx: 0, ty: 0, rotateXDeg: 0, rotateYDeg: 0 },
  },
};

const MAGNET_EFFECT = {
  kind: 'magnetic',
  effect: 'magnetic',
  pointerEffect: 'magnetic',
  tiltDegrees: 0,
  tiltDirX: 0,
  tiltDirY: 0,
  magnetRangePx: { x: 24, y: 0 },
  magnetDirX: 1,
  magnetDirY: 0,
  magnetDeltaPx: { x: 24, y: 0 },
  restTransform: 'none',
  horizontalPair: {
    left: { tx: -12, ty: 0, rotateXDeg: 0, rotateYDeg: 0 },
    right: { tx: 12, ty: 0, rotateXDeg: 0, rotateYDeg: 0 },
  },
  verticalPair: {
    top: { tx: 0, ty: 0, rotateXDeg: 0, rotateYDeg: 0 },
    bottom: { tx: 0, ty: 0, rotateXDeg: 0, rotateYDeg: 0 },
  },
};

const pointerRefOptions = (effect) => ({
  probe: makeProbe({
    pointerEffect: effect,
    pointerSweep: [
      {
        transformVaries: true,
        pointerEffect: effect.kind,
        changed: true,
      },
    ],
  }),
  blueprint: makeBlueprint({ controls: [] }),
});

const STEPPER_BE = {
  kind: 'stepper',
  initialValue: 1,
  initialText: '1',
  afterIncrementValue: 2,
  afterIncrementText: '2',
  afterDecrementValue: 1,
  afterDecrementText: '1',
  step: 1,
  min: 0,
  max: 10,
  unit: '',
  changed: true,
  restored: true,
};
const stepperRefOptions = () => ({
  probe: makeProbe({ behavioralEvidence: { stepper: STEPPER_BE } }),
  blueprint: makeBlueprint({
    controls: [
      {
        kind: 'stepper',
        labels: ['Quantity'],
        activeIndex: 0,
        value: 1,
        min: 0,
        max: 10,
        step: 1,
        unit: '',
        keyboardPattern: 'space-enter',
      },
    ],
  }),
});

const CHECKBOX_BE = {
  kind: 'checkbox-group',
  count: 3,
  items: [
    { index: 0, label: 'Notifications', checkedBefore: true, checkedAfter: false },
    { index: 1, label: 'Updates', checkedBefore: false, checkedAfter: false },
    { index: 2, label: 'Offers', checkedBefore: true, checkedAfter: true },
  ],
  testedIndex: 0,
  labelTogglesInput: true,
  changed: true,
  restored: true,
};
const checkboxRefOptions = () => ({
  probe: makeProbe({ behavioralEvidence: { checkboxes: CHECKBOX_BE } }),
  blueprint: makeBlueprint({
    controls: [
      {
        kind: 'checkbox-group',
        labels: ['Notifications', 'Updates', 'Offers'],
        items: [
          { label: 'Notifications', checked: true, inputBased: true },
          { label: 'Updates', checked: false, inputBased: true },
          { label: 'Offers', checked: true, inputBased: true },
        ],
        keyboardPattern: 'space-enter',
      },
    ],
  }),
});

const RADIO_BE = {
  kind: 'radiogroup',
  count: 3,
  items: [
    { index: 0, label: 'Basic', checked: true },
    { index: 1, label: 'Pro', checked: false },
    { index: 2, label: 'Team', checked: false },
  ],
  initialIndex: 0,
  clickedIndex: 1,
  selectedAfterClick: 1,
  selectionExclusive: true,
  changed: true,
};
const RADIO_ITEMS_BP = [
  { label: 'Basic', checked: true, inputBased: false },
  { label: 'Pro', checked: false, inputBased: false },
  { label: 'Team', checked: false, inputBased: false },
];
const radioRefOptions = () => ({
  probe: makeProbe({ behavioralEvidence: { radiogroup: RADIO_BE } }),
  blueprint: makeBlueprint({
    controls: [
      {
        kind: 'radiogroup',
        labels: ['Basic', 'Pro', 'Team'],
        activeIndex: 0,
        items: RADIO_ITEMS_BP,
        keyboardPattern: 'arrow-horizontal',
      },
    ],
  }),
});

const DROPDOWN_BE = {
  kind: 'dropdown',
  triggerLabel: 'Actions',
  expandedBefore: false,
  expandedAfter: true,
  menuVisibleBefore: false,
  menuVisibleAfter: true,
  visibleItemsBefore: 0,
  visibleItemsAfter: 3,
  itemCount: 3,
  items: [
    { label: 'Edit', role: 'menuitem' },
    { label: 'Duplicate', role: 'menuitem' },
    { label: 'Delete', role: 'menuitem' },
  ],
  toggled: true,
  restored: true,
};
const dropdownRefOptions = () => ({
  probe: makeProbe({ behavioralEvidence: { dropdown: DROPDOWN_BE } }),
  blueprint: makeBlueprint({
    controls: [
      {
        kind: 'dropdown',
        labels: ['Actions'],
        triggerLabel: 'Actions',
        expanded: false,
        items: DROPDOWN_BE.items,
        keyboardPattern: 'arrow-vertical',
      },
    ],
  }),
});

let passed = 0;
const failures = [];
async function test(name, fn) {
  process.stdout.write(`  [neg] ${name} ... `);
  try {
    await fn();
    passed += 1;
    console.log('ok');
  } catch (err) {
    failures.push({ name, error: err });
    console.log(`FAIL\n    ${String(err?.stack || err).split('\n').join('\n    ')}`);
  }
}

try {
  console.log('unmake-ui verify.mjs false-positive / negative regression suite\n');

  // -------------------------------------------------------------------------
  // 1. Accordion content / multi-open
  // -------------------------------------------------------------------------
  await test('1a. accordion with wrong answer (Question 2 shows Answer 1) is NOT READY', async () => {
    const { res, report } = await runCase(
      'acc-wrong-answer',
      accordionHtml({ allowMultiple: true, wrongAnswer: true }),
      accordionRefOptions(true),
    );
    assert.equal(res.code, 1, 'broken accordion must exit 1');
    assertVisualPassedForIsolation(report, 'accordion wrong answer');
    assert.equal(report.verdict, 'NOT READY');
    assert.equal(report.checks.functionalBehavior.status, 'FAIL');
    assert.equal(report.accordionAudit.passed, false);
    assert.equal(report.checks.accessibility.status, 'PASS');
    assertHasBlocker(
      report,
      /accordion control failed:.*(Answer 1|answer for question|identical answer|does not match reference)/i,
      'accordion wrong answer',
    );
  });

  await test('1b. accordion that closes panel 1 when ref allowed multiple open is NOT READY', async () => {
    const { res, report } = await runCase(
      'acc-single-open',
      accordionHtml({ allowMultiple: false, wrongAnswer: false }),
      accordionRefOptions(true),
    );
    assert.equal(res.code, 1);
    assertVisualPassedForIsolation(report, 'accordion multi-open');
    assert.equal(report.verdict, 'NOT READY');
    assert.equal(report.accordionAudit.passed, false);
    assert.equal(report.accordionAudit.allowMultipleConfirmed, false);
    assertHasBlocker(
      report,
      /accordion control failed:.*(closed panel 1|allowed multiple panels open)/i,
      'accordion multi-open',
    );
  });

  // -------------------------------------------------------------------------
  // 2. Frozen pointer tilt / magnetic
  // -------------------------------------------------------------------------
  await test('2a. frozen pointer tilt card (identical transform at 20% and 80%) is NOT READY', async () => {
    const { res, report } = await runCase(
      'pointer-frozen-tilt',
      htmlPage('<div id="inner"></div>'),
      pointerRefOptions(TILT_EFFECT),
    );
    assert.equal(res.code, 1);
    assertVisualPassedForIsolation(report, 'frozen tilt');
    assert.equal(report.verdict, 'NOT READY');
    assert.equal(report.pointerAudit.passed, false);
    assert.equal(report.checks.functionalBehavior.status, 'FAIL');
    assertHasBlocker(
      report,
      /pointer interaction failed:.*(identical at x=20% and x=80%|frozen|did not change)/i,
      'frozen tilt',
    );
  });

  await test('2b. frozen magnetic button (identical transform at 20% and 80%) is NOT READY', async () => {
    const { res, report } = await runCase(
      'pointer-frozen-magnet',
      htmlPage('<div id="inner"></div>'),
      pointerRefOptions(MAGNET_EFFECT),
    );
    assert.equal(res.code, 1);
    assertVisualPassedForIsolation(report, 'frozen magnetic');
    assert.equal(report.verdict, 'NOT READY');
    assert.equal(report.pointerAudit.passed, false);
    assertHasBlocker(
      report,
      /pointer interaction failed:.*(identical at x=20% and x=80%|frozen|did not change)/i,
      'frozen magnetic',
    );
  });

  await test('2c. pointer tilt rotating in opposite direction to reference is NOT READY', async () => {
    const oppositeTiltHtml = htmlPage(
      '<div id="inner"></div>',
      '',
      `
      const t = document.getElementById('target');
      t.addEventListener('pointermove', (e) => {
        const r = t.getBoundingClientRect();
        const nx = Math.max(0, Math.min(1, (e.clientX - r.left) / Math.max(1, r.width)));
        const deg = (0.5 - nx) * 24;
        t.style.transform = 'rotateY(' + deg.toFixed(2) + 'deg)';
      });
      t.addEventListener('pointerleave', () => { t.style.transform = 'none'; });
    `,
    );
    const { res, report } = await runCase(
      'pointer-opposite-tilt',
      oppositeTiltHtml,
      pointerRefOptions(TILT_EFFECT),
    );
    assert.equal(res.code, 1);
    assertVisualPassedForIsolation(report, 'opposite tilt');
    assert.equal(report.verdict, 'NOT READY');
    assert.equal(report.pointerAudit.passed, false);
    assertHasBlocker(
      report,
      /pointer interaction failed:.*(direction mismatch|opposite direction)/i,
      'opposite tilt',
    );
  });

  // -------------------------------------------------------------------------
  // 3. Stepper
  // -------------------------------------------------------------------------
  await test('3a. stepper whose increment does not increase number is NOT READY', async () => {
    const frozenStepperHtml = htmlPage(
      `
      <button class="uui-btn" aria-label="Decrease">−</button>
      <output class="uui-out">1</output>
      <button class="uui-btn" aria-label="Increase">+</button>
      `,
      '',
      '',
    );
    const { res, report } = await runCase(
      'stepper-frozen',
      frozenStepperHtml,
      stepperRefOptions(),
    );
    assert.equal(res.code, 1);
    assertVisualPassedForIsolation(report, 'frozen stepper');
    assert.equal(report.verdict, 'NOT READY');
    assert.equal(report.stepperAudit.passed, false);
    assertHasBlocker(
      report,
      /stepper control failed:.*increment did not increase displayed numeric value/i,
      'frozen stepper',
    );
  });

  await test('3b. stepper emitted as role=tablist/tabs (0 output) is NOT READY', async () => {
    const tabsStepperHtml = htmlPage(
      `
      <div role="tablist">
        <button class="uui-i" role="tab" aria-selected="true">One</button>
        <button class="uui-i" role="tab" aria-selected="false">Two</button>
      </div>
      `,
      '',
      `
      const tabs = [...document.querySelectorAll('[role="tab"]')];
      tabs.forEach((t) => t.addEventListener('click', () => {
        tabs.forEach((x) => x.setAttribute('aria-selected', x === t ? 'true' : 'false'));
      }));
    `,
    );
    const { res, report } = await runCase(
      'stepper-as-tabs',
      tabsStepperHtml,
      stepperRefOptions(),
    );
    assert.equal(res.code, 1);
    assertVisualPassedForIsolation(report, 'stepper as tabs');
    assert.equal(report.verdict, 'NOT READY');
    assert.equal(report.stepperAudit.passed, false);
    assertHasBlocker(
      report,
      /stepper control failed:.*(tablist|role="tab"|<output>)/i,
      'stepper as tabs',
    );
  });

  // -------------------------------------------------------------------------
  // 4. Checkboxes: initial state + disconnected label
  // -------------------------------------------------------------------------
  await test('4a. checkbox wrong initial states ([false,false,false] vs [true,false,true]) is NOT READY', async () => {
    const wrongInitialHtml = htmlPage(
      `
      <div class="uui-row"><input class="uui-input" id="cb0" type="checkbox"><label class="uui-label" for="cb0">Notifications</label></div>
      <div class="uui-row"><input class="uui-input" id="cb1" type="checkbox"><label class="uui-label" for="cb1">Updates</label></div>
      <div class="uui-row"><input class="uui-input" id="cb2" type="checkbox"><label class="uui-label" for="cb2">Offers</label></div>
      `,
    );
    const { res, report } = await runCase(
      'checkbox-wrong-initial',
      wrongInitialHtml,
      checkboxRefOptions(),
    );
    assert.equal(res.code, 1);
    assertVisualPassedForIsolation(report, 'checkbox wrong initial');
    assert.equal(report.verdict, 'NOT READY');
    assert.equal(report.checkboxAudit.passed, false);
    assert.deepEqual(report.checkboxAudit.initialStates, [false, false, false]);
    assert.deepEqual(report.checkboxAudit.referenceInitialStates, [true, false, true]);
    assertHasBlocker(
      report,
      /checkbox control failed:.*initial checked states mismatch/i,
      'checkbox wrong initial',
    );
  });

  await test('4b. checkbox with disconnected label that does not toggle is NOT READY', async () => {
    const disconnectedLabelHtml = htmlPage(
      `
      <div class="uui-row"><label class="uui-label">Notifications</label><input class="uui-input" id="cb0" type="checkbox" checked></div>
      <div class="uui-row"><label class="uui-label">Updates</label><input class="uui-input" id="cb1" type="checkbox"></div>
      <div class="uui-row"><label class="uui-label">Offers</label><input class="uui-input" id="cb2" type="checkbox" checked></div>
      `,
    );
    const { res, report } = await runCase(
      'checkbox-disconnected-label',
      disconnectedLabelHtml,
      checkboxRefOptions(),
    );
    assert.equal(res.code, 1);
    assertVisualPassedForIsolation(report, 'checkbox disconnected label');
    assert.equal(report.verdict, 'NOT READY');
    assert.equal(report.checkboxAudit.passed, false);
    assert.equal(report.checkboxAudit.labelTogglesInput, false);
    assertHasBlocker(
      report,
      /checkbox control failed:.*(label.*did not toggle|no associated or nearby <label>)/i,
      'checkbox disconnected label',
    );
    assert.equal(report.checks.accessibility.status, 'FAIL');
  });

  // -------------------------------------------------------------------------
  // 5. Radio group emitted as tabs / non-exclusive radios
  // -------------------------------------------------------------------------
  await test('5a. radio group emitted as role=tablist/tab is NOT READY', async () => {
    const radioAsTabsHtml = htmlPage(
      `
      <div role="tablist">
        <button class="uui-i" role="tab" aria-selected="true">Basic</button>
        <button class="uui-i" role="tab" aria-selected="false">Pro</button>
        <button class="uui-i" role="tab" aria-selected="false">Team</button>
      </div>
      `,
      '',
      `
      const tabs = [...document.querySelectorAll('[role="tab"]')];
      tabs.forEach((t) => t.addEventListener('click', () => {
        tabs.forEach((x) => x.setAttribute('aria-selected', x === t ? 'true' : 'false'));
      }));
    `,
    );
    const { res, report } = await runCase(
      'radio-as-tabs',
      radioAsTabsHtml,
      radioRefOptions(),
    );
    assert.equal(res.code, 1);
    assertVisualPassedForIsolation(report, 'radio as tabs');
    assert.equal(report.verdict, 'NOT READY');
    assert.equal(report.radioAudit.passed, false);
    assertHasBlocker(
      report,
      /radio group control failed:.*(tablist|role="radiogroup"|role="radio")/i,
      'radio as tabs',
    );
  });

  await test('5b. non-exclusive radio buttons (clicking leaves 2 checked) is NOT READY', async () => {
    const nonExclusiveRadioHtml = htmlPage(
      `
      <div role="radiogroup" aria-orientation="horizontal">
        <button class="uui-i" role="radio" aria-checked="true">Basic</button>
        <button class="uui-i" role="radio" aria-checked="false">Pro</button>
        <button class="uui-i" role="radio" aria-checked="false">Team</button>
      </div>
      `,
      '',
      `
      const radios = [...document.querySelectorAll('[role="radio"]')];
      radios.forEach((r) => {
        r.addEventListener('click', () => {
          r.setAttribute('aria-checked', r.getAttribute('aria-checked') === 'true' ? 'false' : 'true');
        });
        r.addEventListener('keydown', (e) => {
          if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
            e.preventDefault();
            const idx = radios.indexOf(r);
            const next = radios[(idx + 1) % radios.length];
            radios.forEach((x) => x.setAttribute('aria-checked', 'false'));
            next.setAttribute('aria-checked', 'true');
            next.focus();
          }
        });
      });
    `,
    );
    const { res, report } = await runCase(
      'radio-non-exclusive',
      nonExclusiveRadioHtml,
      radioRefOptions(),
    );
    assert.equal(res.code, 1);
    assertVisualPassedForIsolation(report, 'radio non-exclusive');
    assert.equal(report.verdict, 'NOT READY');
    assert.equal(report.radioAudit.passed, false);
    assert.equal(report.radioAudit.selectionExclusive, false);
    assertHasBlocker(
      report,
      /radio group control failed:.*(left [2-9] radios checked|exclusive selection)/i,
      'radio non-exclusive',
    );
  });

  // -------------------------------------------------------------------------
  // 6. Broken keyboard navigation
  // -------------------------------------------------------------------------
  await test('6a. broken tab keyboard navigation (no arrow/roving support) is NOT READY', async () => {
    const brokenTabKbdHtml = htmlPage(
      `
      <div role="tablist">
        <button class="uui-i" role="tab" tabindex="-1" aria-selected="true">Overview</button>
        <button class="uui-i" role="tab" tabindex="-1" aria-selected="false">Metrics</button>
        <button class="uui-i" role="tab" tabindex="-1" aria-selected="false">Logs</button>
      </div>
      `,
      '',
      `
      const tabs = [...document.querySelectorAll('[role="tab"]')];
      tabs.forEach((t) => t.addEventListener('click', () => {
        tabs.forEach((x) => x.setAttribute('aria-selected', x === t ? 'true' : 'false'));
      }));
    `,
    );
    const { res, report } = await runCase(
      'tabs-broken-keyboard',
      brokenTabKbdHtml,
      {
        probe: makeProbe({}),
        blueprint: makeBlueprint({
          controls: [
            {
              kind: 'tabs',
              labels: ['Overview', 'Metrics', 'Logs'],
              activeIndex: 0,
              keyboardPattern: 'arrow-horizontal',
            },
          ],
          elements: [
            { tag: 'button', role: 'tab', text: 'Overview', ariaSelected: true },
            { tag: 'button', role: 'tab', text: 'Metrics', ariaSelected: false },
            { tag: 'button', role: 'tab', text: 'Logs', ariaSelected: false },
          ],
        }),
      },
    );
    assert.equal(res.code, 1);
    assertVisualPassedForIsolation(report, 'broken tab keyboard');
    assert.equal(report.verdict, 'NOT READY');
    assert.equal(report.tabAudit.passed, false);
    assert.equal(report.tabAudit.keyboardPassed, false);
    assertHasBlocker(
      report,
      /tab control failed:.*(keyboard|focus)/i,
      'broken tab keyboard',
    );
    assert.equal(report.checks.accessibility.status, 'FAIL');
  });

  await test('6b. broken radio keyboard navigation (no arrow support) is NOT READY', async () => {
    const brokenRadioKbdHtml = htmlPage(
      `
      <div role="radiogroup" aria-orientation="horizontal">
        <button class="uui-i" role="radio" aria-checked="true">Basic</button>
        <button class="uui-i" role="radio" aria-checked="false">Pro</button>
        <button class="uui-i" role="radio" aria-checked="false">Team</button>
      </div>
      `,
      '',
      `
      const radios = [...document.querySelectorAll('[role="radio"]')];
      radios.forEach((r) => r.addEventListener('click', () => {
        radios.forEach((x) => x.setAttribute('aria-checked', x === r ? 'true' : 'false'));
      }));
    `,
    );
    const { res, report } = await runCase(
      'radios-broken-keyboard',
      brokenRadioKbdHtml,
      radioRefOptions(),
    );
    assert.equal(res.code, 1);
    assertVisualPassedForIsolation(report, 'broken radio keyboard');
    assert.equal(report.verdict, 'NOT READY');
    assert.equal(report.radioAudit.passed, false);
    assert.equal(report.radioAudit.keyboardPassed, false);
    assertHasBlocker(
      report,
      /radio group control failed:.*keyboard/i,
      'broken radio keyboard',
    );
    assert.equal(report.checks.accessibility.status, 'FAIL');
  });

  // -------------------------------------------------------------------------
  // 7. Dropdown broken toggle
  // -------------------------------------------------------------------------
  await test('7. dropdown trigger that does not toggle menu/aria-expanded is NOT READY', async () => {
    const brokenDropdownHtml = htmlPage(
      `
      <button class="uui-i" aria-haspopup="menu" aria-expanded="false" aria-controls="menu1">Actions</button>
      <div class="uui-menu" id="menu1" role="menu" hidden>
        <button class="uui-menu-item" role="menuitem">Edit</button>
        <button class="uui-menu-item" role="menuitem">Duplicate</button>
        <button class="uui-menu-item" role="menuitem">Delete</button>
      </div>
      `,
    );
    const { res, report } = await runCase(
      'dropdown-broken',
      brokenDropdownHtml,
      dropdownRefOptions(),
    );
    assert.equal(res.code, 1);
    assertVisualPassedForIsolation(report, 'broken dropdown');
    assert.equal(report.verdict, 'NOT READY');
    assert.equal(report.dropdownAudit.passed, false);
    assertHasBlocker(
      report,
      /dropdown control failed:.*(did not toggle aria-expanded|did not toggle menu visibility)/i,
      'broken dropdown',
    );
  });

  // -------------------------------------------------------------------------
  // 8. Missing reference exits non-zero (1)
  // -------------------------------------------------------------------------
  await test('8. missing reference artifact exits non-zero (1)', async () => {
    const buildDir = join(workRoot, 'missing-ref-build');
    await mkdir(buildDir, { recursive: true });
    await writeFile(join(buildDir, 'preview.html'), htmlPage(''), 'utf8');

    const missingUrl = await runVerify(
      ['--serve', buildDir, '--ref-url', join(workRoot, 'does-not-exist-ref-dir'), '--out', join(workRoot, 'missing-ref-out1')],
      workRoot,
    );
    assert.equal(missingUrl.code, 1, 'missing --ref-url directory must exit 1');
    assert.match(missingUrl.stderr + missingUrl.stdout, /ref-url directory not found/i);

    const missingImg = await runVerify(
      ['--serve', buildDir, '--ref-image', join(workRoot, 'does-not-exist-ref.png'), '--out', join(workRoot, 'missing-ref-out2')],
      workRoot,
    );
    assert.equal(missingImg.code, 1, 'missing --ref-image must exit 1');
    assert.match(missingImg.stderr + missingImg.stdout, /ref-image not found/i);
  });

  // -------------------------------------------------------------------------
  // 9. Skipped TypeScript compilation on React .tsx
  // -------------------------------------------------------------------------
  async function createReactBuild(dir, { typeError = false, duplicateAriaLabel = false } = {}) {
    await mkdir(dir, { recursive: true });
    const badLine = typeError
      ? `  const invalidValue: number = 'not-a-number';\n  void invalidValue;\n`
      : '';
    const ariaAttrs = duplicateAriaLabel
      ? ` aria-label="card" aria-label="duplicate"`
      : ` aria-label="card"`;
    const tsx = `export default function Card() {\n${badLine}  return (\n    <div data-uui-target${ariaAttrs} style={{ width: 320, height: 200, background: '#2563eb' }} />\n  );\n}\n`;
    const entry = `import { createRoot } from 'react-dom/client';\nimport Card from './Card';\n\nconst el = document.getElementById('root');\nif (el) {\n  createRoot(el).render(<Card />);\n}\n`;
    const html = `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;padding:0;background:#0b1020}</style></head><body><div id="root"></div><script type="module" src="./preview.bundle.js"></script></body></html>\n`;
    await writeFile(join(dir, 'Card.tsx'), tsx, 'utf8');
    await writeFile(join(dir, 'preview-entry.tsx'), entry, 'utf8');
    await writeFile(join(dir, 'preview.html'), html, 'utf8');
    return dir;
  }

  async function runReactCase(name, opts, extraArgs = []) {
    const caseDir = join(workRoot, name);
    const buildDir = await createReactBuild(join(caseDir, 'build'), opts);
    const outDir = join(caseDir, 'out');
    const refDir = await writeRefDir(join(caseDir, 'ref'), {});
    const res = await runVerify(
      ['--serve', buildDir, '--ref-url', refDir, '--out', outDir, ...extraArgs],
      caseDir,
    );
    const reportPath = join(outDir, 'report.json');
    const report = existsSync(reportPath)
      ? JSON.parse(await readFile(reportPath, 'utf8'))
      : null;
    return { res, report, buildDir, outDir, refDir, caseDir };
  }

  await test('9a. --skip-typecheck on valid React .tsx => UNVERIFIED, NOT READY, compilation SKIPPED', async () => {
    const { res, report } = await runReactCase('ts-skip-valid', {}, ['--skip-typecheck']);
    assert.equal(res.code, 0, 'skipped TS on otherwise healthy build should exit 0 (UNVERIFIED)');
    assert.ok(report, 'report missing');
    assertVisualPassedForIsolation(report, 'skip tsc valid');
    assert.equal(report.compileCheck.status, 'SKIPPED');
    assert.equal(report.compileCheck.skipped, true);
    assert.equal(report.checks.compilation.status, 'SKIPPED');
    assert.equal(report.checks.compilation.skipped, true);
    assert.equal(report.checks.previewConsistency.status, 'PASS');
    assert.equal(report.verdict, 'UNVERIFIED');
    assert.notEqual(report.verdict, 'READY');
    const reasons = [...(report.verdictReasons || []), ...(report.blockers || [])].join(' ; ');
    assert.ok(
      !/TypeScript[^.;]*passed/i.test(reasons),
      `verdictReasons must never claim TypeScript passed when skipped: ${reasons}`,
    );
    assert.ok(
      !/All observed checks passed/i.test(reasons),
      `skipped TypeScript build must not claim all checks passed: ${reasons}`,
    );
    assert.ok(
      (report.skippedChecks || []).includes('compilation'),
      `skippedChecks must include compilation: ${JSON.stringify(report.skippedChecks)}`,
    );
  });

  await test('9b. --skip-typecheck on invalid React .tsx (type error) => NEVER READY (UNVERIFIED)', async () => {
    const { res, report } = await runReactCase(
      'ts-skip-invalid',
      { typeError: true },
      ['--skip-typecheck'],
    );
    assert.equal(res.code, 0, 'skipped tsc with esbuild-compatible source should still exit 0 as UNVERIFIED');
    assert.ok(report, 'report missing');
    assertVisualPassedForIsolation(report, 'skip tsc invalid');
    assert.equal(report.compileCheck.status, 'SKIPPED');
    assert.equal(report.checks.compilation.status, 'SKIPPED');
    assert.equal(report.verdict, 'UNVERIFIED');
    assert.notEqual(report.verdict, 'READY');
    assert.equal(report.checks.previewConsistency.status, 'PASS');
    const reasons = [...(report.verdictReasons || []), ...(report.blockers || [])].join(' ; ');
    assert.ok(
      !/TypeScript[^.;]*passed/i.test(reasons),
      `verdictReasons must not claim TypeScript passed: ${reasons}`,
    );
  });

  // -------------------------------------------------------------------------
  // 10. Invalid TypeScript without --skip-typecheck -> NOT READY
  // -------------------------------------------------------------------------
  await test('10a. invalid TypeScript (type error) without --skip-typecheck is NOT READY', async () => {
    const { res, report } = await runReactCase('ts-invalid-type', { typeError: true });
    assert.equal(res.code, 1, 'tsc failure must exit 1');
    assert.ok(report, 'report missing');
    assert.equal(report.compileCheck.status, 'FAIL');
    assert.equal(report.compileCheck.passed, false);
    assert.equal(report.checks.compilation.status, 'FAIL');
    assert.equal(report.verdict, 'NOT READY');
    assertHasBlocker(report, /TypeScript compilation failed/i, 'tsc type error');
  });

  await test('10b. invalid TypeScript (duplicate aria-label TS17001) without --skip-typecheck is NOT READY', async () => {
    const { res, report } = await runReactCase('ts-duplicate-aria', {
      duplicateAriaLabel: true,
    });
    assert.equal(res.code, 1, 'duplicate aria-label TSX must exit 1');
    assert.ok(report, 'report missing');
    assert.equal(report.compileCheck.status, 'FAIL');
    assert.equal(report.checks.compilation.status, 'FAIL');
    assert.equal(report.verdict, 'NOT READY');
    assertHasBlocker(report, /TypeScript compilation failed/i, 'tsc TS17001');
    const diagnostics = (report.compileCheck.diagnostics || []).join('\n');
    assert.match(diagnostics, /TS17001|duplicate|aria-label/i);
  });

  // -------------------------------------------------------------------------
  // 11. Static animation substitute vs animated video -> NOT READY
  // -------------------------------------------------------------------------
  await test('11. static build against animated reference video is NOT READY', async () => {
    const caseDir = join(workRoot, 'static-vs-video');
    const buildDir = join(caseDir, 'build');
    const refDir = join(caseDir, 'ref-video');
    const outDir = join(caseDir, 'out');
    await mkdir(buildDir, { recursive: true });
    await mkdir(refDir, { recursive: true });
    await sharp({
      create: { width: 160, height: 100, channels: 4, background: { r: 37, g: 99, b: 235, alpha: 1 } },
    })
      .png()
      .toFile(join(refDir, 'frame-0.png'));
    await sharp({
      create: { width: 160, height: 100, channels: 4, background: { r: 239, g: 68, b: 68, alpha: 1 } },
    })
      .png()
      .toFile(join(refDir, 'frame-1.png'));
    await writeFile(
      join(refDir, 'scene.json'),
      JSON.stringify({
        frames: [
          { id: 0, t: 0, file: 'frame-0.png' },
          { id: 1, t: 0.4, file: 'frame-1.png' },
        ],
      }),
      'utf8',
    );
    const html = `<!doctype html><html><head><style>html,body{margin:0;background:#0b1020}#target{width:160px;height:100px;background:#2563eb}</style></head><body><div id="target" data-uui-target></div><script>window.renderAt = () => {};</script></body></html>`;
    await writeFile(join(buildDir, 'preview.html'), html, 'utf8');
    const res = await runVerify(
      ['--serve', buildDir, '--ref-video', refDir, '--out', outDir],
      caseDir,
    );
    const report = JSON.parse(await readFile(join(outDir, 'report.json'), 'utf8'));
    assert.equal(res.code, 1, 'static substitute for animated video must exit 1');
    assert.equal(report.framesVary, false);
    assert.equal(report.motionAudit.buildMotionMaxMae < 0.5, true);
    assert.equal(report.checks.motion.status, 'FAIL');
    assert.equal(report.verdict, 'NOT READY');
    assertHasBlocker(
      report,
      /animated video reference produced stationary build frames/i,
      'static vs video',
    );
  });

  // -------------------------------------------------------------------------
  // 12. Incorrect dimensions -> NOT READY
  // -------------------------------------------------------------------------
  await test('12. incorrect dimensions (sizeMismatch 120x40 vs ref 240x80) is NOT READY', async () => {
    const html = `<!doctype html><html><head><style>html,body{margin:0;background:#0b1020}#target{width:120px;height:40px;background:#2563eb}</style></head><body><div id="target" data-uui-target></div></body></html>`;
    const { res, report } = await runCase(
      'wrong-dimensions',
      html,
      { width: 240, height: 80, color: { r: 37, g: 99, b: 235 } },
    );
    assert.equal(res.code, 1, 'dimension mismatch must exit 1');
    assert.ok(report, 'report missing');
    assert.equal(report.verdict, 'NOT READY');
    assert.ok(report.sizeMismatchCount >= 1, 'sizeMismatchCount must be >= 1');
    assert.equal(report.checks.geometry.status, 'FAIL');
    assert.equal(report.checks.visual.status, 'FAIL');
    assertHasBlocker(report, /size mismatch/i, 'wrong dimensions');
  });

  // -------------------------------------------------------------------------
  // 13. Stale preview bundle (missing preview-entry.tsx + newer Component.tsx)
  // -------------------------------------------------------------------------
  await test('13. stale preview bundle (missing preview-entry.tsx + newer Component.tsx) is NOT READY', async () => {
    const caseDir = join(workRoot, 'stale-preview-bundle');
    const buildDir = join(caseDir, 'build');
    const refDir = join(caseDir, 'ref');
    const outDir = join(caseDir, 'out');
    await mkdir(buildDir, { recursive: true });
    await writeRefDir(refDir, {});
    await writeFile(
      join(buildDir, 'preview.html'),
      `<!doctype html><html><head><style>html,body{margin:0;background:#0b1020}#target{width:320px;height:200px;background:#2563eb}</style></head><body><div id="target" data-uui-target></div></body></html>`,
      'utf8',
    );
    await writeFile(join(buildDir, 'preview.bundle.js'), '// stale old bundle\n', 'utf8');
    const oldTime = new Date(Date.now() - 120000);
    await utimes(join(buildDir, 'preview.bundle.js'), oldTime, oldTime);
    await writeFile(
      join(buildDir, 'Component.tsx'),
      `export default function Component() {\n  return <div data-uui-target style={{ width: 320, height: 200, background: '#2563eb' }} />;\n}\n`,
      'utf8',
    );
    const newTime = new Date();
    await utimes(join(buildDir, 'Component.tsx'), newTime, newTime);

    const res = await runVerify(
      ['--serve', buildDir, '--ref-url', refDir, '--out', outDir],
      caseDir,
    );
    const report = JSON.parse(await readFile(join(outDir, 'report.json'), 'utf8'));
    assert.equal(res.code, 1, 'stale preview bundle must exit 1');
    assert.equal(report.checks.compilation.status, 'PASS', 'Component.tsx itself should compile');
    assert.equal(report.checks.previewConsistency.status, 'FAIL');
    assert.equal(report.previewConsistency.status, 'FAIL');
    assert.match(report.previewConsistency.details, /no-entry|preview-entry/i);
    assert.equal(report.verdict, 'NOT READY');
    assertHasBlocker(
      report,
      /preview consistency failed:.*(no-entry|preview-entry)/i,
      'stale preview bundle',
    );
  });

  // -------------------------------------------------------------------------
  // Extra: valid React .tsx with tsc + preview consistency PASS still earns READY
  // -------------------------------------------------------------------------
  await test('extra. valid React .tsx without --skip-typecheck still reaches READY (happy-path sanity)', async () => {
    const { res, report } = await runReactCase('ts-valid-ready', {});
    assert.equal(res.code, 0, `valid React build should verify cleanly; stderr=${res.stderr}`);
    assert.ok(report, 'report missing');
    assertVisualPassedForIsolation(report, 'valid react ready');
    assert.equal(report.compileCheck.status, 'PASS');
    assert.equal(report.checks.compilation.status, 'PASS');
    assert.equal(report.checks.previewConsistency.status, 'PASS');
    assert.equal(report.checks.integrationReadiness.status, 'PASS');
    assert.equal(report.verdict, 'READY', `expected READY, got ${report.verdict}: ${JSON.stringify(report.verdictReasons)}`);
    assert.ok((report.observedChecks || []).includes('compilation'));
  });

  // -------------------------------------------------------------------------
  // Extra: --no-live is explicit UNVERIFIED, never READY
  // -------------------------------------------------------------------------
  await test('extra. --no-live yields UNVERIFIED with skipped checks (never READY)', async () => {
    const { res, report } = await runCase(
      'no-live',
      htmlPage(''),
      {},
      ['--no-live'],
    );
    assert.equal(res.code, 0, '--no-live should not hard-fail when otherwise clean');
    assert.ok(report, 'report missing');
    assert.equal(report.verdict, 'UNVERIFIED');
    assert.equal(report.checks.reducedMotion.status, 'SKIPPED');
    assert.equal(report.checks.functionalBehavior.status, 'SKIPPED');
    assert.equal(report.checks.accessibility.status, 'SKIPPED');
    assert.ok((report.skippedChecks || []).includes('reducedMotion'));
    assert.ok((report.skippedChecks || []).includes('functionalBehavior'));
    assert.ok((report.skippedChecks || []).includes('accessibility'));
  });

  // -------------------------------------------------------------------------
  // 14. --ref-video scene.json traversal + symlink frame escape rejected
  // -------------------------------------------------------------------------
  await test('14. --ref-video scene.json relative traversal and symlink frame escapes are rejected', async () => {
    const caseDir = join(workRoot, 'ref-video-escape');
    const buildDir = join(caseDir, 'build');
    const refDir = join(caseDir, 'ref-video');
    const outDir = join(caseDir, 'out');
    await mkdir(buildDir, { recursive: true });
    await mkdir(refDir, { recursive: true });
    await writeFile(join(buildDir, 'preview.html'), htmlPage(''), 'utf8');
    const victim = join(caseDir, 'victim.png');
    await sharp({
      create: { width: 320, height: 200, channels: 4, background: { r: 37, g: 99, b: 235, alpha: 1 } },
    })
      .png()
      .toFile(victim);

    await writeFile(
      join(refDir, 'scene.json'),
      JSON.stringify({ frames: [{ id: 0, t: 0, file: '../victim.png' }] }),
      'utf8',
    );
    let res = await runVerify(
      ['--serve', buildDir, '--ref-video', refDir, '--out', outDir],
      caseDir,
    );
    assert.equal(res.code, 1);
    assert.match(res.stderr + res.stdout, /escapes reference directory/i);

    await symlink(victim, join(refDir, 'evil.png'));
    await writeFile(
      join(refDir, 'scene.json'),
      JSON.stringify({ frames: [{ id: 0, t: 0, file: 'evil.png' }] }),
      'utf8',
    );
    res = await runVerify(
      ['--serve', buildDir, '--ref-video', refDir, '--out', outDir],
      caseDir,
    );
    assert.equal(res.code, 1);
    assert.match(res.stderr + res.stdout, /escapes reference directory/i);
  });

  // -------------------------------------------------------------------------
  // 15. serveDir/verification symlink escape refused
  // -------------------------------------------------------------------------
  await test('15. symlinked <serveDir>/verification refuses to sync outside serveDir', async () => {
    const caseDir = join(workRoot, 'verification-symlink');
    const buildDir = join(caseDir, 'build');
    const outDir = join(caseDir, 'out');
    const refDir = join(caseDir, 'ref');
    const outsideDir = join(caseDir, 'outside');
    await mkdir(buildDir, { recursive: true });
    await mkdir(outsideDir, { recursive: true });
    await writeRefDir(refDir, {});
    await writeFile(join(buildDir, 'preview.html'), htmlPage(''), 'utf8');
    await symlink(outsideDir, join(buildDir, 'verification'));

    const res = await runVerify(
      ['--serve', buildDir, '--ref-url', refDir, '--out', outDir, '--no-live'],
      caseDir,
    );
    assert.notEqual(res.code, 0, 'symlinked verification dir must fail');
    assert.match(res.stderr + res.stdout, /verification.*symlink|symlink/i);
    assert.equal(
      existsSync(join(outsideDir, 'report.json')),
      false,
      'must not write report.json outside serveDir',
    );
  });

  // -------------------------------------------------------------------------
  // 16. collectTsxFiles skips symlinked .tsx escaping serveDir
  // -------------------------------------------------------------------------
  await test('16. symlinked .tsx escaping serveDir is skipped from TypeScript compile check', async () => {
    const caseDir = join(workRoot, 'symlink-tsx');
    const buildDir = join(caseDir, 'build');
    const outDir = join(caseDir, 'out');
    await mkdir(buildDir, { recursive: true });
    await writeFile(join(buildDir, 'preview.html'), htmlPage(''), 'utf8');
    await writeFile(join(buildDir, 'Component.tsx'), 'export const ok: number = 1;\n', 'utf8');
    const outsideBad = join(caseDir, 'Escape.tsx');
    await writeFile(outsideBad, 'export const bad: number = "not-a-number";\n', 'utf8');
    await symlink(outsideBad, join(buildDir, 'Escape.tsx'));

    const res = await runVerify(
      ['--serve', buildDir, '--out', outDir, '--no-live', '--no-fail-exit'],
      caseDir,
    );
    assert.equal(res.code, 0, `unexpected verify failure: ${res.stderr}`);
    const report = JSON.parse(await readFile(join(outDir, 'report.json'), 'utf8'));
    assert.equal(report.compileCheck.passed, true, JSON.stringify(report.compileCheck));
    assert.ok(report.compileCheck.filesChecked.includes('Component.tsx'));
    assert.ok(
      !report.compileCheck.filesChecked.includes('Escape.tsx'),
      'escaping symlinked .tsx must be skipped',
    );
  });

  // -------------------------------------------------------------------------
  // 17. Stale artifacts cleared and stale synced images removed
  // -------------------------------------------------------------------------
  await test('17. stale frames/diffs/live-probe/images are cleared on rerun and sync removes stale copies', async () => {
    const caseDir = join(workRoot, 'stale-artifacts');
    const buildDir = join(caseDir, 'build');
    const outDir = join(caseDir, 'out');
    const refDir = join(caseDir, 'ref');
    await mkdir(buildDir, { recursive: true });
    await writeRefDir(refDir, {});
    await writeFile(join(buildDir, 'preview.html'), htmlPage(''), 'utf8');

    await runVerify(
      ['--serve', buildDir, '--ref-url', refDir, '--out', outDir, '--no-live'],
      caseDir,
    );
    for (const rel of ['ref-0.png', 'build-0.png', 'comparison.png']) {
      assert.equal(existsSync(join(outDir, rel)), true, `setup missing out/${rel}`);
      assert.equal(
        existsSync(join(buildDir, 'verification', rel)),
        true,
        `setup missing verification/${rel}`,
      );
    }
    await writeFile(join(outDir, 'frames', 'stale-frame.png'), 'stale', 'utf8');
    await writeFile(join(outDir, 'diffs', 'stale-diff.png'), 'stale', 'utf8');
    await writeFile(join(outDir, 'live-probe.json'), '{"stale":true}', 'utf8');

    const res = await runVerify(
      ['--serve', buildDir, '--out', outDir, '--no-live', '--no-fail-exit'],
      caseDir,
    );
    assert.equal(res.code, 0, `${res.stderr}\n${res.stdout}`);
    assert.equal(existsSync(join(outDir, 'frames', 'stale-frame.png')), false);
    assert.equal(existsSync(join(outDir, 'diffs', 'stale-diff.png')), false);
    assert.equal(existsSync(join(outDir, 'live-probe.json')), false);
    for (const rel of ['ref-0.png', 'build-0.png', 'comparison.png']) {
      assert.equal(existsSync(join(outDir, rel)), false, `stale out/${rel} must be removed`);
      assert.equal(
        existsSync(join(buildDir, 'verification', rel)),
        false,
        `stale verification/${rel} must be removed when current run did not produce it`,
      );
    }
  });

  // -------------------------------------------------------------------------
  // 18. Dropdown visible item labels compared against reference
  // -------------------------------------------------------------------------
  await test('18. dropdown with mismatched visible item labels is NOT READY', async () => {
    const wrongLabelsDropdown = htmlPage(
      `
      <button class="uui-i" aria-haspopup="menu" aria-expanded="false" aria-controls="menu1">Actions</button>
      <div class="uui-menu" id="menu1" role="menu" hidden>
        <button class="uui-menu-item" role="menuitem">Save</button>
        <button class="uui-menu-item" role="menuitem">Print</button>
        <button class="uui-menu-item" role="menuitem">Share</button>
      </div>
      `,
      '',
      `
      const trigger = document.querySelector('[aria-haspopup="menu"]');
      const menu = document.getElementById('menu1');
      trigger.addEventListener('click', () => {
        const next = trigger.getAttribute('aria-expanded') !== 'true';
        trigger.setAttribute('aria-expanded', String(next));
        menu.hidden = !next;
      });
      document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && trigger.getAttribute('aria-expanded') === 'true') {
          trigger.setAttribute('aria-expanded', 'false');
          menu.hidden = true;
        }
      });
    `,
    );
    const { report } = await runCase(
      'dropdown-wrong-labels',
      wrongLabelsDropdown,
      dropdownRefOptions(),
    );
    assert.equal(report.dropdownAudit.passed, false);
    assert.ok(
      report.dropdownAudit.failures.some((f) => /visible item labels mismatch reference/i.test(f)),
      `expected label mismatch failure, got ${JSON.stringify(report.dropdownAudit.failures)}`,
    );
  });

  // -------------------------------------------------------------------------
  // 19. Stepper initial value check + input[type=number] display detection
  // -------------------------------------------------------------------------
  await test('19a. stepper initial value mismatch vs reference is NOT READY', async () => {
    const initialMismatchStepper = htmlPage(
      `
      <button class="uui-btn" aria-label="Decrease">−</button>
      <output class="uui-out">5</output>
      <button class="uui-btn" aria-label="Increase">+</button>
      `,
      '',
      `
      const out = document.querySelector('output');
      const btns = [...document.querySelectorAll('button')];
      btns[0].addEventListener('click', () => { out.textContent = String(Number(out.textContent) - 1); });
      btns[1].addEventListener('click', () => { out.textContent = String(Number(out.textContent) + 1); });
    `,
    );
    const { report } = await runCase(
      'stepper-initial-mismatch',
      initialMismatchStepper,
      stepperRefOptions(),
    );
    assert.equal(report.stepperAudit.passed, false);
    assert.equal(report.stepperAudit.initialValue, 5);
    assert.equal(report.stepperAudit.referenceInitialValue, 1);
    assert.ok(
      report.stepperAudit.failures.some((f) => /initial value mismatch/i.test(f)),
      `expected initial value mismatch failure, got ${JSON.stringify(report.stepperAudit.failures)}`,
    );
  });

  await test('19b. stepper with <input type="number"> display is detected and passes', async () => {
    const inputStepper = htmlPage(
      `
      <button class="uui-btn" aria-label="Decrease">−</button>
      <input class="uui-input" id="qty" type="number" value="1" aria-label="Quantity">
      <button class="uui-btn" aria-label="Increase">+</button>
      `,
      '',
      `
      const qty = document.getElementById('qty');
      const btns = [...document.querySelectorAll('button')];
      btns[0].addEventListener('click', () => { qty.value = String(Number(qty.value) - 1); });
      btns[1].addEventListener('click', () => { qty.value = String(Number(qty.value) + 1); });
    `,
    );
    const { report } = await runCase(
      'stepper-input-number',
      inputStepper,
      stepperRefOptions(),
    );
    assert.equal(report.stepperAudit.tested, true);
    assert.equal(report.stepperAudit.passed, true, JSON.stringify(report.stepperAudit.failures));
    assert.equal(report.stepperAudit.initialValue, 1);
  });

  // -------------------------------------------------------------------------
  // 20. Accordion single-open enforcement + decorative sibling skip
  // -------------------------------------------------------------------------
  await test('20a. accordion keeping multiple panels open when reference is single-open is NOT READY', async () => {
    const { report } = await runCase(
      'accordion-single-mismatch',
      accordionHtml({ allowMultiple: true, wrongAnswer: false }),
      accordionRefOptions(false),
    );
    assert.equal(report.accordionAudit.passed, false);
    assert.equal(report.accordionAudit.singleOpenConfirmed, false);
    assert.ok(
      report.accordionAudit.failures.some((f) =>
        /kept panel 1 open|only one panel open|single-open/i.test(f),
      ),
      `expected single-open failure, got ${JSON.stringify(report.accordionAudit.failures)}`,
    );
  });

  await test('20b. accordion resolvePanel skips decorative chevron siblings', async () => {
    const chevronAccordion = htmlPage(
      `
      <div class="acc-item"><button class="uui-i" aria-expanded="false">Question 1</button><span>▾</span><div class="uui-panel" hidden>Answer 1</div></div>
      <div class="acc-item"><button class="uui-i" aria-expanded="false">Question 2</button><span>▾</span><div class="uui-panel" hidden>Answer 2</div></div>
      <div class="acc-item"><button class="uui-i" aria-expanded="false">Question 3</button><span>▾</span><div class="uui-panel" hidden>Answer 3</div></div>
      `,
      '',
      `
      document.querySelectorAll('.acc-item').forEach((item) => {
        const btn = item.querySelector('button');
        const panel = item.querySelector('.uui-panel');
        btn.addEventListener('click', () => {
          const open = btn.getAttribute('aria-expanded') === 'true';
          btn.setAttribute('aria-expanded', String(!open));
          panel.hidden = open;
        });
      });
    `,
    );
    const { report } = await runCase(
      'accordion-decorative-chevron',
      chevronAccordion,
      accordionRefOptions(true),
    );
    assert.equal(report.accordionAudit.passed, true, JSON.stringify(report.accordionAudit.failures));
    assert.equal(report.accordionAudit.items[0].revealedText, 'Answer 1');
  });

  // -------------------------------------------------------------------------
  // 21. Checkbox disabled item is counted/initial-checked but not toggled
  // -------------------------------------------------------------------------
  await test('21. disabled checkbox is counted and checked initially but skipped for click/label toggles', async () => {
    const disabledCheckbox = htmlPage(
      `
      <div class="uui-row"><input class="uui-input" id="cb0" type="checkbox" checked><label class="uui-label" for="cb0">Notifications</label></div>
      <div class="uui-row"><input class="uui-input" id="cb1" type="checkbox" disabled><label class="uui-label" for="cb1">Updates</label></div>
      <div class="uui-row"><input class="uui-input" id="cb2" type="checkbox" checked><label class="uui-label" for="cb2">Offers</label></div>
      `,
    );
    const { report } = await runCase(
      'checkbox-disabled',
      disabledCheckbox,
      checkboxRefOptions(),
    );
    assert.equal(report.checkboxAudit.passed, true, JSON.stringify(report.checkboxAudit.failures));
    assert.equal(report.checkboxAudit.count, 3);
    assert.deepEqual(report.checkboxAudit.initialStates, [true, false, true]);
  });

  // -------------------------------------------------------------------------
  // 22. Range vertical ArrowUp/ArrowDown fallback
  // -------------------------------------------------------------------------
  await test('22. vertical range slider using ArrowUp/ArrowDown passes keyboard audit', async () => {
    const verticalRange = htmlPage(
      `<input id="rng" type="range" min="0" max="100" value="40" aria-label="Limit">`,
      `#target input[type="range"] { width: 24px; height: 120px; }`,
      `
      const rng = document.getElementById('rng');
      rng.addEventListener('keydown', (e) => {
        if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
          e.preventDefault();
        } else if (e.key === 'ArrowUp') {
          e.preventDefault();
          rng.value = String(Math.min(100, Number(rng.value) + 1));
        } else if (e.key === 'ArrowDown') {
          e.preventDefault();
          rng.value = String(Math.max(0, Number(rng.value) - 1));
        }
      });
    `,
    );
    const { report } = await runCase('range-vertical', verticalRange, null);
    assert.equal(report.rangeAudit.passed, true, JSON.stringify(report.rangeAudit.failures));
    assert.equal(report.rangeAudit.testedCount, 1);
  });

  // -------------------------------------------------------------------------
  // 23. Tabs labels completely mismatching reference fail
  // -------------------------------------------------------------------------
  await test('23. tabs whose labels completely mismatch reference are NOT READY', async () => {
    const wrongLabelTabs = htmlPage(
      `
      <div role="tablist">
        <button class="uui-i" role="tab" aria-selected="true">Uno</button>
        <button class="uui-i" role="tab" aria-selected="false">Dos</button>
        <button class="uui-i" role="tab" aria-selected="false">Tres</button>
      </div>
      `,
      '',
      `
      const tabs = [...document.querySelectorAll('[role="tab"]')];
      tabs.forEach((t) => t.addEventListener('click', () => {
        tabs.forEach((x) => x.setAttribute('aria-selected', x === t ? 'true' : 'false'));
      }));
    `,
    );
    const { report } = await runCase(
      'tabs-wrong-labels',
      wrongLabelTabs,
      {
        probe: makeProbe({}),
        blueprint: makeBlueprint({
          controls: [
            {
              kind: 'tabs',
              labels: ['Overview', 'Metrics', 'Logs'],
              activeIndex: 0,
              keyboardPattern: 'arrow-horizontal',
            },
          ],
          elements: [
            { tag: 'button', role: 'tab', text: 'Overview', ariaSelected: true },
            { tag: 'button', role: 'tab', text: 'Metrics', ariaSelected: false },
            { tag: 'button', role: 'tab', text: 'Logs', ariaSelected: false },
          ],
        }),
      },
    );
    assert.equal(report.tabAudit.passed, false);
    assert.ok(
      report.tabAudit.failures.some((f) => /tab labels completely mismatch reference/i.test(f)),
      `expected label mismatch failure, got ${JSON.stringify(report.tabAudit.failures)}`,
    );
  });
} finally {
  await rm(workRoot, { recursive: true, force: true });
}

if (failures.length > 0) {
  console.error(`\n${failures.length} false-positive/negative test(s) failed (${passed} passed):`);
  for (const f of failures) {
    console.error(`  x ${f.name}`);
  }
  process.exitCode = 1;
} else {
  console.log(`\nAll ${passed} false-positive/negative verifier tests passed!`);
}
