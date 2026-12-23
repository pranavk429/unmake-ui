#!/usr/bin/env node
// Anti-Context-Rot Query CLI for unmake-ui v2.0 (by Pranav / @pranavk429).
// Returns compact <=80-line slices from .uui/ so both strong-vision and non-frontier/weak-vision
// models get exact numeric specs, IR summaries, GPU render graphs, and ranked repair diagnostics.
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { readJson } from './lib/common.mjs';
import { formatIrSummary } from './lib/ir.mjs';
import { normalizeFontFamily, rgbToHex } from './lib/style-utils.mjs';

const args = process.argv.slice(2);
const cmd = args[0] || 'help';
const uuiDir = (() => {
  const idx = args.indexOf('--dir');
  return idx >= 0 ? args[idx + 1] : '.uui';
})();

const HELP = `Usage: node inspect.mjs <command> [options] [--dir .uui]

Compact query CLI (<=80 lines per call) over .uui/ artifacts:
  summary        Overview of captured URL and/or video/GIF sources + IR + verification
  ir             Unified .uui/component.ir.json summary (geometry, optics, kinematics, autotune)
  graph          GPU Render-Pass DAG, Uniform Causality Table, WebGPU shaders, textures
  style          Component geometry, computed styles, palette, radii, shadows, filters, @keyframes
  shaders        Captured raw & de-bloated WebGL/GLSL/WGSL shaders, uniforms, live samples
  svg-filters    Captured SVG <filter> chains (feDisplacementMap, feTurbulence, feColorMatrix)
  handlers       CDP DOMDebugger.getEventListeners handler slice index
  motion         URL interaction probes (hover, press, sweep, drag, WAAPI) + video phases/flow
  material       Optical & material fingerprint (glass dispersion/rim, metal FFT/bands/palette)
  curves         Video/GIF BIC-ranked motion curves (spring stiffness/damping vs cubic-bezier)
  warp           Video/GIF background lens-refraction warp parameters & bevel dome exponent
  diff           Semantic zone-decomposed verification report + ranked nextFixes[]
`;

if (cmd === 'help' || cmd === '-h' || cmd === '--help') {
  console.log(HELP);
  process.exit(0);
}

const urlDir = join(uuiDir, 'url');
const videoDir = join(uuiDir, 'video');
const verifyDir = join(uuiDir, 'verify');
const irPath = join(uuiDir, 'component.ir.json');

const emitLines = (lines) => {
  const clipped = lines.slice(0, 78);
  if (lines.length > 78) clipped.push(`... (${lines.length - 78} more lines in ${uuiDir}/)`);
  console.log(clipped.join('\n'));
};

if (cmd === 'ir') {
  if (!existsSync(irPath)) {
    console.log(`No component IR found at ${irPath}. Run capture-url.mjs or analyze-video.py first.`);
    process.exit(0);
  }
  const ir = await readJson(irPath);
  emitLines(formatIrSummary(ir).split('\n'));
  process.exit(0);
}

if (cmd === 'graph') {
  if (!existsSync(join(urlDir, 'forensics.json'))) {
    console.log('No URL forensics found. Run capture-url.mjs first.');
    process.exit(0);
  }
  const f = await readJson(join(urlDir, 'forensics.json'));
  const passes = f.renderGraph?.passes || [];
  const causality = Object.entries(f.uniformCausality || {});
  const out = [
    `# GPU Render-Pass DAG & Uniform Causality (${f.url})`,
    `Passes: ${passes.length} | GLSL: ${f.shaders.length} | WGSL: ${(f.webgpuShaders || []).length} | Static Textures: ${(f.textures || []).length}`,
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
        info.binding === 'clock'
          ? `rate=${info.rate}/s`
          : info.value !== undefined
            ? `val=${JSON.stringify(info.value)}`
            : info.sample !== undefined
              ? `sample=${JSON.stringify(info.sample)}`
              : '';
      out.push(`  - ${name.padEnd(20)} ${info.binding.padEnd(18)} ${detail}`);
    }
  }
  if ((f.textures || []).length) {
    out.push('\nCaptured Small Textures:');
    for (const t of f.textures) out.push(`  - ${t.texId} (${t.width}x${t.height}) -> ${urlDir}/${t.file}`);
  }
  emitLines(out);
  process.exit(0);
}

