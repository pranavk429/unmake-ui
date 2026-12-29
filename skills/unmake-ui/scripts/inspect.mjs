#!/usr/bin/env node
// Compact <=80-Line Forensics & Diff Inspector for unmake-ui v4.0 (by Pranav / @pranavk429).
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { fail, readJson } from './lib/common.mjs';

const HELP = `Usage: node inspect.mjs <slice> [--dir <path>]

Prints compact <=80-line slices so agents never dump giant JSON/HTML into context.

Slices:
  summary   High-level overview of latest URL or video forensics
  styles    Authored CSS rules, layout tree, fonts, and @keyframes (URL)
  states    0ms forced :hover / :active / :focus-visible style diffs & listeners (URL)
  shaders   Multi-pass GPU draw DAG, uniform causality, and debloated GLSL paths (URL)
  motion    Semantic video beats, fitted spring/bezier curve, palette, and signals (Video)
  diff      Latest verification verdict, FPS, interaction audit, and ranked fixes
  scout     Numbered Set-of-Mark candidate list from Scout mode
`;

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    dir: { type: 'string' },
    help: { type: 'boolean', short: 'h', default: false },
  },
});

if (values.help || positionals.length === 0) {
  console.log(HELP);
  process.exit(values.help ? 0 : 1);
}

const slice = positionals[0].toLowerCase();
const lines = [];
const push = (line = '') => {
  if (lines.length < 78) lines.push(String(line));
};

async function loadForensics() {
  const candidates = values.dir
    ? [join(resolve(values.dir), 'forensics.json')]
    : [resolve('.uui/forensics.json'), resolve('.uui/url/forensics.json'), resolve('.uui/video/forensics.json')];
  for (const p of candidates) {
    if (existsSync(p)) return readJson(p);
  }
  fail(`forensics.json not found (checked ${candidates.join(', ')})`);
}

