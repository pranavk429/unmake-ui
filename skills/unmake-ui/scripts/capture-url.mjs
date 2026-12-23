#!/usr/bin/env node
// Live URL Component Extractor, GPU Render-Pass DAG, WebGPU, Uniform Causality Tracer,
// GLSL De-bloater, SVG/CDP Forensics & Auto-IR Builder for unmake-ui v2.0 (by Pranav / @pranavk429).
import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { parseArgs } from 'node:util';
import { launchBrowser } from './lib/browser.mjs';
import { fail, parseHttpUrl, parseSize, round, sleep, slugify, writeJson } from './lib/common.mjs';
import { debloatGlsl } from './lib/glsl-debloat.mjs';
import { buildIrFromUrl } from './lib/ir.mjs';
import {
  browserExtractComponentBlueprint,
  classifyUrlMaterial,
  extractComponentTokens,
} from './lib/style-utils.mjs';

const HELP = `Usage: node capture-url.mjs <url> [options]

Isolates a UI component from a live public URL and writes compact, structured artifacts to .uui/url/
plus a unified .uui/component.ir.json draft:
  - Visual crops (component.png, context.png)
  - Computed style/layout blueprint (blueprint.json) & design tokens + @keyframes/@property (tokens.json)
  - Live WebGL1/2 Render-Pass DAG, FBO topology, small static textures, WebGPU WGSL shaders
  - GLSL de-bloated clean shaders (shaders/*.clean.glsl) & Uniform Causality Table
  - SVG <filter> chains (svg-filters/*.svg) & CDP event-listener slices (handlers/*.js)
  - Hover, press, 5-point pointer-sweep, drag, widget & WAAPI keyframe probes (probe.json)

Options:
  --selector <css>     CSS selector for the target component (auto-detects if omitted)
  --out <dir>          Output directory (default: .uui/url)
  --ir <path>          Output path for component IR (default: <out>/../component.ir.json)
  --viewport <WxH>     Viewport size (default: 1440x900)
  --theme <light|dark> Emulate color scheme
  --wait <ms>          Wait after load for shaders/animations to settle (default: 1200)
  --padding <px>       Padding around component for context.png (default: 48)
  --no-interact        Skip hover/press/sweep/drag/widget probing
  -h, --help           Show this help
`;

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    selector: { type: 'string' },
    out: { type: 'string', default: '.uui/url' },
    ir: { type: 'string' },
    viewport: { type: 'string', default: '1440x900' },
    theme: { type: 'string' },
    wait: { type: 'string', default: '1200' },
    padding: { type: 'string', default: '48' },
    'no-interact': { type: 'boolean', default: false },
    help: { type: 'boolean', short: 'h', default: false },
  },
});

if (values.help || positionals.length === 0) {
  console.log(HELP);
  process.exit(values.help ? 0 : 1);
}

const target = parseHttpUrl(positionals[0], 'Target URL');
const viewport = parseSize(values.viewport, '--viewport');
if (values.theme && !['light', 'dark'].includes(values.theme)) {
  fail('--theme must be light or dark');
}
const waitMs = Math.min(15000, Math.max(150, Number(values.wait) || 1200));
const contextPadding = Math.min(240, Math.max(0, Number(values.padding) || 48));
const outDir = values.out;
const irOutPath = values.ir || join(dirname(outDir), 'component.ir.json');