if (cmd === 'summary') {
  const out = ['# unmake-ui v2.0 Summary'];
  if (existsSync(irPath)) {
    const ir = await readJson(irPath);
    out.push(`Component IR: ${ir.name} | archetype=${ir.archetype} | ${ir.geometry.width}x${ir.geometry.height}px r=${ir.geometry.radius}px n=${ir.geometry.squircleN}`);
    if (ir.autotune?.ran) out.push(`  Autotune: loss ${ir.autotune.lossBefore} -> ${ir.autotune.lossAfter} (${ir.autotune.evals} evals, ${ir.autotune.elapsedMs}ms)`);
  }
  if (existsSync(join(urlDir, 'blueprint.json'))) {
    const bp = await readJson(join(urlDir, 'blueprint.json'));
    const mat = existsSync(join(urlDir, 'material.json')) ? await readJson(join(urlDir, 'material.json')) : null;
    const f = existsSync(join(urlDir, 'forensics.json')) ? await readJson(join(urlDir, 'forensics.json')) : null;
    out.push(`URL source: ${f?.url || bp.title}`);
    out.push(`  Root: ${bp.root.selector} (${bp.root.rect.width}x${bp.root.rect.height}px) | elements=${bp.elements.length}`);
    if (mat) out.push(`  Material: ${mat.materialHint} | webgl=${mat.hasWebGL} | passes=${mat.renderPassCount ?? 0} | svgDisp=${mat.hasSvgDisplacement} | pointer=${mat.pointerReactive} | drag=${mat.draggable}`);
    if (f) out.push(`  Forensics: shaders=${f.shaders.length} | wgsl=${(f.webgpuShaders || []).length} | uniforms=${f.uniforms.length} | svgFilters=${f.svgFilters.length} | handlers=${f.eventHandlers.length}`);
  }
  if (existsSync(join(videoDir, 'scene.json'))) {
    const sc = await readJson(join(videoDir, 'scene.json'));
    const mat = existsSync(join(videoDir, 'material.json')) ? await readJson(join(videoDir, 'material.json')) : null;
    const cur = existsSync(join(videoDir, 'curves.json')) ? await readJson(join(videoDir, 'curves.json')) : null;
    const lay = existsSync(join(videoDir, 'layers.json')) ? await readJson(join(videoDir, 'layers.json')) : null;
    out.push(`Video/GIF source: ${sc.source}`);
    out.push(`  Clip: ${sc.width}x${sc.height} | frames=${sc.frames.length} | duration=${sc.duration_s}s | keyEvents=${(sc.events || []).slice(0, 6).join(',')}`);
    if (mat) out.push(`  Material: ${mat.material_hint} | glassDispersionPx=${mat.glass?.chromatic_dispersion_px ?? 'n/a'} | metalContrast=${mat.metal?.contrast_p95_p5 ?? 'n/a'}`);
    if (lay?.squircle_fit) out.push(`  Contour: ${lay.squircle_fit.width}x${lay.squircle_fit.height} r=${lay.squircle_fit.radius} squircleN=${lay.squircle_fit.squircle_n}`);
    if (cur?.best_overall) out.push(`  Top curve: ${cur.best_overall.field} -> ${cur.best_overall.model} (RMSE=${cur.best_overall.rmse})`);
  }
  if (existsSync(join(verifyDir, 'report.json'))) {
    const v = await readJson(join(verifyDir, 'report.json'));
    out.push(`Verification: verdict=${v.verdict} | meanMAE=${v.meanMae ?? 'n/a'} | mismatch=${v.meanMismatchPercent ?? 'n/a'}% | errors=${v.consoleErrors.length + v.pageErrors.length}`);
  }
  if (out.length === 1) out.push(`No artifacts found in ${uuiDir}/. Run capture-url.mjs or analyze-video.py first.`);
  else out.push('\nQuery: inspect.mjs ir | graph | style | shaders | svg-filters | handlers | motion | material | curves | warp | diff');
  emitLines(out);
  process.exit(0);
}

