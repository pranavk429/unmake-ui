#!/usr/bin/env node
// Smart Targeter (Auto-Lock + Set-of-Mark Scout) & Zero-Sleep Lossless CDP URL Forensics
// for unmake-ui v4.0 (by Pranav / @pranavk429).
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import sharp from 'sharp';
import { acquireBrowserContext } from './lib/browser.mjs';
import { assertSafeUrl, fail, parseSize, round, slugify, writeJson } from './lib/common.mjs';
import { debloatGlsl } from './lib/glsl-debloat.mjs';

const HELP = `Usage: node capture-url.mjs <url> [options]

Extracts lossless UI component forensics from a live URL in ~1.5-3s (zero blind sleeps):
  - Auto-Lock (--hint) or Set-of-Mark numbered visual map (scout.png + scout.json) when no selector is given
  - Single-pass CDP DOMSnapshot + matched CSS rules + 0ms CSS.forcePseudoState (:hover/:active/:focus-visible)
  - Exact .woff2 font harvest (assets/fonts.css) & target-scoped multi-pass WebGL/WebGPU DAG + uniform causality

Options:
  --selector <css>     CSS selector for the target component
  --hint <text>        Plain-English description to Auto-Lock (e.g. "glowing shader footer")
  --scout              Force Set-of-Mark visual scout mode
  --viewport <WxH>     Viewport size (default: 1440x900)
  --theme <light|dark> Emulate color scheme
  --allow-local        Allow localhost / private network URLs (blocked by default for SSRF safety)
  --out <dir>          Output directory (default: .uui/url)
  -h, --help           Show this help
`;

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    selector: { type: 'string' },
    hint: { type: 'string' },
    scout: { type: 'boolean', default: false },
    viewport: { type: 'string', default: '1440x900' },
    theme: { type: 'string' },
    'allow-local': { type: 'boolean', default: false },
    out: { type: 'string', default: '.uui/url' },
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

const outDir = resolve(values.out);
const parentForensicsPath = resolve(dirname(outDir), 'forensics.json');