/** Pre-load WebGL1/2 Render-Pass DAG + Uniform Snapshot + Texture + WebGPU forensics hook. */
function installGpuHook() {
  if (window.__uuiForensics) return;
  const shaders = [];
  const webgpuShaders = [];
  const uniforms = new Set();
  const uniformSamples = {};
  const clearColors = [];
  const contexts = [];
  const textures = []; // captured small static dataURLs
  const shaderMeta = new WeakMap();
  const programMeta = new WeakMap();
  const fboMeta = new WeakMap();
  const texMeta = new WeakMap();
  const uniformLocNames = new WeakMap();

  let programSeq = 0;
  let fboSeq = 0;
  let texSeq = 0;

  // Render-pass recording: capture initial boot passes AND a fresh 2-rAF live snapshot.
  let recordingPasses = false;
  const bootPasses = [];
  const recordedPasses = [];

  const origGetContext = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function patchedGetContext(type, attrs) {
    const ctx = origGetContext.call(this, type, attrs);
    if (ctx) {
      contexts.push({
        type: String(type),
        id: this.id || null,
        className: typeof this.className === 'string' ? this.className : '',
        width: this.width,
        height: this.height,
        attrs: attrs || null,
      });
    }
    return ctx;
  };

  function hookProto(proto, apiName) {
    if (!proto || proto.__uuiHooked) return;
    proto.__uuiHooked = true;

    const stateMap = new WeakMap();
    const getState = (gl) => {
      let s = stateMap.get(gl);
      if (!s) {
        s = { program: null, fbo: null, activeUnit: 0, boundTextures: {}, blend: null };
        stateMap.set(gl, s);
      }
      return s;
    };

    const origCreateShader = proto.createShader;
    proto.createShader = function patchedCreateShader(type) {
      const sh = origCreateShader.call(this, type);
      if (sh) {
        const kind = type === this.VERTEX_SHADER ? 'vertex' : type === this.FRAGMENT_SHADER ? 'fragment' : String(type);
        shaderMeta.set(sh, { api: apiName, kind, index: null });
      }
      return sh;
    };

    const origShaderSource = proto.shaderSource;
    proto.shaderSource = function patchedShaderSource(shader, source) {
      const meta = shaderMeta.get(shader) || { api: apiName, kind: 'unknown', index: null };
      const text = String(source || '');
      if (text) {
        let existing = shaders.find((s) => s.source === text);
        if (!existing) {
          existing = { index: shaders.length + 1, api: meta.api, kind: meta.kind, source: text };
          shaders.push(existing);
        }
        meta.index = existing.index;
        shaderMeta.set(shader, meta);
      }
      return origShaderSource.call(this, shader, source);
    };

    const origCreateProgram = proto.createProgram;
    proto.createProgram = function patchedCreateProgram() {
      const prog = origCreateProgram.call(this);
      if (prog) programMeta.set(prog, { id: ++programSeq, vertexIndex: null, fragmentIndex: null });
      return prog;
    };

    const origAttachShader = proto.attachShader;
    proto.attachShader = function patchedAttachShader(prog, sh) {
      const pm = programMeta.get(prog);
      const sm = shaderMeta.get(sh);
      if (pm && sm) {
        if (sm.kind === 'vertex') pm.vertexIndex = sm.index;
        if (sm.kind === 'fragment') pm.fragmentIndex = sm.index;
      }
      return origAttachShader.call(this, prog, sh);
    };

    const origUseProgram = proto.useProgram;
    proto.useProgram = function patchedUseProgram(prog) {
      getState(this).program = prog;
      return origUseProgram.call(this, prog);
    };

    const origCreateFramebuffer = proto.createFramebuffer;
    proto.createFramebuffer = function patchedCreateFbo() {
      const fbo = origCreateFramebuffer.call(this);
      if (fbo) fboMeta.set(fbo, { id: `FBO#${++fboSeq}`, attachments: [] });
      return fbo;
    };

    const origBindFramebuffer = proto.bindFramebuffer;
    proto.bindFramebuffer = function patchedBindFbo(targetEnum, fbo) {
      getState(this).fbo = fbo;
      return origBindFramebuffer.call(this, targetEnum, fbo);
    };

    const origCreateTexture = proto.createTexture;
    proto.createTexture = function patchedCreateTex() {
      const tex = origCreateTexture.call(this);
      if (tex) texMeta.set(tex, { id: `TEX#${++texSeq}`, width: 0, height: 0, isFboAttachment: false });
      return tex;
    };

    const origActiveTexture = proto.activeTexture;
    proto.activeTexture = function patchedActiveTex(unit) {
      getState(this).activeUnit = unit - this.TEXTURE0;
      return origActiveTexture.call(this, unit);
    };

    const origBindTexture = proto.bindTexture;
    proto.bindTexture = function patchedBindTex(targetEnum, tex) {
      const st = getState(this);
      st.boundTextures[st.activeUnit] = tex;
      return origBindTexture.call(this, targetEnum, tex);
    };

    const origFboTex = proto.framebufferTexture2D;
    proto.framebufferTexture2D = function patchedFboTex(targetEnum, attachment, textarget, tex, level) {
      const st = getState(this);
      const fm = st.fbo ? fboMeta.get(st.fbo) : null;
      const tm = tex ? texMeta.get(tex) : null;
      if (tm) tm.isFboAttachment = true;
      if (fm && tm && !fm.attachments.includes(tm.id)) fm.attachments.push(tm.id);
      return origFboTex.call(this, targetEnum, attachment, textarget, tex, level);
    };

    const origTexImage2D = proto.texImage2D;
    proto.texImage2D = function patchedTexImage2D(...args) {
      try {
        const st = getState(this);
        const tex = st.boundTextures[st.activeUnit];
        const tm = tex ? texMeta.get(tex) : null;
        if (args.length === 6) {
          const src = args[5];
          const w = src?.naturalWidth || src?.width || 0;
          const h = src?.naturalHeight || src?.height || 0;
          if (tm) { tm.width = w; tm.height = h; }
          if (w > 0 && h > 0 && w <= 512 && h <= 512 && textures.length < 6 && !textures.some((t) => t.texId === tm?.id)) {
            const c = document.createElement('canvas');
            c.width = w; c.height = h;
            const ctx2 = c.getContext('2d');
            if (ctx2) {
              if (src instanceof ImageData) ctx2.putImageData(src, 0, 0);
              else ctx2.drawImage(src, 0, 0, w, h);
              textures.push({ texId: tm?.id || `TEX#${textures.length + 1}`, width: w, height: h, dataUrl: c.toDataURL('image/png') });
            }
          }
        } else if (args.length >= 9) {
          if (tm) { tm.width = Number(args[3]) || 0; tm.height = Number(args[4]) || 0; }
        }
      } catch {}
      return origTexImage2D.apply(this, args);
    };

    const recordDraw = (gl, mode, count, callName) => {
      if (!recordingPasses && bootPasses.length >= 24) return;
      if (recordingPasses && recordedPasses.length >= 24) return;
      const st = getState(gl);
      const pm = st.program ? programMeta.get(st.program) : null;
      const fm = st.fbo ? fboMeta.get(st.fbo) : null;
      const boundIds = Object.entries(st.boundTextures)
        .filter(([, t]) => Boolean(t))
        .map(([unit, t]) => ({ unit: Number(unit), id: texMeta.get(t)?.id || 'TEX' }));
      const entry = {
        index: (recordingPasses ? recordedPasses.length : bootPasses.length) + 1,
        call: callName,
        mode,
        count,
        programId: pm?.id || null,
        vertexIndex: pm?.vertexIndex || null,
        fragmentIndex: pm?.fragmentIndex || null,
        target: fm ? fm.id : 'screen',
        textures: boundIds,
      };
      if (recordingPasses) recordedPasses.push(entry);
      else bootPasses.push(entry);
    };

    const origDrawArrays = proto.drawArrays;
    proto.drawArrays = function patchedDrawArrays(mode, first, count) {
      recordDraw(this, mode, count, 'drawArrays');
      return origDrawArrays.call(this, mode, first, count);
    };

    const origDrawElements = proto.drawElements;
    proto.drawElements = function patchedDrawElements(mode, count, type, offset) {
      recordDraw(this, mode, count, 'drawElements');
      return origDrawElements.call(this, mode, count, type, offset);
    };

    const origGetUniform = proto.getUniformLocation;
    proto.getUniformLocation = function patchedGetUniform(program, name) {
      const loc = origGetUniform.call(this, program, name);
      if (name) uniforms.add(String(name));
      if (loc && name) {
        try {
          uniformLocNames.set(loc, String(name));
        } catch {}
      }
      return loc;
    };

    const recordUniform = (loc, val) => {
      if (!loc) return;
      const name = uniformLocNames.get(loc);
      if (name && (name in uniformSamples || Object.keys(uniformSamples).length < 64)) {
        uniformSamples[name] = val;
      }
    };

    for (const [fn, arity] of [
      ['uniform1f', 1],
      ['uniform2f', 2],
      ['uniform3f', 3],
      ['uniform4f', 4],
      ['uniform1i', 1],
    ]) {
      const orig = proto[fn];
      if (!orig) continue;
      proto[fn] = function patchedUniform(loc, ...rest) {
        const vals = rest.slice(0, arity).map((n) => (typeof n === 'number' ? Math.round(n * 10000) / 10000 : n));
        recordUniform(loc, arity === 1 ? vals[0] : vals);
        return orig.call(this, loc, ...rest);
      };
    }

    for (const [fn, maxLen] of [
      ['uniform1fv', 4],
      ['uniform2fv', 4],
      ['uniform3fv', 6],
      ['uniform4fv', 8],
    ]) {
      const orig = proto[fn];
      if (!orig) continue;
      proto[fn] = function patchedUniformV(loc, arr, ...rest) {
        if (arr && typeof arr.length === 'number') {
          const slice = Array.from(arr).slice(0, maxLen).map((n) => Math.round(Number(n) * 10000) / 10000);
          recordUniform(loc, slice.length === 1 ? slice[0] : slice);
        }
        return orig.call(this, loc, arr, ...rest);
      };
    }

    const origClearColor = proto.clearColor;
    proto.clearColor = function patchedClearColor(r, g, b, a) {
      const key = `${r.toFixed(3)},${g.toFixed(3)},${b.toFixed(3)},${a.toFixed(3)}`;
      if (!clearColors.includes(key) && clearColors.length < 10) clearColors.push(key);
      return origClearColor.call(this, r, g, b, a);
    };
  }

  if (typeof WebGLRenderingContext !== 'undefined') hookProto(WebGLRenderingContext.prototype, 'webgl');
  if (typeof WebGL2RenderingContext !== 'undefined') hookProto(WebGL2RenderingContext.prototype, 'webgl2');

  // WebGPU WGSL hook.
  if (typeof GPUDevice !== 'undefined' && GPUDevice.prototype && !GPUDevice.prototype.__uuiHooked) {
    GPUDevice.prototype.__uuiHooked = true;
    const origCreateMod = GPUDevice.prototype.createShaderModule;
    if (origCreateMod) {
      GPUDevice.prototype.createShaderModule = function patchedWgsl(desc) {
        if (desc?.code && !webgpuShaders.some((s) => s.source === desc.code)) {
          webgpuShaders.push({ index: webgpuShaders.length + 1, api: 'webgpu', kind: 'wgsl', label: desc.label || null, source: String(desc.code) });
        }
        return origCreateMod.call(this, desc);
      };
    }
  }

  window.__uuiForensics = {
    snapshotUniforms() {
      return JSON.parse(JSON.stringify(uniformSamples));
    },
    async captureRenderGraph() {
      recordedPasses.length = 0;
      recordingPasses = true;
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      recordingPasses = false;
      const list = recordedPasses.length > 0 ? recordedPasses : bootPasses;
      return { passes: list.slice(0, 24) };
    },
    dump() {
      const canvases = [...document.querySelectorAll('canvas')].map((c) => {
        const r = c.getBoundingClientRect();
        const st = getComputedStyle(c);
        return {
          id: c.id || null,
          className: typeof c.className === 'string' ? c.className : '',
          cssW: Math.round(r.width),
          cssH: Math.round(r.height),
          bufW: c.width,
          bufH: c.height,
          dprRatio: r.width > 0 ? Number((c.width / r.width).toFixed(2)) : 1,
          position: st.position,
          zIndex: st.zIndex,
          pointerEvents: st.pointerEvents,
        };
      });

      const libs = [];
      const check = (name, fn) => { try { if (fn()) libs.push(name); } catch {} };
      const has = (sel) => !!document.querySelector(sel);
      check('Three.js', () => !!window.THREE);
      check('GSAP', () => !!window.gsap || !!window.TweenMax);
      check('Motion (Framer Motion)', () => has('[data-projection-id], [data-framer-appear-id], [data-framer-name]'));
      check('PixiJS', () => !!window.PIXI);
      check('Matter.js', () => !!window.Matter);
      check('Lottie', () => !!window.lottie || has('lottie-player, dotlottie-player'));
      check('Rive', () => !!window.rive);
      check('Spline', () => has('spline-viewer'));

      return {
        canvases,
        contexts,
        shaders,
        webgpuShaders,
        uniforms: [...uniforms],
        uniformSamples: JSON.parse(JSON.stringify(uniformSamples)),
        textures,
        clearColors,
        libraries: libs,
      };
    },
  };
}

