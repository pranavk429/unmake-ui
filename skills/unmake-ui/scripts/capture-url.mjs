#!/usr/bin/env node
// Live URL Component Extractor, Target-Scoped GPU Render-Pass DAG, WebGPU, Uniform Causality Tracer,
// GLSL De-bloater, SVG/CDP Forensics, State Capture & Auto-IR v3.0 Builder for unmake-ui v3.0
// (by Pranav / @pranavk429).
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { parseArgs } from 'node:util';
import sharp from 'sharp';
import { launchBrowser } from './lib/browser.mjs';
import { assertSafeUrl, fail, parseSize, round, sleep, slugify, writeJson } from './lib/common.mjs';
import { debloatGlsl } from './lib/glsl-debloat.mjs';
import { buildIrFromUrl } from './lib/ir.mjs';
import {
  browserExtractComponentBlueprint,
  browserResolveAndScrollRoot,
  classifyUrlMaterial,
  extractComponentTokens,
} from './lib/style-utils.mjs';

const HELP = `Usage: node capture-url.mjs <url> [options]

Isolates a UI component from a live URL and writes compact, structured artifacts to .uui/url/
plus a canonical .uui/component.ir.json v3.0 draft:
  - Visual crops (component.png, context.png, plus hover/focus/press/selected state PNGs)
  - Computed style/layout blueprint, semantic DOM tree, pseudo-elements, controls & states (blueprint.json)
  - Design tokens + recursive @keyframes/@property/CSS variables (tokens.json)
  - Target-scoped WebGL1/2 Render-Pass DAG, FBO topology, static textures, WebGPU WGSL shaders
  - GLSL de-bloated clean shaders (shaders/*.clean.glsl) & Uniform Causality Table
  - Target-scoped SVG <filter> chains (svg-filters/*.svg) & CDP event-listener slices (handlers/*.js)
  - Passive WAAPI animations, idle baseline, hover/focus/press/sweep/drag & control probes (probe.json)

Options:
  --selector <css>     CSS selector for the target component (auto-detects if omitted; fails if no match)
  --out <dir>          Output directory (default: .uui/url)
  --ir <path>          Output path for component IR (default: <out>/../component.ir.json)
  --viewport <WxH>     Viewport size (default: 1440x900)
  --theme <light|dark> Emulate color scheme
  --wait <ms>          Wait after load for shaders/animations to settle (default: 1200)
  --padding <px>       Padding around component for context.png (default: 48)
  --allow-local        Allow localhost / private network URLs (blocked by default for SSRF safety)
  --no-interact        Skip active hover/focus/press/sweep/drag/widget probing (still captures passive WAAPI)
  --passive            Alias for --no-interact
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
    'allow-local': { type: 'boolean', default: false },
    'no-interact': { type: 'boolean', default: false },
    passive: { type: 'boolean', default: false },
    help: { type: 'boolean', short: 'h', default: false },
  },
});

if (values.help || positionals.length === 0) {
  console.log(HELP);
  process.exit(values.help ? 0 : 1);
}

let target;
try {
  target = await assertSafeUrl(positionals[0], { allowLocal: values['allow-local'] });
} catch (err) {
  fail(err.message);
}

const viewport = parseSize(values.viewport, '--viewport');
if (values.theme && !['light', 'dark'].includes(values.theme)) {
  fail('--theme must be light or dark');
}

const parseNonNegNum = (raw, fallback) => {
  if (raw === undefined || raw === null || raw === '') return fallback;
  const n = Number(raw);
  return Number.isFinite(n) ? n : fallback;
};

const waitMs = Math.min(15000, Math.max(0, parseNonNegNum(values.wait, 1200)));
const contextPadding = Math.min(240, Math.max(0, parseNonNegNum(values.padding, 48)));
const isPassive = Boolean(values['no-interact'] || values.passive);
const outDir = values.out;
const irOutPath = values.ir || join(dirname(outDir), 'component.ir.json');

/** Computes normalized mean absolute RGB diff (0..1) and changed-pixel fraction between two PNG buffers. */
async function comparePngBuffers(bufA, bufB) {
  if (!bufA || !bufB) return { meanAbsDiff: 0, changedPixelRatio: 0 };
  if (bufA.equals(bufB)) return { meanAbsDiff: 0, changedPixelRatio: 0 };
  try {
    const a = await sharp(bufA).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const b = await sharp(bufB)
      .resize(a.info.width, a.info.height, { fit: 'fill' })
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    const da = a.data;
    const db = b.data;
    const pixelCount = a.info.width * a.info.height;
    if (pixelCount <= 0) return { meanAbsDiff: 0, changedPixelRatio: 0 };
    let sumAbs = 0;
    let changed = 0;
    for (let i = 0; i < da.length; i += 4) {
      const dr = Math.abs(da[i] - db[i]);
      const dg = Math.abs(da[i + 1] - db[i + 1]);
      const dblue = Math.abs(da[i + 2] - db[i + 2]);
      const avg = (dr + dg + dblue) / 3;
      sumAbs += avg;
      if (avg > 6) changed += 1;
    }
    return {
      meanAbsDiff: sumAbs / (pixelCount * 255),
      changedPixelRatio: changed / pixelCount,
    };
  } catch {
    return { meanAbsDiff: 0, changedPixelRatio: 0 };
  }
}

/** Extracts 2D translation (tx, ty) in px from a computed CSS matrix(...) or matrix3d(...) transform string. */
function parseTransformTranslation(transformStr) {
  if (!transformStr || transformStr === 'none') return { tx: 0, ty: 0 };
  const m3d = /^matrix3d\(([^)]+)\)$/.exec(transformStr.trim());
  if (m3d) {
    const vals = m3d[1].split(',').map((s) => Number(s.trim()));
    if (vals.length === 16 && Number.isFinite(vals[12]) && Number.isFinite(vals[13])) {
      return { tx: vals[12], ty: vals[13] };
    }
  }
  const m2d = /^matrix\(([^)]+)\)$/.exec(transformStr.trim());
  if (m2d) {
    const vals = m2d[1].split(',').map((s) => Number(s.trim()));
    if (vals.length === 6 && Number.isFinite(vals[4]) && Number.isFinite(vals[5])) {
      return { tx: vals[4], ty: vals[5] };
    }
  }
  return { tx: 0, ty: 0 };
}

/** Pre-load target-scoped WebGL1/2 Render-Pass DAG + Uniform Snapshot + Texture + WebGPU forensics hook. */
function installGpuHook() {
  if (window.__uuiForensics) return;
  const shaders = [];
  const webgpuShaders = [];
  const uniforms = new Set();
  const uniformSamples = {}; // flat latest values
  const scopedUniformSamples = {}; // key: "programId:name" -> { programId, canvasId, name, value }
  const uniformSamplesByCanvas = {}; // key: canvasId -> { name: value }
  const clearColors = [];
  const contexts = [];
  const textures = []; // captured small static dataURLs

  const canvasIds = new WeakMap();
  const ctxCanvasId = new WeakMap();
  const shaderMeta = new WeakMap();
  const programMeta = new WeakMap();
  const fboMeta = new WeakMap();
  const texMeta = new WeakMap();
  const uniformLocMeta = new WeakMap();

  let canvasSeq = 0;
  let programSeq = 0;
  let fboSeq = 0;
  let texSeq = 0;

  // Render-pass recording: capture initial boot passes AND a fresh 2-rAF live snapshot.
  let recordingPasses = false;
  const bootPasses = [];
  const recordedPasses = [];

  function tagCanvas(canvas) {
    if (!canvas) return null;
    let cid = canvasIds.get(canvas);
    if (!cid) {
      const existingAttr =
        typeof canvas.getAttribute === 'function' ? canvas.getAttribute('data-uui-canvas-id') : null;
      cid = existingAttr || `uui-canvas-${++canvasSeq}`;
      canvasIds.set(canvas, cid);
      try {
        if (typeof canvas.setAttribute === 'function') {
          canvas.setAttribute('data-uui-canvas-id', cid);
        }
      } catch {}
    }
    return cid;
  }

  function getGlCanvasId(gl) {
    if (!gl) return null;
    const known = ctxCanvasId.get(gl);
    if (known) return known;
    if (gl.canvas) {
      const cid = tagCanvas(gl.canvas);
      if (cid) ctxCanvasId.set(gl, cid);
      return cid;
    }
    return null;
  }

  const origGetContext = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function patchedGetContext(type, attrs) {
    const ctx = origGetContext.call(this, type, attrs);
    if (ctx) {
      const canvasId = tagCanvas(this);
      try {
        ctxCanvasId.set(ctx, canvasId);
      } catch {}
      contexts.push({
        canvasId,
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
        const kind =
          type === this.VERTEX_SHADER ? 'vertex' : type === this.FRAGMENT_SHADER ? 'fragment' : String(type);
        shaderMeta.set(sh, { api: apiName, kind, index: null, canvasId: getGlCanvasId(this) });
      }
      return sh;
    };

    const origShaderSource = proto.shaderSource;
    proto.shaderSource = function patchedShaderSource(shader, source) {
      const canvasId = getGlCanvasId(this);
      const meta = shaderMeta.get(shader) || { api: apiName, kind: 'unknown', index: null, canvasId };
      if (!meta.canvasId && canvasId) meta.canvasId = canvasId;
      const text = String(source || '');
      if (text) {
        let existing = shaders.find((s) => s.source === text && s.kind === meta.kind);
        if (!existing) {
          existing = {
            index: shaders.length + 1,
            api: meta.api,
            kind: meta.kind,
            source: text,
            canvasIds: meta.canvasId ? [meta.canvasId] : [],
          };
          shaders.push(existing);
        } else if (meta.canvasId && !existing.canvasIds.includes(meta.canvasId)) {
          existing.canvasIds.push(meta.canvasId);
        }
        meta.index = existing.index;
        shaderMeta.set(shader, meta);
      }
      return origShaderSource.call(this, shader, source);
    };

    const origCreateProgram = proto.createProgram;
    proto.createProgram = function patchedCreateProgram() {
      const prog = origCreateProgram.call(this);
      if (prog) {
        programMeta.set(prog, {
          id: ++programSeq,
          canvasId: getGlCanvasId(this),
          vertexShader: null,
          fragmentShader: null,
          vertexIndex: null,
          fragmentIndex: null,
        });
      }
      return prog;
    };

    const origAttachShader = proto.attachShader;
    proto.attachShader = function patchedAttachShader(prog, sh) {
      const pm = programMeta.get(prog);
      const sm = shaderMeta.get(sh);
      if (pm && sm) {
        if (!pm.canvasId) pm.canvasId = sm.canvasId || getGlCanvasId(this);
        if (sm.kind === 'vertex') {
          pm.vertexShader = sh;
          if (sm.index != null) pm.vertexIndex = sm.index;
        }
        if (sm.kind === 'fragment') {
          pm.fragmentShader = sh;
          if (sm.index != null) pm.fragmentIndex = sm.index;
        }
      }
      return origAttachShader.call(this, prog, sh);
    };

    const resolveProgramShaders = (pm, gl) => {
      if (!pm) return;
      if (!pm.canvasId && gl) pm.canvasId = getGlCanvasId(gl);
      if (pm.vertexShader) {
        const sm = shaderMeta.get(pm.vertexShader);
        if (sm?.index != null) pm.vertexIndex = sm.index;
      }
      if (pm.fragmentShader) {
        const sm = shaderMeta.get(pm.fragmentShader);
        if (sm?.index != null) pm.fragmentIndex = sm.index;
      }
    };

    const origLinkProgram = proto.linkProgram;
    if (origLinkProgram) {
      proto.linkProgram = function patchedLinkProgram(prog) {
        const pm = programMeta.get(prog);
        resolveProgramShaders(pm, this);
        return origLinkProgram.call(this, prog);
      };
    }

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
      if (tex) {
        texMeta.set(tex, {
          id: `TEX#${++texSeq}`,
          canvasId: getGlCanvasId(this),
          width: 0,
          height: 0,
          isFboAttachment: false,
        });
      }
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
        const canvasId = tm?.canvasId || getGlCanvasId(this);
        if (args.length === 6) {
          const src = args[5];
          const w = src?.naturalWidth || src?.width || 0;
          const h = src?.naturalHeight || src?.height || 0;
          if (tm) {
            tm.width = w;
            tm.height = h;
          }
          if (
            w > 0 &&
            h > 0 &&
            w <= 512 &&
            h <= 512 &&
            textures.length < 6 &&
            !textures.some((t) => t.texId === tm?.id)
          ) {
            const c = document.createElement('canvas');
            c.width = w;
            c.height = h;
            const ctx2 = c.getContext('2d');
            if (ctx2) {
              if (src instanceof ImageData) ctx2.putImageData(src, 0, 0);
              else ctx2.drawImage(src, 0, 0, w, h);
              textures.push({
                texId: tm?.id || `TEX#${textures.length + 1}`,
                canvasId,
                width: w,
                height: h,
                dataUrl: c.toDataURL('image/png'),
              });
            }
          }
        } else if (args.length >= 9) {
          if (tm) {
            tm.width = Number(args[3]) || 0;
            tm.height = Number(args[4]) || 0;
          }
        }
      } catch {}
      return origTexImage2D.apply(this, args);
    };

    const recordDraw = (gl, mode, count, callName, extra = null) => {
      if (!recordingPasses && bootPasses.length >= 32) return;
      if (recordingPasses && recordedPasses.length >= 32) return;
      const st = getState(gl);
      const pm = st.program ? programMeta.get(st.program) : null;
      resolveProgramShaders(pm, gl);
      const fm = st.fbo ? fboMeta.get(st.fbo) : null;
      const boundIds = Object.entries(st.boundTextures)
        .filter(([, t]) => Boolean(t))
        .map(([unit, t]) => ({ unit: Number(unit), id: texMeta.get(t)?.id || 'TEX' }));
      const entry = {
        index: (recordingPasses ? recordedPasses.length : bootPasses.length) + 1,
        call: callName,
        mode,
        count,
        canvasId: pm?.canvasId || getGlCanvasId(gl),
        programId: pm?.id || null,
        vertexIndex: pm?.vertexIndex || null,
        fragmentIndex: pm?.fragmentIndex || null,
        target: fm ? fm.id : 'screen',
        textures: boundIds,
        ...(extra || {}),
      };
      if (recordingPasses) recordedPasses.push(entry);
      else bootPasses.push(entry);
    };

    const origDrawArrays = proto.drawArrays;
    if (origDrawArrays) {
      proto.drawArrays = function patchedDrawArrays(mode, first, count) {
        recordDraw(this, mode, count, 'drawArrays');
        return origDrawArrays.call(this, mode, first, count);
      };
    }

    const origDrawElements = proto.drawElements;
    if (origDrawElements) {
      proto.drawElements = function patchedDrawElements(mode, count, type, offset) {
        recordDraw(this, mode, count, 'drawElements');
        return origDrawElements.call(this, mode, count, type, offset);
      };
    }

    const origDrawArraysInstanced = proto.drawArraysInstanced;
    if (origDrawArraysInstanced) {
      proto.drawArraysInstanced = function patchedDrawArraysInstanced(mode, first, count, instanceCount) {
        recordDraw(this, mode, count, 'drawArraysInstanced', { instanceCount });
        return origDrawArraysInstanced.call(this, mode, first, count, instanceCount);
      };
    }

    const origDrawElementsInstanced = proto.drawElementsInstanced;
    if (origDrawElementsInstanced) {
      proto.drawElementsInstanced = function patchedDrawElementsInstanced(
        mode,
        count,
        type,
        offset,
        instanceCount,
      ) {
        recordDraw(this, mode, count, 'drawElementsInstanced', { instanceCount });
        return origDrawElementsInstanced.call(this, mode, count, type, offset, instanceCount);
      };
    }

    const origDrawRangeElements = proto.drawRangeElements;
    if (origDrawRangeElements) {
      proto.drawRangeElements = function patchedDrawRangeElements(mode, start, end, count, type, offset) {
        recordDraw(this, mode, count, 'drawRangeElements', { start, end });
        return origDrawRangeElements.call(this, mode, start, end, count, type, offset);
      };
    }

    const origGetUniform = proto.getUniformLocation;
    proto.getUniformLocation = function patchedGetUniform(program, name) {
      const loc = origGetUniform.call(this, program, name);
      if (name) uniforms.add(String(name));
      if (loc && name) {
        try {
          const pm = program ? programMeta.get(program) : null;
          uniformLocMeta.set(loc, {
            name: String(name),
            programId: pm?.id || 0,
            canvasId: pm?.canvasId || getGlCanvasId(this),
          });
        } catch {}
      }
      return loc;
    };

    const recordUniform = (loc, val) => {
      if (!loc) return;
      const meta = uniformLocMeta.get(loc);
      if (!meta) return;
      const { name, programId, canvasId } = meta;
      const scopedKey = `${programId}:${name}`;
      if (scopedKey in scopedUniformSamples || Object.keys(scopedUniformSamples).length < 160) {
        scopedUniformSamples[scopedKey] = { programId, canvasId, name, value: val };
      }
      if (canvasId) {
        if (!uniformSamplesByCanvas[canvasId]) uniformSamplesByCanvas[canvasId] = {};
        if (name in uniformSamplesByCanvas[canvasId] || Object.keys(uniformSamplesByCanvas[canvasId]).length < 64) {
          uniformSamplesByCanvas[canvasId][name] = val;
        }
      }
      if (name in uniformSamples || Object.keys(uniformSamples).length < 64) {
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
        const vals = rest
          .slice(0, arity)
          .map((n) => (typeof n === 'number' ? Math.round(n * 10000) / 10000 : n));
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
          const slice = Array.from(arr)
            .slice(0, maxLen)
            .map((n) => Math.round(Number(n) * 10000) / 10000);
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
          const webgpuCtxs = contexts.filter((c) => /webgpu/i.test(c.type));
          const inferredCanvasId = webgpuCtxs.length === 1 ? webgpuCtxs[0].canvasId : null;
          webgpuShaders.push({
            index: webgpuShaders.length + 1,
            api: 'webgpu',
            kind: 'wgsl',
            canvasId: inferredCanvasId,
            label: desc.label || null,
            source: String(desc.code),
          });
        }
        return origCreateMod.call(this, desc);
      };
    }
  }

  window.__uuiForensics = {
    snapshotUniforms(targetCanvasIds = null) {
      if (Array.isArray(targetCanvasIds)) {
        const allowed = new Set(targetCanvasIds);
        const flat = {};
        const byProgram = {};
        for (const [k, entry] of Object.entries(scopedUniformSamples)) {
          if (entry.canvasId && allowed.has(entry.canvasId)) {
            byProgram[k] = entry.value;
            flat[entry.name] = entry.value;
          }
        }
        return JSON.parse(JSON.stringify({ flat, byProgram }));
      }
      return JSON.parse(
        JSON.stringify({
          flat: uniformSamples,
          byProgram: Object.fromEntries(Object.entries(scopedUniformSamples).map(([k, v]) => [k, v.value])),
        }),
      );
    },
    async captureRenderGraph() {
      recordedPasses.length = 0;
      recordingPasses = true;
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      recordingPasses = false;
      const list = recordedPasses.length > 0 ? recordedPasses : bootPasses;
      return { passes: list.slice(0, 32) };
    },
    dump() {
      const canvases = [...document.querySelectorAll('canvas')].map((c) => {
        const r = c.getBoundingClientRect();
        const st = getComputedStyle(c);
        const cid = c.getAttribute('data-uui-canvas-id') || canvasIds.get(c) || null;
        return {
          canvasId: cid,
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
          rect: {
            left: Math.round(r.left * 10) / 10,
            top: Math.round(r.top * 10) / 10,
            right: Math.round(r.right * 10) / 10,
            bottom: Math.round(r.bottom * 10) / 10,
            width: Math.round(r.width * 10) / 10,
            height: Math.round(r.height * 10) / 10,
          },
        };
      });

      const libs = [];
      const check = (name, fn) => {
        try {
          if (fn()) libs.push(name);
        } catch {}
      };
      const has = (sel) => !!document.querySelector(sel);
      check('Three.js', () => !!window.THREE);
      check('GSAP', () => !!window.gsap || !!window.TweenMax);
      check('Motion (Framer Motion)', () =>
        has('[data-projection-id], [data-framer-appear-id], [data-framer-name]'),
      );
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
        scopedUniformSamples: JSON.parse(JSON.stringify(scopedUniformSamples)),
        uniformSamplesByCanvas: JSON.parse(JSON.stringify(uniformSamplesByCanvas)),
        textures,
        clearColors,
        libraries: libs,
      };
    },
  };
}

