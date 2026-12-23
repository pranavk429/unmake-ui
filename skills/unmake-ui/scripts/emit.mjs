#!/usr/bin/env node
// Deterministic Multi-Target Component Compiler for unmake-ui v2.0 (by Pranav / @pranavk429).
// Compiles .uui/component.ir.json into zero-boilerplate, plug-and-play code for:
//   react | html | framer | vue | svelte | swiftui | rn-skia | flutter
// PLUS a standalone preview.html with deterministic window.renderAt(t, params) pre-wired.
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { fail, readJson, slugify } from './lib/common.mjs';
import { createDefaultIr, rgbNormToHex, validateIr } from './lib/ir.mjs';
import { buildArchetypeFragmentShader, FULLSCREEN_VERTEX_GLSL, transpileShader } from './lib/shader-kernels.mjs';

const HELP = `Usage: node emit.mjs [options]

Compiles a typed .uui/component.ir.json into plug-and-play component code + standalone preview.html
with window.renderAt(t, params) and prefers-reduced-motion pre-wired.

Options:
  --ir <path>       Path to IR JSON (default: .uui/component.ir.json)
  --target <fmt>    react | html | framer | vue | svelte | swiftui | rn-skia | flutter (default: react)
  --out <dir>       Output directory (default: ./dist-component)
  --name <Name>     Optional PascalCase override for component name
  -h, --help        Show this help
`;

const { values } = parseArgs({
  options: {
    ir: { type: 'string', default: '.uui/component.ir.json' },
    target: { type: 'string', default: 'react' },
    out: { type: 'string', default: './dist-component' },
    name: { type: 'string' },
    help: { type: 'boolean', short: 'h', default: false },
  },
});

if (values.help) {
  console.log(HELP);
  process.exit(0);
}

const VALID_TARGETS = ['react', 'html', 'framer', 'vue', 'svelte', 'swiftui', 'rn-skia', 'flutter'];
if (!VALID_TARGETS.includes(values.target)) {
  fail(`--target must be one of: ${VALID_TARGETS.join(', ')}`);
}

const irRaw = await readJson(values.ir, 'Component IR');
const ir = createDefaultIr({ ...irRaw, name: values.name || irRaw.name });
const check = validateIr(ir);
if (!check.valid) fail(`Invalid IR: ${check.errors.join('; ')}`);

// Resolve shader source (prefer captured clean GLSL when pass kind is captured-glsl and file exists).
const irDir = dirname(resolve(values.ir));
let fragmentShader = buildArchetypeFragmentShader(
  ir.archetype === 'custom-shader' ? 'liquid-metal' : ir.archetype,
  ir,
);
const customPass = (ir.passes || []).find((p) => p.kind === 'captured-glsl' && p.fragmentFile);
if (customPass) {
  const candidates = [
    resolve(irDir, customPass.fragmentFile),
    resolve(irDir, 'url', customPass.fragmentFile),
    resolve(customPass.fragmentFile),
  ];
  const found = candidates.find((p) => existsSync(p));
  if (found) {
    const raw = await readFile(found, 'utf8');
    if (raw.includes('main')) fragmentShader = raw;
  }
}

const isWebGL = ir.archetype !== 'kinetic-dom' && ir.optics.renderMode !== 'svg-displacement';
const isSvgGlass = ir.archetype === 'liquid-glass' && ir.optics.renderMode === 'svg-displacement';
const tintHex = rgbNormToHex(ir.optics.tint);
const kebabName = slugify(String(ir.name).replace(/([a-z0-9])([A-Z])/g, '$1-$2'), 40);
const outDir = resolve(values.out);
await mkdir(outDir, { recursive: true });

function buildPreviewHtml() {
  const g = ir.geometry;
  const o = ir.optics;
  const k = ir.kinematics;
  const slots = ir.domSlots;
  const title = slots.title || ir.name;
  const subtitle = slots.subtitle || `${ir.archetype} · unmake-ui v2.0`;
  const fragEsc = JSON.stringify(fragmentShader);
  const vertEsc = JSON.stringify(FULLSCREEN_VERTEX_GLSL);
  const cfgEsc = JSON.stringify({ geometry: g, optics: o, kinematics: k, archetype: ir.archetype, isWebGL, isSvgGlass });

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${ir.name} — unmake-ui Preview</title>
<style>
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; width: 100%; height: 100%; background: ${slots.background}; color: ${slots.textColor}; font-family: ${slots.fontFamily}; display: grid; place-items: center; overflow: hidden; }
  .uui-stage { position: relative; display: grid; place-items: center; width: 100%; height: 100%; }
  .uui-backdrop { position: absolute; inset: 0; background: radial-gradient(circle at 30% 25%, ${o.palette[1]}44, transparent 48%), radial-gradient(circle at 75% 70%, ${o.palette[2]}44, transparent 52%), repeating-linear-gradient(45deg, rgba(255,255,255,0.03) 0 18px, transparent 18px 36px), ${slots.background}; }
  [data-uui-target] { position: relative; width: ${g.width}px; height: ${g.height}px; border-radius: ${g.radius}px; overflow: hidden; cursor: ${k.draggable ? 'grab' : 'pointer'}; user-select: none; touch-action: none; transform-style: preserve-3d; transition: box-shadow 180ms ease; ${isSvgGlass ? `backdrop-filter: url(#uui-lg-filter); -webkit-backdrop-filter: url(#uui-lg-filter); border: ${slots.border}; box-shadow: inset 0 1px 1px rgba(255,255,255,0.65), ${slots.boxShadow};` : !isWebGL ? `background: ${slots.surfaceBg}; border: ${slots.border}; box-shadow: ${slots.boxShadow};` : ''} }
  [data-uui-target] canvas { position: absolute; inset: 0; width: 100%; height: 100%; display: block; }
  .uui-content { position: relative; z-index: 2; height: 100%; padding: 20px 24px; display: flex; flex-direction: column; justify-content: flex-end; gap: 4px; pointer-events: none; }
  .uui-title { font-size: 18px; font-weight: 600; letter-spacing: -0.02em; text-shadow: 0 2px 12px rgba(0,0,0,0.45); }
  .uui-sub { font-size: 12px; opacity: 0.78; }