/** Infer uniform causality from idle/hover/press/pointerSweep/drag snapshots. */
function analyzeUniformCausality(trace) {
  const names = new Set();
  for (const snap of Object.values(trace)) {
    if (Array.isArray(snap)) {
      for (const item of snap) Object.keys(item.uniforms || {}).forEach((k) => names.add(k));
    } else if (snap?.uniforms) {
      Object.keys(snap.uniforms).forEach((k) => names.add(k));
    }
  }

  const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const toVec = (v) => (Array.isArray(v) ? v.map(Number) : [Number(v)]);
  const causality = {};

  for (const name of names) {
    const idle0 = trace.idle0?.uniforms?.[name];
    const idle1 = trace.idle1?.uniforms?.[name];
    const hover = trace.hover?.uniforms?.[name];
    const press = trace.press?.uniforms?.[name];
    const sweep = (trace.sweep || []).map((s) => s.uniforms?.[name]).filter((v) => v !== undefined);
    const firstVal = idle0 ?? idle1 ?? hover ?? sweep[0];

    if (/res(olution)?|size|viewport|dpr/i.test(name)) {
      causality[name] = { binding: 'resolution', value: firstVal };
      continue;
    }

    // Check monotonic clock between idle0 and idle1, or event-driven clock during sweep/press.
    if (typeof idle0 === 'number' && typeof idle1 === 'number' && trace.idle1.t > trace.idle0.t) {
      const dt = (trace.idle1.t - trace.idle0.t) / 1000;
      const diff = idle1 - idle0;
      if (Math.abs(diff) > 0.01 && /time|tick|frame|clock|phase/i.test(name)) {
        causality[name] = { binding: 'clock', rate: round(diff / dt, 3), sample: idle1 };
        continue;
      }
      if (/time|tick|frame|clock|phase/i.test(name) && sweep.length >= 2 && new Set(sweep.map(String)).size >= 2) {
        causality[name] = { binding: 'event_driven_clock', sample: sweep[sweep.length - 1] };
        continue;
      }
    }

    // Check pointer sweep sensitivity.
    const uniqueSweep = new Set(sweep.map((v) => JSON.stringify(v)));
    if (uniqueSweep.size >= 3 && (Array.isArray(firstVal) || /mouse|pointer|cursor|vel|tilt/i.test(name))) {
      causality[name] = { binding: /vel/i.test(name) ? 'pointer_velocity' : 'pointer_reactive', sample: sweep[0] };
      continue;
    }

    if (press !== undefined && hover !== undefined && !eq(press, hover) && /press|down|active|click/i.test(name)) {
      causality[name] = { binding: 'press_reactive', from: hover, to: press };
      continue;
    }

    if (hover !== undefined && idle1 !== undefined && !eq(hover, idle1) && /hover|focus|enter/i.test(name)) {
      causality[name] = { binding: 'hover_reactive', from: idle1, to: hover };
      continue;
    }

    // Fallback monotonic clock detection for unnamed time uniforms.
    if (typeof idle0 === 'number' && typeof idle1 === 'number' && trace.idle1.t > trace.idle0.t) {
      const dt = (trace.idle1.t - trace.idle0.t) / 1000;
      const diff = idle1 - idle0;
      if (Math.abs(diff) > 0.02 && toVec(idle1).length === 1 && uniqueSweep.size >= 2) {
        causality[name] = { binding: 'clock', rate: round(diff / dt, 3), sample: idle1 };
        continue;
      }
    }

    causality[name] = { binding: 'const', value: firstVal };
  }

  return causality;
}

