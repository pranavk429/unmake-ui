#!/usr/bin/env node
// Anti-Context-Rot Query CLI for unmake-ui v3.0 (by Pranav / @pranavk429).
// Returns compact <=80-line slices (or structured --json) from .uui/ so both strong-vision
// and non-frontier/weak-vision models get exact numeric specs, IR v3 summaries, structure,
// GPU render graphs, shaders, trajectories, and ranked verification diagnostics.
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { assertContainedRealpath, fail, isPathContained, readJson } from './lib/common.mjs';
import { formatIrSummary } from './lib/ir.mjs';
import { normalizeFontFamily, rgbToHex } from './lib/style-utils.mjs';

const HELP = `Usage: node inspect.mjs <command> [arg] [options]

Compact query CLI (<=80 lines per call) over .uui/ v3.0 artifacts:
  summary        Overview of captured URL and/or video/GIF sources + IR v3 + verification
  ir             Unified .uui/component.ir.json summary (strategy, provenance, geometry, optics, kinematics)
  structure      IR v3 semantic DOM tree, layout, controls, ARIA states, and scoped SVG filters
  graph          GPU Render-Pass DAG, Uniform Causality Table, WebGPU shaders, textures
  style          Component geometry, computed styles, palette, radii, shadows, filters, @keyframes
  shaders [idx]  Captured GLSL/WGSL shaders (pass 0-based <idx> to inspect shader source safely)
  layers         Video/GIF tracked layers & contour fits + URL overlay layers
  svg-filters    Captured SVG <filter> chains (feDisplacementMap, feTurbulence, feColorMatrix)
  handlers [idx] CDP DOMDebugger.getEventListeners handler slice index (1-based or 0-based <idx>)
  motion         URL interaction probes + video phases, optical flow, and tracked trajectories
  material       Optical & material fingerprint (glass dispersion/rim, metal FFT/bands/palette)
  curves         Video/GIF BIC-ranked motion curves (spring stiffness/damping vs cubic-bezier)
  warp           Video/GIF background lens-refraction warp parameters & bevel dome exponent
  diff           Verification report (verdict, compileCheck, foreground MAE, zones, live audit, nextFixes)

Options:
  --dir <path>   Artifact directory (default: .uui)
  --json         Emit raw structured JSON instead of compact text
  --limit <n>    Max output lines (default: 78, capped at 78 for text output)
  -h, --help     Show this help
`;