/** Pre-load target-scoped multi-pass WebGL1/2 & WebGPU DAG + Uniform Snapshot hook. */
function installGpuHook() {
  if (window.__uuiGpuV4) return;

  const shaders = [];
  const webgpuShaders = [];
  const contexts = [];
  const textures = [];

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

  let capturingPasses = false;
  const recordedPasses = [];
  const uniformsByCanvas = {};

  function tagCanvas(canvas) {
    if (!canvas) return null;
    let cid = canvasIds.get(canvas);
    if (!cid) {
      cid = canvas.getAttribute?.('data-uui-canvas-id') || `uui-canvas-${++canvasSeq}`;
      canvasIds.set(canvas, cid);
      try {
        canvas.setAttribute?.('data-uui-canvas-id', cid);
      } catch {}
    }
    return cid;
  }

  function getGlCanvasId(gl) {
    if (!gl) return null;
    let cid = ctxCanvasId.get(gl);
    if (!cid && gl.canvas) {
      cid = tagCanvas(gl.canvas);
      if (cid) ctxCanvasId.set(gl, cid);
    }
    return cid || null;
  }

  const origGetContext = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function patchedGetContext(type, attrs) {
    const ctx = origGetContext.call(this, type, attrs);
    if (ctx) {
      const cid = tagCanvas(this);
      try {
        ctxCanvasId.set(ctx, cid);
      } catch {}
      contexts.push({
        canvasId: cid,
        type: String(type),
        width: this.width,
        height: this.height,
        attrs: attrs || null,
      });
    }
    return ctx;
  };

  function recordUniform(gl, loc, value) {
    const meta = uniformLocMeta.get(loc);
    if (!meta) return;
    const cid = meta.canvasId || getGlCanvasId(gl) || 'unknown';
    if (!uniformsByCanvas[cid]) uniformsByCanvas[cid] = {};
    uniformsByCanvas[cid][meta.name] = value;
  }

  function hookProto(proto, apiName) {
    if (!proto || proto.__uuiV4Hooked) return;
    proto.__uuiV4Hooked = true;

    const states = new WeakMap();
    const getState = (gl) => {
      let s = states.get(gl);
      if (!s) {
        s = { program: null, fbo: null, activeUnit: 0, boundTextures: {} };
        states.set(gl, s);
      }
      return s;
    };

    const origCreateShader = proto.createShader;
    proto.createShader = function (type) {
      const sh = origCreateShader.call(this, type);
      if (sh) {
        const kind = type === this.VERTEX_SHADER ? 'vertex' : type === this.FRAGMENT_SHADER ? 'fragment' : String(type);
        shaderMeta.set(sh, { api: apiName, kind, index: null, canvasId: getGlCanvasId(this) });
      }
      return sh;
    };

    const origShaderSource = proto.shaderSource;
    proto.shaderSource = function (sh, src) {
      const cid = getGlCanvasId(this);
      const meta = shaderMeta.get(sh) || { api: apiName, kind: 'unknown', index: null, canvasId: cid };
      if (!meta.canvasId && cid) meta.canvasId = cid;
      const text = String(src || '');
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
        shaderMeta.set(sh, meta);
      }
      return origShaderSource.call(this, sh, src);
    };

    const origCreateProgram = proto.createProgram;
    proto.createProgram = function () {
      const p = origCreateProgram.call(this);
      if (p) {
        programMeta.set(p, {
          id: ++programSeq,
          canvasId: getGlCanvasId(this),
          vertexShader: null,
          fragmentShader: null,
          vertexIndex: null,
          fragmentIndex: null,
        });
      }
      return p;
    };

    const origAttachShader = proto.attachShader;
    proto.attachShader = function (p, sh) {
      const pm = programMeta.get(p);
      const sm = shaderMeta.get(sh);
      if (pm && sm) {
        if (!pm.canvasId) pm.canvasId = sm.canvasId || getGlCanvasId(this);
        if (sm.kind === 'vertex') {
          pm.vertexShader = sh;
          pm.vertexIndex = sm.index;
        }
        if (sm.kind === 'fragment') {
          pm.fragmentShader = sh;
          pm.fragmentIndex = sm.index;
        }
      }
      return origAttachShader.call(this, p, sh);
    };

    const origLinkProgram = proto.linkProgram;
    if (origLinkProgram) {
      proto.linkProgram = function (p) {
        const pm = programMeta.get(p);
        if (pm) {
          if (pm.vertexShader) pm.vertexIndex = shaderMeta.get(pm.vertexShader)?.index ?? pm.vertexIndex;
          if (pm.fragmentShader) pm.fragmentIndex = shaderMeta.get(pm.fragmentShader)?.index ?? pm.fragmentIndex;
        }
        return origLinkProgram.call(this, p);
      };
    }

    const origUseProgram = proto.useProgram;
    proto.useProgram = function (p) {
      getState(this).program = p;
      return origUseProgram.call(this, p);
    };

    const origCreateFbo = proto.createFramebuffer;
    proto.createFramebuffer = function () {
      const f = origCreateFbo.call(this);
      if (f) fboMeta.set(f, { id: `FBO#${++fboSeq}`, attachments: [] });
      return f;
    };

    const origBindFbo = proto.bindFramebuffer;
    proto.bindFramebuffer = function (targetEnum, f) {
      getState(this).fbo = f;
      return origBindFbo.call(this, targetEnum, f);
    };

    const origCreateTex = proto.createTexture;
    proto.createTexture = function () {
      const t = origCreateTex.call(this);
      if (t) texMeta.set(t, { id: `TEX#${++texSeq}`, canvasId: getGlCanvasId(this), width: 0, height: 0, isFbo: false });
      return t;
    };

    const origActiveTex = proto.activeTexture;
    proto.activeTexture = function (unit) {
      getState(this).activeUnit = unit - this.TEXTURE0;
      return origActiveTex.call(this, unit);
    };

    const origBindTex = proto.bindTexture;
    proto.bindTexture = function (targetEnum, t) {
      const st = getState(this);
      st.boundTextures[st.activeUnit] = t;
      return origBindTex.call(this, targetEnum, t);
    };

    const origFboTex = proto.framebufferTexture2D;
    proto.framebufferTexture2D = function (tEnum, att, texTarget, t, lvl) {
      const st = getState(this);
      const fm = st.fbo ? fboMeta.get(st.fbo) : null;
      const tm = t ? texMeta.get(t) : null;
      if (tm) tm.isFbo = true;
      if (fm && tm && !fm.attachments.includes(tm.id)) fm.attachments.push(tm.id);
      return origFboTex.call(this, tEnum, att, texTarget, t, lvl);
    };

    const origTexImage2D = proto.texImage2D;
    proto.texImage2D = function (...args) {
      const st = getState(this);
      const t = st.boundTextures[st.activeUnit];
      const tm = t ? texMeta.get(t) : null;
      const src = args.length === 6 ? args[5] : args[8];
      if (tm && src && (src instanceof HTMLImageElement || src instanceof HTMLCanvasElement)) {
        const w = src.naturalWidth || src.width || 0;
        const h = src.naturalHeight || src.height || 0;
        tm.width = w;
        tm.height = h;
        if (w > 0 && h > 0 && textures.length < 8 && !textures.some((x) => x.id === tm.id)) {
          try {
            const c = document.createElement('canvas');
            const scale = Math.min(1, 512 / Math.max(w, h));
            c.width = Math.max(1, Math.round(w * scale));
            c.height = Math.max(1, Math.round(h * scale));
            c.getContext('2d').drawImage(src, 0, 0, c.width, c.height);
            textures.push({ id: tm.id, canvasId: tm.canvasId, width: c.width, height: c.height, dataUrl: c.toDataURL('image/png') });
          } catch {}
        }
      }
      return origTexImage2D.apply(this, args);
    };

    const origGetUniformLoc = proto.getUniformLocation;
    proto.getUniformLocation = function (p, name) {
      const loc = origGetUniformLoc.call(this, p, name);
      if (loc) {
        const pm = programMeta.get(p);
        uniformLocMeta.set(loc, { name: String(name), canvasId: pm?.canvasId || getGlCanvasId(this) });
      }
      return loc;
    };

    const wrapScalar = (fn, arity) => {
      const orig = proto[fn];
      if (!orig) return;
      proto[fn] = function (loc, ...vals) {
        recordUniform(this, loc, arity === 1 ? vals[0] : vals.slice(0, arity));
        return orig.call(this, loc, ...vals);
      };
    };
    const wrapVec = (fn) => {
      const orig = proto[fn];
      if (!orig) return;
      proto[fn] = function (loc, v) {
        recordUniform(this, loc, Array.isArray(v) || ArrayBuffer.isView(v) ? Array.from(v).slice(0, 16) : v);
        return orig.call(this, loc, v);
      };
    };
    wrapScalar('uniform1f', 1);
    wrapScalar('uniform1i', 1);
    wrapScalar('uniform2f', 2);
    wrapScalar('uniform3f', 3);
    wrapScalar('uniform4f', 4);
    wrapVec('uniform1fv');
    wrapVec('uniform2fv');
    wrapVec('uniform3fv');
    wrapVec('uniform4fv');
    wrapVec('uniformMatrix3fv');
    wrapVec('uniformMatrix4fv');

    const recordDraw = (gl, callName, count) => {
      if (!capturingPasses || recordedPasses.length >= 48) return;
      const st = getState(gl);
      const pm = st.program ? programMeta.get(st.program) : null;
      const fm = st.fbo ? fboMeta.get(st.fbo) : null;
      const bound = {};
      for (const [unit, tex] of Object.entries(st.boundTextures)) {
        const tm = tex ? texMeta.get(tex) : null;
        if (tm) bound[unit] = tm.id;
      }
      recordedPasses.push({
        canvasId: pm?.canvasId || getGlCanvasId(gl),
        programId: pm?.id ?? null,
        vertexIndex: pm?.vertexIndex ?? null,
        fragmentIndex: pm?.fragmentIndex ?? null,
        fboTarget: fm ? fm.id : 'SCREEN',
        call: callName,
        count,
        boundTextures: bound,
      });
    };

    for (const drawFn of ['drawArrays', 'drawElements', 'drawArraysInstanced', 'drawElementsInstanced']) {
      const orig = proto[drawFn];
      if (!orig) continue;
      proto[drawFn] = function (...args) {
        recordDraw(this, drawFn, args[1] ?? 0);
        return orig.apply(this, args);
      };
    }
  }

  hookProto(window.WebGLRenderingContext?.prototype, 'webgl');
  hookProto(window.WebGL2RenderingContext?.prototype, 'webgl2');

  if (window.GPUDevice?.prototype?.createShaderModule) {
    const origWgsl = window.GPUDevice.prototype.createShaderModule;
    window.GPUDevice.prototype.createShaderModule = function (desc) {
      if (desc?.code) webgpuShaders.push({ index: webgpuShaders.length + 1, label: desc.label || null, code: String(desc.code) });
      return origWgsl.call(this, desc);
    };
  }

  window.__uuiGpuV4 = {
    startPassCapture() {
      recordedPasses.length = 0;
      capturingPasses = true;
    },
    stopPassCapture() {
      capturingPasses = false;
      return recordedPasses.slice();
    },
    snapshotUniforms(canvasIdsFilter) {
      const out = {};
      for (const cid of canvasIdsFilter) {
        if (uniformsByCanvas[cid]) {
          out[cid] = JSON.parse(JSON.stringify(uniformsByCanvas[cid]));
        }
      }
      return out;
    },
    getData() {
      return { shaders, webgpuShaders, contexts, textures };
    },
  };
}