function sliceScriptSource(source, lineNumber, columnNumber, maxChars = 2400) {
  const lines = source.split(/\r?\n/);
  const targetLine = lines[lineNumber] ?? '';
  let snippet;
  if (targetLine.length > 400) {
    const start = Math.max(0, columnNumber - 400);
    const end = Math.min(targetLine.length, columnNumber + maxChars - 400);
    snippet = targetLine
      .slice(start, end)
      .replace(/([;{}])/g, '$1\n')
      .replace(/\n{2,}/g, '\n');
  } else {
    const from = Math.max(0, lineNumber - 12);
    const to = Math.min(lines.length, lineNumber + 60);
    snippet = lines
      .slice(from, to)
      .map((l, idx) => `${String(from + idx + 1).padStart(4)} | ${l}`)
      .join('\n');
  }
  return snippet.slice(0, maxChars);
}

await mkdir(outDir, { recursive: true });
const browser = await launchBrowser();
const context = await browser.newContext({
  viewport,
  deviceScaleFactor: 1,
  colorScheme: values.theme || undefined,
});
await context.addInitScript(installGpuHook);
const page = await context.newPage();

const cdp = await context.newCDPSession(page);
const scriptsById = new Map();
cdp.on('Debugger.scriptParsed', (ev) => {
  scriptsById.set(ev.scriptId, { url: ev.url || '(inline)', length: ev.length || 0 });
});
await cdp.send('Debugger.enable');
await cdp.send('DOM.enable');

let blueprint;
let runtimeForensics;
let renderGraph = { passes: [] };
let uniformTrace = { idle0: null, idle1: null, hover: null, press: null, sweep: [], drag: null };
let probeReport = { hover: [], press: [], pointerSweep: [], drag: null, widgets: [], animations: [] };
const extractedHandlers = [];