</style>
</head>
<body>
<div class="uui-stage">
  ${isSvgGlass ? `<div class="uui-backdrop"></div>
  <svg width="0" height="0" style="position:absolute" aria-hidden="true"><defs>
    <filter id="uui-lg-filter" x="0%" y="0%" width="100%" height="100%" color-interpolation-filters="sRGB">
      <feImage id="uui-lg-map" result="normalMap" x="0" y="0" width="100%" height="100%" preserveAspectRatio="none" />
      <feDisplacementMap in="SourceGraphic" in2="normalMap" scale="${o.svgDisplacementScale}" xChannelSelector="R" yChannelSelector="G" result="refracted" />
      <feColorMatrix in="refracted" type="saturate" values="1.22" />
    </filter>
  </defs></svg>` : ''}
  <div data-uui-target tabindex="0" role="button" aria-label="${ir.name}">
    ${isWebGL ? '<canvas id="uui-canvas"></canvas>' : ''}
    ${!isWebGL || slots.title ? `<div class="uui-content"><div class="uui-title">${title}</div><div class="uui-sub">${subtitle}</div></div>` : ''}
  </div>
</div>
<script>
const CFG = ${cfgEsc};
const VERT_SRC = ${vertEsc};
const FRAG_SRC = ${fragEsc};
const target = document.querySelector('[data-uui-target]');
const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

const state = {
  t: 0,
  pointer: [0.5, 0.5],
  targetPointer: [0.5, 0.5],
  pointerVel: [0, 0],
  dragOffset: [0, 0],
  dragging: false,
  dragStart: [0, 0],
  pressed: false,
  hovered: false,
  paused: false,
  overrides: {},
};

// Build SVG normal-displacement map when in svg-displacement mode.
if (CFG.isSvgGlass) {
  const w = Math.max(32, Math.round(CFG.geometry.width));
  const h = Math.max(32, Math.round(CFG.geometry.height));
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const ctx = c.getContext('2d');
  const img = ctx.createImageData(w, h);
  const hx = w / 2, hy = h / 2, r = Math.min(CFG.geometry.radius, hx, hy), bevel = Math.max(4, CFG.geometry.bevelWidth);
  const sd = (x, y) => {
    const qx = Math.abs(x - hx) - (hx - r), qy = Math.abs(y - hy) - (hy - r);
    return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
  };
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const d = sd(x + 0.5, y + 0.5);
      let dx = 0, dy = 0;
      if (d < 0) {
        const edge = Math.min(1, -d / bevel);
        const slope = Math.pow(1 - edge, CFG.optics.bevelExponent || 1.5);
        const gx = sd(x + 1.5, y + 0.5) - sd(x - 0.5, y + 0.5);
        const gy = sd(x + 0.5, y + 1.5) - sd(x + 0.5, y - 0.5);
        const len = Math.hypot(gx, gy) || 1;
        dx = -(gx / len) * slope; dy = -(gy / len) * slope;
      }
      const i = (y * w + x) * 4;
      img.data[i] = Math.round(128 + dx * 127);
      img.data[i + 1] = Math.round(128 + dy * 127);
      img.data[i + 2] = 128; img.data[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  const feImg = document.getElementById('uui-lg-map');
  if (feImg) feImg.setAttribute('href', c.toDataURL('image/png'));
}

// WebGL2 runtime.
let gl = null, prog = null, locs = {};
if (CFG.isWebGL) {
  const canvas = document.getElementById('uui-canvas');
  gl = canvas.getContext('webgl2', { alpha: true, antialias: true, preserveDrawingBuffer: true });
  if (gl) {
    const compile = (type, src) => {
      const sh = gl.createShader(type);
      gl.shaderSource(sh, src);
      gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(sh));
      return sh;
    };
    prog = gl.createProgram();
    gl.attachShader(prog, compile(gl.VERTEX_SHADER, VERT_SRC));
    gl.attachShader(prog, compile(gl.FRAGMENT_SHADER, FRAG_SRC));
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog));
    gl.useProgram(prog);
    for (const u of [
      'uResolution','uTime','uPointer','uPointerVel','uHasBg','uRefraction','uDispersion',
      'uBevel','uBevelExp','uRadius','uSquircleN','uFresnelPower','uRimIntensity','uMetaball',
      'uTint','uSpeed','uMetalness','uIridescence','uRippleScale','uDarkHorizon','uKeyAngle',
      'uKeySharpness','uContrast','uBloom','uGrain','uGlitter','uCurl'
    ]) {
      locs[u] = gl.getUniformLocation(prog, u);
    }
    const resize = () => {
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const r = target.getBoundingClientRect();
      canvas.width = Math.max(2, Math.round(r.width * dpr));
      canvas.height = Math.max(2, Math.round(r.height * dpr));
      gl.viewport(0, 0, canvas.width, canvas.height);
    };
    resize();
    new ResizeObserver(resize).observe(target);
  }
}