function valsDiffer(a, b) {
  if (typeof a === 'number' && typeof b === 'number') return Math.abs(a - b) > 1e-5;
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return true;
    for (let i = 0; i < a.length; i++) {
      if (Math.abs(Number(a[i]) - Number(b[i])) > 1e-5) return true;
    }
    return false;
  }
  return JSON.stringify(a) !== JSON.stringify(b);
}

function classifyUniformCausality(snap0, snap1, snapPointer, canvasRects) {
  const allNames = new Set([
    ...Object.keys(snap0 || {}),
    ...Object.keys(snap1 || {}),
    ...Object.keys(snapPointer || {}),
  ]);
  const res = {};
  for (const name of allNames) {
    const v0 = snap0?.[name];
    const v1 = snap1?.[name];
    const vp = snapPointer?.[name];
    const changedIdle = v0 !== undefined && v1 !== undefined && valsDiffer(v0, v1);
    const changedPointer = v1 !== undefined && vp !== undefined && valsDiffer(v1, vp);
    const lower = name.toLowerCase();

    let role = 'constant';
    if (/mouse|pointer|cursor|hover|touch/.test(lower) || (!changedIdle && changedPointer)) {
      role = 'pointer';
    } else if (changedIdle && (/time|clock|tick|frame|phase/.test(lower) || typeof v1 === 'number')) {
      role = 'time';
    } else if (/res|size|viewport|aspect|dpr/.test(lower) && Array.isArray(v0) && v0.length === 2) {
      role = 'resolution';
    } else if (Array.isArray(v0) && v0.length === 2 && canvasRects.some((r) => Math.abs(v0[0] - r.w) < 4 && Math.abs(v0[1] - r.h) < 4)) {
      role = 'resolution';
    } else if (/scroll/.test(lower)) {
      role = 'scroll';
    } else if (changedIdle) {
      role = 'time';
    }
    res[name] = { role, value: vp ?? v1 ?? v0 ?? null };
  }
  return res;
}

const DIFF_STYLE_PROPS = [
  'background-color',
  'background-image',
  'color',
  'border-color',
  'border-width',
  'border-radius',
  'box-shadow',
  'transform',
  'opacity',
  'filter',
  'backdrop-filter',
  'outline',
  'text-decoration-color',
  'scale',
  'translate',
];

async function getComputedMap(cdp, nodeId) {
  const { computedStyle } = await cdp.send('CSS.getComputedStyleForNode', { nodeId });
  const map = {};
  for (const item of computedStyle || []) {
    if (DIFF_STYLE_PROPS.includes(item.name)) {
      map[item.name] = item.value;
    }
  }
  return map;
}