try {
  process.stdout.write(`Capturing component from ${target.href} ... `);
  const resp = await page.goto(target.href, { waitUntil: 'load', timeout: 60000 }).catch((err) => {
    fail(`could not open ${target.href}: ${err.message.split('\n')[0]}`);
  });
  if (resp && resp.status() >= 400) {
    fail(`${target.href} returned HTTP ${resp.status()}. Do not bypass auth, paywalls, or bot challenges.`);
  }
  await page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => {});
  await sleep(waitMs);

  if (values.selector) {
    const count = await page.locator(values.selector).count();
    if (count === 0) fail(`--selector "${values.selector}" matched no elements on ${target.href}`);
    await page.locator(values.selector).first().scrollIntoViewIfNeeded().catch(() => {});
    await sleep(180);
  }

  // Record idle0 -> idle1 uniform evolution & 2-frame WebGL Render-Pass DAG.
  uniformTrace.idle0 = { t: Date.now(), uniforms: await page.evaluate(() => window.__uuiForensics?.snapshotUniforms() ?? {}) };
  renderGraph = await page.evaluate(() => window.__uuiForensics?.captureRenderGraph?.() ?? { passes: [] });
  await sleep(220);
  uniformTrace.idle1 = { t: Date.now(), uniforms: await page.evaluate(() => window.__uuiForensics?.snapshotUniforms() ?? {}) };

  blueprint = await page.evaluate(browserExtractComponentBlueprint, {
    selector: values.selector ?? null,
    maxElements: 80,
  });

  const rect = blueprint.root.rect;
  const clipX = Math.max(0, Math.floor(rect.viewportX));
  const clipY = Math.max(0, Math.floor(rect.viewportY));
  const clipW = Math.max(2, Math.min(viewport.width - clipX, Math.ceil(rect.width)));
  const clipH = Math.max(2, Math.min(viewport.height - clipY, Math.ceil(rect.height)));

  await page.screenshot({
    path: join(outDir, 'component.png'),
    clip: { x: clipX, y: clipY, width: clipW, height: clipH },
    type: 'png',
  });

  // Detect DOM occlusion over the target (e.g. hidden/background Canvas2D behind overlay text)
  // and dump direct canvas pixel buffer if target is a <canvas>.
  const occlusionAndCanvas = await page.evaluate((sel) => {
    const el = document.querySelector(sel);
    if (!el) return { occludedByDom: false, canvasDataUrl: null };
    const r = el.getBoundingClientRect();
    const topEl = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    const occludedByDom = Boolean(topEl && topEl !== el && !el.contains(topEl) && !topEl.contains(el));
    let canvasDataUrl = null;
    const canvas = el.tagName === 'CANVAS' ? el : el.querySelector('canvas');
    if (canvas) {
      try { canvasDataUrl = canvas.toDataURL('image/png'); } catch {}
    }
    return { occludedByDom, topTag: topEl?.tagName?.toLowerCase() || null, canvasDataUrl };
  }, values.selector || blueprint.root.selector);
  if (occlusionAndCanvas.canvasDataUrl) {
    const b64 = occlusionAndCanvas.canvasDataUrl.split(',')[1];
    if (b64) await writeFile(join(outDir, 'canvas-raw.png'), Buffer.from(b64, 'base64'));
  }
  blueprint.root.occludedByDom = occlusionAndCanvas.occludedByDom;
  blueprint.root.occludingTag = occlusionAndCanvas.occludedByDom ? occlusionAndCanvas.topTag : null;

  const ctxX = Math.max(0, clipX - contextPadding);
  const ctxY = Math.max(0, clipY - contextPadding);
  const ctxW = Math.max(2, Math.min(viewport.width - ctxX, clipW + (clipX - ctxX) + contextPadding));
  const ctxH = Math.max(2, Math.min(viewport.height - ctxY, clipH + (clipY - ctxY) + contextPadding));
  await page.screenshot({
    path: join(outDir, 'context.png'),
    clip: { x: ctxX, y: ctxY, width: ctxW, height: ctxH },
    type: 'png',
  });

  // Slice attached event listeners via CDP DOMDebugger.getEventListeners.
  const selArg = JSON.stringify(values.selector || blueprint.root.selector);
  const targetExpr = `(() => {
    const root = document.querySelector(${selArg}) || document.body;
    const list = [root, ...root.querySelectorAll('canvas, button, a, input, [role="tab"], [role="button"], [role="switch"], [data-interactive]')];
    return [...new Set(list)].slice(0, 12);
  })()`;

  const evalRes = await cdp.send('Runtime.evaluate', { expression: targetExpr, returnByValue: false });
  if (evalRes.result?.objectId) {
    const props = await cdp.send('Runtime.getProperties', {
      objectId: evalRes.result.objectId,
      ownProperties: true,
    });
    const seenLoc = new Set();
    const handlersDir = join(outDir, 'handlers');
    await mkdir(handlersDir, { recursive: true });
    const interesting = new Set([
      'pointermove', 'pointerdown', 'pointerup', 'pointerenter', 'pointerleave',
      'mousemove', 'mousedown', 'mouseup', 'touchstart', 'touchmove',
      'wheel', 'scroll', 'click', 'keydown', 'dragstart', 'input', 'change',
    ]);

    const objectIds = [];
    for (const prop of props.result) {
      if (/^\d+$/.test(prop.name) && prop.value?.objectId) objectIds.push(prop.value.objectId);
    }
    const winRes = await cdp.send('Runtime.evaluate', { expression: 'window', returnByValue: false }).catch(() => null);
    if (winRes?.result?.objectId) objectIds.push(winRes.result.objectId);

    for (const objId of objectIds) {
      const desc = await cdp
        .send('Runtime.callFunctionOn', {
          objectId: objId,
          functionDeclaration: `function() {
            if (this === window) return { tag: 'window', id: null, cls: '', text: '' };
            return { tag: this.tagName?.toLowerCase() || 'node', id: this.id || null, cls: String(this.className || '').slice(0, 50), text: (this.innerText || '').trim().slice(0, 36) };
          }`,
          returnByValue: true,
        })
        .catch(() => null);
      const nodeLabel = desc?.result?.value || { tag: 'element' };
      const listenersRes = await cdp
        .send('DOMDebugger.getEventListeners', { objectId: objId, depth: 1 })
        .catch(() => ({ listeners: [] }));

      for (const listener of listenersRes.listeners || []) {
        if (!interesting.has(listener.type)) continue;
        const locKey = `${listener.type}|${listener.scriptId}|${listener.lineNumber}|${listener.columnNumber}`;
        if (seenLoc.has(locKey)) continue;
        seenLoc.add(locKey);

        const scriptInfo = scriptsById.get(listener.scriptId) || { url: '(unknown)' };
        let file = null;
        try {
          const srcRes = await cdp.send('Debugger.getScriptSource', { scriptId: listener.scriptId });
          if (srcRes?.scriptSource) {
            const snippet = sliceScriptSource(srcRes.scriptSource, listener.lineNumber, listener.columnNumber);
            const fname = `${String(extractedHandlers.length + 1).padStart(2, '0')}-${listener.type}-${slugify(nodeLabel.id || nodeLabel.tag, 24)}.js`;
            await writeFile(
              join(handlersDir, fname),
              `// Event: ${listener.type} on <${nodeLabel.tag}${nodeLabel.id ? '#' + nodeLabel.id : ''}> (${nodeLabel.text || nodeLabel.cls})\n// Source: ${scriptInfo.url}:${listener.lineNumber + 1}:${listener.columnNumber + 1}\n\n${snippet}\n`,
              'utf8',
            );
            file = `handlers/${fname}`;
          }
        } catch {}
        extractedHandlers.push({
          event: listener.type,
          element: nodeLabel,
          scriptUrl: scriptInfo.url,
          line: listener.lineNumber + 1,
          column: listener.columnNumber + 1,
          file,
        });
      }
    }
  }

  // Probe component interactions + capture uniform causality at each state.
  if (!values['no-interact']) {
    await page.route('**/*', (route) => {
      if (route.request().method() !== 'GET') return route.abort();
      return route.continue();
    });

    const activeSel = values.selector || blueprint.root.selector;

    // 1. Active Web Animations inside component (including getKeyframes!).
    probeReport.animations = await page.evaluate((sel) => {
      const root = document.querySelector(sel) || document.body;
      return document
        .getAnimations()
        .filter((a) => a.effect?.target instanceof Element && root.contains(a.effect.target))
        .slice(0, 12)
        .map((a) => {
          const t = a.effect.getComputedTiming();
          let keyframes = [];
          try {
            keyframes = a.effect.getKeyframes().slice(0, 6);
          } catch {}
          return {
            name: a.animationName || a.transitionProperty || a.id || 'script',
            tag: a.effect.target.tagName.toLowerCase(),
            durationMs: typeof t.duration === 'number' ? Math.round(t.duration) : String(t.duration),
            iterations: t.iterations === Infinity ? 'infinite' : t.iterations,
            easing: t.easing,
            keyframes,
          };
        });
    }, activeSel);

    const snapNode = (sel) =>
      page.evaluate((s) => {
        const el = document.querySelector(s);
        if (!el) return null;
        const c = getComputedStyle(el);
        const r = el.getBoundingClientRect();
        const vars = {};
        const inline = el.getAttribute('style') || '';
        for (const m of inline.matchAll(/(--[\w-]+)\s*:\s*([^;]+)/g)) vars[m[1]] = m[2].trim();
        return {
          transform: c.transform,
          opacity: c.opacity,
          boxShadow: c.boxShadow,
          backgroundColor: c.backgroundColor,
          filter: c.filter,
          backdropFilter: c.backdropFilter || c.webkitBackdropFilter,
          borderColor: c.borderTopColor,
          x: Math.round(r.left * 10) / 10,
          y: Math.round(r.top * 10) / 10,
          vars,
        };
      }, sel);

    const diffSnaps = (a, b) => {
      if (!a || !b) return {};
      const out = {};
      for (const k of ['transform', 'opacity', 'boxShadow', 'backgroundColor', 'filter', 'backdropFilter', 'borderColor']) {
        if (a[k] !== b[k]) out[k] = { from: a[k], to: b[k] };
      }
      if (Math.abs(a.x - b.x) > 1 || Math.abs(a.y - b.y) > 1) {
        out.position = { dx: round(b.x - a.x, 1), dy: round(b.y - a.y, 1) };
      }
      if (JSON.stringify(a.vars) !== JSON.stringify(b.vars)) {
        out.cssVars = { from: a.vars, to: b.vars };
      }
      return out;
    };

    const centerX = clipX + clipW / 2;
    const centerY = clipY + clipH / 2;

    // 2. Hover + Press on root component.
    await page.mouse.move(2, 2);
    await sleep(120);
    const restSnap = await snapNode(activeSel);
    await page.mouse.move(centerX, centerY, { steps: 6 });
    await sleep(220);
    const hoverSnap = await snapNode(activeSel);
    uniformTrace.hover = { t: Date.now(), uniforms: await page.evaluate(() => window.__uuiForensics?.snapshotUniforms() ?? {}) };
    const hoverChanges = diffSnaps(restSnap, hoverSnap);
    probeReport.hover.push({ selector: activeSel, changed: Object.keys(hoverChanges).length > 0, changes: hoverChanges });

    await page.mouse.down();
    await sleep(150);
    const pressSnap = await snapNode(activeSel);
    uniformTrace.press = { t: Date.now(), uniforms: await page.evaluate(() => window.__uuiForensics?.snapshotUniforms() ?? {}) };
    const pressChanges = diffSnaps(hoverSnap, pressSnap);
    await page.mouse.up();
    await sleep(120);
    probeReport.press.push({ selector: activeSel, changed: Object.keys(pressChanges).length > 0, changes: pressChanges });

    // 3. 5-point pointer-sweep across the component.
    const points = [
      [0.15, 0.2],
      [0.85, 0.2],
      [0.5, 0.5],
      [0.15, 0.8],
      [0.85, 0.8],
    ];
    const sweepTransforms = new Set();
    const sweepVars = new Set();
    const sweepHashes = new Set();
    for (const [fx, fy] of points) {
      await page.mouse.move(clipX + clipW * fx, clipY + clipH * fy, { steps: 5 });
      await sleep(140);
      const s = await snapNode(activeSel);
      if (s?.transform) sweepTransforms.add(s.transform);
      if (s?.vars && Object.keys(s.vars).length) sweepVars.add(JSON.stringify(s.vars));
      uniformTrace.sweep.push({
        fx,
        fy,
        uniforms: await page.evaluate(() => window.__uuiForensics?.snapshotUniforms() ?? {}),
      });
      const shot = await page.screenshot({
        clip: { x: clipX, y: clipY, width: clipW, height: clipH },
        type: 'png',
      });
      sweepHashes.add(createHash('sha1').update(shot).digest('hex'));
    }
    const transformVaries = sweepTransforms.size > 1;
    const cssVarsVary = sweepVars.size > 1;
    const pixelsVary = sweepHashes.size > 1;
    probeReport.pointerSweep.push({
      selector: activeSel,
      transformVaries,
      cssVarsVary,
      pixelsVary,
      changed: transformVaries || cssVarsVary || pixelsVary,
      sampleTransforms: [...sweepTransforms].slice(0, 3),
    });

    // 4. Drag probe.
    await page.mouse.move(centerX, centerY);
    await sleep(80);
    const beforeDrag = await snapNode(activeSel);
    const beforeDragShot = createHash('sha1')
      .update(await page.screenshot({ clip: { x: ctxX, y: ctxY, width: ctxW, height: ctxH }, type: 'png' }))
      .digest('hex');
    await page.mouse.down();
    await page.mouse.move(Math.min(viewport.width - 10, centerX + 56), Math.min(viewport.height - 10, centerY + 28), {
      steps: 8,
    });
    await sleep(160);
    const duringDrag = await snapNode(activeSel);
    uniformTrace.drag = { t: Date.now(), uniforms: await page.evaluate(() => window.__uuiForensics?.snapshotUniforms() ?? {}) };
    const duringDragShot = createHash('sha1')
      .update(await page.screenshot({ clip: { x: ctxX, y: ctxY, width: ctxW, height: ctxH }, type: 'png' }))
      .digest('hex');
    await page.mouse.up();
    await sleep(120);
    const dragDelta = diffSnaps(beforeDrag, duringDrag);
    probeReport.drag = {
      selector: activeSel,
      moved: Boolean(dragDelta.position || dragDelta.transform || beforeDragShot !== duringDragShot),
      delta: dragDelta,
      pixelsChanged: beforeDragShot !== duringDragShot,
    };

    // 5. Interactive child controls.
    const controlSelectors = await page.evaluate((sel) => {
      const root = document.querySelector(sel) || document.body;
      return [...root.querySelectorAll('button, [role="tab"], [role="switch"], summary')]
        .slice(0, 6)
        .map((el, i) => {
          el.setAttribute('data-uui-ctl', String(i));
          return {
            idx: i,
            tag: el.tagName.toLowerCase(),
            role: el.getAttribute('role'),
            label: (el.getAttribute('aria-label') || el.innerText || '').trim().slice(0, 40),
          };
        });
    }, activeSel);

    for (const ctl of controlSelectors) {
      const loc = page.locator(`[data-uui-ctl="${ctl.idx}"]`).first();
      const before = await page.evaluate((sel) => (document.querySelector(sel)?.innerText || '').slice(0, 200), activeSel);
      const beforeAria = await loc.getAttribute('aria-selected').catch(() => null);
      const beforeChecked = await loc.getAttribute('aria-checked').catch(() => null);
      await loc.click({ timeout: 2000 }).catch(() => {});
      await sleep(140);
      const after = await page.evaluate((sel) => (document.querySelector(sel)?.innerText || '').slice(0, 200), activeSel);
      const afterAria = await loc.getAttribute('aria-selected').catch(() => null);
      const afterChecked = await loc.getAttribute('aria-checked').catch(() => null);
      probeReport.widgets.push({
        ...ctl,
        responded: before !== after || beforeAria !== afterAria || beforeChecked !== afterChecked,
      });
    }
  }

  runtimeForensics = await page.evaluate(() => window.__uuiForensics?.dump() ?? null);
  console.log('done');
} finally {
  await browser.close();
}