/** Infer uniform causality from idle/hover/press/pointerSweep/drag snapshots (target-scoped). */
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
    const drag = trace.drag?.uniforms?.[name];
    const sweep = (trace.sweep || []).map((s) => s.uniforms?.[name]).filter((v) => v !== undefined);
    const firstVal = idle0 ?? idle1 ?? hover ?? sweep[0] ?? drag;

    if (/res(olution)?|size|viewport|dpr/i.test(name)) {
      causality[name] = { binding: 'resolution', value: firstVal };
      continue;
    }

    // Check monotonic clock between idle0 and idle1, or event-driven clock during sweep/press/drag.
    if (typeof idle0 === 'number' && typeof idle1 === 'number' && trace.idle1.t > trace.idle0.t) {
      const dt = (trace.idle1.t - trace.idle0.t) / 1000;
      const diff = idle1 - idle0;
      if (Math.abs(diff) > 0.01 && /time|tick|frame|clock|phase/i.test(name)) {
        causality[name] = { binding: 'clock', rate: round(diff / dt, 3), sample: idle1 };
        continue;
      }
      if (
        /time|tick|frame|clock|phase/i.test(name) &&
        ((sweep.length >= 2 && new Set(sweep.map(String)).size >= 2) ||
          (drag !== undefined && !eq(drag, idle1)))
      ) {
        causality[name] = { binding: 'event_driven_clock', sample: sweep[sweep.length - 1] ?? drag };
        continue;
      }
    }

    // Check drag-specific uniforms before generic pointer/const fallback.
    if (
      drag !== undefined &&
      ((press !== undefined && !eq(drag, press)) || (idle1 !== undefined && !eq(drag, idle1))) &&
      /drag|pan|offset|grab|delta/i.test(name)
    ) {
      causality[name] = { binding: 'drag_reactive', from: press ?? idle1, to: drag };
      continue;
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

    // Drag reactivity fallback: constant during idle/hover/sweep, changes only on drag.
    if (
      drag !== undefined &&
      idle1 !== undefined &&
      eq(idle0 ?? idle1, idle1) &&
      (hover === undefined || eq(hover, idle1)) &&
      uniqueSweep.size <= 1 &&
      !eq(drag, press ?? idle1)
    ) {
      causality[name] = { binding: 'drag_reactive', from: press ?? idle1, to: drag };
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

/** Picks a viewport coordinate guaranteed to be outside the target component bounding box. */
function pickOutsidePoint(clipX, clipY, clipW, clipH, vp) {
  const margin = 12;
  const clampX = (x) => Math.min(vp.width - 2, Math.max(2, Math.round(x)));
  const clampY = (y) => Math.min(vp.height - 2, Math.max(2, Math.round(y)));
  if (clipX >= margin + 4) return { x: clampX(clipX - margin), y: clampY(clipY + 4) };
  if (clipX + clipW <= vp.width - margin - 4) return { x: clampX(clipX + clipW + margin), y: clampY(clipY + 4) };
  if (clipY >= margin + 4) return { x: clampX(clipX + 4), y: clampY(clipY - margin) };
  if (clipY + clipH <= vp.height - margin - 4) return { x: clampX(clipX + 4), y: clampY(clipY + clipH + margin) };
  return { x: 1, y: 1 };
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
let targetCanvasIds = [];
let uniformTrace = { idle0: null, idle1: null, hover: null, press: null, sweep: [], drag: null };
let capturedStates = {};
let probeReport = {
  idleBaseline: null,
  hover: [],
  focus: [],
  press: [],
  pointerSweep: [],
  drag: null,
  widgets: [],
  animations: [],
  waapiAnimations: [],
  states: {},
};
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
  if (waitMs > 0) await sleep(waitMs);

  // Explicit --selector safety: NEVER silently fall back to document.body if selector doesn't match.
  if (values.selector) {
    let count = 0;
    try {
      count = await page.locator(values.selector).count();
    } catch (err) {
      fail(`invalid --selector "${values.selector}": ${err.message.split('\n')[0]}`);
    }
    if (count === 0) fail(`--selector "${values.selector}" matched no elements on ${target.href}`);
    await page.locator(values.selector).first().scrollIntoViewIfNeeded().catch(() => {});
    await sleep(160);
  } else {
    // Auto-scroll auto-detected priority-tiered root into view before computing bounding boxes.
    const scrollInfo = await page.evaluate(browserResolveAndScrollRoot);
    if (scrollInfo?.scrolled) await sleep(160);
  }

  blueprint = await page.evaluate(browserExtractComponentBlueprint, {
    selector: values.selector ?? null,
    maxElements: 80,
    strictSelector: Boolean(values.selector),
  });
  if (blueprint?.notFound) {
    fail(`--selector "${values.selector}" matched no elements on ${target.href}`);
  }

  const activeSel = values.selector || blueprint.root.selector;
  const rect = blueprint.root.rect;
  const clipX = Math.max(0, Math.floor(rect.viewportX));
  const clipY = Math.max(0, Math.floor(rect.viewportY));
  const clipW = Math.max(2, Math.min(viewport.width - clipX, Math.ceil(rect.width)));
  const clipH = Math.max(2, Math.min(viewport.height - clipY, Math.ceil(rect.height)));

  // Partition canvases into target-scoped vs background canvases right after root bbox resolution.
  const classifyTargetCanvases = async () =>
    page.evaluate((sel) => {
      const root = document.querySelector(sel);
      if (!root) return [];
      const rr = root.getBoundingClientRect();
      const rootArea = Math.max(1, rr.width * rr.height);
      const ids = [];
      for (const c of [...document.querySelectorAll('canvas')]) {
        const cid = c.getAttribute('data-uui-canvas-id');
        if (!cid) continue;
        const insideTarget = root.contains(c);
        const cr = c.getBoundingClientRect();
        const canvasArea = Math.max(1, cr.width * cr.height);
        const ix = Math.max(0, Math.min(cr.right, rr.right) - Math.max(cr.left, rr.left));
        const iy = Math.max(0, Math.min(cr.bottom, rr.bottom) - Math.max(cr.top, rr.top));
        const interArea = ix * iy;
        const overlapOfTarget = interArea / rootArea;
        const overlapOfCanvas = interArea / canvasArea;
        const st = getComputedStyle(c);
        const isFullViewportBackdrop =
          !insideTarget &&
          cr.width >= window.innerWidth * 0.85 &&
          cr.height >= window.innerHeight * 0.85 &&
          rootArea < canvasArea * 0.5;
        const isBackgroundZ =
          !insideTarget && st.zIndex !== 'auto' && Number(st.zIndex) < 0 && overlapOfCanvas < 0.5;
        const isTarget =
          insideTarget ||
          (!isFullViewportBackdrop && !isBackgroundZ && overlapOfTarget >= 0.4 && overlapOfCanvas >= 0.35);
        if (isTarget) ids.push(cid);
      }
      return ids;
    }, activeSel);

  targetCanvasIds = await classifyTargetCanvases();

  const snapshotTargetUniforms = async () =>
    page.evaluate((cids) => {
      const snap = window.__uuiForensics?.snapshotUniforms?.(cids);
      return snap?.flat ?? {};
    }, targetCanvasIds);

  // Take component.png & context.png
  const componentShot = await page.screenshot({
    path: join(outDir, 'component.png'),
    clip: { x: clipX, y: clipY, width: clipW, height: clipH },
    type: 'png',
  });

  // Detect DOM occlusion over the target and dump direct canvas pixel buffer if target owns a <canvas>.
  const occlusionAndCanvas = await page.evaluate((sel) => {
    const el = document.querySelector(sel);
    if (!el) return { occludedByDom: false, canvasDataUrl: null };
    const r = el.getBoundingClientRect();
    const topEl = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    const occludedByDom = Boolean(topEl && topEl !== el && !el.contains(topEl) && !topEl.contains(el));
    let canvasDataUrl = null;
    const canvas = el.tagName === 'CANVAS' ? el : el.querySelector('canvas');
    if (canvas) {
      try {
        canvasDataUrl = canvas.toDataURL('image/png');
      } catch {}
    }
    return { occludedByDom, topTag: topEl?.tagName?.toLowerCase() || null, canvasDataUrl };
  }, activeSel);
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

  // Passive WAAPI collection — ALWAYS runs even when --no-interact / --passive is set!
  probeReport.animations = await page.evaluate((sel) => {
    const root = document.querySelector(sel);
    if (!root) return [];
    let anims = [];
    try {
      anims = document.getAnimations();
    } catch {
      return [];
    }
    return anims
      .filter((a) => a.effect?.target instanceof Element && root.contains(a.effect.target))
      .slice(0, 16)
      .map((a) => {
        const t = a.effect.getComputedTiming();
        let keyframes = [];
        try {
          keyframes = a.effect
            .getKeyframes()
            .slice(0, 16)
            .map((kf) => {
              const clean = {};
              for (const [k, v] of Object.entries(kf)) {
                if (v !== null && v !== undefined && (typeof v === 'string' || typeof v === 'number')) {
                  clean[k] = v;
                }
              }
              return clean;
            });
        } catch {}
        return {
          name: a.animationName || a.transitionProperty || a.id || 'script',
          tag: a.effect.target.tagName.toLowerCase(),
          pseudoElement: a.effect.pseudoElement || null,
          durationMs: typeof t.duration === 'number' ? Math.round(t.duration) : Number(t.duration) || 0,
          iterations: t.iterations === Infinity ? 'infinite' : t.iterations,
          easing: t.easing || 'linear',
          playState: a.playState || 'running',
          keyframes,
        };
      });
  }, activeSel);
  probeReport.waapiAnimations = probeReport.animations;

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
        color: c.color,
        backgroundColor: c.backgroundColor,
        backgroundImage: c.backgroundImage,
        borderColor: c.borderTopColor,
        borderBottomColor: c.borderBottomColor,
        borderWidth: c.borderTopWidth,
        boxShadow: c.boxShadow,
        outline: c.outline,
        outlineColor: c.outlineColor,
        outlineWidth: c.outlineWidth,
        transform: c.transform,
        opacity: c.opacity,
        filter: c.filter,
        backdropFilter: c.backdropFilter || c.webkitBackdropFilter,
        textDecoration: c.textDecorationLine,
        fontWeight: c.fontWeight,
        x: Math.round(r.left * 10) / 10,
        y: Math.round(r.top * 10) / 10,
        cx: Math.round((r.left + r.width / 2) * 10) / 10,
        cy: Math.round((r.top + r.height / 2) * 10) / 10,
        width: Math.round(r.width * 10) / 10,
        height: Math.round(r.height * 10) / 10,
        scrollLeft: el.scrollLeft || 0,
        scrollTop: el.scrollTop || 0,
        vars,
      };
    }, sel);

  const diffSnaps = (a, b) => {
    if (!a || !b) return {};
    const out = {};
    for (const k of [
      'color',
      'backgroundColor',
      'backgroundImage',
      'borderColor',
      'borderBottomColor',
      'borderWidth',
      'boxShadow',
      'outline',
      'outlineColor',
      'outlineWidth',
      'transform',
      'opacity',
      'filter',
      'backdropFilter',
      'textDecoration',
      'fontWeight',
    ]) {
      if (a[k] !== b[k]) out[k] = { from: a[k], to: b[k] };
    }
    if (Math.abs(a.cx - b.cx) > 1 || Math.abs(a.cy - b.cy) > 1) {
      out.position = { dx: round(b.cx - a.cx, 1), dy: round(b.cy - a.cy, 1) };
    }
    if (JSON.stringify(a.vars) !== JSON.stringify(b.vars)) {
      out.cssVars = { from: a.vars, to: b.vars };
    }
    return out;
  };

  const diffToStateMap = (diffObj) => {
    const out = {};
    for (const [k, v] of Object.entries(diffObj || {})) {
      if (k === 'position' || k === 'cssVars') continue;
      if (v && typeof v === 'object' && 'to' in v) out[k] = v.to;
    }
    return out;
  };

  // 2-frame idle baseline (160ms apart) BEFORE pointer/drag probing + 2-rAF Render-Pass DAG.
  const idleSnap0 = await snapNode(activeSel);
  uniformTrace.idle0 = { t: Date.now(), uniforms: await snapshotTargetUniforms() };
  renderGraph = await page.evaluate(() => window.__uuiForensics?.captureRenderGraph?.() ?? { passes: [] });
  await sleep(160);
  const idleShot1 = await page.screenshot({
    clip: { x: clipX, y: clipY, width: clipW, height: clipH },
    type: 'png',
  });
  const idleSnap1 = await snapNode(activeSel);
  uniformTrace.idle1 = { t: Date.now(), uniforms: await snapshotTargetUniforms() };

  const idleDiff = await comparePngBuffers(componentShot, idleShot1);
  const idleStyleDiff = diffSnaps(idleSnap0, idleSnap1);
  const idleVaries =
    idleDiff.meanAbsDiff > 0.002 ||
    idleDiff.changedPixelRatio > 0.005 ||
    Object.keys(idleStyleDiff).length > 0;
  probeReport.idleBaseline = {
    idleVaries,
    meanAbsDiff: round(idleDiff.meanAbsDiff, 5),
    changedPixelRatio: round(idleDiff.changedPixelRatio, 5),
  };

  // Slice attached event listeners via CDP DOMDebugger.getEventListeners.
  const selArg = JSON.stringify(activeSel);
  const targetExpr = `(() => {
    const root = document.querySelector(${selArg});
    if (!root) return [];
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

  // Probe component interactions + capture real state styles & PNGs when not passive.
  if (!isPassive) {
    // Block all non-GET requests during active probing.
    await page.route('**/*', (route) => {
      if (route.request().method() !== 'GET') return route.abort();
      return route.continue();
    });

    // Guard against form submissions and anchor navigation during probing.
    await page.evaluate(() => {
      if (window.__uuiNavGuardInstalled) {
        window.__uuiGuardActive = true;
        return;
      }
      window.__uuiNavGuardInstalled = true;
      window.__uuiGuardActive = true;
      document.addEventListener(
        'submit',
        (e) => {
          if (window.__uuiGuardActive) e.preventDefault();
        },
        true,
      );
      document.addEventListener(
        'click',
        (e) => {
          if (!window.__uuiGuardActive) return;
          const a = e.target instanceof Element ? e.target.closest('a[href]') : null;
          if (a) {
            const href = (a.getAttribute('href') || '').trim();
            if (href && !href.startsWith('#')) e.preventDefault();
          }
        },
        true,
      );
    });

    const outPt = pickOutsidePoint(clipX, clipY, clipW, clipH, viewport);
    const centerX = clipX + clipW / 2;
    const centerY = clipY + clipH / 2;

    // 1. Hover + Active (Press) on root component.
    await page.mouse.move(outPt.x, outPt.y);
    await sleep(120);
    const restSnap = await snapNode(activeSel);
    await page.mouse.move(centerX, centerY, { steps: 6 });
    await sleep(220);
    const hoverSnap = await snapNode(activeSel);
    uniformTrace.hover = { t: Date.now(), uniforms: await snapshotTargetUniforms() };
    const hoverChanges = diffSnaps(restSnap, hoverSnap);
    const rootHoverChanged = Object.keys(hoverChanges).length > 0;
    probeReport.hover.push({ selector: activeSel, changed: rootHoverChanged, changes: hoverChanges });

    if (rootHoverChanged) {
      capturedStates.hover = diffToStateMap(hoverChanges);
      await page.screenshot({
        path: join(outDir, 'hover.png'),
        clip: { x: clipX, y: clipY, width: clipW, height: clipH },
        type: 'png',
      });
    }

    await page.mouse.down();
    await sleep(150);
    const pressSnap = await snapNode(activeSel);
    uniformTrace.press = { t: Date.now(), uniforms: await snapshotTargetUniforms() };
    const pressChanges = diffSnaps(hoverSnap, pressSnap);
    const rootPressChanged = Object.keys(pressChanges).length > 0;
    if (rootPressChanged) {
      capturedStates.active = diffToStateMap(pressChanges);
      await page.screenshot({
        path: join(outDir, 'press.png'),
        clip: { x: clipX, y: clipY, width: clipW, height: clipH },
        type: 'png',
      });
    }
    await page.mouse.up();
    await sleep(120);
    probeReport.press.push({ selector: activeSel, changed: rootPressChanged, changes: pressChanges });

    // If root itself had no hover diff, check hover on first interactive child control (e.g., unselected tab/button).
    if (!rootHoverChanged) {
      const hoverTarget = await page.evaluate((sel) => {
        const root = document.querySelector(sel);
        if (!root) return null;
        const el =
          root.querySelector('[role="tab"][aria-selected="false"], [role="tab"]:not([aria-selected="true"])') ||
          root.querySelector('button, [role="button"], [role="switch"], a[href]');
        if (!el) return null;
        el.setAttribute('data-uui-hover-probe', '1');
        const r = el.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      }, activeSel);
      if (hoverTarget) {
        await page.mouse.move(outPt.x, outPt.y);
        await sleep(100);
        const childRest = await snapNode('[data-uui-hover-probe="1"]');
        await page.mouse.move(hoverTarget.x, hoverTarget.y, { steps: 4 });
        await sleep(180);
        const childHover = await snapNode('[data-uui-hover-probe="1"]');
        const childDiff = diffSnaps(childRest, childHover);
        if (Object.keys(childDiff).length > 0) {
          capturedStates.hover = diffToStateMap(childDiff);
          probeReport.hover.push({ selector: '[data-uui-hover-probe="1"]', changed: true, changes: childDiff });
          await page.screenshot({
            path: join(outDir, 'hover.png'),
            clip: { x: clipX, y: clipY, width: clipW, height: clipH },
            type: 'png',
          });
        }
        await page.evaluate(() => {
          document.querySelector('[data-uui-hover-probe="1"]')?.removeAttribute('data-uui-hover-probe');
        });
      }
    }

    // 2. Focus state probe.
    await page.mouse.move(outPt.x, outPt.y);
    await sleep(100);
    const focusSel = await page.evaluate((sel) => {
      const root = document.querySelector(sel);
      if (!root) return null;
      const focusable =
        (root.matches('button, a[href], input, select, textarea, [tabindex]') ? root : null) ||
        root.querySelector('button, [role="tab"], [role="switch"], a[href], input, select, textarea, [tabindex]:not([tabindex="-1"])');
      if (!focusable) return null;
      focusable.setAttribute('data-uui-focus-probe', '1');
      return '[data-uui-focus-probe="1"]';
    }, activeSel);

    if (focusSel) {
      const beforeFocus = await snapNode(focusSel);
      await page.evaluate((s) => {
        const el = document.querySelector(s);
        if (el && typeof el.focus === 'function') el.focus({ preventScroll: true });
      }, focusSel);
      await sleep(120);
      const afterFocus = await snapNode(focusSel);
      const focusDiff = diffSnaps(beforeFocus, afterFocus);
      const focusChanged = Object.keys(focusDiff).length > 0;
      probeReport.focus.push({ selector: focusSel, changed: focusChanged, changes: focusDiff });
      if (focusChanged) {
        capturedStates.focus = diffToStateMap(focusDiff);
        await page.screenshot({
          path: join(outDir, 'focus.png'),
          clip: { x: clipX, y: clipY, width: clipW, height: clipH },
          type: 'png',
        });
      }
      await page.evaluate((s) => {
        const el = document.querySelector(s);
        if (el && typeof el.blur === 'function') el.blur();
        el?.removeAttribute('data-uui-focus-probe');
      }, focusSel);
      await sleep(60);
    }

    // 3. 5-point pointer-sweep across the component (calibrated against idle baseline).
    await page.mouse.move(outPt.x, outPt.y);
    await sleep(100);
    const points = [
      [0.15, 0.2],
      [0.85, 0.2],
      [0.5, 0.5],
      [0.15, 0.8],
      [0.85, 0.8],
    ];
    const sweepTransforms = new Set();
    const sweepVars = new Set();
    const sweepStyleSigs = new Set();
    const sweepShots = [];
    for (const [fx, fy] of points) {
      await page.mouse.move(clipX + clipW * fx, clipY + clipH * fy, { steps: 5 });
      await sleep(140);
      const s = await snapNode(activeSel);
      if (s?.transform) sweepTransforms.add(s.transform);
      if (s?.vars && Object.keys(s.vars).length) sweepVars.add(JSON.stringify(s.vars));
      if (s) {
        sweepStyleSigs.add(
          JSON.stringify([s.transform, s.boxShadow, s.backgroundColor, s.filter, s.opacity]),
        );
      }
      const uSnap = await snapshotTargetUniforms();
      uniformTrace.sweep.push({ fx, fy, uniforms: uSnap });
      const shot = await page.screenshot({
        clip: { x: clipX, y: clipY, width: clipW, height: clipH },
        type: 'png',
      });
      sweepShots.push(shot);
    }

    let maxSweepPixelDiff = 0;
    for (let i = 1; i < sweepShots.length; i += 1) {
      const d = await comparePngBuffers(sweepShots[0], sweepShots[i]);
      if (d.meanAbsDiff > maxSweepPixelDiff) maxSweepPixelDiff = d.meanAbsDiff;
    }

    // Check if any target-scoped non-clock uniform varied across the sweep.
    const idle0U = uniformTrace.idle0?.uniforms || {};
    const idle1U = uniformTrace.idle1?.uniforms || {};
    const sweepUniformNames = new Set(uniformTrace.sweep.flatMap((s) => Object.keys(s.uniforms || {})));
    let uniformsVary = false;
    for (const uName of sweepUniformNames) {
      if (/time|tick|frame|clock|phase/i.test(uName) && JSON.stringify(idle0U[uName]) !== JSON.stringify(idle1U[uName])) {
        continue; // autonomous clock uniform
      }
      const idleWasSteady = JSON.stringify(idle0U[uName]) === JSON.stringify(idle1U[uName]);
      const vals = new Set(uniformTrace.sweep.map((s) => JSON.stringify(s.uniforms?.[uName])));
      if (vals.size >= 2 && (idleWasSteady || /mouse|pointer|cursor|vel|tilt/i.test(uName))) {
        uniformsVary = true;
        break;
      }
    }

    const transformVaries = sweepTransforms.size > 1;
    const cssVarsVary = sweepVars.size > 1;
    const stylesVary = sweepStyleSigs.size > 1;
    const pixelsVaryBeyondIdle = idleVaries
      ? maxSweepPixelDiff > Math.max(0.02, idleDiff.meanAbsDiff * 2.5)
      : maxSweepPixelDiff > 0.004;

    probeReport.pointerSweep.push({
      selector: activeSel,
      transformVaries,
      cssVarsVary,
      stylesVary,
      uniformsVary,
      pixelsVary: pixelsVaryBeyondIdle,
      maxSweepPixelDiff: round(maxSweepPixelDiff, 5),
      idlePixelDiff: round(idleDiff.meanAbsDiff, 5),
      changed: transformVaries || cssVarsVary || stylesVary || uniformsVary || pixelsVaryBeyondIdle,
      sampleTransforms: [...sweepTransforms].slice(0, 3),
    });

    // 4. Drag probe — require actual position/layout shift or pointer-correlated translation!
    await page.mouse.move(centerX, centerY);
    await sleep(80);
    const beforeDrag = await snapNode(activeSel);
    const beforeDragShot = await page.screenshot({
      clip: { x: ctxX, y: ctxY, width: ctxW, height: ctxH },
      type: 'png',
    });

    const dragTargetX = centerX + 56 <= viewport.width - 10 ? centerX + 56 : Math.max(10, centerX - 56);
    const dragTargetY = centerY + 28 <= viewport.height - 10 ? centerY + 28 : Math.max(10, centerY - 28);
    const dragDx = dragTargetX - centerX;
    const dragDy = dragTargetY - centerY;
    const dragLen = Math.max(1, Math.hypot(dragDx, dragDy));

    await page.mouse.down();
    await page.mouse.move(dragTargetX, dragTargetY, { steps: 8 });
    await sleep(160);
    const duringDrag = await snapNode(activeSel);
    uniformTrace.drag = { t: Date.now(), uniforms: await snapshotTargetUniforms() };
    const duringDragShot = await page.screenshot({
      clip: { x: ctxX, y: ctxY, width: ctxW, height: ctxH },
      type: 'png',
    });
    await page.mouse.up();
    await sleep(120);

    const dragDelta = diffSnaps(beforeDrag, duringDrag);
    const centerDx = beforeDrag && duringDrag ? duringDrag.cx - beforeDrag.cx : 0;
    const centerDy = beforeDrag && duringDrag ? duringDrag.cy - beforeDrag.cy : 0;
    const posDist = Math.hypot(centerDx, centerDy);
    const posDot = (centerDx * dragDx + centerDy * dragDy) / dragLen;

    const txBefore = parseTransformTranslation(beforeDrag?.transform);
    const txDuring = parseTransformTranslation(duringDrag?.transform);
    const txDx = txDuring.tx - txBefore.tx;
    const txDy = txDuring.ty - txBefore.ty;
    const txDist = Math.hypot(txDx, txDy);
    const txDot = (txDx * dragDx + txDy * dragDy) / dragLen;

    const scrollDist =
      beforeDrag && duringDrag
        ? Math.hypot(duringDrag.scrollLeft - beforeDrag.scrollLeft, duringDrag.scrollTop - beforeDrag.scrollTop)
        : 0;

    const dragShotDiff = await comparePngBuffers(beforeDragShot, duringDragShot);
    const moved =
      (posDist >= 8 && posDot >= 6) ||
      (txDist >= 8 && txDot >= 6) ||
      scrollDist >= 8;

    probeReport.drag = {
      selector: activeSel,
      moved,
      delta: dragDelta,
      positionShiftPx: round(posDist, 1),
      translationShiftPx: round(txDist, 1),
      alignedProjectionPx: round(Math.max(posDot, txDot), 1),
      pixelsChanged: dragShotDiff.meanAbsDiff > 0.004,
    };

    // 5. Safe interactive control state capture (tabs, toggles, accordions, buttons) + restore!
    const controlMeta = await page.evaluate((sel) => {
      const root = document.querySelector(sel);
      if (!root) return { controls: [], initialSelectedStyles: null, initialUnselectedStyles: null };

      const readControlStyles = (el) => {
        const c = getComputedStyle(el);
        const side = (w, st, col) => (w && w !== '0px' && st && st !== 'none' ? `${w} ${st} ${col}` : 'none');
        return {
          backgroundColor: c.backgroundColor,
          color: c.color,
          border: side(c.borderTopWidth, c.borderTopStyle, c.borderTopColor),
          borderBottom: side(c.borderBottomWidth, c.borderBottomStyle, c.borderBottomColor),
          borderRadius: c.borderRadius,
          boxShadow: c.boxShadow,
          fontWeight: c.fontWeight,
          opacity: c.opacity,
          padding: c.padding,
          textDecoration: c.textDecorationLine,
        };
      };

      const isSelected = (el) =>
        el.getAttribute('aria-selected') === 'true' ||
        el.getAttribute('aria-checked') === 'true' ||
        el.getAttribute('aria-pressed') === 'true' ||
        el.getAttribute('aria-expanded') === 'true' ||
        el.getAttribute('data-state') === 'active' ||
        el.getAttribute('data-active') === 'true' ||
        (el.tagName === 'INPUT' && Boolean(el.checked)) ||
        el.classList.contains('active') ||
        el.classList.contains('selected');

      const els = [
        ...root.querySelectorAll('[role="tab"], [role="switch"], button, summary, input[type="checkbox"], input[type="radio"]'),
      ].slice(0, 6);

      let initialSelectedStyles = null;
      let initialUnselectedStyles = null;
      let initialSelectedIdx = -1;

      const controls = els.map((el, i) => {
        el.setAttribute('data-uui-ctl', String(i));
        const selected = isSelected(el);
        const styles = readControlStyles(el);
        if (selected && !initialSelectedStyles) {
          initialSelectedStyles = styles;
          initialSelectedIdx = i;
        }
        if (!selected && !initialUnselectedStyles) {
          initialUnselectedStyles = styles;
        }
        return {
          idx: i,
          tag: el.tagName.toLowerCase(),
          role: el.getAttribute('role'),
          label: (el.getAttribute('aria-label') || el.innerText || '').trim().slice(0, 40),
          initiallySelected: selected,
          initialStyles: styles,
        };
      });

      return { controls, initialSelectedStyles, initialUnselectedStyles, initialSelectedIdx };
    }, activeSel);

    if (controlMeta.initialSelectedStyles) {
      capturedStates.selectedControl = controlMeta.initialSelectedStyles;
    }
    if (controlMeta.initialUnselectedStyles) {
      capturedStates.unselectedControl = controlMeta.initialUnselectedStyles;
    }
    if (controlMeta.initialSelectedStyles && controlMeta.initialUnselectedStyles) {
      const selDiff = {};
      for (const [k, v] of Object.entries(controlMeta.initialSelectedStyles)) {
        if (controlMeta.initialUnselectedStyles[k] !== v) selDiff[k] = v;
      }
      if (Object.keys(selDiff).length > 0) capturedStates.selected = selDiff;
    }

    // Probe unselected controls first so clicking produces a real state transition.
    const orderedControls = [
      ...controlMeta.controls.filter((c) => !c.initiallySelected),
      ...controlMeta.controls.filter((c) => c.initiallySelected),
    ];

    let capturedSelectedShot = false;
    for (const ctl of orderedControls) {
      const loc = page.locator(`[data-uui-ctl="${ctl.idx}"]`).first();
      const before = await page.evaluate((sel) => (document.querySelector(sel)?.innerText || '').slice(0, 240), activeSel);
      const beforeAttrs = await page.evaluate((idx) => {
        const el = document.querySelector(`[data-uui-ctl="${idx}"]`);
        if (!el) return null;
        const c = getComputedStyle(el);
        return {
          ariaSelected: el.getAttribute('aria-selected'),
          ariaChecked: el.getAttribute('aria-checked'),
          ariaPressed: el.getAttribute('aria-pressed'),
          ariaExpanded: el.getAttribute('aria-expanded'),
          dataState: el.getAttribute('data-state'),
          checked: el.tagName === 'INPUT' ? Boolean(el.checked) : null,
          bg: c.backgroundColor,
          color: c.color,
          borderBottom: `${c.borderBottomWidth} ${c.borderBottomStyle} ${c.borderBottomColor}`,
          boxShadow: c.boxShadow,
          fontWeight: c.fontWeight,
        };
      }, ctl.idx);

      await loc.click({ timeout: 2000 }).catch(() => {});
      await sleep(140);

      const after = await page.evaluate((sel) => (document.querySelector(sel)?.innerText || '').slice(0, 240), activeSel);
      const afterAttrs = await page.evaluate((idx) => {
        const el = document.querySelector(`[data-uui-ctl="${idx}"]`);
        if (!el) return null;
        const c = getComputedStyle(el);
        const side = (w, st, col) => (w && w !== '0px' && st && st !== 'none' ? `${w} ${st} ${col}` : 'none');
        return {
          ariaSelected: el.getAttribute('aria-selected'),
          ariaChecked: el.getAttribute('aria-checked'),
          ariaPressed: el.getAttribute('aria-pressed'),
          ariaExpanded: el.getAttribute('aria-expanded'),
          dataState: el.getAttribute('data-state'),
          checked: el.tagName === 'INPUT' ? Boolean(el.checked) : null,
          bg: c.backgroundColor,
          color: c.color,
          borderBottom: `${c.borderBottomWidth} ${c.borderBottomStyle} ${c.borderBottomColor}`,
          boxShadow: c.boxShadow,
          fontWeight: c.fontWeight,
          fullStyles: {
            backgroundColor: c.backgroundColor,
            color: c.color,
            border: side(c.borderTopWidth, c.borderTopStyle, c.borderTopColor),
            borderBottom: side(c.borderBottomWidth, c.borderBottomStyle, c.borderBottomColor),
            borderRadius: c.borderRadius,
            boxShadow: c.boxShadow,
            fontWeight: c.fontWeight,
            opacity: c.opacity,
            padding: c.padding,
            textDecoration: c.textDecorationLine,
          },
        };
      }, ctl.idx);

      const responded =
        before !== after ||
        beforeAttrs?.ariaSelected !== afterAttrs?.ariaSelected ||
        beforeAttrs?.ariaChecked !== afterAttrs?.ariaChecked ||
        beforeAttrs?.ariaPressed !== afterAttrs?.ariaPressed ||
        beforeAttrs?.ariaExpanded !== afterAttrs?.ariaExpanded ||
        beforeAttrs?.dataState !== afterAttrs?.dataState ||
        beforeAttrs?.checked !== afterAttrs?.checked ||
        beforeAttrs?.bg !== afterAttrs?.bg ||
        beforeAttrs?.color !== afterAttrs?.color;

      probeReport.widgets.push({
        idx: ctl.idx,
        tag: ctl.tag,
        role: ctl.role,
        label: ctl.label,
        responded,
      });

      if (responded && !capturedSelectedShot) {
        capturedSelectedShot = true;
        if (afterAttrs?.fullStyles) {
          if (!capturedStates.selectedControl) capturedStates.selectedControl = afterAttrs.fullStyles;
          if (!capturedStates.unselectedControl) capturedStates.unselectedControl = ctl.initialStyles;
          const transitionDiff = {};
          for (const [k, v] of Object.entries(afterAttrs.fullStyles)) {
            if (ctl.initialStyles?.[k] !== v) transitionDiff[k] = v;
          }
          if (Object.keys(transitionDiff).length > 0) {
            capturedStates.selected = { ...(capturedStates.selected || {}), ...transitionDiff };
          }
        }
        await page.screenshot({
          path: join(outDir, 'selected.png'),
          clip: { x: clipX, y: clipY, width: clipW, height: clipH },
          type: 'png',
        });

        // Restore original control state cleanly.
        if (controlMeta.initialSelectedIdx >= 0 && controlMeta.initialSelectedIdx !== ctl.idx) {
          await page
            .locator(`[data-uui-ctl="${controlMeta.initialSelectedIdx}"]`)
            .first()
            .click({ timeout: 2000 })
            .catch(() => {});
          await sleep(100);
        } else if (
          ctl.role === 'switch' ||
          ctl.tag === 'summary' ||
          beforeAttrs?.ariaPressed !== afterAttrs?.ariaPressed ||
          beforeAttrs?.ariaChecked !== afterAttrs?.ariaChecked ||
          beforeAttrs?.ariaExpanded !== afterAttrs?.ariaExpanded
        ) {
          await loc.click({ timeout: 2000 }).catch(() => {});
          await sleep(100);
        }
      }
    }

    // Clean up temporary probe attributes and disable navigation guard.
    await page.evaluate(() => {
      window.__uuiGuardActive = false;
      for (const el of document.querySelectorAll('[data-uui-ctl]')) {
        el.removeAttribute('data-uui-ctl');
      }
    });
  }

  // Re-check target canvases before final dump (in case any canvas initialized lazily).
  const finalTargetCanvasIds = await classifyTargetCanvases();
  targetCanvasIds = [...new Set([...targetCanvasIds, ...finalTargetCanvasIds])];

  runtimeForensics = await page.evaluate(() => window.__uuiForensics?.dump() ?? null);
  console.log('done');
} finally {
  await browser.close();
}

const targetCanvasIdSet = new Set(targetCanvasIds);

// Save raw + de-bloated GLSL & WGSL shaders to disk.
const shadersDir = join(outDir, 'shaders');
const savedShaders = [];
const savedWebgpuShaders = [];
const shaderSources = [];
const shaderFileByIndex = new Map();
const shaderSourceByIndex = new Map();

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
      canvasIds: Array.isArray(sh.canvasIds) ? sh.canvasIds : [],
      file: `shaders/${file}`,
      cleanFile: `shaders/${cleanFile}`,
      lines: debloated.lineCountRaw,
      cleanLines: debloated.lineCountClean,
      uniforms: debloated.uniforms,
      samplers: debloated.samplers,
      features: debloated.features,
    });
    shaderFileByIndex.set(sh.index, `shaders/${cleanFile}`);
    shaderSourceByIndex.set(sh.index, debloated.cleanSource);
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
      canvasId: sh.canvasId || null,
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
    savedTextures.push({
      texId: t.texId,
      canvasId: t.canvasId || null,
      width: t.width,
      height: t.height,
      file: `textures/${file}`,
    });
  }
}

// Build program-scoped and flat target uniform samples.
const allScopedUniforms = runtimeForensics?.scopedUniformSamples || {};
const targetProgramUniformSamples = {};
const targetFlatUniformSamples = {};
const uniformsByProgramId = new Map();

for (const [key, entry] of Object.entries(allScopedUniforms)) {
  if (!entry || !entry.canvasId || !targetCanvasIdSet.has(entry.canvasId)) continue;
  targetProgramUniformSamples[key] = entry.value;
  targetFlatUniformSamples[entry.name] = entry.value;
  if (entry.programId) {
    if (!uniformsByProgramId.has(entry.programId)) uniformsByProgramId.set(entry.programId, {});
    uniformsByProgramId.get(entry.programId)[entry.name] = entry.value;
  }
}

// Resolve renderGraph shader filenames and attach per-pass measured uniforms.
const resolvedPasses = (renderGraph?.passes || []).map((p) => {
  const passUniforms = p.programId ? uniformsByProgramId.get(p.programId) : null;
  return {
    ...p,
    vertexFile: p.vertexIndex ? shaderFileByIndex.get(p.vertexIndex) || null : null,
    fragmentFile: p.fragmentIndex ? shaderFileByIndex.get(p.fragmentIndex) || null : null,
    ...(passUniforms && Object.keys(passUniforms).length > 0 ? { measuredUniforms: passUniforms } : {}),
  };
});

// Partition GPU forensics strictly into target-scoped vs backgroundCanvases!
const allWebglContexts = (runtimeForensics?.contexts ?? []).filter((c) => /webgl/i.test(c.type));
const allWebgpuContexts = (runtimeForensics?.contexts ?? []).filter((c) => /webgpu/i.test(c.type));
const targetContexts = allWebglContexts.filter((c) => c.canvasId && targetCanvasIdSet.has(c.canvasId));
const targetWebgpuContexts = allWebgpuContexts.filter((c) => c.canvasId && targetCanvasIdSet.has(c.canvasId));
const targetShaders = savedShaders.filter((s) => (s.canvasIds || []).some((cid) => targetCanvasIdSet.has(cid)));
const targetShaderSources = targetShaders.map((s) => shaderSourceByIndex.get(s.index)).filter(Boolean);
const targetWebgpuShaders = savedWebgpuShaders.filter((s) =>
  s.canvasId ? targetCanvasIdSet.has(s.canvasId) : targetWebgpuContexts.length > 0,
);
const targetRenderGraph = {
  passes: resolvedPasses.filter((p) => p.canvasId && targetCanvasIdSet.has(p.canvasId)),
};
const backgroundCanvases = (runtimeForensics?.canvases ?? []).filter(
  (c) => !c.canvasId || !targetCanvasIdSet.has(c.canvasId),
);

// Save target-scoped SVG filters to disk (intact XML, never sliced mid-tag!).
const svgFilterDir = join(outDir, 'svg-filters');
const savedSvgFilters = [];
if (blueprint.svgFilters?.length) {
  await mkdir(svgFilterDir, { recursive: true });
  for (let i = 0; i < blueprint.svgFilters.length; i += 1) {
    const f = blueprint.svgFilters[i];
    const file = `filter-${String(i + 1).padStart(2, '0')}-${slugify(f.id || 'svg', 24)}.svg`;
    const filterXml = f.outerHTML || f.markup || '';
    await writeFile(
      join(svgFilterDir, file),
      `<svg xmlns="http://www.w3.org/2000/svg"><defs>${filterXml}</defs></svg>\n`,
      'utf8',
    );
    savedSvgFilters.push({
      id: f.id,
      file: `svg-filters/${file}`,
      displacementScale: f.displacementScale ?? null,
      hasFeImage: Boolean(f.hasFeImage),
      primitives: f.primitives,
      markup: filterXml,
    });
  }
}

const uniformCausality = analyzeUniformCausality(uniformTrace);
const tokens = extractComponentTokens(blueprint);

// Combine target flat aliases + program-keyed uniform entries (so target constants are always accessible both ways).
const targetUniformSamples = {
  ...targetFlatUniformSamples,
  ...targetProgramUniformSamples,
};

const forensicsReport = {
  url: target.href,
  selector: values.selector || blueprint.root.selector,
  capturedAt: new Date().toISOString(),
  libraries: runtimeForensics?.libraries ?? [],
  canvases: runtimeForensics?.canvases ?? [],
  targetCanvasIds,
  backgroundCanvases,
  webglContexts: allWebglContexts,
  targetContexts,
  shaders: savedShaders,
  targetShaders,
  webgpuShaders: savedWebgpuShaders,
  targetWebgpuShaders,
  renderGraph: { passes: resolvedPasses },
  targetRenderGraph,
  textures: savedTextures,
  uniforms: Object.keys(targetFlatUniformSamples).length
    ? Object.keys(targetFlatUniformSamples)
    : targetContexts.length > 0
      ? runtimeForensics?.uniforms ?? []
      : [],
  uniformSamples: targetUniformSamples,
  targetUniformSamples,
  uniformCausality,
  clearColors: runtimeForensics?.clearColors ?? [],
  svgFilters: savedSvgFilters,
  eventHandlers: extractedHandlers,
};

probeReport.states = capturedStates;
blueprint.states = capturedStates;

const materialReport = classifyUrlMaterial({
  blueprint,
  forensics: {
    ...forensicsReport,
    targetShaderSources,
    shaderSources,
  },
  probe: probeReport,
});

const compactBlueprint = {
  ...blueprint,
  states: capturedStates,
  svgFilters: savedSvgFilters,
  targetSvgFilters: savedSvgFilters,
};

const componentIr = buildIrFromUrl({
  blueprint: compactBlueprint,
  tokens,
  forensics: forensicsReport,
  probe: probeReport,
  material: materialReport,
  states: capturedStates,
});

await writeJson(join(outDir, 'blueprint.json'), compactBlueprint);
await writeJson(join(outDir, 'tokens.json'), tokens);
await writeJson(join(outDir, 'forensics.json'), forensicsReport);
await writeJson(join(outDir, 'probe.json'), probeReport);
await writeJson(join(outDir, 'material.json'), materialReport);
await writeJson(irOutPath, componentIr);

console.log(`Saved URL component artifacts to ${outDir}/ and IR to ${irOutPath}`);
console.log(
  `- Root: ${blueprint.root.selector} (${blueprint.root.rect.width}x${blueprint.root.rect.height}px) | Archetype: ${componentIr.archetype}`,
);
console.log(`- Material hint: ${materialReport.materialHint}`);
console.log(
  `- Target GPU: ${targetShaders.length} GLSL + ${targetWebgpuShaders.length} WGSL (${savedShaders.length} page total, ${backgroundCanvases.length} bg canvases) | Target passes: ${targetRenderGraph.passes.length} | Textures: ${savedTextures.length} | SVG filters: ${savedSvgFilters.length} | Handlers: ${extractedHandlers.length}`,
);
console.log(
  `- Interactions: hover=${materialReport.hoverChanged}, pointerSweep=${materialReport.pointerReactive}, drag=${materialReport.draggable}, states=[${Object.keys(capturedStates).join(', ')}]`,
);
console.log('Next: node autotune.mjs && node inspect.mjs ir | graph | style | shaders');