if (slice === 'diff') {
  const p = join(resolve(values.dir || '.uui/verify'), 'report.json');
  if (!existsSync(p)) fail(`Verification report not found: ${p}`);
  const r = await readJson(p);
  push(`Verdict: ${r.verdict} | Bounds: ${r.bounds?.width}x${r.bounds?.height}px`);
  push(`Performance: ${r.performance?.medianFps} fps (median ${r.performance?.medianFrameMs}ms, p95 ${r.performance?.p95FrameMs}ms)`);
  push(`Interaction: responded=${r.interaction?.responded} (domChanged=${r.interaction?.domChanged}, visualDelta=${r.interaction?.visualDelta})`);
  push(`ReducedMotion: passed=${r.reducedMotion?.passed} | Typecheck: ${r.typecheck?.status} | Errors: ${r.runtime?.errors?.length || 0}`);
  if (r.visual?.matchScore != null) {
    const sharpNote = r.visual.sharpnessRatio != null ? ` | Sharpness: ${Math.round(r.visual.sharpnessRatio * 100)}%` : '';
    push(`Visual Match: ${r.visual.matchScore}%${sharpNote}`);
    for (const f of r.visual.frames || []) {
      push(`  [${f.label}] match=${f.matchScore}% sharp=${f.sharpnessRatio ?? 'n/a'} oklab=${f.oklabDelta} edge=${f.edgeAlignment} IoU=${f.silhouetteIoU} fgMAE=${f.zones?.foregroundMAE}`);
    }
  }
  if (r.nextFixes?.length) {
    push('Top Ranked Fixes:');
    for (const fix of r.nextFixes) push(`  - ${fix}`);
  }
} else if (slice === 'scout') {
  const p = join(resolve(values.dir || '.uui/url'), 'scout.json');
  if (!existsSync(p)) fail(`scout.json not found: ${p}`);
  const s = await readJson(p);
  push(`Scout (${s.url}) -> ${s.scoutImage}`);
  for (const c of (s.candidates || []).slice(0, 12)) {
    push(`  #${c.id} [${c.tag}${c.hasWebGL ? '+WebGL' : ''}${c.hasAnimations ? '+Anim' : ''}] ${c.rect.width}x${c.rect.height} "${c.label}" -> ${c.selector}`);
  }
} else {
  const f = await loadForensics();
  if (slice === 'summary') {
    if (f.source?.kind === 'url') {
      push(`URL Forensics v${f.version}: ${f.source.url}`);
      push(`Target: <${f.target.tag}> ${f.target.width}x${f.target.height}px (${f.target.selector})`);
      push(`Backdrop: ${f.target.pageBackground} | Transition: ${f.target.transition || 'none'}`);
      push(`Fonts: ${(f.fonts?.usedFamilies || []).slice(0, 4).join(', ') || 'system'} (${f.fonts?.harvested?.length || 0} harvested)`);
      push(`GPU: ${f.gpu?.passes?.length || 0} draw pass(es), ${f.gpu?.shaders?.length || 0} shader(s), ${f.gpu?.textures?.length || 0} texture(s)`);
      push(`Pseudo-States: hover=[${Object.keys(f.pseudoStates?.hover || {}).join(',')}] active=[${Object.keys(f.pseudoStates?.active || {}).join(',')}]`);
      push(`Artifacts: ${f.artifacts?.componentPng}`);
    } else {
      push(`Video Forensics v${f.version}: ${f.source?.file}`);
      push(`Size: ${f.source?.width}x${f.source?.height}px | ${f.source?.durationSec}s @ ${f.source?.fps}fps (${f.beats?.length || 0} semantic beats)`);
      push(`Backdrop: ${f.colors?.backgroundHex} | Palette: ${(f.colors?.palette || []).map((c) => c.hex).join(', ')}`);
      const bf = f.motion?.bestFit;
      push(`Motion: ${bf?.model} on ${bf?.axis} (R²=${bf?.r2}) ${JSON.stringify(bf?.params || {})}`);
      push(`Signals: ${JSON.stringify(f.signals || {})}`);
      push(`Contact Sheet: ${f.artifacts?.contactSheet}`);
      push(`Detail Crops: ${f.artifacts?.detailCrops}`);
    }
  } else if (slice === 'styles') {
    push(`Root <${f.target?.tag}> ${f.target?.width}x${f.target?.height}px`);
    for (const r of (f.authoredRules || []).slice(0, 10)) {
      const pairs = Object.entries(r.properties || {}).slice(0, 8).map(([k, v]) => `${k}: ${v}`).join('; ');
      push(`  ${r.selector} { ${pairs} }`);
    }
    if (f.keyframes?.length) {
      push(`Keyframes: ${f.keyframes.map((k) => k.name).join(', ')}`);
    }
  } else if (slice === 'states') {
    push(`Hover: ${JSON.stringify(f.pseudoStates?.hover || {})}`);
    push(`Active: ${JSON.stringify(f.pseudoStates?.active || {})}`);
    push(`FocusVisible: ${JSON.stringify(f.pseudoStates?.focusVisible || {})}`);
    for (const l of (f.eventListeners || []).slice(0, 12)) {
      push(`  on(${l.type}): ${l.handlerPreview}`);
    }
  } else if (slice === 'shaders') {
    push(`GPU Passes (${f.gpu?.passes?.length || 0}):`);
    for (const p of (f.gpu?.passes || []).slice(0, 12)) {
      push(`  prog#${p.programId} v=${p.vertexIndex} f=${p.fragmentIndex} -> ${p.fboTarget} (${p.call} x${p.count})`);
    }
    push('Uniform Causality:');
    for (const [name, info] of Object.entries(f.gpu?.uniformCausality || {}).slice(0, 20)) {
      push(`  ${name}: ${info.role} = ${JSON.stringify(info.value)}`);
    }
    for (const s of (f.gpu?.shaders || []).slice(0, 6)) {
      push(`  Shader: ${s.file} (${s.kind}, ${s.lines} lines)`);
    }
  } else if (slice === 'motion') {
    push(`Motion: ${JSON.stringify(f.motion || {})}`);
    push(`Signals: ${JSON.stringify(f.signals || {})}`);
    push('Semantic Beats:');
    for (const b of f.beats || []) {
      push(`  #${b.beatIndex + 1} ${b.phase} t=${b.t}s (frame ${b.sourceFrame}) -> ${b.file}`);
    }
  } else {
    fail(`Unknown slice "${slice}". Valid: summary, styles, states, shaders, motion, diff, scout`);
  }
}

console.log(lines.join('\n'));