// Save raw + de-bloated GLSL & WGSL shaders to disk.
const shadersDir = join(outDir, 'shaders');
const savedShaders = [];
const savedWebgpuShaders = [];
const shaderSources = [];
const shaderFileByIndex = new Map();

if (runtimeForensics?.shaders?.length) {
  await mkdir(shadersDir, { recursive: true });
  for (const sh of runtimeForensics.shaders) {
    const ext = sh.kind === 'vertex' ? 'vert.glsl' : sh.kind === 'fragment' ? 'frag.glsl' : 'glsl';
    const file = `shader-${String(sh.index).padStart(2, '0')}.${ext}`;
    const cleanFile = `shader-${String(sh.index).padStart(2, '0')}.clean.${ext}`;
    const debloated = debloatGlsl(sh.source);
    await writeFile(join(shadersDir, file), `${sh.source.trim()}\n`, 'utf8');
    await writeFile(join(shadersDir, cleanFile), debloated.cleanSource, 'utf8');
    savedShaders.push({
      index: sh.index,
      api: sh.api,
      kind: sh.kind,
      file: `shaders/${file}`,
      cleanFile: `shaders/${cleanFile}`,
      lines: debloated.lineCountRaw,
      cleanLines: debloated.lineCountClean,
      uniforms: debloated.uniforms,
      samplers: debloated.samplers,
      features: debloated.features,
    });
    shaderFileByIndex.set(sh.index, `shaders/${cleanFile}`);
    shaderSources.push(debloated.cleanSource);
  }
}