function camelKey(k) {
  return k.replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
}

function diffStyleMaps(baseMap, stateMap) {
  const diff = {};
  for (const prop of DIFF_STYLE_PROPS) {
    if (stateMap[prop] !== undefined && stateMap[prop] !== baseMap[prop]) {
      diff[camelKey(prop)] = stateMap[prop];
    }
  }
  return diff;
}

async function run() {
  await mkdir(outDir, { recursive: true });
  const session = await acquireBrowserContext({
    viewport,
    deviceScaleFactor: 2,
    colorScheme: values.theme,
  });

  const { page, context } = session;
  const cdp = await context.newCDPSession(page);

  const fontResponses = new Map();
  await cdp.send('Network.enable');
  await cdp.send('DOM.enable');
  await cdp.send('CSS.enable');
  await cdp.send('DOMSnapshot.enable');
  await cdp.send('Page.enable');

  cdp.on('Network.responseReceived', (ev) => {
    const { requestId, response, type } = ev;
    if (type === 'Font' || /font\/|\.woff2?(?:$|\?)|\.ttf(?:$|\?)/i.test(`${response.mimeType} ${response.url}`)) {
      fontResponses.set(requestId, { url: response.url, mimeType: response.mimeType, done: false });
    }
  });
  cdp.on('Network.loadingFinished', (ev) => {
    const rec = fontResponses.get(ev.requestId);
    if (rec) rec.done = true;
  });

  await page.addInitScript(installGpuHook);

  try {
    await page.goto(target.href, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForLoadState('load', { timeout: 3500 }).catch(() => {});
    // Event-driven readiness: wait for fonts + 2 paint frames (zero hardcoded sleeps!)
    await page.evaluate(async () => {
      try {
        await Promise.race([document.fonts.ready, new Promise((r) => setTimeout(r, 900))]);
      } catch {}
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    });

    // ─── STAGE A: SCOUT OR LOCK TARGET ───
    let lockedSelector = values.selector?.trim() || null;

    if (!lockedSelector) {
      const hintTokens = String(values.hint || '')
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter((w) => w.length >= 2);

      const candidates = await page.evaluate((tokens) => {
        const vw = window.innerWidth;
        const vh = window.innerHeight;

        function buildSelector(el) {
          if (el.id && /^[A-Za-z_][\w-]*$/.test(el.id)) {
            if (document.querySelectorAll(`#${CSS.escape(el.id)}`).length === 1) return `#${CSS.escape(el.id)}`;
          }
          const parts = [];
          let cur = el;
          while (cur && cur.nodeType === 1 && cur !== document.body && parts.length < 5) {
            let part = cur.tagName.toLowerCase();
            if (cur.id && /^[A-Za-z_][\w-]*$/.test(cur.id)) {
              parts.unshift(`#${CSS.escape(cur.id)}`);
              break;
            }
            const parent = cur.parentElement;
            if (parent) {
              const sameTag = Array.from(parent.children).filter((c) => c.tagName === cur.tagName);
              if (sameTag.length > 1) part += `:nth-of-type(${sameTag.indexOf(cur) + 1})`;
            }
            parts.unshift(part);
            cur = parent;
          }
          return parts.join(' > ');
        }

        const animatedEls = new Set();
        try {
          for (const anim of document.getAnimations()) {
            const t = anim.effect?.target;
            if (t instanceof Element) animatedEls.add(t);
          }
        } catch {}

        const rawEls = Array.from(
          document.querySelectorAll(
            'footer, nav, header, section, article, form, canvas, button, [role="tablist"], [role="switch"], [role="dialog"], [role="menu"], [data-uui-target], main > div',
          ),
        );

        const scored = [];
        const seenRects = [];

        for (const el of rawEls) {
          const rect = el.getBoundingClientRect();
          if (rect.width < 24 || rect.height < 24) continue;
          const style = getComputedStyle(el);
          if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) continue;

          const hasCanvas = el.tagName === 'CANVAS' || Boolean(el.querySelector('canvas'));
          const areaRatio = (rect.width * rect.height) / Math.max(1, vw * vh);
          if (areaRatio > 0.92 && !hasCanvas && el.tagName !== 'FOOTER') continue;

          // Avoid duplicate nested boxes with nearly identical rects
          const dup = seenRects.find(
            (r) =>
              Math.abs(r.x - rect.left) < 12 &&
              Math.abs(r.y - rect.top) < 12 &&
              Math.abs(r.w - rect.width) < 16 &&
              Math.abs(r.h - rect.height) < 16,
          );
          if (dup) continue;
          seenRects.push({ x: rect.left, y: rect.top, w: rect.width, h: rect.height });

          const tag = el.tagName.toLowerCase();
          const role = el.getAttribute('role') || '';
          const ariaLabel = el.getAttribute('aria-label') || '';
          const text = (el.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 80);
          const hasAnim = animatedEls.has(el) || Boolean(Array.from(animatedEls).some((a) => el.contains(a)));
          const hasSvgFilter = Boolean(el.querySelector('svg filter')) || /url\(#/.test(style.filter + style.backdropFilter);

          let baseScore = 10;
          if (['footer', 'nav', 'button'].includes(tag)) baseScore += 18;
          if (role) baseScore += 16;
          if (hasCanvas) baseScore += 28;
          if (hasAnim) baseScore += 14;
          if (hasSvgFilter) baseScore += 14;
          if (tag === 'section' || tag === 'article') baseScore += 10;

          const haystack = `${tag} ${el.id || ''} ${typeof el.className === 'string' ? el.className : ''} ${role} ${ariaLabel} ${text} ${hasCanvas ? 'webgl shader canvas' : ''} ${hasAnim ? 'animated motion' : ''}`.toLowerCase();

          let hintScore = 0;
          for (const tok of tokens) {
            if (haystack.includes(tok)) {
              hintScore += tok === tag || tok === role ? 40 : 22;
            }
          }

          scored.push({
            selector: buildSelector(el),
            tag,
            role: role || null,
            label: ariaLabel || text.slice(0, 48) || (el.id ? `#${el.id}` : tag),
            hasWebGL: hasCanvas,
            hasAnimations: hasAnim,
            hasSvgFilter,
            rect: {
              x: Math.round(rect.left + window.scrollX),
              y: Math.round(rect.top + window.scrollY),
              width: Math.round(rect.width),
              height: Math.round(rect.height),
            },
            hintScore,
            totalScore: baseScore + hintScore,
          });
        }

        scored.sort((a, b) => b.totalScore - a.totalScore);
        return scored.slice(0, 12).map((c, idx) => ({ id: idx + 1, ...c }));
      }, hintTokens);

      const top = candidates[0];
      const second = candidates[1];
      const canAutoLock =
        !values.scout &&
        hintTokens.length > 0 &&
        top &&
        top.hintScore > 0 &&
        (!second || top.totalScore >= second.totalScore * 1.4 || top.hintScore >= second.hintScore + 22);

      if (canAutoLock) {
        lockedSelector = top.selector;
      } else {
        // Render Set-of-Mark numbered overlay for clean visual selection
        await page.evaluate((list) => {
          const wrap = document.createElement('div');
          wrap.id = '__uui_som_overlay';
          wrap.style.cssText = 'position:absolute;inset:0;pointer-events:none;z-index:2147483647;';
          for (const c of list) {
            const box = document.createElement('div');
            box.style.cssText = `position:absolute;left:${c.rect.x}px;top:${c.rect.y}px;width:${c.rect.width}px;height:${c.rect.height}px;border:2px solid #38bdf8;background:rgba(56,189,248,0.08);box-sizing:border-box;`;
            const tag = document.createElement('div');
            tag.textContent = `#${c.id} ${c.tag}${c.hasWebGL ? ' · WebGL' : ''}`;
            tag.style.cssText = 'position:absolute;top:-1px;left:-1px;background:#0ea5e9;color:#020617;font:700 12px/1 system-ui,sans-serif;padding:4px 7px;border-radius:0 0 6px 0;';
            box.appendChild(tag);
            wrap.appendChild(box);
          }
          document.body.appendChild(wrap);
        }, candidates);

        const scoutPngPath = join(outDir, 'scout.png');
        await page.screenshot({ path: scoutPngPath, fullPage: true });
        await page.evaluate(() => document.getElementById('__uui_som_overlay')?.remove());

        const scoutPayload = {
          version: '4.0',
          status: 'NEEDS_TARGET',
          url: target.href,
          scoutImage: scoutPngPath,
          candidates,
        };
        await writeJson(join(outDir, 'scout.json'), scoutPayload);
        console.log(`NEEDS_TARGET: found ${candidates.length} candidate(s). Inspect ${scoutPngPath} and re-run with --selector "<css>".`);
        for (const c of candidates.slice(0, 8)) {
          console.log(`  #${c.id} [${c.tag}${c.hasWebGL ? '+WebGL' : ''}] ${c.rect.width}x${c.rect.height} "${c.label}" -> ${c.selector}`);
        }
        return;
      }
    }

    // ─── STAGE B: LOCKED TARGET LOSSLESS CDP EXTRACTION ───
    const loc = page.locator(lockedSelector).first();
    const count = await loc.count();
    if (count === 0) fail(`No element matched selector "${lockedSelector}"`);

    await loc.scrollIntoViewIfNeeded();
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(r)));

    const targetBox = await loc.boundingBox();
    if (!targetBox || targetBox.width < 2 || targetBox.height < 2) {
      fail(`Matched element "${lockedSelector}" is hidden or zero-sized.`);
    }

    // Visual reference crops
    const componentPngPath = join(outDir, 'component.png');
    const contextPngPath = join(outDir, 'context.png');
    await loc.screenshot({ path: componentPngPath });

    const pad = 48;
    const clipX = Math.max(0, Math.floor(targetBox.x - pad));
    const clipY = Math.max(0, Math.floor(targetBox.y - pad));
    const clipW = Math.min(viewport.width - clipX, Math.ceil(targetBox.width + pad * 2));
    const clipH = Math.min(viewport.height - clipY, Math.ceil(targetBox.height + pad * 2));
    if (clipW > 4 && clipH > 4) {
      await page.screenshot({ path: contextPngPath, clip: { x: clipX, y: clipY, width: clipW, height: clipH } });
    } else {
      await loc.screenshot({ path: contextPngPath });
    }

    // 1. Bulk DOMSnapshot (single roundtrip!) + Compact semantic tree + used font families
    const [domSnapshot, domSummary] = await Promise.all([
      cdp.send('DOMSnapshot.captureSnapshot', {
        computedStyles: [
          'display',
          'position',
          'background-color',
          'background-image',
          'color',
          'font-family',
          'font-size',
          'font-weight',
          'border-radius',
          'box-shadow',
          'backdrop-filter',
          'transform',
        ],
        includeDOMRects: true,
        includePaintOrder: true,
      }),
      page.evaluate((sel) => {
        const root = document.querySelector(sel);
        if (!root) return null;
        const rootRect = root.getBoundingClientRect();
        const usedFonts = new Set();
        const canvasIds = [];
        const canvasRects = [];
        const svgFilters = [];

        function walk(el, depth = 0) {
          if (!el || depth > 5) return null;
          const st = getComputedStyle(el);
          if (st.fontFamily) {
            for (const f of st.fontFamily.split(',')) {
              const clean = f.trim().replace(/^['"]|['"]$/g, '');
              if (clean) usedFonts.add(clean);
            }
          }
          if (el.tagName === 'CANVAS') {
            const cid = el.getAttribute('data-uui-canvas-id');
            if (cid) canvasIds.push(cid);
            const r = el.getBoundingClientRect();
            canvasRects.push({ cid, w: el.width || r.width, h: el.height || r.height, x: r.left, y: r.top });
          }
          const r = el.getBoundingClientRect();
          const node = {
            tag: el.tagName.toLowerCase(),
            id: el.id || undefined,
            role: el.getAttribute('role') || undefined,
            text:
              el.childElementCount === 0
                ? (el.textContent || '').trim().slice(0, 120) || undefined
                : undefined,
            rect: {
              x: Math.round(r.left - rootRect.left),
              y: Math.round(r.top - rootRect.top),
              w: Math.round(r.width),
              h: Math.round(r.height),
            },
            styles: {
              display: st.display,
              position: st.position !== 'static' ? st.position : undefined,
              backgroundColor: st.backgroundColor !== 'rgba(0, 0, 0, 0)' ? st.backgroundColor : undefined,
              backgroundImage: st.backgroundImage !== 'none' ? st.backgroundImage : undefined,
              color: st.color,
              fontFamily: st.fontFamily,
              fontSize: st.fontSize,
              fontWeight: st.fontWeight,
              borderRadius: st.borderRadius !== '0px' ? st.borderRadius : undefined,
              border: st.borderWidth !== '0px' ? `${st.borderWidth} ${st.borderStyle} ${st.borderColor}` : undefined,
              boxShadow: st.boxShadow !== 'none' ? st.boxShadow : undefined,
              backdropFilter: st.backdropFilter !== 'none' ? st.backdropFilter : undefined,
              padding: st.padding !== '0px' ? st.padding : undefined,
              gap: st.gap !== 'normal' && st.gap !== '0px' ? st.gap : undefined,
            },
          };
          const kids = Array.from(el.children)
            .slice(0, 24)
            .map((c) => walk(c, depth + 1))
            .filter(Boolean);
          if (kids.length) node.children = kids;
          return node;
        }

        // Also detect overlapping canvases even if positioned as siblings behind root
        for (const c of document.querySelectorAll('canvas')) {
          const cr = c.getBoundingClientRect();
          const overlaps =
            cr.left < rootRect.right &&
            cr.right > rootRect.left &&
            cr.top < rootRect.bottom &&
            cr.bottom > rootRect.top;
          if (overlaps) {
            const cid = c.getAttribute('data-uui-canvas-id');
            if (cid && !canvasIds.includes(cid)) {
              canvasIds.push(cid);
              canvasRects.push({ cid, w: c.width || cr.width, h: c.height || cr.height, x: cr.left, y: cr.top });
            }
          }
        }

        // Capture target-scoped SVG filters
        for (const flt of root.querySelectorAll('svg filter')) {
          svgFilters.push({ id: flt.id || null, markup: flt.outerHTML.slice(0, 4000) });
        }

        const pageBg = getComputedStyle(document.body).backgroundColor || '#0b1020';
        const rootSt = getComputedStyle(root);
        return {
          title: document.title,
          tag: root.tagName.toLowerCase(),
          role: root.getAttribute('role') || null,
          pageBackground: pageBg,
          transition: rootSt.transition !== 'all 0s ease 0s' ? rootSt.transition : null,
          tree: walk(root, 0),
          usedFonts: Array.from(usedFonts),
          canvasIds,
          canvasRects,
          svgFilters,
        };
      }, lockedSelector),
    ]);

    // 2. CDP Matched Authored Rules + 0ms Pseudo-State Diffing + Event Listeners
    const { root: docRoot } = await cdp.send('DOM.getDocument', { depth: 1 });
    const { nodeId: targetNodeId } = await cdp.send('DOM.querySelector', {
      nodeId: docRoot.nodeId,
      selector: lockedSelector,
    });

    const authoredRules = [];
    const keyframes = [];
    const pseudoStates = { hover: {}, active: {}, focusVisible: {} };
    const eventListeners = [];

    if (targetNodeId) {
      const matched = await cdp.send('CSS.getMatchedStylesForNode', { nodeId: targetNodeId }).catch(() => null);
      if (matched) {
        for (const entry of (matched.matchedCSSRules || []).slice(-16)) {
          const rule = entry.rule;
          if (!rule || rule.origin === 'user-agent') continue;
          const selText = rule.selectorList?.text || '';
          const props = {};
          for (const p of rule.style?.cssProperties || []) {
            if (p.name && p.value && !p.disabled && p.parsedOk !== false) {
              props[p.name] = p.value;
            }
          }
          if (Object.keys(props).length > 0) authoredRules.push({ selector: selText, properties: props });
        }
        for (const kf of matched.cssKeyframesRules || []) {
          keyframes.push({
            name: kf.animationName?.text || '',
            stops: (kf.keyframes || []).map((k) => ({
              key: k.keyText?.text || '',
              css: k.style?.cssText || '',
            })),
          });
        }
      }

      // 0ms CSS.forcePseudoState diffing (temporarily zero transitions so final target state resolves synchronously!)
      const baseStyleMap = await getComputedMap(cdp, targetNodeId);
      await page.evaluate(() => {
        const st = document.createElement('style');
        st.id = '__uui_zero_transition';
        st.textContent = '*, *::before, *::after { transition-duration: 0s !important; transition-delay: 0s !important; animation-delay: 0s !important; }';
        document.head.appendChild(st);
      });
      const statesDir = join(outDir, 'states');
      let madeStatesDir = false;

      try {
        for (const [stateName, pseudoList, fileKey] of [
          ['hover', ['hover'], 'hover'],
          ['active', ['active'], 'active'],
          ['focusVisible', ['focus-visible', 'focus'], 'focus'],
        ]) {
          await cdp.send('CSS.forcePseudoState', { nodeId: targetNodeId, forcedPseudoClasses: pseudoList });
          const forcedMap = await getComputedMap(cdp, targetNodeId);
          const diff = diffStyleMaps(baseStyleMap, forcedMap);
          pseudoStates[stateName] = diff;
          if (Object.keys(diff).length > 0 && (fileKey === 'hover' || fileKey === 'active')) {
            if (!madeStatesDir) {
              await mkdir(statesDir, { recursive: true });
              madeStatesDir = true;
            }
            await page.evaluate(() => new Promise((r) => requestAnimationFrame(r)));
            await loc.screenshot({ path: join(statesDir, `${fileKey}.png`) }).catch(() => {});
          }
        }
      } finally {
        await cdp.send('CSS.forcePseudoState', { nodeId: targetNodeId, forcedPseudoClasses: [] }).catch(() => {});
        await page.evaluate(() => document.getElementById('__uui_zero_transition')?.remove()).catch(() => {});
      }

      // Event listeners via CDP DOMDebugger
      const resolvedObj = await cdp.send('DOM.resolveNode', { nodeId: targetNodeId }).catch(() => null);
      if (resolvedObj?.object?.objectId) {
        const listenersRes = await cdp
          .send('DOMDebugger.getEventListeners', { objectId: resolvedObj.object.objectId, depth: 3 })
          .catch(() => ({ listeners: [] }));
        const seenEv = new Set();
        for (const l of (listenersRes.listeners || []).slice(0, 20)) {
          const key = `${l.type}:${l.scriptId}:${l.lineNumber}`;
          if (seenEv.has(key)) continue;
          seenEv.add(key);
          eventListeners.push({
            type: l.type,
            useCapture: Boolean(l.useCapture),
            passive: Boolean(l.passive),
            handlerPreview: String(l.handler?.description || '').slice(0, 140),
          });
        }
      }
    }

    // 3. Exact Font Harvest (.woff2 offline preservation)
    const harvestedFonts = [];
    const completedFonts = [...fontResponses.entries()].filter(([, v]) => v.done).slice(0, 8);
    if (completedFonts.length > 0) {
      const fontsDir = join(outDir, 'assets', 'fonts');
      await mkdir(fontsDir, { recursive: true });
      const cssBlocks = [];
      let fIdx = 0;
      for (const [reqId, info] of completedFonts) {
        try {
          const body = await cdp.send('Network.getResponseBody', { requestId: reqId });
          if (!body?.body) continue;
          const buf = body.base64Encoded ? Buffer.from(body.body, 'base64') : Buffer.from(body.body, 'utf8');
          const ext = info.url.includes('.woff2') ? 'woff2' : info.url.includes('.woff') ? 'woff' : 'ttf';
          const fname = `font-${++fIdx}.${ext}`;
          await writeFile(join(fontsDir, fname), buf);
          const fam = domSummary?.usedFonts?.[0] || `CapturedFont${fIdx}`;
          harvestedFonts.push({ file: `assets/fonts/${fname}`, sourceUrl: info.url, bytes: buf.length });
          cssBlocks.push(`@font-face { font-family: ${JSON.stringify(fam)}; src: url('./fonts/${fname}') format('${ext === 'ttf' ? 'truetype' : ext}'); font-display: swap; }`);
        } catch {}
      }
      if (cssBlocks.length > 0) {
        await writeFile(join(outDir, 'assets', 'fonts.css'), `${cssBlocks.join('\n')}\n`, 'utf8');
      }
    }

    // 4. Multi-Pass GPU Capture & 3-Point Uniform Causality (rAF-driven, zero sleeps!)
    const gpuReport = { passes: [], shaders: [], webgpuShaders: [], textures: [], uniformCausality: {} };
    const targetCanvasIds = domSummary?.canvasIds || [];
    if (targetCanvasIds.length > 0) {
      // Frame 0 uniform snapshot + 1-frame draw-call DAG
      const { snap0, passes, snap1 } = await page.evaluate(async (cids) => {
        const hook = window.__uuiGpuV4;
        if (!hook) return { snap0: {}, passes: [], snap1: {} };
        const s0 = hook.snapshotUniforms(cids);
        hook.startPassCapture();
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        const p = hook.stopPassCapture();
        const s1 = hook.snapshotUniforms(cids);
        return { snap0: s0, passes: p, snap1: s1 };
      }, targetCanvasIds);

      // Synthetic pointer move across target canvas to tag pointer-driven uniforms (1 rAF!)
      const cx = targetBox.x + targetBox.width * 0.25;
      const cy = targetBox.y + targetBox.height * 0.35;
      await page.mouse.move(cx, cy);
      await page.mouse.move(targetBox.x + targetBox.width * 0.78, targetBox.y + targetBox.height * 0.65);
      const { snapPointer, rawGpu } = await page.evaluate(async (cids) => {
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        const hook = window.__uuiGpuV4;
        return {
          snapPointer: hook ? hook.snapshotUniforms(cids) : {},
          rawGpu: hook ? hook.getData() : { shaders: [], webgpuShaders: [], textures: [] },
        };
      }, targetCanvasIds);

      const scopedPasses = passes.filter((p) => !p.canvasId || targetCanvasIds.includes(p.canvasId));
      const shadersDir = join(outDir, 'shaders');
      const usedShaderIndices = new Set();
      for (const p of scopedPasses) {
        if (p.vertexIndex) usedShaderIndices.add(p.vertexIndex);
        if (p.fragmentIndex) usedShaderIndices.add(p.fragmentIndex);
      }
      const relevantShaders = (rawGpu.shaders || []).filter(
        (s) => usedShaderIndices.has(s.index) || (s.canvasIds || []).some((id) => targetCanvasIds.includes(id)),
      );

      if (relevantShaders.length > 0) {
        await mkdir(shadersDir, { recursive: true });
        for (const sh of relevantShaders) {
          const ext = sh.kind === 'vertex' ? 'vert' : 'frag';
          const debloated = debloatGlsl(sh.source);
          const cleanCode = typeof debloated === 'string' ? debloated : debloated.clean || sh.source;
          const fname = `shader-${sh.index}.${ext}.clean.glsl`;
          await writeFile(join(shadersDir, fname), `${cleanCode}\n`, 'utf8');
          gpuReport.shaders.push({
            index: sh.index,
            api: sh.api,
            kind: sh.kind,
            file: `shaders/${fname}`,
            lines: cleanCode.split('\n').length,
          });
        }
      }

      if ((rawGpu.textures || []).length > 0) {
        const texDir = join(outDir, 'assets', 'textures');
        await mkdir(texDir, { recursive: true });
        for (const tex of rawGpu.textures.filter((t) => targetCanvasIds.includes(t.canvasId))) {
          const b64 = String(tex.dataUrl || '').split(',')[1];
          if (!b64) continue;
          const fname = `${slugify(tex.id)}.png`;
          await writeFile(join(texDir, fname), Buffer.from(b64, 'base64'));
          gpuReport.textures.push({ id: tex.id, width: tex.width, height: tex.height, file: `assets/textures/${fname}` });
        }
      }

      gpuReport.passes = scopedPasses;
      gpuReport.webgpuShaders = rawGpu.webgpuShaders || [];

      const flat0 = Object.assign({}, ...targetCanvasIds.map((id) => snap0[id] || {}));
      const flat1 = Object.assign({}, ...targetCanvasIds.map((id) => snap1[id] || {}));
      const flatP = Object.assign({}, ...targetCanvasIds.map((id) => snapPointer[id] || {}));
      gpuReport.uniformCausality = classifyUniformCausality(flat0, flat1, flatP, domSummary?.canvasRects || []);
    }

    const compMeta = await sharp(componentPngPath).metadata();
    const forensics = {
      version: '4.0',
      source: {
        kind: 'url',
        url: target.href,
        title: domSummary?.title || '',
        viewport,
      },
      target: {
        selector: lockedSelector,
        tag: domSummary?.tag || 'div',
        role: domSummary?.role || null,
        width: Math.round(targetBox.width),
        height: Math.round(targetBox.height),
        pixelWidth: compMeta.width,
        pixelHeight: compMeta.height,
        pageBackground: domSummary?.pageBackground || '#0b1020',
        transition: domSummary?.transition || null,
      },
      artifacts: {
        componentPng: componentPngPath,
        contextPng: contextPngPath,
        outDir,
      },
      domSnapshotNodes: domSnapshot?.documents?.[0]?.nodes?.nodeName?.length || 0,
      tree: domSummary?.tree || null,
      authoredRules: authoredRules.slice(0, 16),
      keyframes: keyframes.slice(0, 8),
      pseudoStates,
      eventListeners,
      svgFilters: domSummary?.svgFilters || [],
      fonts: {
        usedFamilies: domSummary?.usedFonts || [],
        harvested: harvestedFonts,
      },
      gpu: gpuReport,
    };

    await writeJson(join(outDir, 'forensics.json'), forensics);
    await writeJson(parentForensicsPath, forensics);

    console.log(
      `CAPTURED [${forensics.target.tag}] ${forensics.target.width}x${forensics.target.height}px (${lockedSelector}) -> ${join(outDir, 'forensics.json')}`,
    );
    if (gpuReport.passes.length > 0) {
      console.log(`  GPU: ${gpuReport.passes.length} draw pass(es), ${gpuReport.shaders.length} shader(s), ${Object.keys(gpuReport.uniformCausality).length} uniform(s) profiled`);
    }
    const hoverKeys = Object.keys(pseudoStates.hover || {});
    if (hoverKeys.length > 0) {
      console.log(`  :hover changes: ${hoverKeys.join(', ')}`);
    }
  } finally {
    await session.release();
  }
}

run().catch((err) => fail(err?.message || String(err)));