let parsed;
try {
  parsed = parseArgs({
    allowPositionals: true,
    options: {
      dir: { type: 'string', default: '.uui' },
      json: { type: 'boolean', default: false },
      limit: { type: 'string' },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });
} catch (err) {
  fail(err.message);
}

const { values, positionals } = parsed;
const cmd = positionals[0] || 'help';
const subArg = positionals[1];
const asJson = Boolean(values.json);

if (values.help || cmd === 'help') {
  console.log(HELP);
  process.exit(0);
}

if (!values.dir || !values.dir.trim()) {
  fail('--dir must not be empty');
}

let lineLimit = 78;
if (values.limit !== undefined) {
  const n = Number(values.limit);
  if (!Number.isInteger(n) || n < 5 || n > 78) {
    fail('--limit must be an integer between 5 and 78');
  }
  lineLimit = n;
}

const uuiDir = values.dir.trim();
const urlDir = join(uuiDir, 'url');
const videoDir = join(uuiDir, 'video');
const verifyDir = join(uuiDir, 'verify');
const irPath = join(uuiDir, 'component.ir.json');

const emitLines = (lines) => {
  const safeLimit = Math.min(78, lineLimit);
  // Split any embedded CR/LF so physical output lines can never exceed safeLimit.
  const physical = [];
  for (const line of lines) {
    for (const part of String(line).split(/\r?\n/)) {
      physical.push(part);
    }
  }
  const clipped = physical.slice(0, safeLimit);
  if (physical.length > safeLimit) {
    clipped.push(`... (${physical.length - safeLimit} more lines in ${uuiDir}/)`);
  }
  console.log(clipped.join('\n'));
};

const emitJson = (data) => {
  console.log(JSON.stringify(data, null, 2));
};

async function safeReadContainedText(rootDir, relPath) {
  if (!relPath || typeof relPath !== 'string') return null;
  const candidate = resolve(rootDir, relPath);
  if (!isPathContained(rootDir, candidate)) {
    fail(`security: path "${relPath}" escapes artifact directory "${rootDir}"`);
  }
  if (!existsSync(candidate)) return null;
  let safeReal;
  try {
    safeReal = await assertContainedRealpath(rootDir, relPath);
  } catch (err) {
    fail(`security: ${err.message}`);
  }
  return readFile(safeReal, 'utf8');
}

if (cmd === 'ir') {
  if (!existsSync(irPath)) {
    if (asJson) emitJson({ found: false, path: irPath });
    else console.log(`No component IR found at ${irPath}. Run capture-url.mjs or analyze-video.py first.`);
    process.exit(0);
  }
  const ir = await readJson(irPath);
  if (asJson) {
    emitJson(ir);
    process.exit(0);
  }
  const lines = formatIrSummary(ir).split('\n');
  // Surface tagged provenance details compactly if space permits.
  const provEntries = Object.entries(ir.provenance || {});
  if (provEntries.length > 0 && lines.length < 68) {
    lines.push('Provenance tags:');
    for (const [k, v] of provEntries.slice(0, 12)) {
      lines.push(`  - ${k}: [${v}]`);
    }
  }
  emitLines(lines);
  process.exit(0);
}

if (cmd === 'structure') {
  if (!existsSync(irPath)) {
    if (asJson) emitJson({ found: false, path: irPath });
    else console.log(`No component IR found at ${irPath}. Run capture-url.mjs or analyze-video.py first.`);
    process.exit(0);
  }
  const ir = await readJson(irPath);
  const st = ir.structure || {};
  const strat = ir.strategy || {};
  const prov = ir.provenance || {};
  const payload = {
    name: ir.name,
    version: ir.version,
    archetype: ir.archetype,
    strategy: strat,
    provenance: prov,
    geometry: ir.geometry || {},
    structure: st,
    trajectories: ir.kinematics?.trajectories || [],
  };
  if (asJson) {
    emitJson(payload);
    process.exit(0);
  }

  const controls = Array.isArray(st.controls) ? st.controls : [];
  const nodes = Array.isArray(st.nodes) ? st.nodes : [];
  const svgFilters = Array.isArray(st.svgFilters) ? st.svgFilters : [];
  const states = st.states && typeof st.states === 'object' ? st.states : {};
  const stateKeys = Object.keys(states).filter((k) => states[k] && Object.keys(states[k]).length > 0);
  const layout = st.layout || {};

  const out = [
    `# Component Structure — ${ir.name || 'Unnamed'} (IR v${ir.version || '?'})`,
    `Strategy: ${strat.primary || 'n/a'} | renderMode=${strat.renderMode || ir.optics?.renderMode || 'n/a'} | conf=${strat.confidence ?? 'n/a'} | archetype=${ir.archetype || 'n/a'}`,
    `Root: <${st.rootTag || 'div'}>${st.role ? `[role=${st.role}]` : ''}${st.ariaLabel ? ` aria-label="${st.ariaLabel}"` : ''} | ${ir.geometry?.width ?? '?'}x${ir.geometry?.height ?? '?'}px [${prov['geometry.size'] || 'default'}]`,
    `Layout: display=${layout.display || 'n/a'} dir=${layout.flexDirection || 'n/a'} align=${layout.alignItems || 'n/a'} justify=${layout.justifyContent || 'n/a'} gap=${layout.gap || '0px'} pad=${layout.padding || '0px'}`,
    `States: ${stateKeys.join(', ') || 'none'} | Scoped SVG filters: ${svgFilters.length}`,
  ];

  if (Array.isArray(strat.limitations) && strat.limitations.length > 0) {
    out.push(`Limitations: ${strat.limitations.join('; ')}`);
  }

  if (controls.length > 0) {
    out.push(`\nControls (${controls.length}) [${prov['structure.controls'] || 'measured'}]:`);
    for (const c of controls.slice(0, 8)) {
      const labels = (c.labels || []).slice(0, 6).join(' | ');
      out.push(
        `  - ${c.kind || 'custom'}: active=${c.activeIndex ?? 0}${c.checked !== undefined ? ` checked=${c.checked}` : ''} kbd=${c.keyboardPattern || 'none'} [${labels}]`,
      );
    }
  } else {
    out.push('\nControls: none');
  }

  if (svgFilters.length > 0) {
    out.push('\nScoped SVG Filters:');
    for (const flt of svgFilters.slice(0, 6)) {
      out.push(
        `  - #${flt.id || 'anon'} scale=${flt.displacementScale ?? 'n/a'} feImage=${Boolean(flt.hasFeImage)} prims=[${(flt.primitives || []).join(',')}]`,
      );
    }
  }

  if (nodes.length > 0) {
    out.push(`\nSemantic Nodes (${nodes.length}) [${prov['structure.nodes'] || 'measured'}]:`);
    for (const n of nodes.slice(0, 24)) {
      const r = n.rect || {};
      const aria = [
        n.role ? `role=${n.role}` : null,
        n.ariaSelected != null ? `sel=${n.ariaSelected}` : null,
        n.ariaExpanded != null ? `exp=${n.ariaExpanded}` : null,
        n.ariaPressed != null ? `prs=${n.ariaPressed}` : null,
      ]
        .filter(Boolean)
        .join(' ');
      const txt = n.text ? ` "${String(n.text).slice(0, 36)}"` : '';
      out.push(`  - <${n.tag || 'div'}> ${Math.round(r.w ?? r.width ?? 0)}x${Math.round(r.h ?? r.height ?? 0)}${aria ? ` [${aria}]` : ''}${txt}`);
    }
  }

  const trajs = ir.kinematics?.trajectories || [];
  if (trajs.length > 0) {
    out.push(`\nTrajectories (${trajs.length}):`);
    for (const tr of trajs.slice(0, 6)) {
      out.push(
        `  - ${tr.id || 'obj'}: ${tr.shape || 'unknown'} ${tr.width ?? '?'}x${tr.height ?? '?'} (${tr.startX ?? 0},${tr.startY ?? 0})->(${tr.endX ?? 0},${tr.endY ?? 0}) kfs=${(tr.keyframes || []).length}`,
      );
    }
  }

  emitLines(out);
  process.exit(0);
}

if (cmd === 'graph') {
  if (!existsSync(join(urlDir, 'forensics.json'))) {
    if (asJson) emitJson({ found: false });
    else console.log('No URL forensics found. Run capture-url.mjs first.');
    process.exit(0);
  }
  const f = await readJson(join(urlDir, 'forensics.json'));
  const passes = f.targetRenderGraph?.passes || f.renderGraph?.passes || [];
  const causality = Object.entries(f.uniformCausality || {});
  if (asJson) {
    emitJson({
      url: f.url,
      passes,
      uniformCausality: f.uniformCausality || {},
      shaders: f.targetShaders || f.shaders || [],
      webgpuShaders: f.webgpuShaders || [],
      textures: f.textures || [],
    });
    process.exit(0);
  }
  const out = [
    `# GPU Render-Pass DAG & Uniform Causality (${f.url || 'n/a'})`,
    `Passes: ${passes.length} | GLSL: ${(f.shaders || []).length} | TargetGLSL: ${(f.targetShaders || f.shaders || []).length} | WGSL: ${(f.webgpuShaders || []).length} | Textures: ${(f.textures || []).length}`,
  ];
  if (passes.length) {
    out.push('\nRender Passes (2-frame capture):');
    for (const p of passes.slice(0, 12)) {
      const texList = (p.textures || []).map((t) => `u${t.unit}:${t.id}`).join(',');
      out.push(`  - #${p.index} ${p.call}(${p.count}) prog=${p.programId} frag=${p.fragmentFile || 'n/a'} -> ${p.target}${texList ? ` [${texList}]` : ''}`);
    }
  }
  if (causality.length) {
    out.push('\nUniform Causality Table:');
    for (const [name, info] of causality.slice(0, 22)) {
      const detail =
        info?.binding === 'clock'
          ? `rate=${info.rate}/s`
          : info?.value !== undefined
            ? `val=${JSON.stringify(info.value)}`
            : info?.sample !== undefined
              ? `sample=${JSON.stringify(info.sample)}`
              : '';
      out.push(`  - ${name.padEnd(20)} ${String(info?.binding || 'unknown').padEnd(18)} ${detail}`);
    }
  }
  if ((f.textures || []).length) {
    out.push('\nCaptured Small Textures:');
    for (const t of f.textures.slice(0, 10)) out.push(`  - ${t.texId} (${t.width}x${t.height}) -> ${urlDir}/${t.file}`);
  }
  emitLines(out);
  process.exit(0);
}

if (cmd === 'summary') {
  const data = { version: '3.0', dir: uuiDir };
  const out = ['# unmake-ui v3.0 Summary'];

  if (existsSync(irPath)) {
    const ir = await readJson(irPath);
    data.ir = ir;
    const strat = ir.strategy || {};
    const provCount = Object.values(ir.provenance || {}).reduce((acc, v) => {
      acc[v] = (acc[v] || 0) + 1;
      return acc;
    }, {});
    const provTagStr = Object.entries(provCount)
      .map(([k, v]) => `[${k}:${v}]`)
      .join(' ');
    out.push(
      `Component IR v${ir.version || '?'}: ${ir.name || 'Unnamed'} | archetype=${ir.archetype || 'n/a'} | strategy=${strat.primary || 'n/a'}/${strat.renderMode || ir.optics?.renderMode || 'n/a'}`,
    );
    out.push(
      `  Geometry: ${ir.geometry?.width ?? '?'}x${ir.geometry?.height ?? '?'}px r=${ir.geometry?.radius ?? '?'}px n=${ir.geometry?.squircleN ?? '?'} | controls=${(ir.structure?.controls || []).length} | trajectories=${(ir.kinematics?.trajectories || []).length}`,
    );
    if (provTagStr) out.push(`  Provenance: ${provTagStr}`);
    if (Array.isArray(strat.limitations) && strat.limitations.length > 0) {
      out.push(`  Limitations: ${strat.limitations.slice(0, 3).join('; ')}`);
    }
    if (ir.autotune?.ran || ir.autotune?.reason) {
      out.push(
        `  Autotune: ran=${Boolean(ir.autotune.ran)} kept=${Boolean(ir.autotune.keptResult)} loss=${ir.autotune.lossBefore ?? 'n/a'}->${ir.autotune.lossAfter ?? 'n/a'}${ir.autotune.reason ? ` (${ir.autotune.reason})` : ''}`,
      );
    }
  }

  if (existsSync(join(urlDir, 'blueprint.json'))) {
    const bp = await readJson(join(urlDir, 'blueprint.json'));
    const mat = existsSync(join(urlDir, 'material.json')) ? await readJson(join(urlDir, 'material.json')) : null;
    const f = existsSync(join(urlDir, 'forensics.json')) ? await readJson(join(urlDir, 'forensics.json')) : null;
    data.url = { blueprint: bp, material: mat, forensics: f };
    out.push(`URL source: ${f?.url || bp.title || 'n/a'}`);
    out.push(
      `  Root: ${bp.root?.selector || 'n/a'} (${bp.root?.rect?.width ?? '?'}x${bp.root?.rect?.height ?? '?'}px) | elements=${(bp.elements || []).length}`,
    );
    if (mat) {
      out.push(
        `  Material: ${mat.materialHint || 'n/a'} | webgl=${Boolean(mat.hasWebGL)} | passes=${mat.renderPassCount ?? 0} | svgDisp=${Boolean(mat.hasSvgDisplacement)} | pointer=${Boolean(mat.pointerReactive)} | drag=${Boolean(mat.draggable)}`,
      );
    }
    if (f) {
      out.push(
        `  Forensics: shaders=${(f.shaders || []).length} | wgsl=${(f.webgpuShaders || []).length} | uniforms=${(f.uniforms || []).length} | svgFilters=${(f.svgFilters || []).length} | handlers=${(f.eventHandlers || []).length}`,
      );
    }
  }

  if (existsSync(join(videoDir, 'scene.json'))) {
    const sc = await readJson(join(videoDir, 'scene.json'));
    const mat = existsSync(join(videoDir, 'material.json')) ? await readJson(join(videoDir, 'material.json')) : null;
    const cur = existsSync(join(videoDir, 'curves.json')) ? await readJson(join(videoDir, 'curves.json')) : null;
    const lay = existsSync(join(videoDir, 'layers.json')) ? await readJson(join(videoDir, 'layers.json')) : null;
    data.video = { scene: sc, material: mat, curves: cur, layers: lay };
    out.push(`Video/GIF source: ${sc.source || 'n/a'}`);
    out.push(
      `  Clip: ${sc.width ?? '?'}x${sc.height ?? '?'} | frames=${(sc.frames || []).length} | duration=${sc.duration_s ?? '?'}s | keyEvents=${(sc.events || []).slice(0, 6).join(',') || 'none'}`,
    );
    if (mat) {
      out.push(
        `  Material: ${mat.material_hint || 'n/a'} | glassDispersionPx=${mat.glass?.chromatic_dispersion_px ?? 'n/a'} | metalContrast=${mat.metal?.contrast_p95_p5 ?? 'n/a'}`,
      );
    }
    if (lay?.squircle_fit) {
      out.push(
        `  Contour: ${lay.squircle_fit.width}x${lay.squircle_fit.height} r=${lay.squircle_fit.radius} squircleN=${lay.squircle_fit.squircle_n}`,
      );
    }
    if (cur?.best_overall) {
      out.push(`  Top curve: ${cur.best_overall.field} -> ${cur.best_overall.model} (RMSE=${cur.best_overall.rmse})`);
    }
  }

  if (existsSync(join(verifyDir, 'report.json'))) {
    const v = await readJson(join(verifyDir, 'report.json'));
    data.verify = v;
    const errTotal = (v.consoleErrors?.length || 0) + (v.pageErrors?.length || 0);
    out.push(
      `Verification: verdict=${v.verdict || 'n/a'} | previewHealth=${v.previewHealth || v.health?.status || 'n/a'} | meanMAE=${v.meanMae ?? 'n/a'} | fgMAE=${v.meanForegroundMae ?? 'n/a'} | mismatch=${v.meanMismatchPercent ?? 'n/a'}% | errors=${errTotal}`,
    );
    if (v.compileCheck?.ran) {
      out.push(`  TypeScript: passed=${v.compileCheck.passed} (errors=${v.compileCheck.errorCount})`);
    }
  }

  if (asJson) {
    emitJson(data);
    process.exit(0);
  }
  if (out.length === 1) {
    out.push(`No artifacts found in ${uuiDir}/. Run capture-url.mjs or analyze-video.py first.`);
  } else {
    out.push(
      '\nQuery: inspect.mjs ir | structure | graph | style | shaders [idx] | layers | svg-filters | handlers | motion | material | curves | warp | diff',
    );
  }
  emitLines(out);
  process.exit(0);
}

if (cmd === 'style') {
  if (!existsSync(join(urlDir, 'blueprint.json'))) {
    if (asJson) emitJson({ found: false });
    else console.log('No URL blueprint found. Run capture-url.mjs first.');
    process.exit(0);
  }
  const bp = await readJson(join(urlDir, 'blueprint.json'));
  const tok = existsSync(join(urlDir, 'tokens.json')) ? await readJson(join(urlDir, 'tokens.json')) : {};
  if (asJson) {
    emitJson({ blueprint: bp, tokens: tok });
    process.exit(0);
  }
  const out = [
    `# Component Style Blueprint (${bp.root?.selector || 'n/a'})`,
    `Box: ${bp.root?.rect?.width ?? '?'}x${bp.root?.rect?.height ?? '?'}px | pageBg=${tok.pageBackground || 'n/a'}`,
    `Backgrounds: ${(tok.backgrounds || []).slice(0, 6).map((c) => `${c.value}(${c.count})`).join(', ') || 'none'}`,
    `Text colors: ${(tok.textColors || []).slice(0, 6).map((c) => `${c.value}(${c.count})`).join(', ') || 'none'}`,
    `Radii: ${(tok.radii || []).slice(0, 5).map((r) => r.value).join(', ') || 'none'}`,
    `Filters: ${(tok.filters || []).join(' | ') || 'none'}`,
    `BackdropFilters: ${(tok.backdropFilters || []).join(' | ') || 'none'}`,
  ];
  if (tok.shadows?.length) out.push(`Shadows: ${tok.shadows.slice(0, 3).map((s) => s.value).join(' ; ')}`);
  if (tok.cssKeyframes?.length) out.push(`@keyframes: ${tok.cssKeyframes.map((k) => k.name).join(', ')}`);
  if (tok.cssProperties?.length) out.push(`@property: ${tok.cssProperties.map((p) => `${p.name}(${p.syntax})`).join(', ')}`);
  if (tok.typography?.length) {
    out.push('\nTypography:');
    for (const t of tok.typography.slice(0, 6)) {
      out.push(`  - ${t.tag} ${t.fontFamily} ${t.fontSize}/${t.lineHeight} w${t.fontWeight} ("${t.sample}")`);
    }
  }
  const vars = Object.entries(tok.cssVariables || {});
  if (vars.length) {
    out.push(`\nCSS Variables (${vars.length}):`);
    for (const [k, v] of vars.slice(0, 10)) out.push(`  ${k}: ${v}`);
  }
  out.push('\nElements:');
  for (const el of (bp.elements || []).slice(0, 18)) {
    const st = el.styles || {};
    const bits = [
      el.tag,
      `${Math.round(el.rect?.width ?? 0)}x${Math.round(el.rect?.height ?? 0)}`,
      st.display === 'flex' ? `flex(${st.flexDirection})` : st.display === 'grid' ? `grid(${st.gridTemplateColumns})` : null,
      rgbToHex(st.backgroundColor) ? `bg=${rgbToHex(st.backgroundColor)}` : null,
      st.borderRadius ? `r=${st.borderRadius}` : null,
      st.backdropFilter ? `backdrop=${st.backdropFilter.slice(0, 36)}` : null,
      st.filter ? `filter=${st.filter.slice(0, 36)}` : null,
      el.text ? `${normalizeFontFamily(st.fontFamily)} ${st.fontSize}` : null,
    ].filter(Boolean);
    out.push(`  - ${bits.join(' | ')}${el.text ? ` "${String(el.text).slice(0, 38)}"` : ''}`);
  }
  emitLines(out);
  process.exit(0);
}

if (cmd === 'shaders') {
  if (!existsSync(join(urlDir, 'forensics.json'))) {
    if (asJson) emitJson({ found: false });
    else console.log('No URL forensics found. Run capture-url.mjs first.');
    process.exit(0);
  }
  const f = await readJson(join(urlDir, 'forensics.json'));
  const allShaders = [
    ...(f.shaders || []).map((sh) => ({ ...sh, lang: 'glsl' })),
    ...(f.webgpuShaders || []).map((sh) => ({ ...sh, lang: 'wgsl' })),
  ];

  if (subArg !== undefined) {
    const idx = Number(subArg);
    if (!Number.isInteger(idx) || idx < 0 || idx >= allShaders.length) {
      fail(`shader index "${subArg}" out of range (0..${Math.max(0, allShaders.length - 1)}, total=${allShaders.length})`);
    }
    const sh = allShaders[idx];
    const relFile = sh.cleanFile || sh.file;
    const source = relFile ? await safeReadContainedText(urlDir, relFile) : null;
    if (asJson) {
      emitJson({ index: idx, shader: sh, file: relFile, source });
      process.exit(0);
    }
    const out = [
      `# Shader [${idx}] — ${sh.api || sh.lang}/${sh.kind || 'module'} (${relFile || 'n/a'})`,
      `Lines: ${sh.cleanLines || sh.lines || (source ? source.split('\n').length : 0)} | Uniforms: ${(f.uniforms || []).slice(0, 12).join(', ') || 'none'}`,
    ];
    if (source) {
      out.push('\nSource:');
      for (const line of source.split('\n').slice(0, 68)) out.push(line);
    } else {
      out.push('Shader source file not found on disk.');
    }
    emitLines(out);
    process.exit(0);
  }

  if (asJson) {
    emitJson({
      url: f.url,
      libraries: f.libraries || [],
      canvases: f.canvases || [],
      webglContexts: f.webglContexts || [],
      clearColors: f.clearColors || [],
      uniforms: f.uniforms || [],
      uniformSamples: f.uniformSamples || {},
      shaders: f.shaders || [],
      webgpuShaders: f.webgpuShaders || [],
    });
    process.exit(0);
  }

  const out = [
    `# WebGL / WebGPU Shaders (${f.url || 'n/a'})`,
    `Libraries: ${(f.libraries || []).join(', ') || 'none'}`,
    `Canvases: ${(f.canvases || []).length} | WebGL: ${(f.webglContexts || []).length} | GLSL: ${(f.shaders || []).length} | WGSL: ${(f.webgpuShaders || []).length}`,
    `ClearColors: ${(f.clearColors || []).join('; ') || 'none'}`,
    `Uniforms (${(f.uniforms || []).length}): ${(f.uniforms || []).slice(0, 24).join(', ') || 'none'}`,
  ];
  const samples = Object.entries(f.uniformSamples || {});
  if (samples.length) {
    out.push('\nSampled Uniform Values:');
    for (const [k, v] of samples.slice(0, 14)) out.push(`  - ${k} = ${JSON.stringify(v)}`);
  }
  if (allShaders.length) {
    out.push('\nCaptured Shaders (inspect with: inspect.mjs shaders <idx>):');
    allShaders.forEach((sh, idx) => {
      out.push(
        `  - [${idx}] [${sh.api || sh.lang}/${sh.kind || 'module'}] ${urlDir}/${sh.cleanFile || sh.file} (${sh.cleanLines || sh.lines || '?'} clean / ${sh.lines || '?'} raw lines)`,
      );
    });
  }
  emitLines(out);
  process.exit(0);
}

if (cmd === 'layers') {
  const layPath = join(videoDir, 'layers.json');
  const bpPath = join(urlDir, 'blueprint.json');
  const videoLayers = existsSync(layPath) ? await readJson(layPath) : null;
  const urlBp = existsSync(bpPath) ? await readJson(bpPath) : null;
  const ir = existsSync(irPath) ? await readJson(irPath) : null;

  if (asJson) {
    emitJson({
      videoLayers,
      irPasses: ir?.passes || [],
      irTrajectories: ir?.kinematics?.trajectories || [],
      urlLayers: urlBp
        ? (urlBp.elements || [])
            .filter((e) => e.styles?.zIndex && e.styles.zIndex !== 'auto')
            .slice(0, 20)
        : [],
    });
    process.exit(0);
  }

  const out = ['# Layers & Foreground Separation'];
  if (videoLayers) {
    out.push('Video/GIF Layers:');
    if (videoLayers.squircle_fit) {
      const sq = videoLayers.squircle_fit;
      out.push(`  - Contour fit: ${sq.width}x${sq.height}px r=${sq.radius}px squircleN=${sq.squircle_n} iou=${sq.iou ?? 'n/a'}`);
    }
    if (videoLayers.background_color || videoLayers.clean_bg) {
      out.push(`  - Background: color=${videoLayers.background_color || 'n/a'} cleanBg=${videoLayers.clean_bg || 'n/a'}`);
    }
    if (Array.isArray(videoLayers.objects) && videoLayers.objects.length > 0) {
      out.push(`  - Tracked objects (${videoLayers.objects.length}):`);
      for (const obj of videoLayers.objects.slice(0, 12)) {
        out.push(`      #${obj.id ?? '?'} ${obj.shape || obj.label || 'blob'} bbox=${JSON.stringify(obj.bbox || obj.rect || {})}`);
      }
    }
  }
  if (ir?.passes?.length) {
    out.push('\nIR Render Passes:');
    for (const p of ir.passes.slice(0, 10)) {
      out.push(`  - ${p.id} [${p.kind}] -> ${p.output}${p.fragmentFile ? ` (${p.fragmentFile})` : ''}`);
    }
  }
  if (urlBp?.elements?.length) {
    const layered = urlBp.elements.filter(
      (e) =>
        (e.styles?.position && e.styles.position !== 'static') ||
        (e.styles?.zIndex && e.styles.zIndex !== 'auto') ||
        e.styles?.backdropFilter,
    );
    if (layered.length) {
      out.push(`\nURL Positioned / Layered Elements (${layered.length}):`);
      for (const el of layered.slice(0, 14)) {
        out.push(
          `  - <${el.tag}> pos=${el.styles?.position || 'static'} z=${el.styles?.zIndex || 'auto'} ${Math.round(el.rect?.width ?? 0)}x${Math.round(el.rect?.height ?? 0)}${el.text ? ` "${String(el.text).slice(0, 28)}"` : ''}`,
        );
      }
    }
  }
  if (out.length === 1) out.push('No layer artifacts found.');
  emitLines(out);
  process.exit(0);
}

if (cmd === 'svg-filters') {
  if (!existsSync(join(urlDir, 'forensics.json'))) {
    if (asJson) emitJson({ found: false });
    else console.log('No URL forensics found. Run capture-url.mjs first.');
    process.exit(0);
  }
  const f = await readJson(join(urlDir, 'forensics.json'));
  const filters = f.svgFilters || [];
  if (asJson) {
    emitJson({ count: filters.length, svgFilters: filters });
    process.exit(0);
  }
  const out = [`# SVG Filter Chains (${filters.length})`];
  for (const flt of filters) {
    out.push(`\nFilter #${flt.id || '(anonymous)'} -> ${urlDir}/${flt.file || 'n/a'}`);
    for (const p of flt.primitives || []) {
      const attrs = Object.entries(p.attrs || {})
        .slice(0, 8)
        .map(([k, v]) => `${k}=${v}`)
        .join(' ');
      out.push(`  - <${p.tag}> ${attrs}`);
    }
  }
  if (filters.length === 0) out.push('None detected in DOM.');
  emitLines(out);
  process.exit(0);
}

if (cmd === 'handlers') {
  if (!existsSync(join(urlDir, 'forensics.json'))) {
    if (asJson) emitJson({ found: false });
    else console.log('No URL forensics found. Run capture-url.mjs first.');
    process.exit(0);
  }
  const f = await readJson(join(urlDir, 'forensics.json'));
  const handlers = f.eventHandlers || [];

  let previewSource = null;
  let previewHandler = null;
  if (subArg !== undefined) {
    const rawIdx = Number(subArg);
    // Support both 0-based and 1-based indexing gracefully when valid
    const idx = Number.isInteger(rawIdx) ? (rawIdx >= 1 && rawIdx <= handlers.length ? rawIdx - 1 : rawIdx) : -1;
    if (idx < 0 || idx >= handlers.length) {
      fail(`handler index "${subArg}" out of range (total=${handlers.length})`);
    }
    previewHandler = handlers[idx];
    if (previewHandler?.file) {
      previewSource = await safeReadContainedText(urlDir, previewHandler.file);
    }
  }

  if (asJson) {
    emitJson({ count: handlers.length, eventHandlers: handlers, preview: previewHandler ? { handler: previewHandler, source: previewSource } : null });
    process.exit(0);
  }

  const out = [`# CDP Event Handlers (${handlers.length})`];
  handlers.slice(0, 20).forEach((h, i) => {
    out.push(
      `  - [${i + 1}] ${h.event} on <${h.element?.tag || 'el'}${h.element?.id ? '#' + h.element.id : ''}> @ ${h.scriptUrl || 'inline'}:${h.line ?? 0} -> ${urlDir}/${h.file || 'n/a'}`,
    );
  });
  if (previewSource) {
    out.push('\nPreview:');
    for (const line of previewSource.split('\n').slice(0, 40)) out.push(line);
  }
  emitLines(out);
  process.exit(0);
}

if (cmd === 'motion') {
  const probe = existsSync(join(urlDir, 'probe.json')) ? await readJson(join(urlDir, 'probe.json')) : null;
  const motion = existsSync(join(videoDir, 'motion.json')) ? await readJson(join(videoDir, 'motion.json')) : null;
  const ir = existsSync(irPath) ? await readJson(irPath) : null;

  if (asJson) {
    emitJson({ urlProbe: probe, videoMotion: motion, irKinematics: ir?.kinematics || null });
    process.exit(0);
  }

  const out = ['# Motion & Interactions'];
  if (probe) {
    out.push('URL Probe:');
    for (const h of probe.hover || []) out.push(`  - Hover ${h.selector}: changed=${h.changed} ${h.changed ? JSON.stringify(h.changes).slice(0, 120) : ''}`);
    for (const pr of probe.press || []) out.push(`  - Press ${pr.selector}: changed=${pr.changed} ${pr.changed ? JSON.stringify(pr.changes).slice(0, 120) : ''}`);
    for (const sw of probe.pointerSweep || []) out.push(`  - PointerSweep ${sw.selector}: transform=${sw.transformVaries}, cssVars=${sw.cssVarsVary}, pixels=${sw.pixelsVary}`);
    if (probe.drag) out.push(`  - Drag ${probe.drag.selector}: moved=${probe.drag.moved}, pixelsChanged=${probe.drag.pixelsChanged}`);
    if (probe.animations?.length) {
      out.push(`  - Web Animations (${probe.animations.length}):`);
      for (const a of probe.animations.slice(0, 6)) {
        out.push(`      ${a.name} (${a.durationMs}ms, ${a.easing}, iter=${a.iterations}, kfs=${a.keyframes?.length || 0})`);
      }
    }
    if (probe.widgets?.length) {
      out.push(`  - Interactive controls: ${probe.widgets.map((w) => `${w.label || w.tag}(${w.responded ? 'ok' : 'static'})`).join(', ')}`);
    }
  }
  if (motion) {
    out.push('\nVideo Motion:');
    out.push(`  - Frames: ${motion.frames} | ROI: ${JSON.stringify(motion.roi)} | activeRange: [${motion.active_range?.start_t}s..${motion.active_range?.end_t}s]`);
    out.push(`  - Centroid span: dx=${motion.centroid_span?.dx_px}px, dy=${motion.centroid_span?.dy_px}px | objects=${(motion.objects || []).length}`);
    if (motion.phases?.length) out.push(`  - Phases: ${motion.phases.map((ph) => `${ph.state}[${ph.start_t}..${ph.end_t}s]`).join(', ')}`);
    if (motion.optical_flow) {
      const of = motion.optical_flow;
      out.push(`  - Optical Flow: meanSpeed=${of.mean_speed_px}px, rigid=(${of.rigid_dx},${of.rigid_dy}), curl=${of.curl_mean}, tilt=${of.tilt_score}`);
    }
    if (motion.phase_fit) out.push(`  - Dominant traveling wave: ${motion.phase_fit.hz} Hz (rms=${motion.phase_fit.rms_rad} rad)`);
  }
  if (ir?.kinematics?.trajectories?.length) {
    out.push(`\nIR Trajectories (${ir.kinematics.trajectories.length}):`);
    for (const tr of ir.kinematics.trajectories.slice(0, 6)) {
      out.push(
        `  - ${tr.id}: ${tr.shape} ${tr.width}x${tr.height} (${tr.startX},${tr.startY})->(${tr.endX},${tr.endY}) kfs=${(tr.keyframes || []).length}${tr.fit?.model ? ` fit=${tr.fit.model}(r2=${tr.fit.r2})` : ''}`,
      );
    }
  }
  if (out.length === 1) out.push('No motion artifacts found.');
  emitLines(out);
  process.exit(0);
}

if (cmd === 'material') {
  const urlMat = existsSync(join(urlDir, 'material.json')) ? await readJson(join(urlDir, 'material.json')) : null;
  const vidMat = existsSync(join(videoDir, 'material.json')) ? await readJson(join(videoDir, 'material.json')) : null;
  if (asJson) {
    emitJson({ urlMaterial: urlMat, videoMaterial: vidMat });
    process.exit(0);
  }
  const out = ['# Optical & Material Fingerprint'];
  if (urlMat) {
    out.push(`URL classification: ${urlMat.materialHint || 'n/a'}`);
    out.push(`  - WebGL=${Boolean(urlMat.hasWebGL)} (shaders=${urlMat.shaderCount ?? 0}, uniforms=${urlMat.uniformCount ?? 0}, passes=${urlMat.renderPassCount ?? 0}) | BackdropFilter=${Boolean(urlMat.hasBackdropFilter)}`);
    out.push(`  - SVG Displacement=${Boolean(urlMat.hasSvgDisplacement)} (scales=${JSON.stringify(urlMat.displacementScales || [])}) | Turbulence=${Boolean(urlMat.hasSvgTurbulence)} | ColorMatrix=${Boolean(urlMat.hasSvgColorMatrix)}`);
    out.push(`  - Recommended refs: ${(urlMat.recommendedReferences || []).join(', ') || 'none'}`);
  }
  if (vidMat) {
    out.push(`\nVideo/GIF classification: ${vidMat.material_hint || 'n/a'}`);
    if (vidMat.palette?.length) out.push(`  - Dominant palette: ${vidMat.palette.join(', ')}`);
    if (vidMat.glass) {
      out.push(`  - Glass optics: dispersionPx=${vidMat.glass.chromatic_dispersion_px} (R-G=${vidMat.glass.rg_shift_px}, B-G=${vidMat.glass.bg_shift_px}), bevelExp=${vidMat.glass.bevel_exponent ?? 'n/a'}, rimSpecularRatio=${vidMat.glass.rim_specular_ratio}`);
    }
    if (vidMat.metal) {
      out.push(`  - Metal/Shader: contrast(p95-p5)=${vidMat.metal.contrast_p95_p5}, darkBandFrac=${vidMat.metal.dark_band_fraction}, specularPeakFrac=${vidMat.metal.specular_peak_fraction}, iridescenceScore=${vidMat.metal.iridescence_score}, keyAngle=${vidMat.metal.key_angle_rad ?? 'n/a'}`);
      if (vidMat.metal.dominant_fft_peaks?.length) {
        const pk = vidMat.metal.dominant_fft_peaks[0];
        out.push(`  - Dominant ripple FFT: pitch=${pk.pitch_px}px, fx=${pk.fx}, fy=${pk.fy}, strength=${pk.strength}`);
      }
      if (vidMat.metal.flow_speed_hz !== null && vidMat.metal.flow_speed_hz !== undefined) {
        out.push(`  - Flow / ripple frequency: ${vidMat.metal.flow_speed_hz} Hz`);
      }
    }
    if (vidMat.recommended_references?.length) out.push(`  - Recommended refs: ${vidMat.recommended_references.join(', ')}`);
  }
  if (out.length === 1) out.push('No material artifacts found.');
  emitLines(out);
  process.exit(0);
}

if (cmd === 'curves') {
  if (!existsSync(join(videoDir, 'curves.json'))) {
    if (asJson) emitJson({ found: false });
    else console.log('No video curve fits found. Run analyze-video.py first.');
    process.exit(0);
  }
  const c = await readJson(join(videoDir, 'curves.json'));
  if (asJson) {
    emitJson(c);
    process.exit(0);
  }
  const out = ['# Fitted Motion Curves (BIC-ranked)'];
  for (const [field, fit] of Object.entries(c.fits || {})) {
    const top = fit?.models?.[0];
    if (!top) continue;
    out.push(`\nChannel: ${field} (obs=${fit.observations}, span=${fit.duration_s}s)`);
    for (const m of (fit.models || []).slice(0, 3)) {
      const springHint = m.spring_derived
        ? ` [stiffness=${m.spring_derived.stiffness}, damping=${m.spring_derived.damping}, response=${m.spring_derived.swiftui_response}s, dampingFraction=${m.spring_derived.swiftui_damping_fraction}]`
        : '';
      out.push(`  - ${String(m.name || '').padEnd(13)} BIC=${m.bic} RMSE=${m.rmse} params=${JSON.stringify(m.params)}${springHint}`);
    }
  }
  emitLines(out);
  process.exit(0);
}

if (cmd === 'warp') {
  if (!existsSync(join(videoDir, 'warp.json'))) {
    if (asJson) emitJson({ found: false });
    else console.log('No lens warp measurement found. Run analyze-video.py with --warp-frames <src> <dst> or a moving lens clip.');
    process.exit(0);
  }
  const w = await readJson(join(videoDir, 'warp.json'));
  if (asJson) {
    emitJson(w);
    process.exit(0);
  }
  const out = [
    '# Background Refraction / Lens Warp',
    `Frames: src=${w.source_frame} -> dst=${w.target_frame} | ROI=${JSON.stringify(w.roi)} | matches=${w.matches} | bevelExp=${w.bevel_exponent ?? 'n/a'}`,
  ];
  if (w.best) {
    out.push(`Best model: params=${JSON.stringify(w.best.params)} | valRMSE=${w.best.rmse_px}px`);
    out.push(`MAE improvement: before=${w.before_mae} -> after=${w.after_mae} (validFrac=${w.valid_fraction})`);
  } else {
    out.push('No parametric warp fit (insufficient textured patch matches).');
  }
  emitLines(out);
  process.exit(0);
}

if (cmd === 'diff') {
  if (!existsSync(join(verifyDir, 'report.json'))) {
    if (asJson) emitJson({ found: false });
    else console.log('No verification report found. Run verify.mjs first.');
    process.exit(0);
  }
  const r = await readJson(join(verifyDir, 'report.json'));
  if (asJson) {
    emitJson(r);
    process.exit(0);
  }
  const out = [
    `# Verification Report — ${r.verdict || 'UNKNOWN'}`,
    `Build: ${r.buildUrl || 'n/a'} | previewHealth=${r.previewHealth || r.health?.status || 'n/a'}`,
    `renderAt(t): ${Boolean(r.renderAtSupported)} | framesTested=${r.framesTested ?? 0} | framesVary=${Boolean(r.framesVary)} | sizeMismatches=${r.sizeMismatchCount ?? 0}`,
    `Visual diff: meanMAE=${r.meanMae ?? 'n/a'}/255 | fgMAE=${r.meanForegroundMae ?? 'n/a'}/255 | maxMAE=${r.maxMae ?? 'n/a'}/255 | mismatch=${r.meanMismatchPercent ?? 'n/a'}%`,
    `Health: consoleErrors=${(r.consoleErrors || []).length}, pageErrors=${(r.pageErrors || []).length}, failedReq=${(r.failedRequests || []).length}, externalReq=${(r.externalRequests || []).length}`,
  ];
  if (r.checks) {
    out.push(
      `Checks: ${Object.entries(r.checks)
        .map(([k, v]) => `${k}=${v?.status || 'UNKNOWN'}${v?.substitutions ? '(subs)' : ''}`)
        .join(' | ')}`,
    );
    if (r.observedChecks?.length) out.push(`Observed PASS: ${r.observedChecks.join(', ')}`);
    if (r.skippedChecks?.length) out.push(`Skipped: ${r.skippedChecks.join(', ')}`);
    if (r.unverifiedChecks?.length) out.push(`Unverified: ${r.unverifiedChecks.join(', ')}`);
  }
  const cc = r.compileCheck;
  if (cc) {
    const ccStatus =
      cc.status ||
      (cc.ran ? (cc.passed ? 'PASS' : 'FAIL') : cc.skipped ? 'SKIPPED' : 'NOT_APPLICABLE');
    if (ccStatus === 'FAIL') {
      out.push(
        `TypeScript: FAIL | errors=${cc.errorCount ?? 0}${cc.diagnostics?.[0] ? ` (${String(cc.diagnostics[0]).slice(0, 90)})` : ''}`,
      );
    } else if (ccStatus === 'PASS') {
      out.push(`TypeScript: PASS | files=${(cc.filesChecked || []).length} | errors=0`);
    } else {
      out.push(`TypeScript: ${ccStatus}${cc.reason ? ` (${String(cc.reason).slice(0, 90)})` : ''}`);
    }
  }
  if (r.previewConsistency) {
    out.push(
      `Preview consistency: ${r.previewConsistency.status || 'UNKNOWN'}${r.previewConsistency.details ? ` — ${String(r.previewConsistency.details).slice(0, 100)}` : ''}`,
    );
  }
  if (r.diagnostics) {
    const d = r.diagnostics;
    const z = d.zones || {};
    const bs = d.boxShift || {};
    const rb = d.rimLumaBias || {};
    out.push(`Zones: IoU=${d.silhouetteIoU ?? 'null'} | shift=(${bs.dx ?? 0},${bs.dy ?? 0})px | bg=${z.backgroundMae ?? 0} | interior=${z.interiorMae ?? 0} | bevel=${z.bevelMae ?? 0} | rim=${z.rimMae ?? 0}`);
    out.push(`Optics delta: lumaBias=${d.lumaBias ?? 0} | contrastDelta=${d.contrastDelta ?? 0} | chromaRimDelta=${d.chromaticFringeDelta ?? 0} | rimBias(TL/TR/BL/BR)=${rb.topLeft ?? 0}/${rb.topRight ?? 0}/${rb.bottomLeft ?? 0}/${rb.bottomRight ?? 0}`);
  }
  if (r.nextFixes?.length) {
    out.push('\nActionable Next Fixes:');
    for (let i = 0; i < r.nextFixes.length; i += 1) out.push(`  ${i + 1}. ${r.nextFixes[i]}`);
  }
  if (r.liveAudit) {
    const la = r.liveAudit;
    out.push(
      `Live audit: hover=${la.hoverPixelsChanged}, press=${la.pressPixelsChanged}, sweep=${la.pointerSweepReacts}, drag=${la.dragPixelsChanged}, reducedMotion=${la.reducedMotionSupported}`,
    );
    out.push(
      `Controls: detected=[${(la.controlsDetected || []).join(',') || 'none'}] | kbdTested=${Boolean(la.keyboardTested)} | kbdPassed=${la.keyboardPassed ?? 'n/a'} | svgIdsUnique=${la.svgIdUnique ?? true}`,
    );
  }
  const functionalAudits = [
    ['accordion', r.accordionAudit],
    ['stepper', r.stepperAudit],
    ['checkbox', r.checkboxAudit],
    ['radio', r.radioAudit],
    ['dropdown', r.dropdownAudit],
    ['pointer', r.pointerAudit],
  ].filter(([, audit]) => audit);
  if (functionalAudits.length > 0) {
    out.push(
      `Functional audits: ${functionalAudits
        .map(
          ([name, audit]) =>
            `${name}=${audit.passed ? 'PASS' : 'FAIL'}${audit.failures?.[0] ? ` (${String(audit.failures[0]).slice(0, 80)})` : ''}`,
        )
        .join(' | ')}`,
    );
  }
  if (r.observedChecks || r.skippedChecks || r.unverifiedChecks) {
    out.push(
      `Evidence: observed=${(r.observedChecks || []).length} skipped=[${(r.skippedChecks || []).join(',') || '-'}] unverified=[${(r.unverifiedChecks || []).join(',') || '-'}]`,
    );
  }
  if (r.blockers?.length) out.push(`Blockers: ${r.blockers.slice(0, 4).join('; ')}`);
  if (r.frames?.length) {
    out.push('\nFrames:');
    for (const f of r.frames.slice(0, 8)) {
      out.push(`  - [${f.index}] ${f.label}: mismatch=${f.mismatchPercent ?? 'n/a'}% MAE=${f.mae ?? 'n/a'} fgMAE=${f.foregroundMae ?? 'n/a'} sizeMismatch=${Boolean(f.sizeMismatch)}`);
    }
  }
  emitLines(out);
  process.exit(0);
}

fail(`unknown command "${cmd}". Run: node inspect.mjs --help`);