if (runtimeForensics?.webgpuShaders?.length) {
  await mkdir(shadersDir, { recursive: true });
  for (const sh of runtimeForensics.webgpuShaders) {
    const file = `webgpu-${String(sh.index).padStart(2, '0')}.wgsl`;
    const debloated = debloatGlsl(sh.source);
    await writeFile(join(shadersDir, file), `${sh.source.trim()}\n`, 'utf8');
    savedWebgpuShaders.push({
      index: sh.index,
      label: sh.label,
      file: `shaders/${file}`,
      lines: debloated.lineCountRaw,
      uniforms: debloated.uniforms,
      features: debloated.features,
    });
    shaderSources.push(sh.source);
  }
}

// Save small static textures.
const savedTextures = [];
if (runtimeForensics?.textures?.length) {
  const texDir = join(outDir, 'textures');
  await mkdir(texDir, { recursive: true });
  for (let i = 0; i < runtimeForensics.textures.length; i += 1) {
    const t = runtimeForensics.textures[i];
    const b64 = String(t.dataUrl || '').split(',')[1];
    if (!b64) continue;
    const file = `tex-${String(i + 1).padStart(2, '0')}-${slugify(t.texId, 16)}.png`;
    await writeFile(join(texDir, file), Buffer.from(b64, 'base64'));
    savedTextures.push({ texId: t.texId, width: t.width, height: t.height, file: `textures/${file}` });
  }
}