if (cmd === 'style') {
  if (!existsSync(join(urlDir, 'blueprint.json'))) {
    console.log('No URL blueprint found. Run capture-url.mjs first.');
    process.exit(0);
  }
  const bp = await readJson(join(urlDir, 'blueprint.json'));
  const tok = await readJson(join(urlDir, 'tokens.json'));
  const out = [
    `# Component Style Blueprint (${bp.root.selector})`,
    `Box: ${bp.root.rect.width}x${bp.root.rect.height}px | pageBg=${tok.pageBackground}`,
    `Backgrounds: ${tok.backgrounds.slice(0, 6).map((c) => `${c.value}(${c.count})`).join(', ') || 'none'}`,
    `Text colors: ${tok.textColors.slice(0, 6).map((c) => `${c.value}(${c.count})`).join(', ') || 'none'}`,
    `Radii: ${tok.radii.slice(0, 5).map((r) => r.value).join(', ') || 'none'}`,
    `Filters: ${tok.filters.join(' | ') || 'none'}`,
    `BackdropFilters: ${tok.backdropFilters.join(' | ') || 'none'}`,
  ];
  if (tok.shadows.length) out.push(`Shadows: ${tok.shadows.slice(0, 3).map((s) => s.value).join(' ; ')}`);
  if (tok.cssKeyframes?.length) out.push(`@keyframes: ${tok.cssKeyframes.map((k) => k.name).join(', ')}`);
  if (tok.cssProperties?.length) out.push(`@property: ${tok.cssProperties.map((p) => `${p.name}(${p.syntax})`).join(', ')}`);
  if (tok.typography.length) {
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
  for (const el of bp.elements.slice(0, 18)) {
    const st = el.styles || {};
    const bits = [
      el.tag,
      `${Math.round(el.rect.width)}x${Math.round(el.rect.height)}`,
      st.display === 'flex' ? `flex(${st.flexDirection})` : st.display === 'grid' ? `grid(${st.gridTemplateColumns})` : null,
      rgbToHex(st.backgroundColor) ? `bg=${rgbToHex(st.backgroundColor)}` : null,
      st.borderRadius ? `r=${st.borderRadius}` : null,
      st.backdropFilter ? `backdrop=${st.backdropFilter.slice(0, 36)}` : null,
      st.filter ? `filter=${st.filter.slice(0, 36)}` : null,
      el.text ? `${normalizeFontFamily(st.fontFamily)} ${st.fontSize}` : null,
    ].filter(Boolean);
    out.push(`  - ${bits.join(' | ')}${el.text ? ` "${el.text.slice(0, 38)}"` : ''}`);
  }
  emitLines(out);
  process.exit(0);
}

if (cmd === 'shaders') {
  if (!existsSync(join(urlDir, 'forensics.json'))) {
    console.log('No URL forensics found. Run capture-url.mjs first.');
    process.exit(0);
  }
  const f = await readJson(join(urlDir, 'forensics.json'));
  const out = [
    `# WebGL / WebGPU Shaders (${f.url})`,
    `Libraries: ${f.libraries.join(', ') || 'none'}`,
    `Canvases: ${f.canvases.length} | WebGL: ${f.webglContexts.length} | GLSL: ${f.shaders.length} | WGSL: ${(f.webgpuShaders || []).length}`,
    `ClearColors: ${f.clearColors.join('; ') || 'none'}`,
    `Uniforms (${f.uniforms.length}): ${f.uniforms.slice(0, 24).join(', ') || 'none'}`,
  ];
  const samples = Object.entries(f.uniformSamples || {});
  if (samples.length) {
    out.push('\nSampled Uniform Values:');
    for (const [k, v] of samples.slice(0, 14)) out.push(`  - ${k} = ${JSON.stringify(v)}`);
  }
  if (f.shaders.length) {
    out.push('\nCaptured GLSL Files (prefer .clean.glsl):');
    for (const sh of f.shaders) {
      out.push(`  - [${sh.api}/${sh.kind}] ${urlDir}/${sh.cleanFile || sh.file} (${sh.cleanLines || sh.lines} clean / ${sh.lines} raw lines)`);
    }
  }
  if ((f.webgpuShaders || []).length) {
    out.push('\nCaptured WGSL Files:');
    for (const sh of f.webgpuShaders) out.push(`  - [webgpu] ${urlDir}/${sh.file} (${sh.lines} lines)`);
  }
  emitLines(out);
  process.exit(0);
}

if (cmd === 'svg-filters') {
  if (!existsSync(join(urlDir, 'forensics.json'))) {
    console.log('No URL forensics found. Run capture-url.mjs first.');
    process.exit(0);
  }
  const f = await readJson(join(urlDir, 'forensics.json'));
  const out = [`# SVG Filter Chains (${f.svgFilters.length})`];
  for (const flt of f.svgFilters) {
    out.push(`\nFilter #${flt.id || '(anonymous)'} -> ${urlDir}/${flt.file}`);
    for (const p of flt.primitives) {
      const attrs = Object.entries(p.attrs || {})
        .slice(0, 8)
        .map(([k, v]) => `${k}=${v}`)
        .join(' ');
      out.push(`  - <${p.tag}> ${attrs}`);
    }
  }
  if (f.svgFilters.length === 0) out.push('None detected in DOM.');
  emitLines(out);
  process.exit(0);
}

if (cmd === 'handlers') {
  if (!existsSync(join(urlDir, 'forensics.json'))) {
    console.log('No URL forensics found. Run capture-url.mjs first.');
    process.exit(0);
  }
  const f = await readJson(join(urlDir, 'forensics.json'));
  const out = [`# CDP Event Handlers (${f.eventHandlers.length})`];
  for (const h of f.eventHandlers.slice(0, 20)) {
    out.push(`  - ${h.event} on <${h.element.tag}${h.element.id ? '#' + h.element.id : ''}> @ ${h.scriptUrl}:${h.line} -> ${urlDir}/${h.file}`);
  }
  const previewIdx = Number(args[1]);
  if (Number.isInteger(previewIdx) && previewIdx >= 1 && f.eventHandlers[previewIdx - 1]?.file) {
    const raw = await readFile(join(urlDir, f.eventHandlers[previewIdx - 1].file), 'utf8');
    out.push('\nPreview:');
    for (const line of raw.split('\n').slice(0, 40)) out.push(line);
  }
  emitLines(out);
  process.exit(0);
}

if (cmd === 'motion') {
  const out = ['# Motion & Interactions'];
  if (existsSync(join(urlDir, 'probe.json'))) {
    const p = await readJson(join(urlDir, 'probe.json'));
    out.push('URL Probe:');
    for (const h of p.hover || []) out.push(`  - Hover ${h.selector}: changed=${h.changed} ${h.changed ? JSON.stringify(h.changes).slice(0, 120) : ''}`);
    for (const pr of p.press || []) out.push(`  - Press ${pr.selector}: changed=${pr.changed} ${pr.changed ? JSON.stringify(pr.changes).slice(0, 120) : ''}`);
    for (const sw of p.pointerSweep || []) out.push(`  - PointerSweep ${sw.selector}: transform=${sw.transformVaries}, cssVars=${sw.cssVarsVary}, pixels=${sw.pixelsVary}`);
    if (p.drag) out.push(`  - Drag ${p.drag.selector}: moved=${p.drag.moved}, pixelsChanged=${p.drag.pixelsChanged}`);
    if (p.animations?.length) {
      out.push(`  - Web Animations (${p.animations.length}):`);
      for (const a of p.animations.slice(0, 6)) {
        out.push(`      ${a.name} (${a.durationMs}ms, ${a.easing}, iter=${a.iterations}, kfs=${a.keyframes?.length || 0})`);
      }
    }
    if (p.widgets?.length) {
      out.push(`  - Interactive controls: ${p.widgets.map((w) => `${w.label || w.tag}(${w.responded ? 'ok' : 'static'})`).join(', ')}`);
    }
  }
  if (existsSync(join(videoDir, 'motion.json'))) {
    const m = await readJson(join(videoDir, 'motion.json'));
    out.push('\nVideo Motion:');
    out.push(`  - Frames: ${m.frames} | ROI: ${JSON.stringify(m.roi)} | activeRange: [${m.active_range?.start_t}s..${m.active_range?.end_t}s]`);
    out.push(`  - Centroid span: dx=${m.centroid_span?.dx_px}px, dy=${m.centroid_span?.dy_px}px | objects=${(m.objects || []).length}`);
    if (m.phases?.length) out.push(`  - Phases: ${m.phases.map((ph) => `${ph.state}[${ph.start_t}..${ph.end_t}s]`).join(', ')}`);
    if (m.optical_flow) {
      const of = m.optical_flow;
      out.push(`  - Optical Flow: meanSpeed=${of.mean_speed_px}px, rigid=(${of.rigid_dx},${of.rigid_dy}), curl=${of.curl_mean}, tilt=${of.tilt_score}`);
    }
    if (m.phase_fit) out.push(`  - Dominant traveling wave: ${m.phase_fit.hz} Hz (rms=${m.phase_fit.rms_rad} rad)`);
  }
  if (out.length === 1) out.push('No motion artifacts found.');
  emitLines(out);
  process.exit(0);
}

if (cmd === 'material') {
  const out = ['# Optical & Material Fingerprint'];
  if (existsSync(join(urlDir, 'material.json'))) {
    const m = await readJson(join(urlDir, 'material.json'));
    out.push(`URL classification: ${m.materialHint}`);
    out.push(`  - WebGL=${m.hasWebGL} (shaders=${m.shaderCount}, uniforms=${m.uniformCount}, passes=${m.renderPassCount ?? 0}) | BackdropFilter=${m.hasBackdropFilter}`);
    out.push(`  - SVG Displacement=${m.hasSvgDisplacement} (scales=${JSON.stringify(m.displacementScales)}) | Turbulence=${m.hasSvgTurbulence} | ColorMatrix=${m.hasSvgColorMatrix}`);
    out.push(`  - Recommended refs: ${m.recommendedReferences.join(', ')}`);
  }
  if (existsSync(join(videoDir, 'material.json'))) {
    const m = await readJson(join(videoDir, 'material.json'));
    out.push(`\nVideo/GIF classification: ${m.material_hint}`);
    if (m.palette?.length) out.push(`  - Dominant palette: ${m.palette.join(', ')}`);
    if (m.glass) {
      out.push(`  - Glass optics: dispersionPx=${m.glass.chromatic_dispersion_px} (R-G=${m.glass.rg_shift_px}, B-G=${m.glass.bg_shift_px}), bevelExp=${m.glass.bevel_exponent ?? 'n/a'}, rimSpecularRatio=${m.glass.rim_specular_ratio}`);
    }
    if (m.metal) {
      out.push(`  - Metal/Shader: contrast(p95-p5)=${m.metal.contrast_p95_p5}, darkBandFrac=${m.metal.dark_band_fraction}, specularPeakFrac=${m.metal.specular_peak_fraction}, iridescenceScore=${m.metal.iridescence_score}, keyAngle=${m.metal.key_angle_rad ?? 'n/a'}`);
      if (m.metal.dominant_fft_peaks?.length) {
        const pk = m.metal.dominant_fft_peaks[0];
        out.push(`  - Dominant ripple FFT: pitch=${pk.pitch_px}px, fx=${pk.fx}, fy=${pk.fy}, strength=${pk.strength}`);
      }
      if (m.metal.flow_speed_hz !== null && m.metal.flow_speed_hz !== undefined) {
        out.push(`  - Flow / ripple frequency: ${m.metal.flow_speed_hz} Hz`);
      }
    }
    if (m.recommended_references?.length) out.push(`  - Recommended refs: ${m.recommended_references.join(', ')}`);
  }
  if (out.length === 1) out.push('No material artifacts found.');
  emitLines(out);
  process.exit(0);
}

if (cmd === 'curves') {
  if (!existsSync(join(videoDir, 'curves.json'))) {
    console.log('No video curve fits found. Run analyze-video.py first.');
    process.exit(0);
  }
  const c = await readJson(join(videoDir, 'curves.json'));
  const out = ['# Fitted Motion Curves (BIC-ranked)'];
  for (const [field, fit] of Object.entries(c.fits || {})) {
    const top = fit.models?.[0];
    if (!top) continue;
    out.push(`\nChannel: ${field} (obs=${fit.observations}, span=${fit.duration_s}s)`);
    for (const m of fit.models.slice(0, 3)) {
      const springHint = m.spring_derived
        ? ` [stiffness=${m.spring_derived.stiffness}, damping=${m.spring_derived.damping}, response=${m.spring_derived.swiftui_response}s, dampingFraction=${m.spring_derived.swiftui_damping_fraction}]`
        : '';
      out.push(`  - ${m.name.padEnd(13)} BIC=${m.bic} RMSE=${m.rmse} params=${JSON.stringify(m.params)}${springHint}`);
    }
  }
  emitLines(out);
  process.exit(0);
}

if (cmd === 'warp') {
  if (!existsSync(join(videoDir, 'warp.json'))) {
    console.log('No lens warp measurement found. Run analyze-video.py with --warp-frames <src> <dst> or a moving lens clip.');
    process.exit(0);
  }
  const w = await readJson(join(videoDir, 'warp.json'));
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
    console.log('No verification report found. Run verify.mjs first.');
    process.exit(0);
  }
  const r = await readJson(join(verifyDir, 'report.json'));
  const out = [
    `# Verification Report — ${r.verdict}`,
    `Build: ${r.buildUrl}`,
    `renderAt(t): ${r.renderAtSupported} | framesTested=${r.framesTested} | framesVary=${r.framesVary}`,
    `Visual diff: meanMAE=${r.meanMae ?? 'n/a'}/255 | maxMAE=${r.maxMae ?? 'n/a'}/255 | meanMismatch=${r.meanMismatchPercent ?? 'n/a'}%`,
    `Health: consoleErrors=${r.consoleErrors.length}, pageErrors=${r.pageErrors.length}, failedReq=${r.failedRequests.length}, externalReq=${r.externalRequests.length}`,
  ];
  if (r.diagnostics) {
    const d = r.diagnostics;
    out.push(`Zones: IoU=${d.silhouetteIoU} | shift=(${d.boxShift.dx},${d.boxShift.dy})px | bg=${d.zones.backgroundMae} | interior=${d.zones.interiorMae} | bevel=${d.zones.bevelMae} | rim=${d.zones.rimMae}`);
    out.push(`Optics delta: lumaBias=${d.lumaBias} | contrastDelta=${d.contrastDelta} | chromaRimDelta=${d.chromaticFringeDelta} | rimBias(TL/TR/BL/BR)=${d.rimLumaBias.topLeft}/${d.rimLumaBias.topRight}/${d.rimLumaBias.bottomLeft}/${d.rimLumaBias.bottomRight}`);
  }
  if (r.nextFixes?.length) {
    out.push('\nActionable Next Fixes:');
    for (let i = 0; i < r.nextFixes.length; i += 1) out.push(`  ${i + 1}. ${r.nextFixes[i]}`);
  }
  if (r.liveAudit) {
    out.push(`Live audit: hover=${r.liveAudit.hoverPixelsChanged}, press=${r.liveAudit.pressPixelsChanged}, sweep=${r.liveAudit.pointerSweepReacts}, drag=${r.liveAudit.dragPixelsChanged}, reducedMotion=${r.liveAudit.reducedMotionSupported}`);
  }
  if (r.blockers?.length) out.push(`Blockers: ${r.blockers.join('; ')}`);
  if (r.frames?.length) {
    out.push('\nFrames:');
    for (const f of r.frames.slice(0, 10)) {
      out.push(`  - [${f.index}] ${f.label}: mismatch=${f.mismatchPercent ?? 'n/a'}% MAE=${f.mae ?? 'n/a'} RMSE=${f.rmse ?? 'n/a'}`);
    }
  }
  emitLines(out);
  process.exit(0);
}

console.error(`unknown command "${cmd}". Run: node inspect.mjs --help`);
process.exit(1);