function drawFrame() {
  const o = { ...CFG.optics, ...state.overrides };
  const g = { ...CFG.geometry, ...state.overrides };
  if (gl && prog) {
    const c = gl.canvas;
    gl.viewport(0, 0, c.width, c.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.useProgram(prog);
    const set1f = (n, v) => { if (locs[n] !== null && locs[n] !== undefined) gl.uniform1f(locs[n], v); };
    const set2f = (n, x, y) => { if (locs[n] !== null && locs[n] !== undefined) gl.uniform2f(locs[n], x, y); };
    const set3f = (n, arr) => { if (locs[n] !== null && locs[n] !== undefined && Array.isArray(arr)) gl.uniform3f(locs[n], arr[0], arr[1], arr[2]); };
    set2f('uResolution', c.width, c.height);
    set1f('uTime', reducedMotion ? 0 : state.t);
    set2f('uPointer', state.pointer[0], state.pointer[1]);
    set2f('uPointerVel', state.pointerVel[0], state.pointerVel[1]);
    set1f('uHasBg', 0);
    set1f('uRefraction', o.refraction);
    set1f('uDispersion', o.dispersion);
    set1f('uBevel', g.bevelWidth);
    set1f('uBevelExp', o.bevelExponent);
    set1f('uRadius', g.radius);
    set1f('uSquircleN', g.squircleN);
    set1f('uFresnelPower', o.fresnelPower);
    set1f('uRimIntensity', o.rimIntensity + (state.hovered ? 0.14 : 0) + (state.pressed ? 0.2 : 0));
    set1f('uMetaball', g.metaball ? 1 : 0);
    set3f('uTint', o.tint);
    set1f('uSpeed', reducedMotion ? 0 : o.speed);
    set1f('uMetalness', o.metalness);
    set1f('uIridescence', o.iridescence);
    set1f('uRippleScale', o.rippleScale);
    set1f('uDarkHorizon', o.darkHorizon);
    set1f('uKeyAngle', o.keyAngle);
    set1f('uKeySharpness', o.keySharpness);
    set1f('uContrast', o.contrast);
    set1f('uBloom', o.bloom);
    set1f('uGrain', o.grain);
    set1f('uGlitter', o.glitter);
    set1f('uCurl', o.curl);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }
  const tilt = CFG.kinematics.tiltDegrees || 0;
  const nx = state.pointer[0] - 0.5;
  const ny = state.pointer[1] - 0.5;
  const scale = state.pressed ? 0.975 : state.hovered ? 1.015 : 1.0;
  const tx = state.dragOffset[0];
  const ty = state.dragOffset[1];
  if (!reducedMotion && (tilt > 0 || CFG.kinematics.draggable || state.hovered || state.pressed)) {
    target.style.transform = \`translate3d(\${tx.toFixed(1)}px, \${ty.toFixed(1)}px, 0) perspective(900px) rotateX(\${(-ny * tilt).toFixed(2)}deg) rotateY(\${(nx * tilt).toFixed(2)}deg) scale(\${scale})\`;
  }
}

target.addEventListener('pointerenter', () => { state.hovered = true; drawFrame(); });
target.addEventListener('pointerleave', () => { state.hovered = false; state.pressed = false; state.dragging = false; state.targetPointer = [0.5, 0.5]; drawFrame(); });
target.addEventListener('pointermove', (e) => {
  const r = target.getBoundingClientRect();
  const nx = Math.max(0, Math.min(1, (e.clientX - r.left) / Math.max(1, r.width)));
  const ny = Math.max(0, Math.min(1, 1 - (e.clientY - r.top) / Math.max(1, r.height)));
  state.pointerVel = [(nx - state.pointer[0]) * 8, (ny - state.pointer[1]) * 8];
  state.targetPointer = [nx, ny];
  state.pointer = [nx, ny];
  if (state.dragging) {
    state.dragOffset = [e.clientX - state.dragStart[0], e.clientY - state.dragStart[1]];
  }
  drawFrame();
});
target.addEventListener('pointerdown', (e) => {
  state.pressed = true;
  if (CFG.kinematics.draggable) {
    state.dragging = true;
    state.dragStart = [e.clientX - state.dragOffset[0], e.clientY - state.dragOffset[1]];
  }
  drawFrame();
});
window.addEventListener('pointerup', () => { state.pressed = false; state.dragging = false; drawFrame(); });

window.renderAt = (t, params = {}) => {
  state.paused = true;
  state.t = Number(t) || 0;
  if (Array.isArray(params.pointer)) state.pointer = [Number(params.pointer[0]), Number(params.pointer[1])];
  state.overrides = { ...params };
  drawFrame();
};

let lastTs = performance.now();
function loop(now) {
  const dt = Math.min(0.05, (now - lastTs) / 1000);
  lastTs = now;
  if (!state.paused) {
    state.t += dt;
    state.pointerVel[0] *= Math.exp(-dt * 6);
    state.pointerVel[1] *= Math.exp(-dt * 6);
    drawFrame();
  }
  requestAnimationFrame(loop);
}
drawFrame();
requestAnimationFrame(loop);
</script>
</body>
</html>
`;
}

function buildReactComponent(withFramer = false) {
  const o = ir.optics;
  const g = ir.geometry;
  const k = ir.kinematics;
  const framerImport = withFramer ? `import { addPropertyControls, ControlType } from 'framer';\n` : '';
  const framerFooter = withFramer
    ? `\naddPropertyControls(${ir.name}, {
  refraction: { type: ControlType.Number, title: 'Refraction', defaultValue: ${o.refraction}, min: 0, max: 0.2, step: 0.005 },
  dispersion: { type: ControlType.Number, title: 'Dispersion', defaultValue: ${o.dispersion}, min: 0, max: 0.5, step: 0.01 },
  iridescence: { type: ControlType.Number, title: 'Iridescence', defaultValue: ${o.iridescence}, min: 0, max: 1, step: 0.05 },
  speed: { type: ControlType.Number, title: 'Speed', defaultValue: ${o.speed}, min: 0, max: 4, step: 0.1 },
  radius: { type: ControlType.Number, title: 'Radius', defaultValue: ${g.radius}, min: 0, max: 120, step: 2 },
  tint: { type: ControlType.Color, title: 'Tint', defaultValue: '${tintHex}' },
});\n`
    : '';

  return `import React, { useEffect, useId, useRef, useState } from 'react';
${framerImport}
export interface ${ir.name}Props {
  width?: number;
  height?: number;
  radius?: number;
  bevelWidth?: number;
  squircleN?: number;
  refraction?: number;
  dispersion?: number;
  metalness?: number;
  iridescence?: number;
  rippleScale?: number;
  speed?: number;
  tint?: string;
  interactive?: boolean;
  className?: string;
  children?: React.ReactNode;
}

const VERTEX_SHADER = ${JSON.stringify(FULLSCREEN_VERTEX_GLSL)};
const FRAGMENT_SHADER = ${JSON.stringify(fragmentShader)};

function hexToRgb(hex: string): [number, number, number] {
  const m = /^#([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return [${o.tint.join(', ')}];
  const n = parseInt(m[1], 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

export function ${ir.name}({
  width = ${g.width},
  height = ${g.height},
  radius = ${g.radius},
  bevelWidth = ${g.bevelWidth},
  squircleN = ${g.squircleN},
  refraction = ${o.refraction},
  dispersion = ${o.dispersion},
  metalness = ${o.metalness},
  iridescence = ${o.iridescence},
  rippleScale = ${o.rippleScale},
  speed = ${o.speed},
  tint = '${tintHex}',
  interactive = ${k.pointerReactive},
  className = '',
  children,
}: ${ir.name}Props) {
  const filterId = useId().replace(/:/g, '');
  const rootRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const pointerRef = useRef<{ x: number; y: number; vx: number; vy: number }>({ x: 0.5, y: 0.5, vx: 0, vy: 0 });
  const [hovered, setHovered] = useState(false);

  useEffect(() => {
    ${!isWebGL ? 'return;' : ''}
    const canvas = canvasRef.current;
    const root = rootRef.current;
    if (!canvas || !root) return;
    const gl = canvas.getContext('webgl2', { alpha: true, antialias: true });
    if (!gl) return;

    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const compile = (type: number, src: string) => {
      const sh = gl.createShader(type)!;
      gl.shaderSource(sh, src);
      gl.compileShader(sh);
      return sh;
    };
    const vs = compile(gl.VERTEX_SHADER, VERTEX_SHADER);
    const fs = compile(gl.FRAGMENT_SHADER, FRAGMENT_SHADER);
    const prog = gl.createProgram()!;
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    gl.useProgram(prog);

    const loc = (n: string) => gl.getUniformLocation(prog, n);
    const resize = () => {
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const r = root.getBoundingClientRect();
      canvas.width = Math.max(2, Math.round(r.width * dpr));
      canvas.height = Math.max(2, Math.round(r.height * dpr));
      gl.viewport(0, 0, canvas.width, canvas.height);
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(root);

    let raf = 0;
    const start = performance.now();
    const rgb = hexToRgb(tint);
    const render = (now: number) => {
      const t = reducedMotion ? 0 : (now - start) / 1000;
      const ptr = pointerRef.current;
      ptr.vx *= 0.9;
      ptr.vy *= 0.9;
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.uniform2f(loc('uResolution'), canvas.width, canvas.height);
      gl.uniform1f(loc('uTime'), t);
      gl.uniform2f(loc('uPointer'), ptr.x, ptr.y);
      gl.uniform2f(loc('uPointerVel'), ptr.vx, ptr.vy);
      gl.uniform1f(loc('uHasBg'), 0);
      gl.uniform1f(loc('uRefraction'), refraction);
      gl.uniform1f(loc('uDispersion'), dispersion);
      gl.uniform1f(loc('uBevel'), bevelWidth);
      gl.uniform1f(loc('uBevelExp'), ${o.bevelExponent});
      gl.uniform1f(loc('uRadius'), radius);
      gl.uniform1f(loc('uSquircleN'), squircleN);
      gl.uniform1f(loc('uFresnelPower'), ${o.fresnelPower});
      gl.uniform1f(loc('uRimIntensity'), ${o.rimIntensity});
      gl.uniform3f(loc('uTint'), rgb[0], rgb[1], rgb[2]);
      gl.uniform1f(loc('uSpeed'), reducedMotion ? 0 : speed);
      gl.uniform1f(loc('uMetalness'), metalness);
      gl.uniform1f(loc('uIridescence'), iridescence);
      gl.uniform1f(loc('uRippleScale'), rippleScale);
      gl.uniform1f(loc('uDarkHorizon'), ${o.darkHorizon});
      gl.uniform1f(loc('uKeyAngle'), ${o.keyAngle});
      gl.uniform1f(loc('uKeySharpness'), ${o.keySharpness});
      gl.uniform1f(loc('uContrast'), ${o.contrast});
      gl.uniform1f(loc('uBloom'), ${o.bloom});
      gl.uniform1f(loc('uGrain'), ${o.grain});
      gl.uniform1f(loc('uGlitter'), ${o.glitter});
      gl.uniform1f(loc('uCurl'), ${o.curl});
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      if (!reducedMotion) raf = requestAnimationFrame(render);
    };
    raf = requestAnimationFrame(render);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      gl.deleteProgram(prog);
      gl.deleteShader(vs);
      gl.deleteShader(fs);
    };
  }, [bevelWidth, dispersion, iridescence, metalness, radius, refraction, rippleScale, speed, squircleN, tint]);

  return (
    <div
      ref={rootRef}
      data-uui-target=""
      data-filter-id={filterId}
      onPointerEnter={() => interactive && setHovered(true)}
      onPointerLeave={() => {
        setHovered(false);
        pointerRef.current = { x: 0.5, y: 0.5, vx: 0, vy: 0 };
      }}
      onPointerMove={(e) => {
        if (!interactive || !rootRef.current) return;
        const r = rootRef.current.getBoundingClientRect();
        const nx = (e.clientX - r.left) / Math.max(1, r.width);
        const ny = 1 - (e.clientY - r.top) / Math.max(1, r.height);
        pointerRef.current = { x: nx, y: ny, vx: (nx - pointerRef.current.x) * 8, vy: (ny - pointerRef.current.y) * 8 };
      }}
      className={\`relative overflow-hidden select-none \${className}\`}
      style={{
        width,
        height,
        borderRadius: radius,
        transform: hovered && interactive ? 'scale(1.015)' : 'scale(1)',
        transition: 'transform 220ms cubic-bezier(${k.bezier.join(', ')})',
      }}
    >
      ${isWebGL ? '<canvas ref={canvasRef} className="absolute inset-0 h-full w-full block" />' : ''}
      <div className="relative z-10 h-full w-full p-5 flex flex-col justify-end">{children}</div>
    </div>
  );
}

export default ${ir.name};
${framerFooter}`;
}

function buildHtmlModule() {
  return `// Standalone ESM component generated by unmake-ui v2.0
const VERTEX_SHADER = ${JSON.stringify(FULLSCREEN_VERTEX_GLSL)};
const FRAGMENT_SHADER = ${JSON.stringify(fragmentShader)};

export function mount${ir.name}(container, options = {}) {
  const opts = {
    width: ${ir.geometry.width},
    height: ${ir.geometry.height},
    radius: ${ir.geometry.radius},
    refraction: ${ir.optics.refraction},
    dispersion: ${ir.optics.dispersion},
    iridescence: ${ir.optics.iridescence},
    speed: ${ir.optics.speed},
    ...options,
  };
  const root = document.createElement('div');
  root.setAttribute('data-uui-target', '');
  Object.assign(root.style, {
    position: 'relative',
    width: \`\${opts.width}px\`,
    height: \`\${opts.height}px\`,
    borderRadius: \`\${opts.radius}px\`,
    overflow: 'hidden',
  });
  const canvas = document.createElement('canvas');
  Object.assign(canvas.style, { position: 'absolute', inset: '0', width: '100%', height: '100%' });
  root.appendChild(canvas);
  container.appendChild(root);

  const gl = canvas.getContext('webgl2', { alpha: true, antialias: true });
  let prog = null;
  if (gl) {
    const c = (t, s) => { const sh = gl.createShader(t); gl.shaderSource(sh, s); gl.compileShader(sh); return sh; };
    prog = gl.createProgram();
    gl.attachShader(prog, c(gl.VERTEX_SHADER, VERTEX_SHADER));
    gl.attachShader(prog, c(gl.FRAGMENT_SHADER, FRAGMENT_SHADER));
    gl.linkProgram(prog);
  }
  const renderAt = (t = 0, overrides = {}) => {
    Object.assign(opts, overrides);
    if (!gl || !prog) return;
    canvas.width = Math.max(2, Math.round(opts.width * Math.min(2, devicePixelRatio || 1)));
    canvas.height = Math.max(2, Math.round(opts.height * Math.min(2, devicePixelRatio || 1)));
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.useProgram(prog);
    gl.uniform2f(gl.getUniformLocation(prog, 'uResolution'), canvas.width, canvas.height);
    gl.uniform1f(gl.getUniformLocation(prog, 'uTime'), t);
    gl.uniform2f(gl.getUniformLocation(prog, 'uPointer'), 0.5, 0.5);
    gl.uniform1f(gl.getUniformLocation(prog, 'uRefraction'), opts.refraction);
    gl.uniform1f(gl.getUniformLocation(prog, 'uDispersion'), opts.dispersion);
    gl.uniform1f(gl.getUniformLocation(prog, 'uIridescence'), opts.iridescence);
    gl.uniform1f(gl.getUniformLocation(prog, 'uSpeed'), opts.speed);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  };
  renderAt(0);
  return {
    update(next) { Object.assign(opts, next); renderAt(0); },
    renderAt,
    destroy() { if (gl && prog) gl.deleteProgram(prog); root.remove(); },
  };
}
`;
}

function buildVueSfc() {
  return `<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue';

interface Props {
  width?: number;
  height?: number;
  radius?: number;
  speed?: number;
  iridescence?: number;
  refraction?: number;
  dispersion?: number;
}

const props = withDefaults(defineProps<Props>(), {
  width: ${ir.geometry.width},
  height: ${ir.geometry.height},
  radius: ${ir.geometry.radius},
  speed: ${ir.optics.speed},
  iridescence: ${ir.optics.iridescence},
  refraction: ${ir.optics.refraction},
  dispersion: ${ir.optics.dispersion},
});

const VERT = ${JSON.stringify(FULLSCREEN_VERTEX_GLSL)};
const FRAG = ${JSON.stringify(fragmentShader)};
const canvasRef = ref<HTMLCanvasElement | null>(null);
let raf = 0;

onMounted(() => {
  const canvas = canvasRef.value;
  if (!canvas) return;
  const gl = canvas.getContext('webgl2', { alpha: true, antialias: true });
  if (!gl) return;
  const compile = (t: number, s: string) => { const sh = gl.createShader(t)!; gl.shaderSource(sh, s); gl.compileShader(sh); return sh; };
  const prog = gl.createProgram()!;
  gl.attachShader(prog, compile(gl.VERTEX_SHADER, VERT));
  gl.attachShader(prog, compile(gl.FRAGMENT_SHADER, FRAG));
  gl.linkProgram(prog);
  gl.useProgram(prog);
  const start = performance.now();
  const loop = (now: number) => {
    canvas.width = props.width * Math.min(2, devicePixelRatio || 1);
    canvas.height = props.height * Math.min(2, devicePixelRatio || 1);
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.uniform2f(gl.getUniformLocation(prog, 'uResolution'), canvas.width, canvas.height);
    gl.uniform1f(gl.getUniformLocation(prog, 'uTime'), (now - start) / 1000);
    gl.uniform2f(gl.getUniformLocation(prog, 'uPointer'), 0.5, 0.5);
    gl.uniform1f(gl.getUniformLocation(prog, 'uSpeed'), props.speed);
    gl.uniform1f(gl.getUniformLocation(prog, 'uIridescence'), props.iridescence);
    gl.uniform1f(gl.getUniformLocation(prog, 'uRefraction'), props.refraction);
    gl.uniform1f(gl.getUniformLocation(prog, 'uDispersion'), props.dispersion);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    raf = requestAnimationFrame(loop);
  };
  raf = requestAnimationFrame(loop);
});

onBeforeUnmount(() => cancelAnimationFrame(raf));
</script>

<template>
  <div data-uui-target class="uui-root" :style="{ width: width + 'px', height: height + 'px', borderRadius: radius + 'px' }">
    <canvas ref="canvasRef" class="uui-canvas" />
    <div class="uui-slot"><slot /></div>
  </div>
</template>

<style scoped>
.uui-root { position: relative; overflow: hidden; }
.uui-canvas { position: absolute; inset: 0; width: 100%; height: 100%; }
.uui-slot { position: relative; z-index: 2; height: 100%; padding: 20px; }
</style>
`;
}

function buildSvelteComponent() {
  return `<script lang="ts">
  interface Props {
    width?: number;
    height?: number;
    radius?: number;
    speed?: number;
    iridescence?: number;
    refraction?: number;
    dispersion?: number;
    children?: import('svelte').Snippet;
  }
  let {
    width = ${ir.geometry.width},
    height = ${ir.geometry.height},
    radius = ${ir.geometry.radius},
    speed = ${ir.optics.speed},
    iridescence = ${ir.optics.iridescence},
    refraction = ${ir.optics.refraction},
    dispersion = ${ir.optics.dispersion},
    children,
  }: Props = $props();

  const VERT = ${JSON.stringify(FULLSCREEN_VERTEX_GLSL)};
  const FRAG = ${JSON.stringify(fragmentShader)};
  let canvas: HTMLCanvasElement;

  $effect(() => {
    const gl = canvas?.getContext('webgl2', { alpha: true, antialias: true });
    if (!gl) return;
    const c = (t: number, s: string) => { const sh = gl.createShader(t)!; gl.shaderSource(sh, s); gl.compileShader(sh); return sh; };
    const prog = gl.createProgram()!;
    gl.attachShader(prog, c(gl.VERTEX_SHADER, VERT));
    gl.attachShader(prog, c(gl.FRAGMENT_SHADER, FRAG));
    gl.linkProgram(prog);
    gl.useProgram(prog);
    let raf = 0;
    const start = performance.now();
    const tick = (now: number) => {
      canvas.width = width * Math.min(2, devicePixelRatio || 1);
      canvas.height = height * Math.min(2, devicePixelRatio || 1);
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.uniform2f(gl.getUniformLocation(prog, 'uResolution'), canvas.width, canvas.height);
      gl.uniform1f(gl.getUniformLocation(prog, 'uTime'), (now - start) / 1000);
      gl.uniform2f(gl.getUniformLocation(prog, 'uPointer'), 0.5, 0.5);
      gl.uniform1f(gl.getUniformLocation(prog, 'uSpeed'), speed);
      gl.uniform1f(gl.getUniformLocation(prog, 'uIridescence'), iridescence);
      gl.uniform1f(gl.getUniformLocation(prog, 'uRefraction'), refraction);
      gl.uniform1f(gl.getUniformLocation(prog, 'uDispersion'), dispersion);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => { cancelAnimationFrame(raf); gl.deleteProgram(prog); };
  });
</script>

<div data-uui-target class="uui-root" style:width="{width}px" style:height="{height}px" style:border-radius="{radius}px">
  <canvas bind:this={canvas} class="uui-canvas"></canvas>
  <div class="uui-slot">{@render children?.()}</div>
</div>

<style>
  .uui-root { position: relative; overflow: hidden; }
  .uui-canvas { position: absolute; inset: 0; width: 100%; height: 100%; }
  .uui-slot { position: relative; z-index: 2; height: 100%; padding: 20px; }
</style>
`;
}

function buildSwiftUiPair() {
  const fnName = `${ir.name[0].toLowerCase()}${ir.name.slice(1)}Shader`;
  const metal = transpileShader(fragmentShader, 'metal', { fnName });
  const swift = `import SwiftUI

public struct ${ir.name}View: View {
  @Environment(\\.accessibilityReduceMotion) private var reduceMotion
  public var refraction: Double = ${ir.optics.refraction}
  public var dispersion: Double = ${ir.optics.dispersion}
  public var iridescence: Double = ${ir.optics.iridescence}
  public var speed: Double = ${ir.optics.speed}
  public var radius: CGFloat = ${ir.geometry.radius}
  @State private var pointer = CGPoint(x: 0.5, y: 0.5)

  public init() {}

  public var body: some View {
    TimelineView(.animation(paused: reduceMotion)) { timeline in
      let t = reduceMotion ? 0.0 : timeline.date.timeIntervalSinceReferenceDate.truncatingRemainder(dividingBy: 3600)
      RoundedRectangle(cornerRadius: radius, style: .continuous)
        .fill(.clear)
        .frame(width: ${ir.geometry.width}, height: ${ir.geometry.height})
        .layerEffect(
          ShaderLibrary.${fnName}(
            .float2(${ir.geometry.width}, ${ir.geometry.height}),
            .float(t),
            .float2(pointer.x, pointer.y),
            .float2(0, 0),
            .float(speed),
            .float(${ir.optics.metalness}),
            .float(iridescence),
            .float(${ir.optics.rippleScale}),
            .float(${ir.optics.darkHorizon}),
            .float(${ir.optics.keyAngle}),
            .float(${ir.optics.keySharpness}),
            .float(${ir.optics.contrast}),
            .float(radius),
            .float(${ir.geometry.squircleN}),
            .float(${ir.geometry.bevelWidth}),
            .float3(${ir.optics.tint.join(', ')})
          ),
          maxSampleOffset: CGSize(width: 48, height: 48)
        )
        .gesture(DragGesture(minimumDistance: 0).onChanged { v in
          pointer = CGPoint(x: v.location.x / ${ir.geometry.width}, y: 1.0 - v.location.y / ${ir.geometry.height})
        })
    }
  }
}
`;
  return { metal, swift };
}

function buildRnSkiaComponent() {
  const sksl = transpileShader(fragmentShader, 'sksl');
  return `import React from 'react';
import { Canvas, Fill, Shader, Skia } from '@shopify/react-native-skia';
import { useDerivedValue, useSharedValue, withSpring } from 'react-native-reanimated';

const SHADER = Skia.RuntimeEffect.Make(${JSON.stringify(sksl)})!;

export interface ${ir.name}Props {
  width?: number;
  height?: number;
  speed?: number;
  iridescence?: number;
}

export function ${ir.name}({
  width = ${ir.geometry.width},
  height = ${ir.geometry.height},
  speed = ${ir.optics.speed},
  iridescence = ${ir.optics.iridescence},
}: ${ir.name}Props) {
  const time = useSharedValue(0);
  const px = useSharedValue(0.5);
  const py = useSharedValue(0.5);

  const uniforms = useDerivedValue(() => ({
    uResolution: [width, height],
    uTime: time.value,
    uPointer: [px.value, py.value],
    uPointerVel: [0, 0],
    uSpeed: speed,
    uMetalness: ${ir.optics.metalness},
    uIridescence: iridescence,
    uRippleScale: ${ir.optics.rippleScale},
    uDarkHorizon: ${ir.optics.darkHorizon},
    uKeyAngle: ${ir.optics.keyAngle},
    uKeySharpness: ${ir.optics.keySharpness},
    uContrast: ${ir.optics.contrast},
    uRadius: ${ir.geometry.radius},
    uSquircleN: ${ir.geometry.squircleN},
    uBevel: ${ir.geometry.bevelWidth},
    uTint: [${ir.optics.tint.join(', ')}],
  }));

  void withSpring;
  return (
    <Canvas style={{ width, height, borderRadius: ${ir.geometry.radius} }}>
      <Fill><Shader source={SHADER} uniforms={uniforms} /></Fill>
    </Canvas>
  );
}
`;
}

function buildFlutterPair() {
  const frag = transpileShader(fragmentShader, 'flutter');
  const dart = `import 'dart:ui' as ui;
import 'package:flutter/material.dart';

class ${ir.name}Widget extends StatefulWidget {
  const ${ir.name}Widget({super.key, this.width = ${ir.geometry.width}, this.height = ${ir.geometry.height}});
  final double width;
  final double height;

  @override
  State<${ir.name}Widget> createState() => _${ir.name}WidgetState();
}

class _${ir.name}WidgetState extends State<${ir.name}Widget> with SingleTickerProviderStateMixin {
  ui.FragmentProgram? _program;
  late final AnimationController _ctrl;

  @override
  void initState() {
    super.initState();
    _ctrl = AnimationController(vsync: this, duration: const Duration(seconds: 60))..repeat();
    ui.FragmentProgram.fromAsset('shaders/${kebabName}.frag').then((p) {
      if (mounted) setState(() => _program = p);
    });
  }

  @override
  void dispose() {
    _ctrl.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final program = _program;
    if (program == null) return SizedBox(width: widget.width, height: widget.height);
    return AnimatedBuilder(
      animation: _ctrl,
      builder: (_, __) => CustomPaint(
        size: Size(widget.width, widget.height),
        painter: _${ir.name}Painter(program.fragmentShader(), _ctrl.value * 60.0),
      ),
    );
  }
}

class _${ir.name}Painter extends CustomPainter {
  _${ir.name}Painter(this.shader, this.time);
  final ui.FragmentShader shader;
  final double time;

  @override
  void paint(Canvas canvas, Size size) {
    shader.setFloat(0, size.width);
    shader.setFloat(1, size.height);
    shader.setFloat(2, time);
    canvas.drawRect(Offset.zero & size, Paint()..shader = shader);
  }

  @override
  bool shouldRepaint(covariant _${ir.name}Painter old) => old.time != time;
}
`;
  return { frag, dart };
}

// Always write deterministic preview.html + target files.
const emittedFiles = [];
await writeFile(join(outDir, 'preview.html'), buildPreviewHtml(), 'utf8');
emittedFiles.push('preview.html');

if (values.target === 'react') {
  await writeFile(join(outDir, `${ir.name}.tsx`), buildReactComponent(false), 'utf8');
  emittedFiles.push(`${ir.name}.tsx`);
} else if (values.target === 'framer') {
  await writeFile(join(outDir, `${ir.name}.tsx`), buildReactComponent(true), 'utf8');
  emittedFiles.push(`${ir.name}.tsx`);
} else if (values.target === 'html') {
  await writeFile(join(outDir, `${kebabName}.mjs`), buildHtmlModule(), 'utf8');
  emittedFiles.push(`${kebabName}.mjs`);
} else if (values.target === 'vue') {
  await writeFile(join(outDir, `${ir.name}.vue`), buildVueSfc(), 'utf8');
  emittedFiles.push(`${ir.name}.vue`);
} else if (values.target === 'svelte') {
  await writeFile(join(outDir, `${ir.name}.svelte`), buildSvelteComponent(), 'utf8');
  emittedFiles.push(`${ir.name}.svelte`);
} else if (values.target === 'swiftui') {
  const { metal, swift } = buildSwiftUiPair();
  await writeFile(join(outDir, `${ir.name}.metal`), metal, 'utf8');
  await writeFile(join(outDir, `${ir.name}View.swift`), swift, 'utf8');
  emittedFiles.push(`${ir.name}.metal`, `${ir.name}View.swift`);
} else if (values.target === 'rn-skia') {
  await writeFile(join(outDir, `${ir.name}.tsx`), buildRnSkiaComponent(), 'utf8');
  emittedFiles.push(`${ir.name}.tsx`);
} else if (values.target === 'flutter') {
  const { frag, dart } = buildFlutterPair();
  await mkdir(join(outDir, 'shaders'), { recursive: true });
  await writeFile(join(outDir, 'shaders', `${kebabName}.frag`), frag, 'utf8');
  await writeFile(join(outDir, `${kebabName}.dart`), dart, 'utf8');
  emittedFiles.push(`shaders/${kebabName}.frag`, `${kebabName}.dart`);
}

console.log(`Compiled ${ir.name} (${ir.archetype}) -> ${values.target} in ${outDir}/`);
console.log(`- Files: ${emittedFiles.join(', ')}`);
console.log(`- Deterministic preview ready with window.renderAt(t, params) and [data-uui-target]`);