// Resolve renderGraph shader filenames.
const resolvedPasses = (renderGraph?.passes || []).map((p) => ({
  ...p,
  vertexFile: p.vertexIndex ? shaderFileByIndex.get(p.vertexIndex) || null : null,
  fragmentFile: p.fragmentIndex ? shaderFileByIndex.get(p.fragmentIndex) || null : null,
}));

// Save SVG filters to disk.
const svgFilterDir = join(outDir, 'svg-filters');
const savedSvgFilters = [];
if (blueprint.svgFilters?.length) {
  await mkdir(svgFilterDir, { recursive: true });
  for (let i = 0; i < blueprint.svgFilters.length; i += 1) {
    const f = blueprint.svgFilters[i];
    const file = `filter-${String(i + 1).padStart(2, '0')}-${slugify(f.id || 'svg', 24)}.svg`;
    await writeFile(join(svgFilterDir, file), `<svg xmlns="http://www.w3.org/2000/svg"><defs>${f.outerHTML}</defs></svg>\n`, 'utf8');
    savedSvgFilters.push({ id: f.id, file: `svg-filters/${file}`, primitives: f.primitives });
  }
}

const uniformCausality = analyzeUniformCausality(uniformTrace);
const tokens = extractComponentTokens(blueprint);
const forensicsReport = {
  url: target.href,
  selector: values.selector || blueprint.root.selector,
  capturedAt: new Date().toISOString(),
  libraries: runtimeForensics?.libraries ?? [],
  canvases: runtimeForensics?.canvases ?? [],
  webglContexts: (runtimeForensics?.contexts ?? []).filter((c) => /webgl/i.test(c.type)),
  shaders: savedShaders,
  webgpuShaders: savedWebgpuShaders,
  renderGraph: { passes: resolvedPasses },
  textures: savedTextures,
  uniforms: runtimeForensics?.uniforms ?? [],
  uniformSamples: runtimeForensics?.uniformSamples ?? {},
  uniformCausality,
  clearColors: runtimeForensics?.clearColors ?? [],
  svgFilters: savedSvgFilters,
  eventHandlers: extractedHandlers,
};

const materialReport = classifyUrlMaterial({
  blueprint,
  forensics: { ...forensicsReport, shaderSources },
  probe: probeReport,
});

const compactBlueprint = { ...blueprint, svgFilters: savedSvgFilters };
const componentIr = buildIrFromUrl({
  blueprint: compactBlueprint,
  tokens,
  forensics: forensicsReport,
  probe: probeReport,
  material: materialReport,
});

await writeJson(join(outDir, 'blueprint.json'), compactBlueprint);
await writeJson(join(outDir, 'tokens.json'), tokens);
await writeJson(join(outDir, 'forensics.json'), forensicsReport);
await writeJson(join(outDir, 'probe.json'), probeReport);
await writeJson(join(outDir, 'material.json'), materialReport);
await writeJson(irOutPath, componentIr);

console.log(`Saved URL component artifacts to ${outDir}/ and IR to ${irOutPath}`);
console.log(`- Root: ${blueprint.root.selector} (${blueprint.root.rect.width}x${blueprint.root.rect.height}px) | Archetype: ${componentIr.archetype}`);
console.log(`- Material hint: ${materialReport.materialHint}`);
console.log(`- Shaders: ${savedShaders.length} GLSL + ${savedWebgpuShaders.length} WGSL | Passes: ${resolvedPasses.length} | Textures: ${savedTextures.length} | SVG filters: ${savedSvgFilters.length} | Handlers: ${extractedHandlers.length}`);
console.log(`- Interactions: hover=${materialReport.hoverChanged}, pointerSweep=${materialReport.pointerReactive}, drag=${materialReport.draggable}`);
console.log('Next: node autotune.mjs && node inspect.mjs ir | graph | style | shaders');
