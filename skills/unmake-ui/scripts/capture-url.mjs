#!/usr/bin/env node
// Live URL Component Extractor, White-Box Shader/SVG/CDP Forensics & Interaction Probe
// for unmake-ui (by Pranav / @pranavk429). Zero external API keys.
import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { launchBrowser } from './lib/browser.mjs';
import { fail, parseHttpUrl, parseSize, round, sleep, slugify, writeJson } from './lib/common.mjs';
import {
  browserExtractComponentBlueprint,
  classifyUrlMaterial,
  extractComponentTokens,
} from './lib/style-utils.mjs';

const HELP = `Usage: node capture-url.mjs <url> [options]

Isolates a UI component from a live public URL and writes compact, structured artifacts to .uui/url/:
  - Visual crops (component.png, context.png)
  - Computed style/layout blueprint (blueprint.json) & design tokens (tokens.json)
  - Live WebGL/GLSL shaders, uniform values & clear colors (shaders/*.glsl, forensics.json)
  - SVG <filter> chains (feDisplacementMap, feTurbulence, feColorMatrix) (svg-filters/*.svg)
  - CDP DOMDebugger.getEventListeners JS handler slices (handlers/*.js)
  - Hover, press, 5-point pointer-sweep, drag, and widget interaction probe (probe.json)
  - Optical/material classification (material.json)

Options:
  --selector <css>     CSS selector for the target component (auto-detects if omitted)
  --out <dir>          Output directory (default: .uui/url)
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

/** Pre-load WebGL/WebGL2 + Canvas2D forensics hook. */
function installWebGLHook() {
  if (window.__uuiForensics) return;
  const shaders = [];
  const uniforms = new Set();
  const uniformSamples = {};
  const clearColors = [];
  const contexts = [];
  const shaderMeta = new WeakMap();
  const uniformLocNames = new WeakMap();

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

    const origCreateShader = proto.createShader;
    proto.createShader = function patchedCreateShader(type) {
      const sh = origCreateShader.call(this, type);
      if (sh) {
        const kind = type === this.VERTEX_SHADER ? 'vertex' : type === this.FRAGMENT_SHADER ? 'fragment' : String(type);
        shaderMeta.set(sh, { api: apiName, kind });
      }
      return sh;
    };

    const origShaderSource = proto.shaderSource;
    proto.shaderSource = function patchedShaderSource(shader, source) {
      const meta = shaderMeta.get(shader) || { api: apiName, kind: 'unknown' };
      const text = String(source || '');
      if (text && !shaders.some((s) => s.source === text)) {
        shaders.push({ index: shaders.length + 1, api: meta.api, kind: meta.kind, source: text });
      }
      return origShaderSource.call(this, shader, source);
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
      if (name && Object.keys(uniformSamples).length < 48) {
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
        const vals = rest.slice(0, arity).map((n) => (typeof n === 'number' ? Math.round(n * 1000) / 1000 : n));
        recordUniform(loc, arity === 1 ? vals[0] : vals);
        return orig.call(this, loc, ...rest);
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

  window.__uuiForensics = {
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
      const check = (name, fn) => {
        try {
          if (fn()) libs.push(name);
        } catch {}
      };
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
        uniforms: [...uniforms],
        uniformSamples,
        clearColors,
        libraries: libs,
      };
    },
  };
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
await context.addInitScript(installWebGLHook);
const page = await context.newPage();

// Enable CDP Debugger before navigation to map scriptId -> URL for handler slicing.
const cdp = await context.newCDPSession(page);
const scriptsById = new Map();
cdp.on('Debugger.scriptParsed', (ev) => {
  scriptsById.set(ev.scriptId, { url: ev.url || '(inline)', length: ev.length || 0 });
});
await cdp.send('Debugger.enable');
await cdp.send('DOM.enable');

let blueprint;
let runtimeForensics;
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

  // Locate target component.
  if (values.selector) {
    const count = await page.locator(values.selector).count();
    if (count === 0) fail(`--selector "${values.selector}" matched no elements on ${target.href}`);
    await page.locator(values.selector).first().scrollIntoViewIfNeeded().catch(() => {});
    await sleep(180);
  }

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

  const ctxX = Math.max(0, clipX - contextPadding);
  const ctxY = Math.max(0, clipY - contextPadding);
  const ctxW = Math.max(2, Math.min(viewport.width - ctxX, clipW + (clipX - ctxX) + contextPadding));
  const ctxH = Math.max(2, Math.min(viewport.height - ctxY, clipH + (clipY - ctxY) + contextPadding));
  await page.screenshot({
    path: join(outDir, 'context.png'),
    clip: { x: ctxX, y: ctxY, width: ctxW, height: ctxH },
    type: 'png',
  });

  runtimeForensics = await page.evaluate(() => window.__uuiForensics?.dump() ?? null);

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

    // Also inspect window/document listeners if canvas or drag exists.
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

  // Probe component interactions (hover, press, 5-point pointer-sweep, drag, widgets, CSS animations).
  if (!values['no-interact']) {
    // Block non-GET requests during interaction probing.
    await page.route('**/*', (route) => {
      if (route.request().method() !== 'GET') return route.abort();
      return route.continue();
    });

    const activeSel = values.selector || blueprint.root.selector;

    // 1. Active Web Animations inside component.
    probeReport.animations = await page.evaluate((sel) => {
      const root = document.querySelector(sel) || document.body;
      return document
        .getAnimations()
        .filter((a) => a.effect?.target instanceof Element && root.contains(a.effect.target))
        .slice(0, 12)
        .map((a) => {
          const t = a.effect.getComputedTiming();
          return {
            name: a.animationName || a.transitionProperty || a.id || 'script',
            tag: a.effect.target.tagName.toLowerCase(),
            durationMs: typeof t.duration === 'number' ? Math.round(t.duration) : String(t.duration),
            iterations: t.iterations === Infinity ? 'infinite' : t.iterations,
            easing: t.easing,
          };
        });
    }, activeSel);

    // Helper to snapshot style + CSS vars + rect on target.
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
    const hoverChanges = diffSnaps(restSnap, hoverSnap);
    probeReport.hover.push({ selector: activeSel, changed: Object.keys(hoverChanges).length > 0, changes: hoverChanges });

    await page.mouse.down();
    await sleep(150);
    const pressSnap = await snapNode(activeSel);
    const pressChanges = diffSnaps(hoverSnap, pressSnap);
    await page.mouse.up();
    await sleep(120);
    probeReport.press.push({ selector: activeSel, changed: Object.keys(pressChanges).length > 0, changes: pressChanges });

    // 3. 5-point pointer-sweep across the component (detects 3D tilt, CSS vars, WebGL/canvas response).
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

    // 4. Drag probe (mousedown center -> drag +56,+28 -> check rect/transform/pixels -> release).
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

    // 5. Interactive child controls (tabs, switches, buttons inside component).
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

  console.log('done');
} finally {
  await browser.close();
}

// Save shaders to disk.
const shadersDir = join(outDir, 'shaders');
const savedShaders = [];
const shaderSources = [];
if (runtimeForensics?.shaders?.length) {
  await mkdir(shadersDir, { recursive: true });
  for (const sh of runtimeForensics.shaders) {
    const ext = sh.kind === 'vertex' ? 'vert.glsl' : sh.kind === 'fragment' ? 'frag.glsl' : 'glsl';
    const file = `shader-${String(sh.index).padStart(2, '0')}.${ext}`;
    await writeFile(join(shadersDir, file), `${sh.source.trim()}\n`, 'utf8');
    savedShaders.push({
      index: sh.index,
      api: sh.api,
      kind: sh.kind,
      file: `shaders/${file}`,
      lines: sh.source.split('\n').length,
    });
    shaderSources.push(sh.source);
  }
}

// Save SVG filters to disk.
const svgFilterDir = join(outDir, 'svg-filters');
const savedSvgFilters = [];
if (blueprint.svgFilters?.length) {
  await mkdir(svgFilterDir, { recursive: true });
  for (let i = 0; i < blueprint.svgFilters.length; i += 1) {
    const f = blueprint.svgFilters[i];
    const file = `filter-${String(i + 1).padStart(2, '0')}-${slugify(f.id || 'svg', 24)}.svg`;
    await writeFile(join(svgFilterDir, file), `<svg xmlns="http://www.w3.org/2000/svg"><defs>${f.outerHTML}</defs></svg>\n`, 'utf8');
    savedSvgFilters.push({
      id: f.id,
      file: `svg-filters/${file}`,
      primitives: f.primitives,
    });
  }
}

const tokens = extractComponentTokens(blueprint);
const forensicsReport = {
  url: target.href,
  selector: values.selector || blueprint.root.selector,
  capturedAt: new Date().toISOString(),
  libraries: runtimeForensics?.libraries ?? [],
  canvases: runtimeForensics?.canvases ?? [],
  webglContexts: (runtimeForensics?.contexts ?? []).filter((c) => /webgl/i.test(c.type)),
  shaders: savedShaders,
  uniforms: runtimeForensics?.uniforms ?? [],
  uniformSamples: runtimeForensics?.uniformSamples ?? {},
  clearColors: runtimeForensics?.clearColors ?? [],
  svgFilters: savedSvgFilters,
  eventHandlers: extractedHandlers,
};

const materialReport = classifyUrlMaterial({
  blueprint,
  forensics: { ...forensicsReport, shaderSources },
  probe: probeReport,
});

// Strip verbose outerHTML from blueprint.json on disk since each SVG filter has its own file.
const compactBlueprint = {
  ...blueprint,
  svgFilters: savedSvgFilters,
};

await writeJson(join(outDir, 'blueprint.json'), compactBlueprint);
await writeJson(join(outDir, 'tokens.json'), tokens);
await writeJson(join(outDir, 'forensics.json'), forensicsReport);
await writeJson(join(outDir, 'probe.json'), probeReport);
await writeJson(join(outDir, 'material.json'), materialReport);

console.log(`Saved URL component artifacts to ${outDir}/`);
console.log(`- Root: ${blueprint.root.selector} (${blueprint.root.rect.width}x${blueprint.root.rect.height}px)`);
console.log(`- Material hint: ${materialReport.materialHint}`);
console.log(`- Shaders: ${savedShaders.length} | Uniforms: ${forensicsReport.uniforms.length} | SVG filters: ${savedSvgFilters.length} | CDP handlers: ${extractedHandlers.length}`);
console.log(`- Interactions: hover=${materialReport.hoverChanged}, pointerSweep=${materialReport.pointerReactive}, drag=${materialReport.draggable}`);
console.log('Next: node inspect.mjs summary | style | shaders | svg-filters | handlers | motion | material');
