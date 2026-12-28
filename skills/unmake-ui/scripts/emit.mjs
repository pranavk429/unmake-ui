#!/usr/bin/env node
// Universal Multi-Target Component Compiler for unmake-ui v3.0 (by Pranav / @pranavk429).
// Compiles .uui/component.ir.json across 4 first-class reconstruction paths:
//   1. Interactive / Semantic DOM (tabs, toggles, accordions, sliders, buttons, cards, css-backdrop)
//   2. Motion / Trajectory DOM (analytical spring + video trajectory keyframe playback)
//   3. SVG Filter / Glass (scoped <filter><feImage><feDisplacementMap> normal-map optics)
//   4. WebGL2 / Captured Shaders (full Uniform Schema Manifest binding + constant preservation)
// Targets: react | html | framer | vue | svelte | swiftui | rn-skia | flutter
// Guarantee: Preview === Delivered Code (local esbuild React bundle / direct ESM import, zero CDNs).
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import {
  assertContainedRealpath,
  fail,
  isPathContained,
  readJson,
  sanitizeCssValue,
  slugify,
} from './lib/common.mjs';
import { createDefaultIr, rgbNormToHex, validateIr } from './lib/ir.mjs';
import {
  buildHtmlPreviewHtml,
  buildReactPreviewEntry,
  buildReactPreviewHtml,
  normalizeWorkbenchProps,
  sanitizeCssBackgroundImage,
} from './lib/preview-workbench.mjs';
import {
  extractUniformManifest,
  FULLSCREEN_VERTEX_GLSL,
  getKernelManifest,
  isShaderArchetype,
  transpileShaderWithManifest,
} from './lib/shader-kernels.mjs';
import { ensureReactPreviewBundle } from './lib/static-server.mjs';

const HELP = `Usage: node emit.mjs [options]

Compiles .uui/component.ir.json (v3.0) into clean, plug-and-play component code +
unified interactive preview workbench (with ?bare=1 clean stage & window.renderAt).

Options:
  --ir <path>       Path to IR JSON (default: .uui/component.ir.json)
  --target <fmt>    react | html | framer | vue | svelte | swiftui | rn-skia | flutter (default: react)
  --out <dir>       Output directory (default: ./dist-component)
  --name <Name>     Optional PascalCase override for component name
  --package         Bundle deliverable files into component.zip inside --out
  -h, --help        Show this help
`;

const { values } = parseArgs({
  options: {
    ir: { type: 'string', default: '.uui/component.ir.json' },
    target: { type: 'string', default: 'react' },
    out: { type: 'string', default: './dist-component' },
    name: { type: 'string' },
    package: { type: 'boolean', default: false },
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

const irPath = resolve(values.ir);
const irDir = dirname(irPath);
const irRaw = await readJson(irPath, 'Component IR');
const ir = createDefaultIr({ ...irRaw, name: values.name || irRaw.name });
const check = validateIr(ir);
if (!check.valid) fail(`Invalid IR: ${check.errors.join('; ')}`);

const componentName = ir.name;
const kebabName = slugify(String(componentName).replace(/([a-z0-9])([A-Z])/g, '$1-$2'), 40);
const cssPrefix = `uui-${kebabName}`;
const outDir = resolve(values.out);
await mkdir(outDir, { recursive: true });

// ============================================================================
// Secure Shader File Loading (strict containment inside irDir)
// ============================================================================

async function loadContainedShaderFile(relOrPath, label) {
  if (!relOrPath || typeof relOrPath !== 'string') return null;
  const rawRef = relOrPath.trim();
  if (!rawRef) return null;

  if (isAbsolute(rawRef) && !isPathContained(irDir, rawRef)) {
    fail(`Security error: ${label} "${rawRef}" escapes IR directory "${irDir}"`);
  }

  const candidateRels = isAbsolute(rawRef) ? [rawRef] : [rawRef, join('url', rawRef)];
  for (const cand of candidateRels) {
    const resolvedCand = resolve(irDir, cand);
    if (!isPathContained(irDir, resolvedCand)) {
      fail(`Security error: ${label} "${rawRef}" escapes IR directory "${irDir}"`);
    }
    if (existsSync(resolvedCand)) {
      let safeRealPath;
      try {
        safeRealPath = await assertContainedRealpath(irDir, cand);
      } catch (err) {
        fail(`Security error: ${label} "${rawRef}" failed containment check (${err.message})`);
      }
      return readFile(safeRealPath, 'utf8');
    }
  }
  return null;
}

const customPass = (ir.passes || []).find((p) => p.kind === 'captured-glsl' && (p.fragmentFile || p.vertexFile));
const capturedFragment = customPass?.fragmentFile
  ? await loadContainedShaderFile(customPass.fragmentFile, 'customPass.fragmentFile')
  : null;
const capturedVertex = customPass?.vertexFile
  ? await loadContainedShaderFile(customPass.vertexFile, 'customPass.vertexFile')
  : null;
const hasCapturedShader = Boolean(capturedFragment && capturedFragment.includes('main'));
const isMultiPassUnsupported = Boolean(customPass?.isMultiPassUnsupported);

if (isMultiPassUnsupported) {
  const note = 'Source uses a multi-pass shader pipeline; single-pass WebGL2 emission approximates the final pass only.';
  if (!ir.strategy.limitations.includes(note)) {
    ir.strategy.limitations = [...ir.strategy.limitations, note];
  }
}

// ============================================================================
// Strategy / Path Resolution (4 first-class reconstruction paths)
// ============================================================================

function resolveStrategyPath() {
  const primary = ir.strategy?.primary || '';
  const renderMode = ir.strategy?.renderMode || ir.optics?.renderMode || '';
  const arch = ir.archetype || '';

  if (hasCapturedShader || arch === 'captured-shader' || arch === 'custom-shader') {
    return 'webgl';
  }
  if (renderMode === 'svg-displacement' || primary === 'svg-filter' || arch === 'svg-glass') {
    return 'svg-glass';
  }
  if (primary === 'dom-motion' || arch === 'kinetic-dom') {
    return 'kinetic-dom';
  }
  if (primary === 'dom-css' || renderMode === 'dom' || arch === 'interactive-dom' || arch === 'css-backdrop') {
    return 'interactive-dom';
  }
  if (isShaderArchetype(arch) || renderMode === 'webgl2' || primary === 'webgl-shader') {
    return 'webgl';
  }
  return 'interactive-dom';
}

const strategyPath = resolveStrategyPath();

// Build WebGL shader manifest ONLY when strategyPath === 'webgl'.
let shaderManifest = null;
let constantUniforms = {};
if (strategyPath === 'webgl') {
  if (hasCapturedShader) {
    shaderManifest = {
      archetype: 'captured-shader',
      vertex: capturedVertex && capturedVertex.includes('main') ? capturedVertex : FULLSCREEN_VERTEX_GLSL,
      fragment: capturedFragment,
      uniforms: extractUniformManifest(capturedFragment),
    };
  } else {
    const builtInArch = isShaderArchetype(ir.archetype) ? ir.archetype : 'liquid-metal';
    shaderManifest = getKernelManifest(builtInArch, ir);
  }

  // Merge measured constant uniforms from customPass.measuredUniforms + ir.uniforms (binding === 'constant')
  const merged = {};
  if (customPass?.measuredUniforms && typeof customPass.measuredUniforms === 'object') {
    for (const [k, v] of Object.entries(customPass.measuredUniforms)) {
      if (typeof v === 'number' || Array.isArray(v) || typeof v === 'boolean') merged[k] = v;
    }
  }
  if (ir.uniforms && typeof ir.uniforms === 'object') {
    for (const [k, v] of Object.entries(ir.uniforms)) {
      if (v && typeof v === 'object' && !Array.isArray(v)) {
        if (v.binding === 'constant' && v.value !== undefined) merged[k] = v.value;
      } else if (typeof v === 'number' || Array.isArray(v) || typeof v === 'boolean') {
        merged[k] = v;
      }
    }
  }
  constantUniforms = merged;
}

// ============================================================================
// Shared Sanitized Design Values & Control Extraction
// ============================================================================

const g = ir.geometry;
const o = ir.optics;
const k = ir.kinematics;
const slots = ir.domSlots;
const structure = ir.structure;

function safeGradientCss(value, fallback = '') {
  if (value === undefined || value === null) return fallback;
  const raw = String(value).trim();
  if (!raw) return fallback;
  const cleaned = sanitizeCssValue(raw, fallback);
  if (!cleaned) return fallback;
  const probe = `${raw}\n${cleaned}`;
  if (
    /(?:expression\s*\(|javascript\s*:|vbscript\s*:|data\s*:|@import|<\/?\s*(?:style|script)\b|[;{}<>]|\\|behavior\s*:|-moz-binding)/i.test(
      probe,
    )
  ) {
    return fallback;
  }
  if (/^(?:none|initial|unset|inherit)$/i.test(cleaned)) return fallback;
  const urlRe = /url\s*\(([^)]*)\)/gi;
  let urlMatch;
  while ((urlMatch = urlRe.exec(cleaned))) {
    const arg = urlMatch[1].trim().replace(/^['"]|['"]$/g, '');
    if (!/^#[A-Za-z_][\w:.-]*$/.test(arg)) return fallback;
  }
  const allowedFns = new Set([
    'url',
    'linear-gradient',
    'radial-gradient',
    'repeating-linear-gradient',
    'repeating-radial-gradient',
    'conic-gradient',
    'repeating-conic-gradient',
    'blur',
    'brightness',
    'contrast',
    'drop-shadow',
    'grayscale',
    'hue-rotate',
    'invert',
    'opacity',
    'saturate',
    'sepia',
    'calc',
    'var',
    'rgb',
    'rgba',
    'hsl',
    'hsla',
    'hwb',
    'lab',
    'lch',
    'oklab',
    'oklch',
    'color-mix',
    'min',
    'max',
    'clamp',
  ]);
  let fnCount = 0;
  const fnRe = /([a-zA-Z][a-zA-Z0-9-]*)\s*\(/g;
  let m;
  while ((m = fnRe.exec(cleaned))) {
    fnCount++;
    if (!allowedFns.has(m[1].toLowerCase())) return fallback;
  }
  if (fnCount === 0) return fallback;
  let depth = 0;
  for (const ch of cleaned) {
    if (ch === '(') depth++;
    else if (ch === ')') {
      depth--;
      if (depth < 0) return fallback;
    }
  }
  if (depth !== 0) return fallback;
  return cleaned;
}

const safeBg = sanitizeCssValue(slots.background, '#0b1020');
const safeSurfaceBg = sanitizeCssValue(slots.surfaceBg, 'rgba(255, 255, 255, 0.08)');
const safeTextColor = sanitizeCssValue(slots.textColor, '#f8fafc');
const safeMutedTextColor = sanitizeCssValue(slots.mutedTextColor, 'rgba(248, 250, 252, 0.72)');
const safeAccentColor = sanitizeCssValue(
  slots.accentColor || o.palette?.[1] || '#38bdf8',
  '#38bdf8',
);
const safeFontFamily = sanitizeCssValue(
  slots.fontFamily,
  'Inter, system-ui, -apple-system, sans-serif',
);
const safeFontSize = sanitizeCssValue(slots.fontSize, '14px');
const safeFontWeight = sanitizeCssValue(slots.fontWeight, '500');
const safeBorder = sanitizeCssValue(slots.border, '1px solid rgba(255, 255, 255, 0.16)');
const safeBoxShadow = sanitizeCssValue(slots.boxShadow, '0 12px 32px rgba(0, 0, 0, 0.28)');
const safeBorderRadius = sanitizeCssValue(g.borderRadiusCss || `${g.radius}px`, `${g.radius}px`);
const safeSurfaceBackgroundImage = safeGradientCss(slots.surfaceBackgroundImage, '');
const safeBackdropFilter = safeGradientCss(slots.backdropFilter, '');
const tintHex = rgbNormToHex(o.tint);
const isCssBackdrop = ir.archetype === 'css-backdrop';

const rawFlatStructureNodes = (() => {
  const out = [];
  const walk = (arr, depth = 0) => {
    if (!Array.isArray(arr) || depth > 8) return;
    for (const n of arr) {
      if (!n || typeof n !== 'object') continue;
      out.push(n);
      if (Array.isArray(n.children)) walk(n.children, depth + 1);
    }
  };
  walk(Array.isArray(structure.nodes) ? structure.nodes : [], 0);
  return out;
})();

const primaryControl = (structure.controls || [])[0] || null;
const secondaryControlKinds = (structure.controls || [])
  .slice(1)
  .map((c) => (c && typeof c === 'object' ? c.kind : null))
  .filter((k) => Boolean(k) && k !== 'link' && k !== 'custom');
const hasMixedControls = secondaryControlKinds.length > 0;
const domKind = (() => {
  if (strategyPath !== 'interactive-dom') return null;
  const kind = primaryControl?.kind;
  if (kind === 'tabs') return 'tabs';
  if (kind === 'segmented') return hasMixedControls ? 'general' : 'segmented';
  if (kind === 'radiogroup') return hasMixedControls ? 'general' : 'radiogroup';
  if (kind === 'checkbox-group') return hasMixedControls ? 'general' : 'checkbox-group';
  if (kind === 'checkbox') return 'general';
  if (kind === 'stepper') return hasMixedControls ? 'general' : 'stepper';
  if (kind === 'dropdown') return hasMixedControls ? 'general' : 'dropdown';
  if (kind === 'form' || kind === 'button-group' || kind === 'input') return 'general';
  if (kind === 'toggle') {
    const checkboxInputs = rawFlatStructureNodes.filter(
      (n) => String(n.tag || '').toLowerCase() === 'input' && String(n.inputType || '').toLowerCase() === 'checkbox',
    ).length;
    const roleSwitches = rawFlatStructureNodes.filter((n) => String(n.role || '').toLowerCase() === 'switch').length;
    // Multi-checkbox groups and input-checkbox UIs are not single switches.
    if (checkboxInputs > 0 || roleSwitches > 1) return 'general';
    return 'toggle';
  }
  if (kind === 'accordion') {
    const menuNodes = rawFlatStructureNodes.filter((n) => {
      const r = String(n.role || '').toLowerCase();
      return r === 'menu' || r === 'menuitem';
    }).length;
    // Dropdown menus are modelled as aria-expanded triggers by inferControls,
    // but need the faithful semantic node tree rather than an accordion shell.
    if (menuNodes > 0 || hasMixedControls) return 'general';
    return 'accordion';
  }
  if (kind === 'slider') return hasMixedControls ? 'general' : 'slider';
  if (kind === 'button') {
    const radioNodes = rawFlatStructureNodes.filter((n) => String(n.role || '').toLowerCase() === 'radio').length;
    if (radioNodes > 0) return 'general';
    return 'button';
  }
  return 'general';
})();

const layout = structure.layout || {};
const safeDisplay = sanitizeCssValue(layout.display, 'flex');
const safeFlexDir = sanitizeCssValue(layout.flexDirection, 'column');
const safeAlign = sanitizeCssValue(layout.alignItems, 'stretch');
const safeJustify = sanitizeCssValue(layout.justifyContent, 'flex-start');
const safeGap = sanitizeCssValue(layout.gap, '8px');
const safePadding = sanitizeCssValue(layout.padding, '16px');
const safeGridTemplateColumns = sanitizeCssValue(layout.gridTemplateColumns, 'none');
const hasMeasuredDomCssMotion =
  strategyPath === 'kinetic-dom' &&
  ir.source?.kind === 'url' &&
  Array.isArray(k.cssAnimations) &&
  k.cssAnimations.length > 0;

const STYLE_ALLOWED = [
  'background',
  'backgroundColor',
  'backgroundImage',
  'backgroundSize',
  'backgroundPosition',
  'backgroundRepeat',
  'color',
  'border',
  'borderTop',
  'borderRight',
  'borderBottom',
  'borderLeft',
  'borderColor',
  'borderRadius',
  'boxShadow',
  'backdropFilter',
  'opacity',
  'filter',
  'fontFamily',
  'fontSize',
  'fontStyle',
  'fontWeight',
  'lineHeight',
  'letterSpacing',
  'textAlign',
  'textTransform',
  'textDecoration',
  'padding',
  'paddingTop',
  'paddingRight',
  'paddingBottom',
  'paddingLeft',
  'margin',
  'gap',
  'display',
  'flexDirection',
  'alignItems',
  'justifyContent',
  'gridTemplateColumns',
  'transform',
  'transformOrigin',
  'transformStyle',
  'perspective',
  'mixBlendMode',
  'clipPath',
  'overflow',
  'zIndex',
  'cursor',
  'whiteSpace',
  'verticalAlign',
  'accentColor',
  'objectFit',
  'textOverflow',
  'animation',
  'animationDirection',
  'animationDelay',
];

function allCssUrlsAreInternal(value) {
  const src = String(value || '');
  const re = /url\s*\(([^)]*)\)/gi;
  let m;
  while ((m = re.exec(src))) {
    const arg = m[1].trim().replace(/^['"]|['"]$/g, '').trim();
    if (!/^#[A-Za-z_][\w:.-]*$/.test(arg)) return false;
  }
  return true;
}

function normalizeStyleKey(key) {
  const raw = String(key || '');
  if (!raw.includes('-')) return raw;
  return raw.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
}

function sanitizeStyleRecord(rec) {
  if (!rec || typeof rec !== 'object') return {};
  const out = {};
  for (const [rawKey, rawVal] of Object.entries(rec)) {
    const prop = normalizeStyleKey(rawKey);
    if (!STYLE_ALLOWED.includes(prop)) continue;
    if (rawVal === undefined || rawVal === null) continue;
    const str = String(rawVal).trim();
    if (!str) continue;
    let cleaned;
    if (prop === 'backgroundImage') {
      cleaned = sanitizeCssBackgroundImage(str);
    } else if (prop === 'background' && /gradient\s*\(/i.test(str)) {
      cleaned = sanitizeCssBackgroundImage(str);
    } else if (prop === 'backdropFilter') {
      cleaned = sanitizeCssValue(str);
      if (cleaned.toLowerCase() === 'none') cleaned = '';
    } else {
      cleaned = sanitizeCssValue(str);
    }
    if (!cleaned) continue;
    if (isDangerousCssOrUrl(cleaned)) continue;
    if (/\burl\s*\(/i.test(cleaned) && !allCssUrlsAreInternal(cleaned)) continue;
    out[prop] = cleaned;
  }
  return out;
}

function styleRecordToCssDecls(rec) {
  const safe = sanitizeStyleRecord(rec);
  return Object.entries(safe)
    .map(([prop, val]) => {
      const kebab = prop.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);
      return `  ${kebab}: ${val};`;
    })
    .join('\n');
}

const selectedCtrlStyles = sanitizeStyleRecord(
  structure.states?.selectedControl || structure.states?.selected || {},
);
const unselectedCtrlStyles = sanitizeStyleRecord(structure.states?.unselectedControl || {});
const hoverStyles = sanitizeStyleRecord(structure.states?.hover || {});
const focusStyles = sanitizeStyleRecord(structure.states?.focus || {});
const activeStyles = sanitizeStyleRecord(structure.states?.active || {});

function extractSafeDomNodes() {
  const rawNodes = Array.isArray(structure.nodes) ? structure.nodes.slice(0, 16) : [];
  const SAFE_TAGS = new Set(['div', 'span', 'p', 'h1', 'h2', 'h3', 'h4', 'button', 'a', 'label', 'li', 'header', 'footer', 'section', 'article', 'nav']);
  return rawNodes
    .filter((n) => n && (String(n.text || '').trim().length > 0 || n.tag === 'button'))
    .map((n, idx) => {
      const tag = SAFE_TAGS.has(String(n.tag || '').toLowerCase()) ? String(n.tag).toLowerCase() : 'div';
      return {
        id: String(n.id || `node-${idx}`),
        tag,
        text: String(n.text || '').trim(),
        role: n.role ? String(n.role) : null,
        styles: sanitizeStyleRecord(n.styles || {}),
      };
    });
}

const safeDomNodes = extractSafeDomNodes();

// ---------------------------------------------------------------------------
// Safe inline SVG primitive parser (convert captured markup into allowlisted
// React JSX / DOM descriptors — NEVER innerHTML / dangerouslySetInnerHTML)
// ---------------------------------------------------------------------------

const SVG_TAG_CANON = {
  svg: 'svg',
  g: 'g',
  path: 'path',
  circle: 'circle',
  rect: 'rect',
  line: 'line',
  polyline: 'polyline',
  polygon: 'polygon',
  ellipse: 'ellipse',
  text: 'text',
  tspan: 'tspan',
  defs: 'defs',
  lineargradient: 'linearGradient',
  radialgradient: 'radialGradient',
  stop: 'stop',
  clippath: 'clipPath',
  mask: 'mask',
  use: 'use',
  title: 'title',
  desc: 'desc',
  pattern: 'pattern',
  symbol: 'symbol',
};

const SVG_ATTR_CANON = {
  class: { jsx: 'className', dom: 'class' },
  'stroke-width': { jsx: 'strokeWidth', dom: 'stroke-width' },
  'stroke-linecap': { jsx: 'strokeLinecap', dom: 'stroke-linecap' },
  'stroke-linejoin': { jsx: 'strokeLinejoin', dom: 'stroke-linejoin' },
  'stroke-dasharray': { jsx: 'strokeDasharray', dom: 'stroke-dasharray' },
  'stroke-dashoffset': { jsx: 'strokeDashoffset', dom: 'stroke-dashoffset' },
  'stroke-opacity': { jsx: 'strokeOpacity', dom: 'stroke-opacity' },
  'stroke-miterlimit': { jsx: 'strokeMiterlimit', dom: 'stroke-miterlimit' },
  'fill-opacity': { jsx: 'fillOpacity', dom: 'fill-opacity' },
  'fill-rule': { jsx: 'fillRule', dom: 'fill-rule' },
  'clip-rule': { jsx: 'clipRule', dom: 'clip-rule' },
  'clip-path': { jsx: 'clipPath', dom: 'clip-path' },
  'text-anchor': { jsx: 'textAnchor', dom: 'text-anchor' },
  'dominant-baseline': { jsx: 'dominantBaseline', dom: 'dominant-baseline' },
  'font-size': { jsx: 'fontSize', dom: 'font-size' },
  'font-weight': { jsx: 'fontWeight', dom: 'font-weight' },
  'font-family': { jsx: 'fontFamily', dom: 'font-family' },
  'font-style': { jsx: 'fontStyle', dom: 'font-style' },
  'letter-spacing': { jsx: 'letterSpacing', dom: 'letter-spacing' },
  'stop-color': { jsx: 'stopColor', dom: 'stop-color' },
  'stop-opacity': { jsx: 'stopOpacity', dom: 'stop-opacity' },
  viewbox: { jsx: 'viewBox', dom: 'viewBox' },
  preserveaspectratio: { jsx: 'preserveAspectRatio', dom: 'preserveAspectRatio' },
  gradientunits: { jsx: 'gradientUnits', dom: 'gradientUnits' },
  gradienttransform: { jsx: 'gradientTransform', dom: 'gradientTransform' },
  patternunits: { jsx: 'patternUnits', dom: 'patternUnits' },
  patterncontentunits: { jsx: 'patternContentUnits', dom: 'patternContentUnits' },
  patterntransform: { jsx: 'patternTransform', dom: 'patternTransform' },
  spreadmethod: { jsx: 'spreadMethod', dom: 'spreadMethod' },
  'xlink:href': { jsx: 'href', dom: 'href' },
  'vector-effect': { jsx: 'vectorEffect', dom: 'vector-effect' },
  'color-interpolation-filters': { jsx: 'colorInterpolationFilters', dom: 'color-interpolation-filters' },
};

const SVG_ALLOWED_ATTRS = new Set([
  'id', 'class', 'fill', 'fill-opacity', 'fill-rule', 'stroke', 'stroke-width', 'stroke-linecap',
  'stroke-linejoin', 'stroke-dasharray', 'stroke-dashoffset', 'stroke-opacity', 'stroke-miterlimit',
  'opacity', 'transform', 'transform-origin', 'cx', 'cy', 'r', 'rx', 'ry', 'x', 'y', 'x1', 'x2',
  'y1', 'y2', 'width', 'height', 'viewbox', 'preserveaspectratio', 'points', 'd', 'offset',
  'stop-color', 'stop-opacity', 'gradientunits', 'gradienttransform', 'patternunits',
  'patterncontentunits', 'patterntransform', 'spreadmethod', 'clip-path', 'clip-rule', 'text-anchor',
  'dominant-baseline', 'font-size', 'font-weight', 'font-family', 'font-style', 'letter-spacing',
  'dx', 'dy', 'rotate', 'textlength', 'lengthadjust', 'href', 'xlink:href', 'xmlns', 'xmlns:xlink',
  'aria-label', 'aria-hidden', 'role', 'focusable', 'vector-effect', 'paint-order',
  'color-interpolation-filters', 'filter', 'mask', 'style',
]);

function decodeXmlEntities(str) {
  return String(str || '').replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (m, body) => {
    if (body[0] === '#') {
      const code = body[1] === 'x' || body[1] === 'X' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      if (Number.isFinite(code) && code >= 0 && code <= 0x10ffff) {
        try { return String.fromCodePoint(code); } catch { return m; }
      }
      return m;
    }
    switch (body.toLowerCase()) {
      case 'lt': return '<';
      case 'gt': return '>';
      case 'amp': return '&';
      case 'quot': return '"';
      case 'apos': return "'";
      default: return m;
    }
  });
}

function isDangerousCssOrUrl(value) {
  return /(?:javascript|vbscript)\s*:|expression\s*\(|@import|<\s*\/?\s*(?:script|style)|behavior\s*:|-moz-binding|\\/i.test(String(value || ''));
}

function findTagCloseIndex(src, start) {
  let quote = null;
  for (let i = start; i < src.length; i += 1) {
    const ch = src[i];
    if (quote) {
      if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '>') {
      return i;
    }
  }
  return -1;
}

function parseSvgAttrString(attrStr) {
  const attrs = [];
  const re = /([a-zA-Z_:][\w:.-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let m;
  while ((m = re.exec(attrStr)) !== null) {
    const rawName = m[1];
    const lower = rawName.toLowerCase();
    if (!SVG_ALLOWED_ATTRS.has(lower)) continue;
    if (lower.startsWith('on') || lower === 'style') continue;
    const rawVal = m[2] ?? m[3] ?? m[4] ?? '';
    const value = decodeXmlEntities(rawVal).trim().slice(0, 2000);
    if (!value || isDangerousCssOrUrl(value)) continue;
    if (lower === 'href' || lower === 'xlink:href') {
      if (!/^#[A-Za-z_][\w:.-]*$/.test(value)) continue;
    }
    if (/\burl\s*\(/i.test(value) && !allCssUrlsAreInternal(value)) continue;
    const canon = SVG_ATTR_CANON[lower];
    const isAriaOrData = lower.startsWith('aria-') || lower.startsWith('data-');
    const jsxName = canon
      ? canon.jsx
      : isAriaOrData
        ? lower
        : rawName.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
    const domName = canon ? canon.dom : isAriaOrData ? lower : rawName;
    if (!/^[A-Za-z_][\w:-]*$/.test(jsxName) || !/^[A-Za-z_][\w:-]*$/.test(domName)) continue;
    attrs.push({ jsxName, domName, value });
  }
  return attrs;
}

function parseSvgChildren(src, parentTag) {
  const children = [];
  let i = 0;
  while (i < src.length) {
    const lt = src.indexOf('<', i);
    if (lt === -1) {
      const text = decodeXmlEntities(src.slice(i));
      if (text) children.push({ type: 'text', value: text.slice(0, 4000) });
      break;
    }
    if (lt > i) {
      const text = decodeXmlEntities(src.slice(i, lt));
      if (text) children.push({ type: 'text', value: text.slice(0, 4000) });
    }
    if (src.startsWith('<!--', lt)) {
      const end = src.indexOf('-->', lt + 4);
      i = end === -1 ? src.length : end + 3;
      continue;
    }
    const gt = findTagCloseIndex(src, lt + 1);
    if (gt === -1) break;
    const rawTag = src.slice(lt + 1, gt).trim();
    if (!rawTag) { i = gt + 1; continue; }
    if (rawTag.startsWith('/')) {
      const closeName = rawTag.slice(1).trim().toLowerCase();
      if (parentTag && closeName === parentTag) {
        return { children, next: gt + 1 };
      }
      i = gt + 1;
      continue;
    }
    const selfClosing = rawTag.endsWith('/');
    const tagBody = selfClosing ? rawTag.slice(0, -1).trim() : rawTag;
    const spaceIdx = tagBody.search(/\s/);
    const rawName = (spaceIdx === -1 ? tagBody : tagBody.slice(0, spaceIdx)).toLowerCase();
    const attrStr = spaceIdx === -1 ? '' : tagBody.slice(spaceIdx + 1);
    const canonTag = SVG_TAG_CANON[rawName];
    if (!canonTag) {
      i = gt + 1;
      continue;
    }
    const attrs = parseSvgAttrString(attrStr);
    const node = { type: 'element', tag: canonTag, attrs, children: [] };
    if (!selfClosing) {
      const res = parseSvgChildren(src.slice(gt + 1), rawName);
      node.children = res.children;
      i = gt + 1 + res.next;
    } else {
      i = gt + 1;
    }
    children.push(node);
  }
  return { children, next: src.length };
}

function parseSafeSvgMarkup(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  let src = raw.replace(/<!--[\s\S]*?-->/g, '').replace(/<\?[\s\S]*?\?>/g, '').replace(/<!DOCTYPE[\s\S]*?>/gi, '');
  src = src.replace(/<\s*(script|style|foreignObject)\b[\s\S]*?<\s*\/\s*\1\s*>/gi, '');
  const tokenRe = /<([a-zA-Z][\w:-]*)((?:"[^"]*"|'[^']*'|[^'">])*)\/?>/;
  let m;
  let lastIndex = 0;
  while ((m = tokenRe.exec(src)) !== null) {
    const name = m[1].toLowerCase();
    if (name === 'svg') {
      const rawTag = src.slice(m.index + 1, src.indexOf('>', m.index) === -1 ? src.length : src.indexOf('>', m.index));
      const selfClosing = rawTag.trim().endsWith('/');
      const body = selfClosing ? rawTag.trim().slice(0, -1) : rawTag;
      const spaceIdx = body.search(/\s/);
      const attrStr = spaceIdx === -1 ? '' : body.slice(spaceIdx + 1);
      const attrs = parseSvgAttrString(attrStr);
      const children = [];
      if (!selfClosing) {
        const res = parseSvgChildren(src.slice(m.index + m[0].length), 'svg');
        children.push(...res.children);
      }
      return { type: 'element', tag: 'svg', attrs, children };
    }
    lastIndex = tokenRe.lastIndex;
  }
  void lastIndex;
  return null;
}

function svgDescriptorToJsx(node) {
  if (!node) return '';
  if (node.type === 'text') return `{${JSON.stringify(node.value)}}`;
  const attrs = (node.attrs || [])
    .map((a) => ` ${a.jsxName}={${JSON.stringify(a.value)}}`)
    .join('');
  const children = (node.children || []).map((c) => svgDescriptorToJsx(c)).join('');
  if (!children) return `<${node.tag}${attrs} />`;
  return `<${node.tag}${attrs}>${children}</${node.tag}>`;
}

function sanitizeSafeHref(raw) {
  const s = String(raw || '').trim();
  if (!s) return null;
  if (/^#[A-Za-z0-9_-]+$/.test(s)) return s;
  if (/^https?:\/\//i.test(s)) return s;
  if (/^mailto:|^tel:/i.test(s)) return s;
  if (/^\/(?!\/)/.test(s)) return s;
  return null;
}

function normalizeAriaBool(value) {
  if (value === true || value === 'true' || value === '1') return true;
  if (value === false || value === 'false' || value === '0') return false;
  return null;
}

const MEASURED_TAGS = new Set([
  'div', 'span', 'p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'button', 'a', 'label', 'li', 'ul', 'ol',
  'header', 'footer', 'section', 'article', 'nav', 'main', 'aside', 'input', 'fieldset', 'legend',
  'strong', 'em', 'small', 'code', 'pre', 'form', 'img', 'figure', 'figcaption', 'blockquote', 'dl', 'dt', 'dd',
  'output', 'textarea', 'select',
]);

function buildMeasuredNodeStyle(node, sanitizedStyles, rect, tag) {
  const base = { ...sanitizedStyles };
  const resets = {};
  const isButton = tag === 'button' || node.role === 'button';
  const isCheckboxLike =
    (tag === 'input' && (node.inputType === 'checkbox' || node.inputType === 'radio')) ||
    node.role === 'checkbox' ||
    node.role === 'radio' ||
    node.role === 'switch';
  if (isButton && !isCheckboxLike) {
    resets.appearance = 'none';
    resets.fontFamily = base.fontFamily || 'inherit';
    resets.border = base.border || base.borderTop || 'none';
    resets.backgroundColor = base.backgroundColor || 'transparent';
  }
  if (tag === 'a') {
    resets.textDecoration = base.textDecoration || 'none';
    resets.color = base.color || safeTextColor;
  }
  if (['p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'li', 'figure', 'blockquote'].includes(tag)) {
    resets.margin = base.margin || '0';
  }
  if (tag === 'ul' || tag === 'ol') {
    resets.padding = base.padding || '0';
    resets.listStyleType = 'none';
  }
  if (tag === 'label') resets.margin = '0';
  if (tag === 'body' || tag === 'html') return null;
  return {
    ...resets,
    ...base,
    boxSizing: 'border-box',
    position: 'absolute',
    left: Math.round(rect.x * 100) / 100,
    top: Math.round(rect.y * 100) / 100,
    width: Math.round(rect.w * 100) / 100,
    height: Math.round(rect.h * 100) / 100,
    margin: base.margin ?? resets.margin ?? 0,
  };
}

function extractMeasuredNodes() {
  const out = [];
  const seen = new Set();
  for (const n of rawFlatStructureNodes) {
    if (!n || typeof n !== 'object') continue;
    if (out.length >= 64) break;
    const id = String(n.id || `node-${out.length}`);
    if (seen.has(id)) continue;
    const rectRaw = n.rect && typeof n.rect === 'object' ? n.rect : {};
    const rect = {
      x: Number(rectRaw.x) || 0,
      y: Number(rectRaw.y) || 0,
      w: Number(rectRaw.w ?? rectRaw.width) || 0,
      h: Number(rectRaw.h ?? rectRaw.height) || 0,
    };
    // Skip the duplicate root element descriptor (already represented by the component root).
    if (
      out.length === 0 &&
      rect.x >= -2 && rect.x <= 2 && rect.y >= -2 && rect.y <= 2 &&
      Math.abs(rect.w - g.width) <= 2 && Math.abs(rect.h - g.height) <= 2
    ) {
      seen.add(id);
      continue;
    }
    const isControlledHidden = Boolean(n.hidden) && Boolean(n.controlledById);
    if ((rect.w < 1 || rect.h < 1) && !isControlledHidden) continue;
    const rawTag = String(n.tag || 'div').toLowerCase();
    const tag = MEASURED_TAGS.has(rawTag) ? rawTag : 'div';
    const role = n.role ? String(n.role).trim().toLowerCase().slice(0, 40) : null;
    const inputType = n.inputType ? String(n.inputType).toLowerCase() : null;
    const ariaSelected = normalizeAriaBool(n.ariaSelected);
    const ariaPressed = normalizeAriaBool(n.ariaPressed);
    const ariaExpanded = normalizeAriaBool(n.ariaExpanded);
    const rawChecked =
      n.checked !== undefined && n.checked !== null ? n.checked : n.ariaChecked;
    const ariaChecked = normalizeAriaBool(rawChecked);
    const checked = ariaChecked === true;
    const ariaLabel = n.ariaLabel ? String(n.ariaLabel).slice(0, 200) : null;
    const href = sanitizeSafeHref(n.href);
    const sanitizedStyles = sanitizeStyleRecord(n.styles || {});
    const style = buildMeasuredNodeStyle({ ...n, role, inputType }, sanitizedStyles, rect, tag);
    if (!style) continue;
    if (isControlledHidden && (rect.w < 1 || rect.h < 1)) {
      // Hidden controlled panels (e.g. collapsed disclosure/accordion content in a mixed
      // component) have a zero rect while closed; keep them mountable/visible when opened.
      if (style.display === 'none') delete style.display;
      delete style.position;
      delete style.left;
      delete style.top;
      delete style.width;
      delete style.height;
    }
    const svg = n.svgMarkup ? parseSafeSvgMarkup(n.svgMarkup) : null;
    if (rawTag === 'svg' && !svg) continue;
    const text = String(n.text || n.fullText || '').trim().slice(0, 500);
    let buttonType = n.buttonType ? String(n.buttonType).toLowerCase() : null;
    if (!buttonType && rawTag === 'button') {
      const isFormControl = primaryControl?.kind === 'form';
      const submitById = isFormControl && primaryControl?.submitNodeId && String(primaryControl.submitNodeId) === id;
      const submitByLabel =
        isFormControl &&
        primaryControl?.submitLabel &&
        String(n.text || '').trim() === String(primaryControl.submitLabel).trim();
      if (submitById || submitByLabel) {
        buttonType = primaryControl?.submitType ? String(primaryControl.submitType).toLowerCase() : 'submit';
      }
    }
    seen.add(id);
    out.push({
      id,
      tag,
      rawTag,
      role,
      text,
      rect,
      styles: sanitizedStyles,
      style,
      inputType,
      ariaSelected,
      ariaPressed,
      ariaExpanded,
      ariaChecked,
      checked,
      ariaLabel,
      href,
      svg,
      domId: n.domId ? String(n.domId).slice(0, 120) : null,
      inputName: n.inputName ? String(n.inputName).slice(0, 120) : null,
      inputValue: n.inputValue !== undefined && n.inputValue !== null ? String(n.inputValue).slice(0, 400) : null,
      options: Array.isArray(n.options)
        ? n.options.slice(0, 100).map((opt) => ({
            value: String(opt?.value ?? '').slice(0, 400),
            text: String(opt?.text ?? '').replace(/\s+/g, ' ').trim().slice(0, 160),
            selected: Boolean(opt?.selected),
            disabled: Boolean(opt?.disabled),
          }))
        : [],
      radioGroup: n.radioGroup ? String(n.radioGroup).slice(0, 120) : null,
      placeholder: n.placeholder ? String(n.placeholder).slice(0, 200) : null,
      disabled: Boolean(n.disabled),
      required: Boolean(n.required),
      min: n.min !== undefined && n.min !== null ? String(n.min) : null,
      max: n.max !== undefined && n.max !== null ? String(n.max) : null,
      step: n.step !== undefined && n.step !== null ? String(n.step) : null,
      pattern: n.pattern ? String(n.pattern).slice(0, 300) : null,
      buttonType,
      htmlFor: n.htmlFor ? String(n.htmlFor).slice(0, 120) : null,
      forNodeId: n.forNodeId ? String(n.forNodeId).slice(0, 120) : null,
      labelNodeId: n.labelNodeId ? String(n.labelNodeId).slice(0, 120) : null,
      hidden: Boolean(n.hidden),
      controlledById: n.controlledById ? String(n.controlledById).slice(0, 120) : null,
    });
  }
  return out;
}

const measuredNodes = extractMeasuredNodes();
const measuredNodeById = new Map(measuredNodes.map((n) => [n.id, n]));

function findMeasuredNodesBy(pred) {
  return measuredNodes.filter(pred);
}

function extractDefaultTabItems() {
  if (Array.isArray(primaryControl?.labels) && primaryControl.labels.length > 0) {
    return primaryControl.labels.map(String);
  }
  const nodeTexts = safeDomNodes.map((n) => n.text).filter(Boolean).slice(0, 6);
  if (nodeTexts.length >= 2) return nodeTexts;
  return ['Overview', 'Activity', 'Settings'];
}

function stripFlowStyle(styles) {
  const out = { ...(styles || {}) };
  for (const k of ['position', 'left', 'top', 'right', 'bottom', 'width', 'height', 'transform', 'transformOrigin', 'zIndex']) {
    delete out[k];
  }
  return out;
}

const INDICATOR_TITLE_RE = /^(.*?)\s*([-+−–—▾▴▸▼▲])\s*$/;

function extractAccordionData() {
  const ctrl = primaryControl || {};
  const ctrlItems = Array.isArray(ctrl.items) ? ctrl.items : [];
  const triggerNodes = measuredNodes
    .filter((n) => (n.tag === 'button' || n.role === 'button' || n.tag === 'summary') && n.ariaExpanded !== null)
    .slice()
    .sort((a, b) => (Math.abs(a.rect.y - b.rect.y) > 4 ? a.rect.y - b.rect.y : a.rect.x - b.rect.x));

  const sourceList = ctrlItems.length > 0
    ? ctrlItems.map((it, idx) => ({
        rawTitle: String(it?.title ?? it?.label ?? `Section ${idx + 1}`).trim() || `Section ${idx + 1}`,
        contentRaw: it?.content !== undefined && it?.content !== null ? String(it.content).trim() : '',
        expanded: it?.expanded === true,
        triggerId: it?.triggerId ? String(it.triggerId) : null,
        panelId: it?.panelId ? String(it.panelId) : null,
      }))
    : (Array.isArray(ctrl.labels) && ctrl.labels.length > 0
        ? ctrl.labels.map((label, idx) => ({
            rawTitle: String(label || `Section ${idx + 1}`).trim() || `Section ${idx + 1}`,
            contentRaw: '',
            expanded: idx === Math.max(0, Math.min((ctrl.labels?.length || 1) - 1, Number(ctrl.activeIndex) || 0)),
            triggerId: null,
            panelId: null,
          }))
        : ['Overview', 'Specifications', 'Details'].map((label, idx) => ({
            rawTitle: label,
            contentRaw: '',
            expanded: idx === 0,
            triggerId: null,
            panelId: null,
          })));

  const parsed = sourceList.map((it, idx) => {
    const m = INDICATOR_TITLE_RE.exec(it.rawTitle);
    const title = (m ? m[1].trim() : it.rawTitle) || `Section ${idx + 1}`;
    const indicator = m ? m[2] : null;
    const trig = (it.triggerId && measuredNodeById.get(it.triggerId)) || triggerNodes[idx] || null;
    const trigChildren = trig
      ? measuredNodes.filter((child) => {
          if (child.id === trig.id) return false;
          return (
            child.rect.x >= trig.rect.x - 1 &&
            child.rect.y >= trig.rect.y - 1 &&
            child.rect.x + child.rect.w <= trig.rect.x + trig.rect.w + 1 &&
            child.rect.y + child.rect.h <= trig.rect.y + trig.rect.h + 1
          );
        })
      : [];
    const indicatorNode =
      trigChildren.find((c) => c.text && /^[-+−–—▾▴▸▼▲]$/.test(c.text.trim())) || null;
    let panelNode = it.panelId ? measuredNodeById.get(it.panelId) || null : null;
    if (!panelNode && it.contentRaw) {
      panelNode =
        measuredNodes.find((n) => n.text && n.text === it.contentRaw) ||
        measuredNodes.find((n) => {
          if (!n.text || n.text.length < 2) return false;
          if (trig && n.rect.y < trig.rect.y + trig.rect.h - 2) return false;
          return it.contentRaw.includes(n.text);
        }) ||
        null;
    }
    const content =
      it.contentRaw ||
      (panelNode && panelNode.text ? panelNode.text : '') ||
      `Content for "${title}" was not visible during capture.`;
    return {
      title,
      content,
      expanded: Boolean(it.expanded),
      indicator: indicator || (indicatorNode ? indicatorNode.text.trim() : null),
      triggerId: trig?.id || null,
      panelId: panelNode?.id || it.panelId || null,
      trig,
      panelNode,
      indicatorNode,
    };
  });

  const indicatorChars = [...new Set(parsed.map((p) => p.indicator).filter(Boolean))];
  const hasMinus = indicatorChars.some((c) => c === '−' || c === '-' || c === '–' || c === '—');
  const hasPlus = indicatorChars.some((c) => c === '+' || c === '＋');
  const hasChevron = indicatorChars.some((c) => '▾▴▸▼▲'.includes(c));
  let indicatorOpen = '▾';
  let indicatorClosed = '▾';
  if (hasMinus || hasPlus) {
    indicatorOpen = indicatorChars.find((c) => c === '−' || c === '-' || c === '–' || c === '—') || '−';
    indicatorClosed = indicatorChars.find((c) => c === '+' || c === '＋') || '+';
  } else if (hasChevron) {
    indicatorOpen = indicatorChars.find((c) => '▾▴▸▼▲'.includes(c)) || '▾';
    indicatorClosed = indicatorOpen;
  }

  const findAccContainer = (trigger) => {
    if (!trigger) return null;
    const candidates = measuredNodes.filter(
      (n) =>
        n.id !== trigger.id &&
        n.rect.w >= trigger.rect.w - 1 &&
        n.rect.h >= trigger.rect.h - 1 &&
        n.rect.x <= trigger.rect.x + 1 &&
        n.rect.y <= trigger.rect.y + 1 &&
        n.rect.x + n.rect.w >= trigger.rect.x + trigger.rect.w - 1 &&
        n.rect.y + n.rect.h >= trigger.rect.y + trigger.rect.h - 1,
    );
    candidates.sort((a, b) => a.rect.w * a.rect.h - b.rect.w * b.rect.h);
    return candidates[0] || null;
  };

  const items = parsed.map((p) => ({ title: p.title, content: p.content }));
  const expandedIndices = parsed.map((p, idx) => (p.expanded ? idx : -1)).filter((idx) => idx >= 0);
  const triggerStyles = parsed.map((p) => {
    if (p.trig) {
      return {
        width: '100%',
        boxSizing: 'border-box',
        appearance: 'none',
        margin: 0,
        cursor: 'pointer',
        ...stripFlowStyle(p.trig.styles),
        display: p.trig.styles.display || 'flex',
        alignItems: p.trig.styles.alignItems || 'center',
        justifyContent: p.trig.styles.justifyContent || 'space-between',
      };
    }
    return {
      width: '100%',
      boxSizing: 'border-box',
      appearance: 'none',
      margin: 0,
      cursor: 'pointer',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'space-between',
    };
  });
  const itemStyles = parsed.map((p) => {
    const container = findAccContainer(p.trig);
    if (!container) return null;
    return {
      backgroundColor: container.styles.backgroundColor,
      backgroundImage: container.styles.backgroundImage,
      border: container.styles.border,
      borderRadius: container.styles.borderRadius,
      boxShadow: container.styles.boxShadow,
      overflow: container.styles.overflow,
    };
  });
  const panelStyles = parsed.map((p) => {
    const src = p.panelNode ? p.panelNode.styles : null;
    if (!src) return null;
    const cleaned = { ...src };
    if (cleaned.display === 'none') delete cleaned.display;
    delete cleaned.position;
    return cleaned;
  });
  const indicatorStyles = parsed.map((p) => (p.indicatorNode ? stripFlowStyle(p.indicatorNode.styles) : null));
  return {
    items,
    expandedIndices,
    allowMultiple: ctrl.allowMultiple === true,
    configItems: parsed.map((p) => ({
      title: p.title,
      content: p.content,
      indicator: p.indicator || null,
    })),
    triggerStyles,
    itemStyles,
    panelStyles,
    indicatorStyles,
    indicatorOpen,
    indicatorClosed,
    hasCapturedIndicator: indicatorChars.length > 0,
  };
}

function extractDefaultAccordionItems() {
  return extractAccordionData().items;
}

function extractCheckboxGroupData() {
  const ctrl = primaryControl || {};
  const ctrlItems = Array.isArray(ctrl.items) ? ctrl.items : [];
  const measuredInputs = measuredNodes.filter(
    (n) =>
      (n.tag === 'input' && n.inputType === 'checkbox') ||
      n.role === 'checkbox',
  );
  const measuredLabels = measuredNodes.filter((n) => n.tag === 'label');
  const baseCount = Math.max(ctrlItems.length, measuredInputs.length, Array.isArray(ctrl.labels) ? ctrl.labels.length : 0);
  const items = [];
  for (let idx = 0; idx < baseCount; idx += 1) {
    const ci = ctrlItems[idx] || {};
    const inputNode = (ci.id && measuredNodeById.get(ci.id)) || measuredInputs[idx] || null;
    const labelNode =
      (ci.labelNodeId && measuredNodeById.get(ci.labelNodeId)) ||
      (inputNode?.labelNodeId && measuredNodeById.get(inputNode.labelNodeId)) ||
      (inputNode?.forNodeId && measuredNodeById.get(inputNode.forNodeId)) ||
      measuredLabels[idx] ||
      null;
    const fallbackLabel =
      (Array.isArray(ctrl.labels) && ctrl.labels[idx]) ||
      ci.label ||
      labelNode?.text ||
      (inputNode?.ariaLabel || `Option ${idx + 1}`);
    const checked = typeof ci.checked === 'boolean' ? ci.checked : Boolean(inputNode?.checked || inputNode?.ariaChecked === true);
    items.push({
      label: String(fallbackLabel).replace(/\s+/g, ' ').trim() || `Option ${idx + 1}`,
      checked,
      disabled: Boolean(ci.disabled || inputNode?.disabled),
      itemId: String(ci.id || inputNode?.id || `checkbox-${idx}`),
      labelId: String(ci.labelNodeId || labelNode?.id || `checkbox-label-${idx}`),
      labelStyle: stripFlowStyle(labelNode?.styles || {}),
      inputStyle: stripFlowStyle(inputNode?.styles || {}),
    });
  }
  if (items.length === 0) {
    items.push(
      { label: 'Option 1', checked: false, disabled: false, itemId: 'checkbox-0', labelId: 'checkbox-label-0', labelStyle: {}, inputStyle: {} },
      { label: 'Option 2', checked: false, disabled: false, itemId: 'checkbox-1', labelId: 'checkbox-label-1', labelStyle: {}, inputStyle: {} },
    );
  }
  return { items };
}

function extractRadioGroupData() {
  const ctrl = primaryControl || {};
  const ctrlItems = Array.isArray(ctrl.items) ? ctrl.items : [];
  const measuredRadios = measuredNodes.filter(
    (n) => n.role === 'radio' || (n.tag === 'input' && n.inputType === 'radio'),
  );
  const baseCount = Math.max(ctrlItems.length, measuredRadios.length, Array.isArray(ctrl.labels) ? ctrl.labels.length : 0);
  const items = [];
  for (let idx = 0; idx < baseCount; idx += 1) {
    const ci = ctrlItems[idx] || {};
    const node = (ci.id && measuredNodeById.get(ci.id)) || measuredRadios[idx] || null;
    const labelNode = ci.labelNodeId ? measuredNodeById.get(ci.labelNodeId) : null;
    const label =
      (Array.isArray(ctrl.labels) && ctrl.labels[idx]) ||
      ci.label ||
      labelNode?.text ||
      node?.text ||
      `Option ${idx + 1}`;
    const checked =
      typeof ci.checked === 'boolean'
        ? ci.checked
        : Boolean(node && (node.checked || node.ariaChecked === true));
    items.push({
      label: String(label).replace(/\s+/g, ' ').trim() || `Option ${idx + 1}`,
      checked,
      disabled: Boolean(ci.disabled || node?.disabled),
      itemId: String(ci.id || node?.id || `radio-${idx}`),
      style: stripFlowStyle(node?.styles || {}),
      width: node?.rect?.w || null,
      height: node?.rect?.h || null,
    });
  }
  if (items.length === 0) {
    items.push(
      { label: 'Option 1', checked: true, disabled: false, itemId: 'radio-0', style: {}, width: null, height: null },
      { label: 'Option 2', checked: false, disabled: false, itemId: 'radio-1', style: {}, width: null, height: null },
    );
  }
  let initial = items.findIndex((it) => it.checked);
  if (initial < 0) {
    initial = Number.isInteger(ctrl.activeIndex) && ctrl.activeIndex >= 0
      ? Math.min(items.length - 1, ctrl.activeIndex)
      : 0;
  }
  return { items, initial };
}

function extractStepperData() {
  const ctrl = primaryControl || {};
  const decId = ctrl.decrementNodeId ? String(ctrl.decrementNodeId) : null;
  const incId = ctrl.incrementNodeId ? String(ctrl.incrementNodeId) : null;
  const outId = ctrl.outputNodeId ? String(ctrl.outputNodeId) : null;
  const isButtonNode = (n) =>
    n.kind === 'button' ||
    n.tag === 'button' ||
    String(n.role || '').toLowerCase() === 'button';
  const decNode =
    (decId && measuredNodeById.get(decId)) ||
    measuredNodes.find((n) => isButtonNode(n) && /^(?:[-−–—]|decrease|decrement|minus)/i.test(n.ariaLabel || n.text || '')) ||
    null;
  const incNode =
    (incId && measuredNodeById.get(incId)) ||
    measuredNodes.find((n) => isButtonNode(n) && /^(?:\+|increase|increment|plus)/i.test(n.ariaLabel || n.text || '')) ||
    null;
  const outputNode =
    (outId && measuredNodeById.get(outId)) ||
    measuredNodes.find((n) => n.tag === 'output') ||
    measuredNodes.find((n) => /^-?\d+(?:\.\d+)?\s*(?:%|[a-zA-Z]{1,4})?$/.test(n.text || '')) ||
    null;
  const rawDecLabel = String(ctrl.decrementLabel || '').trim();
  const rawIncLabel = String(ctrl.incrementLabel || '').trim();
  const isSymbolOnly = (s) => !s || /^[-−–—+＋]?\s*\d*\s*%?$/.test(s) || /^[-−–—+＋]$/.test(s);
  const decrementAria = rawDecLabel && !isSymbolOnly(rawDecLabel) ? rawDecLabel : 'Decrease';
  const incrementAria = rawIncLabel && !isSymbolOnly(rawIncLabel) ? rawIncLabel : 'Increase';
  const parsed = /(-?\d+(?:\.\d+)?)/.exec(String(ctrl.value ?? outputNode?.text ?? '0'));
  const defaultValue = Number.isFinite(Number(ctrl.value))
    ? Number(ctrl.value)
    : parsed
      ? Number(parsed[1])
      : 0;
  return {
    defaultValue,
    min: ctrl.min !== null && ctrl.min !== undefined && Number.isFinite(Number(ctrl.min)) ? Number(ctrl.min) : 0,
    max: ctrl.max !== null && ctrl.max !== undefined && Number.isFinite(Number(ctrl.max)) ? Number(ctrl.max) : 100,
    step: Number(ctrl.step) > 0 ? Number(ctrl.step) : 1,
    unit: ctrl.unit ? String(ctrl.unit) : '',
    decrementNode: decNode,
    incrementNode: incNode,
    outputNode,
    decrementAria,
    incrementAria,
  };
}

function extractDropdownData() {
  const ctrl = primaryControl || {};
  let ctrlItems = Array.isArray(ctrl.items) ? ctrl.items : [];
  if (ctrlItems.length === 0) {
    const measuredItems = measuredNodes
      .filter((n) => n.role === 'menuitem' || n.role === 'option' || n.role === 'menuitemradio' || n.role === 'menuitemcheckbox')
      .slice()
      .sort((a, b) => (Math.abs(a.rect.y - b.rect.y) > 4 ? a.rect.y - b.rect.y : a.rect.x - b.rect.x));
    ctrlItems = measuredItems.map((n) => ({ id: n.id, label: n.text || n.ariaLabel || '' }));
  }
  const triggerNode =
    (ctrl.triggerId && measuredNodeById.get(ctrl.triggerId)) ||
    measuredNodes.find((n) => n.ariaExpanded !== null && (n.tag === 'button' || n.role === 'button')) ||
    null;
  const menuNode =
    (ctrl.menuId && measuredNodeById.get(ctrl.menuId)) ||
    measuredNodes.find((n) => n.role === 'menu' || n.role === 'listbox') ||
    null;
  const rawTriggerLabel = String(
    ctrl.triggerLabel ||
      (Array.isArray(ctrl.labels) && ctrl.labels[0]) ||
      triggerNode?.text ||
      slots.title ||
      'Menu',
  ).trim();
  const trigMatch = INDICATOR_TITLE_RE.exec(rawTriggerLabel);
  const triggerLabel = (trigMatch ? trigMatch[1].trim() : rawTriggerLabel) || 'Menu';
  const triggerIndicator = trigMatch ? trigMatch[2] : null;
  const items = ctrlItems.map((it) => ({
    label: String(typeof it === 'string' ? it : it?.label ?? '').trim(),
    disabled: Boolean(it && typeof it === 'object' && it.disabled),
    selected: Boolean(it && typeof it === 'object' && it.selected),
    style: null,
  }));
  const itemNodes = items.map((it, idx) => {
    const ci = ctrlItems[idx];
    const id = ci && typeof ci === 'object' ? ci.id : null;
    return (
      (id && measuredNodeById.get(String(id))) ||
      measuredNodes.find((n) => n.role === 'menuitem' && n.text === it.label) ||
      measuredNodes.find((n) => (n.role === 'menuitem' || n.role === 'option' || n.tag === 'button') && n.text === it.label) ||
      null
    );
  });
  const firstItemStyle = itemNodes.find((n) => n)?.styles || null;
  const menuRole = menuNode?.role === 'listbox' ? 'listbox' : 'menu';
  const itemRole = menuRole === 'listbox' ? 'option' : 'menuitem';
  const defaultSelected = items.findIndex((it) => it.selected);
  return {
    items: items.length > 0 ? items : [{ label: 'Option 1', disabled: false, selected: false }, { label: 'Option 2', disabled: false, selected: false }],
    triggerLabel,
    triggerIndicator,
    triggerStyle: stripFlowStyle(triggerNode?.styles || {}),
    menuStyle: stripFlowStyle(menuNode?.styles || {}),
    itemStyle: stripFlowStyle(firstItemStyle || {}),
    menuRole,
    itemRole,
    defaultOpen: Boolean(ctrl.expanded),
    defaultSelected,
    triggerNode,
    menuNode,
  };
}

function extractTrajectories() {
  const raw = Array.isArray(k.trajectories) ? k.trajectories : [];
  if (raw.length > 0) {
    // analyze-video.py already emits top-left bounding-box coordinates (x, y)
    // in startX/startY/endX/endY and every keyframe { t, x, y, w, h }.
    return raw.slice(0, 16).map((tr, idx) => {
      const width = Math.max(8, Number(tr.width) || 64);
      const height = Math.max(8, Number(tr.height) || 64);
      const borderRadius = Math.max(
        0,
        Number(tr.borderRadius ?? (tr.shape === 'circle' ? 999 : tr.shape === 'pill' ? 999 : 12)),
      );
      const keyframes = (Array.isArray(tr.keyframes) ? tr.keyframes : [])
        .map((kf) => {
          const hasRotation =
            kf.rotationDeg !== undefined &&
            kf.rotationDeg !== null &&
            Number.isFinite(Number(kf.rotationDeg));
          return {
            t: Number(kf.t) || 0,
            x: Number(kf.x) || 0,
            y: Number(kf.y) || 0,
            w: Number(kf.w) || width,
            h: Number(kf.h) || height,
            opacity: kf.opacity !== undefined ? Number(kf.opacity) : 1,
            scale: kf.scale !== undefined ? Number(kf.scale) : 1,
            ...(hasRotation ? { rotationDeg: Number(kf.rotationDeg) } : {}),
          };
        })
        .sort((a, b) => a.t - b.t);
      const startX = tr.startX !== undefined ? Number(tr.startX) || 0 : (keyframes[0]?.x ?? 0);
      const startY = tr.startY !== undefined ? Number(tr.startY) || 0 : (keyframes[0]?.y ?? 0);
      const endX = tr.endX !== undefined ? Number(tr.endX) || 0 : (keyframes[keyframes.length - 1]?.x ?? startX);
      const endY = tr.endY !== undefined ? Number(tr.endY) || 0 : (keyframes[keyframes.length - 1]?.y ?? startY);
      const rmRaw = tr.rotationalMotion && typeof tr.rotationalMotion === 'object' ? tr.rotationalMotion : null;
      const rotationalMotion = rmRaw && (rmRaw.is_rotational === true || tr.shape === 'spinner-arc')
        ? {
            is_rotational: true,
            shape: 'spinner-arc',
            angular_vel_deg_s: Number(rmRaw.angular_vel_deg_s) || 0,
            direction: Number(rmRaw.direction) >= 0 ? 1 : -1,
            start_angle_deg: Number(rmRaw.start_angle_deg) || 0,
            arc_sweep_deg: Math.max(2, Math.min(360, Number(rmRaw.arc_sweep_deg) || 30)),
            outer_radius: Math.max(4, Number(rmRaw.outer_radius) || width / 2),
            inner_radius: Math.max(0, Number(rmRaw.inner_radius) || 0),
            stroke_width: Math.max(1, Number(rmRaw.stroke_width) || Math.max(4, width / 4)),
            ring_color: sanitizeCssValue(rmRaw.ring_color, tr.color || safeAccentColor) || safeAccentColor,
            track_color: rmRaw.track_color ? sanitizeCssValue(rmRaw.track_color, '') || null : null,
            center_x: Number(rmRaw.center_x) || startX + width / 2,
            center_y: Number(rmRaw.center_y) || startY + height / 2,
            cycle_duration_s: Number(rmRaw.cycle_duration_s) || 0,
            loop: Boolean(rmRaw.loop),
            total_rotation_deg: Number(rmRaw.total_rotation_deg) || 0,
          }
        : null;
      const shape =
        tr.shape === 'spinner-arc' || rotationalMotion
          ? 'spinner-arc'
          : ['pill', 'rect', 'circle'].includes(tr.shape)
            ? tr.shape
            : 'rect';
      return {
        id: String(tr.id || `obj-${idx}`),
        label: String(tr.label || `Element ${idx + 1}`),
        color: sanitizeCssValue(tr.color, idx === 0 ? safeAccentColor : '#e2e8f0'),
        shape,
        width,
        height,
        borderRadius,
        startX,
        startY,
        endX,
        endY,
        keyframes,
        ...(rotationalMotion ? { rotationalMotion } : {}),
      };
    });
  }

  // Fallback synthetic single moving element when kinetic-dom has kinematics without explicit video trajectories
  const stageW = g.stageWidth || g.width;
  const stageH = g.stageHeight || g.height;
  const boxW = Math.max(36, Math.round(Math.min(stageW * 0.35, 140)));
  const boxH = Math.max(36, Math.round(Math.min(stageH * 0.35, 56)));
  return [
    {
      id: 'primary',
      label: slots.title || componentName,
      color: safeAccentColor,
      shape: g.radius >= Math.min(boxW, boxH) / 2 ? 'pill' : 'rect',
      width: boxW,
      height: boxH,
      borderRadius: Math.min(g.radius, Math.min(boxW, boxH) / 2),
      startX: Math.round(stageW * 0.16),
      startY: Math.round((stageH - boxH) / 2),
      endX: Math.round(stageW - boxW - stageW * 0.16),
      endY: Math.round((stageH - boxH) / 2),
      keyframes: [],
    },
  ];
}

const stageWidth = g.stageWidth || g.width;
const stageHeight = g.stageHeight || g.height;
const trajectories = strategyPath === 'kinetic-dom' ? extractTrajectories() : [];
const maxTrajectoryT = trajectories.reduce((acc, tr) => {
  const lastT = tr.keyframes && tr.keyframes.length ? tr.keyframes[tr.keyframes.length - 1].t : 0;
  return Math.max(acc, lastT);
}, 0);
const clipDurationS = Math.max(Number(ir.source?.durationSec) || 0, maxTrajectoryT, k.durationS || 0.6);
const defaultDurationMs = Math.max(80, Math.round((ir.source?.kind === 'video' ? clipDurationS : (k.durationS || 0.6)) * 1000));
const isVideoMotionStage = ir.source?.kind === 'video' && strategyPath === 'kinetic-dom';
const bezierCss = `cubic-bezier(${(k.bezier || [0.22, 1, 0.36, 1]).join(', ')})`;

const pointerEffectKind = (() => {
  if (strategyPath !== 'interactive-dom') return 'none';
  const raw = String(k.pointerEffect || 'none').toLowerCase();
  if (raw === 'tilt' || raw === 'magnetic') return raw;
  const renderMode = ir.strategy?.renderMode || o.renderMode || '';
  if (ir.archetype === 'holo-card-3d' && renderMode === 'dom') return 'tilt';
  return 'none';
})();
const measuredTiltDegrees = Number(k.tiltDegrees) || 0;
const defaultTiltDegrees = measuredTiltDegrees >= 5 ? measuredTiltDegrees : 12;
const tiltDirXDefault = Number.isFinite(Number(k.tiltDirX)) && Number(k.tiltDirX) !== 0 ? Math.sign(Number(k.tiltDirX)) : 1;
const tiltDirYDefault = Number.isFinite(Number(k.tiltDirY)) && Number(k.tiltDirY) !== 0 ? Math.sign(Number(k.tiltDirY)) : -1;
const magnetRangeXDefault = Math.max(0, Number(k.magnetRangePx?.x) || 0);
const magnetRangeYDefault = Math.max(0, Number(k.magnetRangePx?.y) || 0);
const magnetDirXDefault = Number.isFinite(Number(k.magnetDirX)) && Number(k.magnetDirX) !== 0 ? Math.sign(Number(k.magnetDirX)) : 1;
const magnetDirYDefault = Number.isFinite(Number(k.magnetDirY)) && Number(k.magnetDirY) !== 0 ? Math.sign(Number(k.magnetDirY)) : 1;
const DEFAULT_ACCENT_COLOR = safeAccentColor;
const DEFAULT_SURFACE_COLOR = safeSurfaceBg;
const DEFAULT_TEXT_COLOR = safeTextColor;
const DEFAULT_SURFACE_IMAGE = safeSurfaceBackgroundImage || '';

// ---------------------------------------------------------------------------
// CSS @keyframes reconstruction & root pseudo-element helpers
// ---------------------------------------------------------------------------

function sanitizeCssAnimationName(raw) {
  let name = String(raw || '').trim().replace(/^['"]|['"]$/g, '');
  name = name.replace(/[^A-Za-z0-9_-]/g, '_');
  if (!name) return 'uui-measured-anim';
  if (/^[0-9]/.test(name)) name = `u_${name}`;
  return name.slice(0, 80);
}

function cssPropToKebab(prop) {
  if (prop.startsWith('--')) return prop;
  return String(prop).replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`).replace(/^-webkit-/, '-webkit-');
}

function sanitizeKeyframeCssValue(prop, rawValue) {
  if (rawValue === undefined || rawValue === null) return '';
  const str = String(rawValue).trim();
  if (!str) return '';
  if (prop === 'background-image' || ((prop === 'background' || prop === 'backgroundImage') && /gradient\s*\(/i.test(str))) {
    return sanitizeCssBackgroundImage(str);
  }
  const cleaned = sanitizeCssValue(str, '');
  if (!cleaned) return '';
  if (isDangerousCssOrUrl(cleaned)) return '';
  if (/\burl\s*\(/i.test(cleaned) && !allCssUrlsAreInternal(cleaned)) return '';
  return cleaned;
}

function parseCssDeclText(text) {
  const out = [];
  const src = String(text || '');
  let depth = 0;
  let start = 0;
  const pushPart = (part) => {
    const idx = part.indexOf(':');
    if (idx <= 0) return;
    const prop = cssPropToKebab(part.slice(0, idx).trim());
    const val = part.slice(idx + 1).trim();
    if (!/^(?:--[\w-]+|[a-zA-Z][a-zA-Z0-9-]*)$/.test(prop)) return;
    const cleaned = sanitizeKeyframeCssValue(prop, val);
    if (cleaned) out.push([prop, cleaned]);
  };
  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i];
    if (ch === '(') depth += 1;
    else if (ch === ')') depth = Math.max(0, depth - 1);
    else if (ch === ';' && depth === 0) {
      pushPart(src.slice(start, i));
      start = i + 1;
    }
  }
  if (start < src.length) pushPart(src.slice(start));
  return out;
}

function normalizeCssAnimations() {
  const rawAnims = Array.isArray(k.cssAnimations) ? k.cssAnimations : [];
  const out = [];
  for (const anim of rawAnims.slice(0, 24)) {
    if (!anim || typeof anim !== 'object') continue;
    const name = sanitizeCssAnimationName(anim.name || 'uui-measured-anim');
    const rawStops = Array.isArray(anim.keyframes)
      ? anim.keyframes
      : Array.isArray(anim.stops)
        ? anim.stops
        : [];
    const stops = [];
    for (let i = 0; i < rawStops.length && stops.length < 32; i += 1) {
      const stop = rawStops[i];
      if (!stop || typeof stop !== 'object') continue;
      let selector = stop.keyText ?? stop.keyframe ?? stop.selector;
      if (selector === undefined || selector === null || String(selector).trim() === '') {
        const offRaw = stop.offset ?? stop.computedOffset;
        if (offRaw !== undefined && Number.isFinite(Number(offRaw))) {
          const pct = Math.max(0, Math.min(1, Number(offRaw))) * 100;
          selector = `${Math.round(pct * 100) / 100}%`;
        } else if (i === 0) {
          selector = '0%';
        } else if (i === rawStops.length - 1) {
          selector = '100%';
        }
      }
      if (selector === undefined || selector === null) continue;
      const safeSelector = String(selector).trim().replace(/\s+/g, ' ');
      if (!/^(?:(?:from|to|\d+(?:\.\d+)?%)(?:\s*,\s*)?)+$/i.test(safeSelector)) continue;
      let decls = [];
      if (stop.declarations && typeof stop.declarations === 'object') {
        for (const [rawProp, rawVal] of Object.entries(stop.declarations)) {
          const prop = cssPropToKebab(rawProp);
          if (!/^(?:--[\w-]+|[a-zA-Z][a-zA-Z0-9-]*)$/.test(prop)) continue;
          const cleaned = sanitizeKeyframeCssValue(prop, rawVal);
          if (cleaned) decls.push([prop, cleaned]);
        }
      } else if (typeof stop.cssText === 'string' && stop.cssText.trim()) {
        decls = parseCssDeclText(stop.cssText);
      } else {
        for (const [rawProp, rawVal] of Object.entries(stop)) {
          if (['offset', 'computedOffset', 'easing', 'composite', 'keyText', 'cssText', 'declarations'].includes(rawProp)) continue;
          const prop = cssPropToKebab(rawProp);
          if (!/^(?:--[\w-]+|[a-zA-Z][a-zA-Z0-9-]*)$/.test(prop)) continue;
          const cleaned = sanitizeKeyframeCssValue(prop, rawVal);
          if (cleaned) decls.push([prop, cleaned]);
        }
      }
      if (decls.length === 0) continue;
      stops.push({ selector: safeSelector, decls });
    }
    const durationMs = Number(anim.durationMs);
    const iterationsRaw = anim.iterations;
    const iterations =
      iterationsRaw === 'infinite' || iterationsRaw === Infinity
        ? 'infinite'
        : Number.isFinite(Number(iterationsRaw))
          ? Math.max(0.01, Number(iterationsRaw))
          : 1;
    const easingRaw = String(anim.easing || 'ease').trim();
    const easing = sanitizeCssValue(easingRaw, 'ease') || 'ease';
    const directionRaw = String(anim.animationDirection || anim.direction || '').trim();
    const animationDirection = /^(?:normal|reverse|alternate|alternate-reverse|inherit|initial|unset)$/i.test(directionRaw)
      ? directionRaw
      : '';
    const delayRaw = String(anim.animationDelay || anim.delay || '').trim();
    const animationDelay = /^-?\d*\.?\d+(?:m?s)$/i.test(delayRaw) ? delayRaw : '';
    out.push({
      name,
      sourceName: String(anim.name || ''),
      durationMs: Number.isFinite(durationMs) && durationMs > 0 ? durationMs : 1000,
      easing,
      iterations,
      pseudoElement: anim.pseudoElement || null,
      ...(animationDirection ? { animationDirection } : {}),
      ...(animationDelay ? { animationDelay } : {}),
      stops,
    });
  }
  return out;
}

const measuredCssAnimations = normalizeCssAnimations();
const measuredCssKeyframes = measuredCssAnimations.filter((a) => a.stops.length > 0);

function buildCssKeyframesCss() {
  if (measuredCssKeyframes.length === 0) return '';
  const seenNames = new Set();
  const uniqueKeyframes = [];
  for (const anim of measuredCssKeyframes) {
    if (!anim.name || seenNames.has(anim.name)) continue;
    seenNames.add(anim.name);
    uniqueKeyframes.push(anim);
  }
  return uniqueKeyframes
    .map((anim) => {
      const stopsCss = anim.stops
        .map((stop) => `  ${stop.selector} {\n${stop.decls.map(([p, v]) => `    ${p}: ${v};`).join('\n')}\n  }`)
        .join('\n');
      return `@keyframes ${anim.name} {\n${stopsCss}\n}`;
    })
    .join('\n');
}

function resolveNodeAnimation(node) {
  if (!node?.styles) return null;
  const animRaw = String(node.styles.animation || '').trim();
  const animNameRaw = animRaw ? animRaw.split(/\s+/)[0] : '';
  if (!animNameRaw || animNameRaw === 'none') return null;
  const safeName = sanitizeCssAnimationName(animNameRaw);
  const match = measuredCssAnimations.find(
    (a) => a.sourceName === animNameRaw || a.name === animNameRaw || a.name === safeName,
  );
  if (match) {
    return {
      name: match.name,
      durationMs: match.durationMs,
      easing: match.easing,
      iterations: match.iterations,
      ...(match.animationDirection ? { animationDirection: match.animationDirection } : {}),
      ...(match.animationDelay ? { animationDelay: match.animationDelay } : {}),
    };
  }
  const tokens = animRaw.split(/\s+/).slice(1);
  const durToken = tokens.find((t) => /^[\d.]+m?s$/i.test(t)) || '1000ms';
  const durMs = /ms$/i.test(durToken) ? Number.parseFloat(durToken) : Number.parseFloat(durToken) * 1000;
  const easing = tokens.find((t) => /ease|linear|cubic-bezier/i.test(t)) || 'ease';
  return {
    name: safeName,
    durationMs: Number.isFinite(durMs) && durMs > 0 ? durMs : 1000,
    easing: sanitizeCssValue(easing, 'ease') || 'ease',
    iterations: /\binfinite\b/i.test(animRaw) ? 'infinite' : 1,
  };
}

function buildPseudoElementCss(pseudo, raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return '';
  const decls = ['  content: "";'];
  const map = [
    ['position', 'position'],
    ['inset', 'inset'],
    ['top', 'top'],
    ['right', 'right'],
    ['bottom', 'bottom'],
    ['left', 'left'],
    ['width', 'width'],
    ['height', 'height'],
    ['display', 'display'],
    ['backgroundColor', 'background-color'],
    ['backgroundImage', 'background-image'],
    ['border', 'border'],
    ['borderTop', 'border-top'],
    ['borderRight', 'border-right'],
    ['borderBottom', 'border-bottom'],
    ['borderLeft', 'border-left'],
    ['borderRadius', 'border-radius'],
    ['boxShadow', 'box-shadow'],
    ['opacity', 'opacity'],
    ['filter', 'filter'],
    ['backdropFilter', 'backdrop-filter'],
    ['mixBlendMode', 'mix-blend-mode'],
    ['clipPath', 'clip-path'],
    ['transform', 'transform'],
    ['transformOrigin', 'transform-origin'],
    ['pointerEvents', 'pointer-events'],
    ['zIndex', 'z-index'],
  ];
  for (const [key, cssProp] of map) {
    if (raw[key] === undefined || raw[key] === null) continue;
    const str = String(raw[key]).trim();
    if (!str) continue;
    if (key !== 'pointerEvents' && (str === 'auto' || str === 'normal' || str === 'none')) continue;
    let val;
    if (key === 'backgroundImage') val = sanitizeCssBackgroundImage(str);
    else if (key === 'backgroundColor' && /gradient\s*\(/i.test(str)) val = sanitizeCssBackgroundImage(str);
    else val = sanitizeCssValue(str, '');
    if (!val || isDangerousCssOrUrl(val)) continue;
    if (/\burl\s*\(/i.test(val) && !allCssUrlsAreInternal(val)) continue;
    decls.push(`  ${cssProp}: ${val};`);
    if (key === 'backdropFilter') decls.push(`  -webkit-backdrop-filter: ${val};`);
  }
  if (decls.length === 1) return '';
  return `.${cssPrefix}${pseudo} {\n${decls.join('\n')}\n}`;
}

const rootPseudoCss = [
  buildPseudoElementCss('::before', structure.rootPseudoBefore),
  buildPseudoElementCss('::after', structure.rootPseudoAfter),
]
  .filter(Boolean)
  .join('\n');

const rootSurfaceDecls = `  background-color: var(--${cssPrefix}-surface, ${safeSurfaceBg});\n${
  safeSurfaceBackgroundImage
    ? `  background-image: ${safeSurfaceBackgroundImage};\n  background-repeat: no-repeat;\n  background-size: cover;\n  background-position: center;\n`
    : ''
}${
  safeBackdropFilter
    ? `  backdrop-filter: ${safeBackdropFilter};\n  -webkit-backdrop-filter: ${safeBackdropFilter};\n`
    : isCssBackdrop
      ? `  backdrop-filter: blur(18px) saturate(1.4);\n  -webkit-backdrop-filter: blur(18px) saturate(1.4);\n`
      : ''
}`;

const rootBoxSurfaceDecls = `  box-sizing: border-box;
  position: relative;
  width: ${g.width}px;
  height: ${g.height}px;
  max-width: 100%;
  margin: 0;
  display: ${safeDisplay};
  flex-direction: ${safeFlexDir};
  align-items: ${safeAlign};
  justify-content: ${safeJustify};
  gap: ${safeGap};
  padding: ${safePadding};
  grid-template-columns: ${safeGridTemplateColumns};
  border-radius: ${safeBorderRadius};
  border: ${safeBorder};
  box-shadow: ${safeBoxShadow};
${rootSurfaceDecls}  color: var(--${cssPrefix}-text, ${safeTextColor});
  font-family: ${safeFontFamily};
  font-size: ${safeFontSize};
  font-weight: ${safeFontWeight};
`;

function buildMeasuredTabStyles(tabNodes) {
  if (!tabNodes || tabNodes.length === 0) return [];
  const pickVisual = (node) => {
    const s = { ...node.styles };
    // Keep visual / typography / spacing styles, but let flex layout + measured geometry place buttons.
    delete s.transform;
    return s;
  };
  return tabNodes.map((node) => ({
    ...pickVisual(node),
    flex: '0 0 auto',
    width: node.rect.w,
    height: node.rect.h,
    boxSizing: 'border-box',
    margin: 0,
    appearance: 'none',
    cursor: 'pointer',
  }));
}

const sortByPosition = (arr) =>
  arr.slice().sort((a, b) => (Math.abs(a.rect.y - b.rect.y) > 4 ? a.rect.y - b.rect.y : a.rect.x - b.rect.x));
const measuredRoleTabNodes = measuredNodes.filter((n) => n.role === 'tab');
const measuredPressedNodes = measuredNodes.filter((n) => n.ariaPressed !== null && (n.tag === 'button' || n.role === 'button'));
const measuredTabNodes = (() => {
  if (measuredRoleTabNodes.length >= 2) return sortByPosition(measuredRoleTabNodes);
  if (measuredPressedNodes.length >= 2) return sortByPosition(measuredPressedNodes);
  return [];
})();
const measuredSegmentedNodes = (() => {
  if (measuredPressedNodes.length >= 2) return sortByPosition(measuredPressedNodes);
  if (measuredRoleTabNodes.length >= 2) return sortByPosition(measuredRoleTabNodes);
  return [];
})();

const measuredTabStyles = buildMeasuredTabStyles(measuredTabNodes);
const hasMeasuredTabs = measuredTabStyles.length >= 2;

const measuredAccordionTriggers = measuredNodes
  .filter((n) => (n.tag === 'button' || n.role === 'button' || n.tag === 'summary') && n.ariaExpanded !== null)
  .slice()
  .sort((a, b) => (Math.abs(a.rect.y - b.rect.y) > 4 ? a.rect.y - b.rect.y : a.rect.x - b.rect.x));
const measuredSwitchNodes = measuredNodes.filter((n) => n.role === 'switch');
const measuredSliderNodes = measuredNodes.filter(
  (n) => n.role === 'slider' || (n.tag === 'input' && n.inputType === 'range'),
);

// ============================================================================
// Scoped Component CSS Builder (Zero global pollution, safe multi-instance)
// ============================================================================

function buildComponentCss() {
  const reducedMotionBlock = `@media (prefers-reduced-motion: reduce) {
  .${cssPrefix},
  .${cssPrefix} *,
  .${cssPrefix} *::before,
  .${cssPrefix} *::after {
    transition: none !important;
    animation: none !important;
  }
}`;
  const pseudoCssBlock = rootPseudoCss ? `${rootPseudoCss}\n` : '';

  if (strategyPath === 'interactive-dom') {
    const hoverDecl = styleRecordToCssDecls(hoverStyles);
    const focusDecl = styleRecordToCssDecls(focusStyles);
    const activeDecl = styleRecordToCssDecls(activeStyles);
    const selDecl = styleRecordToCssDecls(selectedCtrlStyles);
    const unselDecl = styleRecordToCssDecls(unselectedCtrlStyles);

    if (domKind === 'tabs' || domKind === 'segmented') {
      return `/* Scoped styles for ${componentName} (generated by unmake-ui v3.0) */
.${cssPrefix} {
${rootBoxSurfaceDecls}  user-select: none;
}
.${cssPrefix}__indicator {
  position: absolute;
  top: 4px;
  bottom: 4px;
  left: 0;
  display: ${hasMeasuredTabs ? 'none' : 'block'};
  border-radius: calc(${safeBorderRadius} - 4px);
  background: var(--${cssPrefix}-accent, ${selectedCtrlStyles.background || selectedCtrlStyles.backgroundColor || safeAccentColor});
  box-shadow: ${selectedCtrlStyles.boxShadow || '0 2px 8px rgba(0, 0, 0, 0.24)'};
  transition: transform 240ms ${bezierCss}, width 240ms ${bezierCss};
  pointer-events: none;
  z-index: 0;
}
.${cssPrefix}__tab {
  box-sizing: border-box;
  position: relative;
  z-index: 1;
  flex: 1 1 0;
  appearance: none;
  border: 0;
  background: transparent;
  color: ${unselectedCtrlStyles.color || safeMutedTextColor};
  font-family: inherit;
  font-size: ${safeFontSize};
  font-weight: ${safeFontWeight};
  padding: 8px 16px;
  border-radius: calc(${safeBorderRadius} - 4px);
  cursor: pointer;
  white-space: nowrap;
  transition: color 180ms ease, opacity 180ms ease;
${unselDecl ? unselDecl + '\n' : ''}}
.${cssPrefix}__tab:hover:not(:disabled) {
  color: var(--${cssPrefix}-text, ${safeTextColor});
${hoverDecl ? hoverDecl + '\n' : ''}}
.${cssPrefix}__tab:focus-visible {
  outline: 2px solid var(--${cssPrefix}-accent, ${safeAccentColor});
  outline-offset: 2px;
${focusDecl ? focusDecl + '\n' : ''}}
.${cssPrefix}__tab[aria-selected="true"],
.${cssPrefix}__tab[aria-pressed="true"] {
  color: ${selectedCtrlStyles.color || '#ffffff'};
${selDecl ? selDecl + '\n' : ''}}
.${cssPrefix}__tab:disabled {
  opacity: 0.48;
  cursor: not-allowed;
}
${pseudoCssBlock}${reducedMotionBlock}
`;
    }

    if (domKind === 'toggle') {
      return `/* Scoped styles for ${componentName} (generated by unmake-ui v3.0) */
.${cssPrefix} {
${rootBoxSurfaceDecls}  user-select: none;
}
.${cssPrefix}__switch {
  box-sizing: border-box;
  position: relative;
  appearance: none;
  width: ${Math.max(44, Math.min(120, g.width))}px;
  height: ${Math.max(24, Math.min(64, g.height))}px;
  padding: 3px;
  border-radius: 999px;
  border: ${safeBorder};
  background: var(--${cssPrefix}-surface, ${safeSurfaceBg});
  cursor: pointer;
  transition: background-color 200ms ease, border-color 200ms ease;
  display: inline-flex;
  align-items: center;
}
.${cssPrefix}__switch[aria-checked="true"] {
  background: var(--${cssPrefix}-accent, ${safeAccentColor});
}
.${cssPrefix}__switch:focus-visible {
  outline: 2px solid var(--${cssPrefix}-accent, ${safeAccentColor});
  outline-offset: 2px;
}
.${cssPrefix}__switch:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
.${cssPrefix}__thumb {
  width: ${Math.max(18, Math.min(56, g.height) - 8)}px;
  height: ${Math.max(18, Math.min(56, g.height) - 8)}px;
  border-radius: 999px;
  background: #ffffff;
  box-shadow: 0 2px 6px rgba(0, 0, 0, 0.28);
  transition: transform 220ms ${bezierCss};
}
.${cssPrefix}__switch[aria-checked="true"] .${cssPrefix}__thumb {
  transform: translateX(${Math.max(20, Math.min(120, g.width) - Math.min(64, g.height))}px);
}
.${cssPrefix}__label {
  font-size: ${safeFontSize};
  font-weight: ${safeFontWeight};
}
${pseudoCssBlock}${reducedMotionBlock}
`;
    }

    if (domKind === 'accordion') {
      return `/* Scoped styles for ${componentName} (generated by unmake-ui v3.0) */
.${cssPrefix} {
${rootBoxSurfaceDecls}  user-select: none;
}
.${cssPrefix}__item {
  box-sizing: border-box;
  border-radius: ${safeBorderRadius};
  background: var(--${cssPrefix}-surface, ${safeSurfaceBg});
  border: ${safeBorder};
  box-shadow: ${safeBoxShadow};
  overflow: hidden;
}
.${cssPrefix}__trigger {
  box-sizing: border-box;
  width: 100%;
  appearance: none;
  border: 0;
  background: transparent;
  color: inherit;
  font-family: inherit;
  font-size: ${safeFontSize};
  font-weight: 600;
  padding: 14px 16px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  text-align: left;
  cursor: pointer;
}
.${cssPrefix}__trigger:focus-visible {
  outline: 2px solid var(--${cssPrefix}-accent, ${safeAccentColor});
  outline-offset: -2px;
}
.${cssPrefix}__chevron {
  color: var(--${cssPrefix}-accent, ${safeAccentColor});
  flex: 0 0 auto;
}
.${cssPrefix}__panel {
  padding: 0 16px 14px;
  font-size: 13px;
  line-height: 1.5;
  color: ${safeMutedTextColor};
}
${pseudoCssBlock}${reducedMotionBlock}
`;
    }

    if (domKind === 'checkbox-group') {
      return `/* Scoped styles for ${componentName} (generated by unmake-ui v3.0) */
.${cssPrefix} {
${rootBoxSurfaceDecls}  user-select: none;
  min-width: 0;
}
.${cssPrefix}__check-label {
  display: flex;
  align-items: center;
  gap: 10px;
  cursor: pointer;
  box-sizing: border-box;
}
.${cssPrefix}__checkbox {
  accent-color: var(--${cssPrefix}-accent, ${safeAccentColor});
  cursor: pointer;
  flex: 0 0 auto;
}
.${cssPrefix}__checkbox:focus-visible {
  outline: 2px solid var(--${cssPrefix}-accent, ${safeAccentColor});
  outline-offset: 2px;
}
.${cssPrefix}__checkbox:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
${pseudoCssBlock}${reducedMotionBlock}
`;
    }

    if (domKind === 'radiogroup') {
      return `/* Scoped styles for ${componentName} (generated by unmake-ui v3.0) */
.${cssPrefix} {
${rootBoxSurfaceDecls}  user-select: none;
}
.${cssPrefix}__radio {
  box-sizing: border-box;
  width: 100%;
  appearance: none;
  border: 0;
  background: transparent;
  font-family: inherit;
  color: inherit;
  cursor: pointer;
  text-align: left;
  transition: background-color 160ms ease, border-color 160ms ease, color 160ms ease;
}
.${cssPrefix}__radio:focus-visible {
  outline: 2px solid var(--${cssPrefix}-accent, ${safeAccentColor});
  outline-offset: 2px;
}
.${cssPrefix}__radio:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
${pseudoCssBlock}${reducedMotionBlock}
`;
    }

    if (domKind === 'stepper') {
      return `/* Scoped styles for ${componentName} (generated by unmake-ui v3.0) */
.${cssPrefix} {
${rootBoxSurfaceDecls}  user-select: none;
}
.${cssPrefix}__step-btn {
  appearance: none;
  font-family: inherit;
  cursor: pointer;
  box-sizing: border-box;
}
.${cssPrefix}__step-btn:focus-visible {
  outline: 2px solid var(--${cssPrefix}-accent, ${safeAccentColor});
  outline-offset: 2px;
}
.${cssPrefix}__step-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
.${cssPrefix}__output {
  font-variant-numeric: tabular-nums;
  display: inline-block;
}
${pseudoCssBlock}${reducedMotionBlock}
`;
    }

    if (domKind === 'dropdown') {
      const dropdownRootAlign = safeAlign === 'flow-start' || safeAlign === 'normal' ? 'flex-start' : safeAlign;
      return `/* Scoped styles for ${componentName} (generated by unmake-ui v3.0) */
.${cssPrefix} {
  box-sizing: border-box;
  position: relative;
  width: ${g.width}px;
  max-width: 100%;
  margin: 0;
  display: ${safeDisplay};
  flex-direction: ${safeFlexDir};
  align-items: ${dropdownRootAlign};
  justify-content: ${safeJustify};
  gap: ${safeGap};
  padding: ${safePadding};
  font-family: ${safeFontFamily};
  font-size: ${safeFontSize};
  font-weight: ${safeFontWeight};
  color: var(--${cssPrefix}-text, ${safeTextColor});
  user-select: none;
}
.${cssPrefix}__dropdown-trigger {
  box-sizing: border-box;
  width: 100%;
  appearance: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  cursor: pointer;
  font-family: inherit;
  color: inherit;
  text-align: left;
}
.${cssPrefix}__dropdown-trigger:focus-visible {
  outline: 2px solid var(--${cssPrefix}-accent, ${safeAccentColor});
  outline-offset: 2px;
}
.${cssPrefix}__dropdown-trigger:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
.${cssPrefix}__dropdown-menu {
  box-sizing: border-box;
  width: 100%;
  display: flex;
  flex-direction: column;
  font-family: inherit;
  z-index: 5;
}
.${cssPrefix}__dropdown-item {
  box-sizing: border-box;
  width: 100%;
  appearance: none;
  border: 0;
  background: transparent;
  text-align: left;
  cursor: pointer;
  font-family: inherit;
  color: inherit;
}
.${cssPrefix}__dropdown-item:focus-visible {
  outline: 2px solid var(--${cssPrefix}-accent, ${safeAccentColor});
  outline-offset: -2px;
}
.${cssPrefix}__dropdown-item:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
${pseudoCssBlock}${reducedMotionBlock}
`;
    }

    if (domKind === 'slider') {
      return `/* Scoped styles for ${componentName} (generated by unmake-ui v3.0) */
.${cssPrefix} {
${rootBoxSurfaceDecls}  user-select: none;
}
.${cssPrefix}__header {
  display: flex;
  justify-content: space-between;
  font-size: ${safeFontSize};
  font-weight: ${safeFontWeight};
}
.${cssPrefix}__track {
  position: relative;
  height: 8px;
  border-radius: 999px;
  background: var(--${cssPrefix}-surface, ${safeSurfaceBg});
  border: ${safeBorder};
  cursor: pointer;
  touch-action: none;
}
.${cssPrefix}__fill {
  position: absolute;
  inset: 0 auto 0 0;
  border-radius: 999px;
  background: var(--${cssPrefix}-accent, ${safeAccentColor});
}
.${cssPrefix}__thumb {
  position: absolute;
  top: 50%;
  width: 18px;
  height: 18px;
  border-radius: 999px;
  background: #ffffff;
  border: 2px solid var(--${cssPrefix}-accent, ${safeAccentColor});
  transform: translate(-50%, -50%);
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.3);
}
.${cssPrefix}__thumb:focus-visible {
  outline: 2px solid var(--${cssPrefix}-accent, ${safeAccentColor});
  outline-offset: 2px;
}
${pseudoCssBlock}${reducedMotionBlock}
`;
    }

    // General semantic DOM / Button / CSS Backdrop
    return `/* Scoped styles for ${componentName} (generated by unmake-ui v3.0) */
.${cssPrefix} {
${rootBoxSurfaceDecls}  text-align: left;
  transition: transform 180ms ${bezierCss}, box-shadow 180ms ease, border-color 180ms ease;
${rootPseudoCss ? '  overflow: hidden;\n' : ''}}
.${cssPrefix}--interactive {
  cursor: pointer;
}
.${cssPrefix}--interactive:hover:not(:disabled) {
  transform: translateY(-1px);
  border-color: var(--${cssPrefix}-accent, ${safeAccentColor});
${hoverDecl ? hoverDecl + '\n' : ''}}
.${cssPrefix}--interactive:focus-visible {
  outline: 2px solid var(--${cssPrefix}-accent, ${safeAccentColor});
  outline-offset: 2px;
${focusDecl ? focusDecl + '\n' : ''}}
.${cssPrefix}--interactive:active:not(:disabled) {
  transform: scale(0.985);
${activeDecl ? activeDecl + '\n' : ''}}
.${cssPrefix}__title {
  margin: 0;
  font-size: 1.05em;
  font-weight: 600;
  letter-spacing: -0.015em;
}
.${cssPrefix}__subtitle {
  margin: 0;
  font-size: 0.88em;
  color: ${safeMutedTextColor};
  line-height: 1.45;
}
.${cssPrefix}__accent-bar {
  width: 32px;
  height: 3px;
  border-radius: 999px;
  background: var(--${cssPrefix}-accent, ${safeAccentColor});
}
${pseudoCssBlock}${reducedMotionBlock}
`;
  }

  if (strategyPath === 'kinetic-dom') {
    const keyframesBlock = buildCssKeyframesCss();
    if (hasMeasuredDomCssMotion && measuredNodes.length > 0) {
      return `/* Scoped styles for ${componentName} (generated by unmake-ui v3.0) */
.${cssPrefix} {
${rootBoxSurfaceDecls}  overflow: hidden;
  user-select: none;
}
${pseudoCssBlock}${keyframesBlock ? `${keyframesBlock}\n` : ''}${reducedMotionBlock}
`;
    }
    return `/* Scoped styles for ${componentName} (generated by unmake-ui v3.0) */
.${cssPrefix} {
  box-sizing: border-box;
  position: relative;
  overflow: hidden;
  border-radius: ${isVideoMotionStage ? '0px' : safeBorderRadius};
  border: ${isVideoMotionStage ? 'none' : safeBorder};
  box-shadow: ${isVideoMotionStage ? 'none' : safeBoxShadow};
  font-family: ${safeFontFamily};
  color: ${safeTextColor};
  user-select: none;
}
.${cssPrefix}__item {
  box-sizing: border-box;
  position: absolute;
  top: 0;
  left: 0;
  will-change: transform, opacity;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 12px;
  font-weight: 600;
  color: #ffffff;
  box-shadow: ${isVideoMotionStage ? 'none' : '0 8px 24px rgba(0, 0, 0, 0.25)'};
}
.${cssPrefix}__slot {
  position: relative;
  z-index: 2;
  width: 100%;
  height: 100%;
  pointer-events: none;
}
${pseudoCssBlock}${keyframesBlock ? `${keyframesBlock}\n` : ''}${reducedMotionBlock}
`;
  }

  if (strategyPath === 'svg-glass') {
    const svgHasMeasuredCss = measuredNodes.length > 0;
    return `/* Scoped styles for ${componentName} (generated by unmake-ui v3.0) */
.${cssPrefix} {
${rootBoxSurfaceDecls}  overflow: hidden;
  user-select: none;
  touch-action: none;
  transform-style: preserve-3d;
  transition: transform 220ms ${bezierCss}, box-shadow 200ms ease;
  ${safeBackdropFilter ? `backdrop-filter: ${safeBackdropFilter}; -webkit-backdrop-filter: ${safeBackdropFilter};` : ''}
}
.${cssPrefix}__svg-defs {
  position: absolute;
  width: 0;
  height: 0;
  pointer-events: none;
}
.${cssPrefix}__content {
  position: ${svgHasMeasuredCss ? 'static' : 'relative'};
  z-index: 2;
  width: 100%;
  height: 100%;
  padding: ${svgHasMeasuredCss ? '0' : safePadding};
  box-sizing: border-box;
  display: ${svgHasMeasuredCss ? 'block' : 'flex'};
  flex-direction: column;
  justify-content: flex-end;
  gap: 4px;
}
.${cssPrefix}__title {
  font-size: 18px;
  font-weight: 600;
  letter-spacing: -0.02em;
}
.${cssPrefix}__subtitle {
  font-size: 12px;
  opacity: 0.78;
}
${pseudoCssBlock}${reducedMotionBlock}
`;
  }

  // WebGL2
  return `/* Scoped styles for ${componentName} (generated by unmake-ui v3.0) */
.${cssPrefix} {
  box-sizing: border-box;
  position: relative;
  width: ${g.width}px;
  height: ${g.height}px;
  overflow: hidden;
  border-radius: ${safeBorderRadius};
  border: ${safeBorder};
  box-shadow: ${safeBoxShadow};
  background-color: var(--${cssPrefix}-surface, ${safeSurfaceBg});
  user-select: none;
  touch-action: none;
  font-family: ${safeFontFamily};
  color: ${safeTextColor};
  transform-style: preserve-3d;
  transition: transform 220ms ${bezierCss};
}
.${cssPrefix}__canvas {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  display: block;
}
.${cssPrefix}__content {
  position: relative;
  z-index: 2;
  width: 100%;
  height: 100%;
  padding: 20px 24px;
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  justify-content: flex-end;
  gap: 4px;
  pointer-events: none;
}
.${cssPrefix}__title {
  font-size: 18px;
  font-weight: 600;
  letter-spacing: -0.02em;
  text-shadow: 0 2px 12px rgba(0, 0, 0, 0.45);
}
.${cssPrefix}__subtitle {
  font-size: 12px;
  opacity: 0.8;
}
${pseudoCssBlock}${reducedMotionBlock}
`;
}

// ============================================================================
// Workbench Prop Descriptors (matched 1-to-1 with real component props!)
// ============================================================================

function getWorkbenchPropsForPath() {
  if (strategyPath === 'interactive-dom') {
    const colorProps = [
      { name: 'accentColor', type: 'color', defaultValue: safeAccentColor, description: 'Accent color' },
      { name: 'surfaceColor', type: 'color', defaultValue: safeSurfaceBg, description: 'Container surface color' },
      { name: 'textColor', type: 'color', defaultValue: safeTextColor, description: 'Text color' },
    ];
    if (domKind === 'tabs' || domKind === 'segmented') {
      const items = extractDefaultTabItems();
      const initialActive = Math.max(0, Math.min(items.length - 1, Number(primaryControl?.activeIndex) || 0));
      return [
        { name: 'items', type: 'string[]', defaultValue: items, description: domKind === 'segmented' ? 'Segment labels' : 'Tab labels' },
        { name: 'activeIndex', type: 'number', defaultValue: initialActive, min: 0, max: Math.max(0, items.length - 1), step: 1, description: 'Active index' },
        ...colorProps,
        { name: 'disabled', type: 'boolean', defaultValue: false, description: 'Disable interaction' },
      ];
    }
    if (domKind === 'checkbox-group') {
      const cg = extractCheckboxGroupData();
      return [
        { name: 'items', type: 'string[]', defaultValue: cg.items.map((it) => it.label), description: 'Checkbox labels' },
        ...colorProps,
        { name: 'disabled', type: 'boolean', defaultValue: false, description: 'Disable all checkboxes' },
      ];
    }
    if (domKind === 'radiogroup') {
      const rg = extractRadioGroupData();
      return [
        { name: 'items', type: 'string[]', defaultValue: rg.items.map((it) => it.label), description: 'Radio option labels' },
        { name: 'value', type: 'number', defaultValue: rg.initial, min: 0, max: Math.max(0, rg.items.length - 1), step: 1, description: 'Selected radio index' },
        ...colorProps,
        { name: 'disabled', type: 'boolean', defaultValue: false, description: 'Disable radio group' },
      ];
    }
    if (domKind === 'stepper') {
      const st = extractStepperData();
      return [
        { name: 'value', type: 'number', defaultValue: st.defaultValue, min: st.min, max: st.max, step: st.step, description: `Current numeric stepper value${st.unit ? ` (${st.unit})` : ''}` },
        { name: 'min', type: 'number', defaultValue: st.min, min: -1000, max: 1000, step: 1, description: 'Minimum value' },
        { name: 'max', type: 'number', defaultValue: st.max, min: -1000, max: 1000, step: 1, description: 'Maximum value' },
        { name: 'step', type: 'number', defaultValue: st.step, min: 0.01, max: 100, step: 1, description: 'Step size' },
        ...colorProps,
        { name: 'disabled', type: 'boolean', defaultValue: false, description: 'Disable stepper buttons' },
      ];
    }
    if (domKind === 'accordion') {
      const acc = extractAccordionData();
      return [
        { name: 'allowMultiple', type: 'boolean', defaultValue: Boolean(primaryControl?.allowMultiple), description: 'Allow multiple panels open at once' },
        ...colorProps,
        { name: 'disabled', type: 'boolean', defaultValue: false, description: 'Disable accordion' },
      ];
    }
    if (domKind === 'dropdown') {
      const dd = extractDropdownData();
      return [
        { name: 'items', type: 'string[]', defaultValue: dd.items.map((it) => it.label), description: 'Dropdown menu item labels' },
        { name: 'open', type: 'boolean', defaultValue: dd.defaultOpen, description: 'Whether the dropdown menu is open' },
        { name: 'selectedIndex', type: 'number', defaultValue: dd.defaultSelected, min: -1, max: Math.max(0, dd.items.length - 1), step: 1, description: 'Selected item index' },
        ...colorProps,
        { name: 'disabled', type: 'boolean', defaultValue: false, description: 'Disable dropdown trigger' },
      ];
    }
    if (domKind === 'toggle') {
      return [
        { name: 'label', type: 'string', defaultValue: primaryControl?.labels?.[0] || slots.title || componentName, description: 'Switch label' },
        { name: 'accentColor', type: 'color', defaultValue: safeAccentColor, description: 'Active track accent color' },
        { name: 'surfaceColor', type: 'color', defaultValue: safeSurfaceBg, description: 'Inactive track color' },
        { name: 'textColor', type: 'color', defaultValue: safeTextColor, description: 'Label text color' },
        { name: 'disabled', type: 'boolean', defaultValue: false, description: 'Disable toggle' },
      ];
    }
    if (domKind === 'slider') {
      const measuredPercent = measuredNodes.find((n) => /^\d+(?:\.\d+)?%$/.test(n.text))?.text || '';
      const sliderVal = primaryControl?.value !== undefined && Number.isFinite(Number(primaryControl.value))
        ? Number(primaryControl.value)
        : measuredPercent
          ? Number.parseFloat(measuredPercent)
          : 50;
      return [
        { name: 'label', type: 'string', defaultValue: primaryControl?.labels?.[0] || slots.title || 'Value', description: 'Slider label' },
        { name: 'value', type: 'number', defaultValue: sliderVal, min: Number(primaryControl?.min) || 0, max: Number(primaryControl?.max) || 100, step: Number(primaryControl?.step) || 1, description: 'Slider value' },
        { name: 'accentColor', type: 'color', defaultValue: safeAccentColor, description: 'Fill accent color' },
        { name: 'disabled', type: 'boolean', defaultValue: false, description: 'Disable slider' },
      ];
    }
    const generalProps = [
      { name: 'title', type: 'string', defaultValue: slots.title || componentName, description: 'Primary heading text' },
      { name: 'subtitle', type: 'string', defaultValue: slots.subtitle || '', description: 'Secondary copy' },
      { name: 'accentColor', type: 'color', defaultValue: safeAccentColor, description: 'Accent color' },
      { name: 'surfaceColor', type: 'color', defaultValue: safeSurfaceBg, description: 'Surface background' },
      { name: 'textColor', type: 'color', defaultValue: safeTextColor, description: 'Text color' },
      { name: 'interactive', type: 'boolean', defaultValue: true, description: 'Enable interactive hover/active states' },
    ];
    if (domKind !== 'toggle' && (strategyPath === 'interactive-dom')) {
      const pe = (() => {
        const raw = String(k.pointerEffect || 'none').toLowerCase();
        if (raw === 'tilt' || raw === 'magnetic') return raw;
        const renderMode = ir.strategy?.renderMode || o.renderMode || '';
        if (ir.archetype === 'holo-card-3d' && renderMode === 'dom') return 'tilt';
        return 'none';
      })();
      if (pe === 'tilt') {
        const measuredTilt = Number(k.tiltDegrees) || 0;
        const defaultTilt = measuredTilt >= 5 ? measuredTilt : 12;
        generalProps.push({ name: 'tiltDegrees', type: 'number', defaultValue: defaultTilt, min: 0, max: 35, step: 1, description: 'Maximum 3D hover tilt degrees' });
      } else if (pe === 'magnetic') {
        generalProps.push({ name: 'magnetStrength', type: 'number', defaultValue: 1, min: 0, max: 3, step: 0.05, description: 'Magnetic translation strength multiplier' });
      }
    }
    return generalProps;
  }

  if (strategyPath === 'kinetic-dom') {
    return [
      { name: 'stiffness', type: 'number', defaultValue: k.stiffness, min: 20, max: 1200, step: 10, description: 'Spring stiffness' },
      { name: 'damping', type: 'number', defaultValue: k.damping, min: 1, max: 120, step: 1, description: 'Spring damping' },
      { name: 'durationMs', type: 'number', defaultValue: defaultDurationMs, min: 100, max: 6000, step: 50, description: 'Cycle duration (ms)' },
      { name: 'loop', type: 'boolean', defaultValue: Boolean(k.loop), description: 'Loop animation continuously' },
      { name: 'accentColor', type: 'color', defaultValue: trajectories[0]?.color || safeAccentColor, description: 'Primary element color' },
      { name: 'backgroundColor', type: 'color', defaultValue: hasMeasuredDomCssMotion ? safeSurfaceBg : safeBg, description: 'Stage background color' },
    ];
  }

  if (strategyPath === 'svg-glass') {
    return [
      { name: 'displacementScale', type: 'number', defaultValue: o.svgDisplacementScale, min: 0, max: 120, step: 1, description: 'SVG feDisplacementMap scale' },
      { name: 'radius', type: 'number', defaultValue: g.radius, min: 0, max: 120, step: 1, description: 'Corner radius (px)' },
      { name: 'tiltDegrees', type: 'number', defaultValue: k.tiltDegrees, min: 0, max: 30, step: 1, description: '3D hover tilt degrees' },
      { name: 'draggable', type: 'boolean', defaultValue: Boolean(k.draggable), description: 'Allow dragging surface' },
      { name: 'interactive', type: 'boolean', defaultValue: true, description: 'Enable hover/tilt interaction' },
    ];
  }

  // WebGL2
  const allowed = [
    'refraction',
    'dispersion',
    'bevelWidth',
    'radius',
    'metalness',
    'iridescence',
    'rippleScale',
    'speed',
    'bloom',
    'grain',
    'glitter',
    'curl',
    'tint',
    'interactive',
  ];
  const fromIr = normalizeWorkbenchProps(ir, allowed);
  if (fromIr.length > 0) return fromIr;
  return [
    { name: 'speed', type: 'number', defaultValue: o.speed, min: 0, max: 4, step: 0.1, description: 'Animation speed' },
    { name: 'iridescence', type: 'number', defaultValue: o.iridescence, min: 0, max: 1.2, step: 0.05, description: 'Iridescence intensity' },
    { name: 'radius', type: 'number', defaultValue: g.radius, min: 0, max: 120, step: 1, description: 'Corner radius (px)' },
    { name: 'tint', type: 'color', defaultValue: tintHex, description: 'Surface tint color' },
    { name: 'interactive', type: 'boolean', defaultValue: Boolean(k.pointerReactive), description: 'Pointer interactivity' },
  ];
}

const workbenchProps = getWorkbenchPropsForPath();

// ============================================================================
// Path 1..4 REACT EMITTER (Strict TypeScript clean across ALL 4 paths)
// ============================================================================

function buildFramerControlsBlock() {
  const entries = [];
  for (const ctrl of workbenchProps) {
    if (ctrl.type === 'number') {
      entries.push(
        `  ${ctrl.name}: { type: ControlType.Number, title: ${JSON.stringify(ctrl.name)}, defaultValue: ${Number(ctrl.defaultValue) || 0}, min: ${ctrl.min ?? 0}, max: ${ctrl.max ?? 100}, step: ${ctrl.step ?? 1} },`,
      );
    } else if (ctrl.type === 'boolean') {
      entries.push(
        `  ${ctrl.name}: { type: ControlType.Boolean, title: ${JSON.stringify(ctrl.name)}, defaultValue: ${Boolean(ctrl.defaultValue)} },`,
      );
    } else if (ctrl.type === 'color') {
      entries.push(
        `  ${ctrl.name}: { type: ControlType.Color, title: ${JSON.stringify(ctrl.name)}, defaultValue: ${JSON.stringify(String(ctrl.defaultValue || '#38bdf8'))} },`,
      );
    } else if (ctrl.type === 'string') {
      entries.push(
        `  ${ctrl.name}: { type: ControlType.String, title: ${JSON.stringify(ctrl.name)}, defaultValue: ${JSON.stringify(String(ctrl.defaultValue || ''))} },`,
      );
    }
  }
  return `\naddPropertyControls(${componentName}, {\n${entries.join('\n')}\n});\n`;
}

// ============================================================================
// Measured DOM Node Plan & Multi-Target Render Helpers
// ============================================================================

function prepareMeasuredNodePlan(sourceNodes) {
  const nodes = sourceNodes.map((n) => ({
    ...n,
    style: { ...n.style },
    kind: null,
    thumbFor: null,
    thumbTravel: 0,
    controlledBy: null,
    animation: null,
  }));
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const controlRadioGroups = new Map();
  let controlRadioGroupSeq = 0;
  for (const ctrl of Array.isArray(structure.controls) ? structure.controls : []) {
    if (!ctrl || ctrl.kind !== 'radiogroup') continue;
    const groupKey = ctrl.radioGroup
      ? String(ctrl.radioGroup)
      : `radio-group-${controlRadioGroupSeq}`;
    controlRadioGroupSeq += 1;
    for (const item of Array.isArray(ctrl.items) ? ctrl.items : []) {
      if (item?.id) controlRadioGroups.set(String(item.id), groupKey);
    }
  }

  // Honour explicitly captured aria-controls relationships (e.g. disclosure panels/accordions).
  for (const node of nodes) {
    if (node.controlledById && !node.controlledBy) {
      node.controlledBy = node.controlledById;
    }
  }

  // Associate visual thumb elements with their role="switch" control.
  for (const sw of nodes) {
    if (sw.role !== 'switch') continue;
    const candidates = nodes.filter((n) => {
      if (n.id === sw.id) return false;
      if (n.role || n.tag === 'button' || n.tag === 'input') return false;
      const inside =
        n.rect.x >= sw.rect.x - 1 &&
        n.rect.y >= sw.rect.y - 1 &&
        n.rect.x + n.rect.w <= sw.rect.x + sw.rect.w + 1 &&
        n.rect.y + n.rect.h <= sw.rect.y + sw.rect.h + 1;
      return inside && n.rect.w < sw.rect.w && n.rect.h <= sw.rect.h;
    });
    candidates.sort((a, b) => b.rect.w * b.rect.h - a.rect.w * a.rect.h);
    const thumb = candidates[0];
    if (thumb) {
      const inset = Math.max(0, thumb.rect.x - sw.rect.x);
      const travel = Math.max(1, sw.rect.w - thumb.rect.w - inset * 2);
      thumb.thumbFor = sw.id;
      thumb.thumbTravel = Math.round(travel * 100) / 100;
      thumb.style.pointerEvents = 'none';
    }
  }

  // Attribute menu/panel nodes to an aria-expanded trigger so toggling hides/shows them.
  for (const node of nodes) {
    if (node.ariaExpanded === null) continue;
    if (!(node.tag === 'button' || node.role === 'button')) continue;
    const containers = nodes.filter((n) => {
      if (n.id === node.id) return false;
      const role = String(n.role || '').toLowerCase();
      const topBelow = n.rect.y >= node.rect.y + node.rect.h - 2;
      const horizOverlap =
        n.rect.x <= node.rect.x + node.rect.w + 8 &&
        n.rect.x + n.rect.w >= node.rect.x - 8;
      return topBelow && horizOverlap && (role === 'menu' || role === 'listbox' || role === 'dialog');
    });
    for (const container of containers) {
      container.controlledBy = node.id;
      for (const child of nodes) {
        if (child.id === node.id || child.id === container.id) continue;
        const inside =
          child.rect.x >= container.rect.x - 1 &&
          child.rect.y >= container.rect.y - 1 &&
          child.rect.x + child.rect.w <= container.rect.x + container.rect.w + 1 &&
          child.rect.y + child.rect.h <= container.rect.y + container.rect.h + 1;
        if (inside) child.controlledBy = node.id;
      }
    }
  }

  for (const node of nodes) {
    const role = String(node.role || '').toLowerCase();
    if (node.tag === 'input' && node.inputType === 'checkbox') node.kind = 'checkbox-input';
    else if (node.tag === 'input' && node.inputType === 'radio') node.kind = 'radio-input';
    else if (role === 'switch') node.kind = 'switch';
    else if (role === 'checkbox') node.kind = 'checkbox';
    else if (role === 'radio') node.kind = 'radio';
    else if (node.ariaExpanded !== null && (node.tag === 'button' || role === 'button')) node.kind = 'expanded';
    else if (node.tag === 'button' || role === 'button') node.kind = 'button';
    else if (node.tag === 'a' && node.href) node.kind = 'link';
    if ((node.kind === 'radio' || node.kind === 'radio-input') && !node.radioGroup) {
      const assignedGroup = controlRadioGroups.get(node.id);
      if (assignedGroup) node.radioGroup = assignedGroup;
    }
    const anim = resolveNodeAnimation(node);
    if (anim) {
      node.animation = anim;
      delete node.style.animation;
      node.style.animationName = anim.name;
      node.style.animationDuration = `${anim.durationMs}ms`;
      node.style.animationTimingFunction = anim.easing;
      node.style.animationIterationCount =
        anim.iterations === 'infinite' ? 'infinite' : String(anim.iterations);
      node.style.animationFillMode = 'both';
      if (anim.animationDirection) node.style.animationDirection = anim.animationDirection;
      if (anim.animationDelay) node.style.animationDelay = anim.animationDelay;
    }
  }

  // Decorative child nodes inside an interactive measured control must not intercept its clicks.
  for (const parent of nodes) {
    if (!['checkbox', 'radio', 'switch', 'expanded', 'button'].includes(parent.kind)) continue;
    for (const child of nodes) {
      if (child.id === parent.id) continue;
      if (child.kind || child.role) continue;
      if (!child.svg && !['span', 'div', 'p', 'strong', 'em', 'small', 'code', 'label'].includes(child.tag)) continue;
      const inside =
        child.rect.x >= parent.rect.x - 1 &&
        child.rect.y >= parent.rect.y - 1 &&
        child.rect.x + child.rect.w <= parent.rect.x + parent.rect.w + 1 &&
        child.rect.y + child.rect.h <= parent.rect.y + parent.rect.h + 1;
      if (inside) child.style.pointerEvents = 'none';
    }
  }
  return { nodes, byId };
}

const measuredNodePlan = prepareMeasuredNodePlan(measuredNodes);

function stripSvgTextMatching(desc, matchText) {
  if (!desc) return desc;
  if (desc.type === 'element' && desc.tag === 'text') {
    const txt = (desc.children || [])
      .map((c) => (c.type === 'text' ? c.value : ''))
      .join('')
      .trim();
    if (!matchText || txt === matchText) return null;
  }
  if (desc.type !== 'element') return desc;
  return {
    ...desc,
    children: (desc.children || [])
      .map((c) => stripSvgTextMatching(c, matchText))
      .filter(Boolean),
  };
}

function createStepperPlan() {
  const st = extractStepperData();
  const outNode = st.outputNode;
  if (!outNode || !['text', 'tspan'].includes(String(outNode.rawTag || ''))) {
    return measuredNodePlan;
  }
  const nodes = measuredNodePlan.nodes.map((n) => {
    if (!n.svg) return n;
    const stripped = stripSvgTextMatching(n.svg, outNode.text || '');
    return stripped ? { ...n, svg: stripped } : n;
  });
  return { ...measuredNodePlan, nodes, byId: new Map(nodes.map((n) => [n.id, n])) };
}

function buildReactMeasuredContent(plan, opts = {}) {
  const nodes = plan.nodes;
  const timeAware = Boolean(opts.timeAware);
  const checkedNodes = nodes.filter((n) => ['checkbox-input', 'checkbox', 'switch'].includes(n.kind));
  const radioNodes = nodes.filter((n) => ['radio-input', 'radio'].includes(n.kind));
  const expandedNodes = nodes.filter((n) => n.kind === 'expanded');
  const textInputNodes = nodes.filter(
    (n) =>
      (n.tag === 'input' && !['checkbox', 'radio', 'range', 'submit', 'button', 'reset'].includes(n.inputType || 'text')) ||
      n.tag === 'textarea' ||
      n.tag === 'select',
  );
  const rangeInputNodes = nodes.filter((n) => n.tag === 'input' && n.inputType === 'range');
  const needsChecked = checkedNodes.length > 0;
  const needsRadio = radioNodes.length > 0;
  const needsExpanded = expandedNodes.length > 0;
  const needsInputs = textInputNodes.length > 0 || rangeInputNodes.length > 0;
  const nodeNeedsId = (node) =>
    node.tag === 'input' ||
    node.tag === 'textarea' ||
    node.tag === 'select' ||
    node.tag === 'output' ||
    node.tag === 'label' ||
    node.tag === 'button' ||
    Boolean(node.labelNodeId) ||
    Boolean(node.forNodeId) ||
    node.kind === 'radio' ||
    node.kind === 'checkbox' ||
    node.kind === 'switch' ||
    node.kind === 'expanded' ||
    node.kind === 'checkbox-input' ||
    node.kind === 'radio-input' ||
    node.role === 'radio' ||
    Boolean(node.controlledBy) ||
    Boolean(node.controlledById);
  const needsScopedIds =
    Boolean(opts.scopeIds) ||
    needsRadio ||
    nodes.some(
      (n) =>
        n.labelNodeId ||
        n.forNodeId ||
        n.controlledBy ||
        n.controlledById ||
        (n.tag === 'label' && n.forNodeId),
    );
  const needsUid = needsScopedIds && (needsRadio || nodes.some(nodeNeedsId));

  const checkedExpr = (node) => {
    if (opts.checkedExpr) return opts.checkedExpr(node);
    const init = node.checked === true || node.ariaChecked === true;
    return `(checkedMap[${JSON.stringify(node.id)}] ?? ${init})`;
  };
  const toggleCheckedCode = (node) => {
    if (opts.toggleCheckedCode) return opts.toggleCheckedCode(node, checkedExpr(node));
    const idJson = JSON.stringify(node.id);
    const init = node.checked === true || node.ariaChecked === true;
    return `setCheckedMap((prev) => ({ ...prev, ${idJson}: !(prev[${idJson}] ?? ${init}) }))`;
  };
  const expandedExpr = (node) => `(expandedMap[${JSON.stringify(node.id)}] ?? ${node.ariaExpanded === true})`;
  const toggleExpandedCode = (node) => {
    const idJson = JSON.stringify(node.id);
    return `setExpandedMap((prev) => ({ ...prev, ${idJson}: !(prev[${idJson}] ?? ${node.ariaExpanded === true}) }))`;
  };

  const radioGroupKeyOf = (node) => String(node.radioGroup || node.inputName || 'default');
  const radioGroupOrder = {};
  const radioGroupOfNode = {};
  const radioInitialValues = {};
  for (const node of radioNodes) {
    const groupKey = radioGroupKeyOf(node);
    if (!radioGroupOrder[groupKey]) radioGroupOrder[groupKey] = [];
    radioGroupOrder[groupKey].push(node.id);
    radioGroupOfNode[node.id] = groupKey;
    if (
      !radioInitialValues[groupKey] ||
      node.checked === true ||
      node.ariaChecked === true
    ) {
      if (
        !(radioInitialValues[groupKey] && radioNodes.find((n) => n.id === radioInitialValues[groupKey] && (n.checked === true || n.ariaChecked === true)))
      ) {
        radioInitialValues[groupKey] = node.id;
      }
    }
  }
  const hookBlocks = [];
  if (needsUid) {
    hookBlocks.push(
      `const rawUid = useId();\nconst uid = 'uui-' + String(rawUid).replace(/[^a-zA-Z0-9_-]/g, '');`,
    );
  }
  if (opts.extraHooks) hookBlocks.push(String(opts.extraHooks).trim());
  if (needsChecked) {
    let initMap = `{ ${checkedNodes
      .map((n) => `${JSON.stringify(n.id)}: ${n.checked === true || n.ariaChecked === true}`)
      .join(', ')} }`;
    if (opts.checkedMapInitExpr) initMap = opts.checkedMapInitExpr;
    hookBlocks.push(`const [checkedMap, setCheckedMap] = useState<Record<string, boolean>>(${initMap});`);
  }
  if (needsRadio) {
    hookBlocks.push(
      `const [radioMap, setRadioMap] = useState<Record<string, string>>(${JSON.stringify(radioInitialValues)});`,
      `const RADIO_GROUP_OF: Record<string, string> = ${JSON.stringify(radioGroupOfNode)};`,
      `const RADIO_GROUP_ORDER: Record<string, string[]> = ${JSON.stringify(radioGroupOrder)};`,
      `const isRadioChecked = (id: string) => (radioMap[RADIO_GROUP_OF[id] ?? 'default'] ?? '') === id;`,
      `const selectRadio = (nextId: string, moveFocus = false) => {\n  const groupKey = RADIO_GROUP_OF[nextId] ?? 'default';\n  setRadioMap((prev) => ({ ...prev, [groupKey]: nextId }));\n  if (moveFocus && typeof document !== 'undefined') {\n    document.getElementById(uid + '-' + nextId)?.focus();\n  }\n};`,
      `const moveRadio = (currentId: string, delta: number | 'first' | 'last', moveFocus = true) => {\n  const groupKey = RADIO_GROUP_OF[currentId] ?? 'default';\n  const order = RADIO_GROUP_ORDER[groupKey] ?? [];\n  if (order.length === 0) return;\n  let idx = order.indexOf(currentId);\n  if (idx < 0) idx = 0;\n  let nextIdx = idx;\n  if (delta === 'first') nextIdx = 0;\n  else if (delta === 'last') nextIdx = order.length - 1;\n  else nextIdx = (idx + delta + order.length) % order.length;\n  selectRadio(order[nextIdx], moveFocus);\n};`,
    );
  }
  if (needsExpanded) {
    const initMap = `{ ${expandedNodes
      .map((n) => `${JSON.stringify(n.id)}: ${n.ariaExpanded === true}`)
      .join(', ')} }`;
    hookBlocks.push(`const [expandedMap, setExpandedMap] = useState<Record<string, boolean>>(${initMap});`);
  }
  if (needsInputs) {
    const initEntries = [...textInputNodes, ...rangeInputNodes].map(
      (n) => `${JSON.stringify(n.id)}: ${JSON.stringify(n.inputValue ?? (n.inputType === 'range' ? '50' : ''))}`,
    );
    hookBlocks.push(`const [inputMap, setInputMap] = useState<Record<string, string>>({ ${initEntries.join(', ')} });`);
  }

  const normalizeColor = (raw) => {
    const s = String(raw || '').trim().toLowerCase().replace(/\s+/g, '');
    if (!s) return '';
    let m = /^#([0-9a-f]{3})$/.exec(s);
    if (m) {
      const [r, g, b] = m[1].split('').map((c) => parseInt(c + c, 16));
      return `rgb(${r},${g},${b})`;
    }
    m = /^#([0-9a-f]{6})(?:[0-9a-f]{2})?$/.exec(s);
    if (m) {
      const n = parseInt(m[1], 16);
      return `rgb(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255})`;
    }
    m = /^rgba?\(([^)]+)\)$/.exec(s);
    if (m) {
      const parts = m[1].split(',').slice(0, 3);
      if (parts.length === 3) return `rgb(${parts.join(',')})`;
    }
    return s;
  };
  const TRANSPARENT_RE = /^(?:transparent|none|rgba\(0,0,0,0\)|rgba\(255,255,255,0\))$/;
  const defaultAccentNorm = normalizeColor(DEFAULT_ACCENT_COLOR);
  const defaultTextNorm = normalizeColor(DEFAULT_TEXT_COLOR);
  const defaultMutedNorm = normalizeColor(safeMutedTextColor);
  const hasVisibleBg = (node) => {
    const bg = node.styles.backgroundColor;
    const hasBg = Boolean(bg && !TRANSPARENT_RE.test(normalizeColor(bg).replace(/\s+/g, '')));
    const hasImg = Boolean(node.styles.backgroundImage && node.styles.backgroundImage !== 'none');
    return hasBg || hasImg;
  };
  const isInteractiveEl = (node) =>
    node.tag === 'button' ||
    node.tag === 'a' ||
    ['button', 'tab', 'radio', 'switch', 'checkbox'].includes(String(node.role || '').toLowerCase());
  const nodeAccentResponds = (node) => {
    if (Array.isArray(opts.accentNodeIds)) return opts.accentNodeIds.includes(node.id);
    if (node.kind === 'checkbox-input' || (node.tag === 'input' && node.inputType === 'checkbox')) return true;
    if (node.styles.accentColor) return true;
    if (node.styles.backgroundColor && normalizeColor(node.styles.backgroundColor) === defaultAccentNorm) return true;
    if (isInteractiveEl(node) && hasVisibleBg(node)) return true;
    return false;
  };
  const nodeTextResponds = (node) => {
    const c = node.styles.color;
    if (!c) return false;
    const n = normalizeColor(c);
    return n === defaultTextNorm || n === defaultMutedNorm;
  };
  const isSwitchLike = (node) =>
    node.kind === 'switch' || String(node.role || '').toLowerCase() === 'switch';
  const pickSwitchStateStyle = (raw) => {
    const out = {};
    if (!raw || typeof raw !== 'object') return out;
    for (const key of ['backgroundColor', 'backgroundImage', 'borderColor', 'border']) {
      if (typeof raw[key] === 'string' && raw[key]) out[key] = raw[key];
    }
    return out;
  };
  const switchOnStyle = pickSwitchStateStyle(
    opts.switchOnStyle !== undefined ? opts.switchOnStyle : selectedCtrlStyles,
  );
  const switchOffStyle = pickSwitchStateStyle(
    opts.switchOffStyle !== undefined ? opts.switchOffStyle : unselectedCtrlStyles,
  );

  const styleExprForNode = (node) => {
    const idJson = JSON.stringify(node.id);
    const parts = [`...NODE_STYLES[${idJson}]`];
    if (opts.theme) {
      if (isSwitchLike(node) && opts.switchStateStyles) {
        const checked = needsChecked ? checkedExpr(node) : String(node.checked === true || node.ariaChecked === true);
        parts.push(
          `...(${checked} ? (accentColor !== DEFAULT_ACCENT_COLOR ? { backgroundColor: accentColor, backgroundImage: 'none', borderColor: accentColor } : ${JSON.stringify(switchOnStyle)}) : ${JSON.stringify(switchOffStyle)})`,
        );
      } else if (nodeAccentResponds(node)) {
        const accentExpr = 'accentColor !== DEFAULT_ACCENT_COLOR';
        if (isSwitchLike(node)) {
          const checked = needsChecked ? checkedExpr(node) : String(node.checked === true || node.ariaChecked === true);
          parts.push(
            `...(${accentExpr} && (${checked}) ? { backgroundColor: accentColor, backgroundImage: 'none', borderColor: accentColor } : {})`,
          );
        } else if (node.kind === 'checkbox-input' || (node.tag === 'input' && node.inputType === 'checkbox')) {
          parts.push(`...(${accentExpr} ? { accentColor } : {})`);
        } else {
          parts.push(
            `...(${accentExpr} ? { backgroundColor: accentColor, backgroundImage: 'none', borderColor: accentColor } : {})`,
          );
        }
      }
      if (nodeTextResponds(node)) {
        parts.push(`...((textColor || '') !== DEFAULT_TEXT_COLOR ? { color: textColor } : {})`);
      }
    }
    if (node.thumbFor) {
      const sw = plan.byId.get(node.thumbFor);
      if (sw) {
        const swChecked = checkedExpr(sw);
        const initBool = sw.checked === true || sw.ariaChecked === true;
        const travel = node.thumbTravel || 1;
        const delta = initBool ? `translateX(-${travel}px)` : `translateX(${travel}px)`;
        parts.push(
          `transform: (${swChecked}) === ${initBool} ? NODE_STYLES[${idJson}].transform : ${JSON.stringify(delta)}`,
        );
      }
    }
    if (node.controlledBy) {
      const trig = plan.byId.get(node.controlledBy);
      if (trig && trig.kind === 'expanded') {
        parts.push(`...(${expandedExpr(trig)} === false ? { display: 'none' } : {})`);
      }
    }
    if (timeAware && node.animation) {
      const pausedBranch = opts.pausedExpr
        ? `(${opts.pausedExpr} ? { animationPlayState: 'paused' } : {})`
        : '{}';
      parts.push(
        `...(time !== undefined ? { animationDelay: \`-\${time}s\`, animationPlayState: 'paused' } : ${pausedBranch})`,
      );
    }
    return `{ ${parts.join(', ')} }`;
  };

  const strExpr = (value) => `{${JSON.stringify(value)}}`;
  const boolExpr = (value) => `{${Boolean(value)}}`;
  const condDisabledExpr = (node) => {
    const parts = [];
    if (opts.disabledExpr) parts.push(`(${opts.disabledExpr})`);
    if (node.disabled) parts.push('true');
    return parts.length > 0 ? `{${parts.join(' || ')}}` : '';
  };
  const uidIdCode = (id) => `uid + ${JSON.stringify('-' + id)}`;

  const elements = [];
  const pushElement = (jsx) => elements.push(`      ${jsx}`);

  nodes.forEach((node, nodeIndex) => {
    const idJson = JSON.stringify(node.id);
    const styleExpr = styleExprForNode(node);
    const text = node.text;
    const attrs = [];
    const addAttr = (name, code) => {
      const idx = attrs.findIndex((a) => a.name === name);
      if (idx >= 0) attrs[idx] = { name, code };
      else attrs.push({ name, code });
    };
    const attrsJsx = () =>
      attrs
        .map((a) => (a.code === '' ? ` ${a.name}` : ` ${a.name}=${a.code}`))
        .join('');
    const ariaLabelOverride = opts.ariaLabelById && opts.ariaLabelById[node.id];
    const resolvedAriaLabel = ariaLabelOverride !== undefined ? ariaLabelOverride : node.ariaLabel;
    if (node.role) addAttr('role', `{${JSON.stringify(node.role)}}`);
    if (resolvedAriaLabel) addAttr('aria-label', strExpr(resolvedAriaLabel));
    if (needsScopedIds && nodeNeedsId(node)) {
      addAttr('id', `{${uidIdCode(node.id)}}`);
    }
    if (node.tag === 'label' && node.forNodeId && needsScopedIds) {
      addAttr('htmlFor', `{${uidIdCode(node.forNodeId)}}`);
    }
    const extraAttrCode = opts.extraAttrsById && opts.extraAttrsById[node.id];
    if (extraAttrCode) {
      for (const entry of Array.isArray(extraAttrCode) ? extraAttrCode : [extraAttrCode]) {
        if (typeof entry === 'string') {
          const eq = entry.indexOf('=');
          if (eq > 0) addAttr(entry.slice(0, eq), entry.slice(eq + 1));
        }
      }
    }
    const contentOverride = opts.contentById && opts.contentById[node.id];
    const nodeContent = contentOverride !== undefined
      ? `{${contentOverride}}`
      : text
        ? `{${JSON.stringify(text)}}`
        : '';
    const disabledAttr = condDisabledExpr(node);
    const clickById = opts.clickById && opts.clickById[node.id];
    const rawButtonCode =
      typeof opts.buttonClickCode === 'function'
        ? opts.buttonClickCode(node, nodeIndex)
        : typeof opts.buttonClickCode === 'string'
          ? opts.buttonClickCode
          : '';
    const buttonCode = clickById !== undefined ? clickById : rawButtonCode;

    if (node.svg) {
      const tagName = 'div';
      addAttr('style', `{${styleExpr}}`);
      pushElement(`<${tagName} key={${idJson}}${attrsJsx()}>${svgDescriptorToJsx(node.svg)}</${tagName}>`);
      return;
    }
    if (node.kind === 'checkbox-input') {
      const checked = checkedExpr(node);
      addAttr('type', strExpr('checkbox'));
      addAttr('checked', `{${checked}}`);
      if (disabledAttr) addAttr('disabled', disabledAttr);
      if (needsChecked) {
        addAttr(
          'onChange',
          `{() => { ${toggleCheckedCode(node)}; }}`,
        );
      } else if (buttonCode) {
        addAttr('onChange', `{() => { ${buttonCode}; }}`);
      }
      addAttr('style', `{${styleExpr}}`);
      pushElement(`<input key={${idJson}}${attrsJsx()} />`);
      return;
    }
    if (node.kind === 'radio-input') {
      const radioChecked = `isRadioChecked(${idJson})`;
      addAttr('type', strExpr('radio'));
      addAttr('name', `{uid + ${JSON.stringify('-' + radioGroupKeyOf(node))}}`);
      addAttr('checked', `{${radioChecked}}`);
      addAttr('tabIndex', `{${radioChecked} ? 0 : -1}`);
      addAttr(
        'onChange',
        `{() => { selectRadio(${idJson}); }}`,
      );
      addAttr(
        'onKeyDown',
        `{(e) => { if (e.key === 'ArrowDown' || e.key === 'ArrowRight') { e.preventDefault(); moveRadio(${idJson}, 1); } else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') { e.preventDefault(); moveRadio(${idJson}, -1); } else if (e.key === 'Home') { e.preventDefault(); moveRadio(${idJson}, 'first'); } else if (e.key === 'End') { e.preventDefault(); moveRadio(${idJson}, 'last'); } else if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); selectRadio(${idJson}); } }}`,
      );
      if (disabledAttr) addAttr('disabled', disabledAttr);
      if (node.required) addAttr('required', boolExpr(true));
      if (node.inputValue) addAttr('value', strExpr(node.inputValue));
      addAttr('style', `{${styleExpr}}`);
      pushElement(`<input key={${idJson}}${attrsJsx()} />`);
      return;
    }
    if (node.kind === 'switch' || node.kind === 'checkbox') {
      const checked = checkedExpr(node);
      const role = node.role || 'checkbox';
      addAttr('type', strExpr('button'));
      addAttr('role', strExpr(role));
      addAttr('aria-checked', `{${checked}}`);
      if (disabledAttr) addAttr('disabled', disabledAttr);
      addAttr(
        'onClick',
        `{() => { if (!(${opts.disabledExpr || 'false'})) { ${toggleCheckedCode(node)}; } }}`,
      );
      addAttr('style', `{${styleExpr}}`);
      pushElement(`<button key={${idJson}}${attrsJsx()}>${nodeContent}</button>`);
      return;
    }
    if (node.kind === 'radio') {
      const radioChecked = `isRadioChecked(${idJson})`;
      addAttr('type', strExpr('button'));
      addAttr('role', strExpr('radio'));
      addAttr('aria-checked', `{${radioChecked}}`);
      addAttr('tabIndex', `{${radioChecked} ? 0 : -1}`);
      if (disabledAttr) addAttr('disabled', disabledAttr);
      addAttr('onClick', `{() => selectRadio(${idJson})}`);
      addAttr(
        'onKeyDown',
        `{(e) => { if (e.key === 'ArrowDown' || e.key === 'ArrowRight') { e.preventDefault(); moveRadio(${idJson}, 1); } else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') { e.preventDefault(); moveRadio(${idJson}, -1); } else if (e.key === 'Home') { e.preventDefault(); moveRadio(${idJson}, 'first'); } else if (e.key === 'End') { e.preventDefault(); moveRadio(${idJson}, 'last'); } else if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); selectRadio(${idJson}); } }}`,
      );
      addAttr('style', `{${styleExpr}}`);
      pushElement(`<button key={${idJson}}${attrsJsx()}>${nodeContent}</button>`);
      return;
    }
    if (node.kind === 'expanded') {
      const exp = expandedExpr(node);
      const controlledTarget = nodes.find((n) => n.controlledBy === node.id);
      const roleOfTarget = String(controlledTarget?.role || '').toLowerCase();
      const isMenuTrigger = roleOfTarget === 'menu' || roleOfTarget === 'listbox';
      if (isMenuTrigger) {
        addAttr('aria-haspopup', strExpr(roleOfTarget));
      }
      if (controlledTarget && needsScopedIds) {
        addAttr('aria-controls', `{${uidIdCode(controlledTarget.id)}}`);
      }
      addAttr('type', strExpr('button'));
      addAttr('aria-expanded', `{${exp}}`);
      if (disabledAttr) addAttr('disabled', disabledAttr);
      addAttr(
        'onClick',
        `{() => { if (!(${opts.disabledExpr || 'false'})) { ${toggleExpandedCode(node)}; } }}`,
      );
      addAttr('style', `{${styleExpr}}`);
      pushElement(`<button key={${idJson}}${attrsJsx()}>${nodeContent}</button>`);
      return;
    }
    if (node.tag === 'button' || node.kind === 'button') {
      addAttr('type', strExpr(node.buttonType || 'button'));
      if (disabledAttr) addAttr('disabled', disabledAttr);
      if (node.required) addAttr('required', boolExpr(true));
      if (buttonCode) {
        addAttr('onClick', `{(e) => { e.stopPropagation(); ${buttonCode}; }}`);
      }
      addAttr('style', `{${styleExpr}}`);
      pushElement(`<button key={${idJson}}${attrsJsx()}>${nodeContent}</button>`);
      return;
    }
    if (node.tag === 'textarea') {
      addAttr('value', `{inputMap[${idJson}] ?? ${JSON.stringify(node.inputValue ?? '')}}`);
      addAttr(
        'onChange',
        `{(e) => { const v = e.target.value; setInputMap((prev) => ({ ...prev, ${idJson}: v })); }}`,
      );
      if (node.placeholder) addAttr('placeholder', strExpr(node.placeholder));
      if (node.inputName) addAttr('name', strExpr(node.inputName));
      if (node.required) addAttr('required', boolExpr(true));
      if (node.disabled) addAttr('disabled', boolExpr(true));
      addAttr('style', `{${styleExpr}}`);
      pushElement(`<textarea key={${idJson}}${attrsJsx()} />`);
      return;
    }
    if (node.tag === 'input') {
      const type = node.inputType || 'text';
      addAttr('type', strExpr(type));
      if (node.placeholder !== null && node.placeholder !== undefined && node.placeholder !== '') {
        addAttr('placeholder', strExpr(node.placeholder));
      }
      if (node.inputName) addAttr('name', strExpr(node.inputName));
      if (node.required) addAttr('required', boolExpr(true));
      if (node.disabled) addAttr('disabled', boolExpr(true));
      if (node.min !== null && node.min !== undefined && node.min !== '') addAttr('min', strExpr(node.min));
      if (node.max !== null && node.max !== undefined && node.max !== '') addAttr('max', strExpr(node.max));
      if (node.step !== null && node.step !== undefined && node.step !== '') addAttr('step', strExpr(node.step));
      if (node.pattern) addAttr('pattern', strExpr(node.pattern));
      if (type === 'range') {
        const fallbackVal = node.inputValue ?? '50';
        addAttr('value', `{inputMap[${idJson}] ?? ${JSON.stringify(fallbackVal)}}`);
        addAttr(
          'onChange',
          `{(e) => { const v = e.target.value; setInputMap((prev) => ({ ...prev, ${idJson}: v })); }}`,
        );
        addAttr(
          'onInput',
          `{(e) => { const v = e.currentTarget.value; setInputMap((prev) => ({ ...prev, ${idJson}: v })); }}`,
        );
      } else if (['submit', 'button', 'reset'].includes(type)) {
        if (node.inputValue) addAttr('value', strExpr(node.inputValue));
      } else {
        addAttr('value', `{inputMap[${idJson}] ?? ${JSON.stringify(node.inputValue ?? '')}}`);
        addAttr(
          'onChange',
          `{(e) => { const v = e.target.value; setInputMap((prev) => ({ ...prev, ${idJson}: v })); }}`,
        );
      }
      addAttr('style', `{${styleExpr}}`);
      pushElement(`<input key={${idJson}}${attrsJsx()} />`);
      return;
    }
    if (node.tag === 'select') {
      addAttr('value', `{inputMap[${idJson}] ?? ${JSON.stringify(node.inputValue ?? '')}}`);
      addAttr(
        'onChange',
        `{(e) => { const v = e.target.value; setInputMap((prev) => ({ ...prev, ${idJson}: v })); }}`,
      );
      if (node.inputName) addAttr('name', strExpr(node.inputName));
      if (node.required) addAttr('required', boolExpr(true));
      if (node.disabled) addAttr('disabled', boolExpr(true));
      addAttr('style', `{${styleExpr}}`);
      const options = Array.isArray(node.options) ? node.options : [];
      const optionsJsx = options
        .map(
          (opt, idx) =>
            `<option key={${JSON.stringify(`${node.id}-option-${idx}`)}} value={${JSON.stringify(String(opt.value ?? ''))}}${opt.disabled ? ' disabled' : ''}>{${JSON.stringify(String(opt.text ?? ''))}}</option>`,
        )
        .join('');
      pushElement(`<select key={${idJson}}${attrsJsx()}>${optionsJsx}</select>`);
      return;
    }
    if (node.tag === 'img') {
      addAttr('alt', strExpr(resolvedAriaLabel || ''));
      addAttr('style', `{${styleExpr}}`);
      pushElement(`<img key={${idJson}}${attrsJsx()} />`);
      return;
    }
    if (node.tag === 'a') {
      if (node.href) {
        addAttr('href', strExpr(node.href));
        addAttr('target', strExpr('_self'));
        addAttr('rel', strExpr('noreferrer'));
      }
      addAttr('style', `{${styleExpr}}`);
      const tagName = node.href ? 'a' : 'span';
      pushElement(`<${tagName} key={${idJson}}${attrsJsx()}>${nodeContent}</${tagName}>`);
      return;
    }
    if (node.tag === 'form') {
      const onSubmitCode = opts.hasOnSubmit
        ? `{(e) => { e.preventDefault(); const fd = new FormData(e.currentTarget); const vals: Record<string, string> = {}; fd.forEach((v, k) => { vals[k] = String(v); }); onSubmit?.(vals); }}`
        : `{(e) => { e.preventDefault(); }}`;
      addAttr('onSubmit', onSubmitCode);
      addAttr('style', `{${styleExpr}}`);
      pushElement(`<form key={${idJson}}${attrsJsx()}>${nodeContent}</form>`);
      return;
    }
    if (node.tag === 'output') {
      addAttr('style', `{${styleExpr}}`);
      pushElement(`<output key={${idJson}}${attrsJsx()}>${nodeContent}</output>`);
      return;
    }
    const tagName = node.tag === 'label' ? 'label' : node.tag;
    addAttr('style', `{${styleExpr}}`);
    pushElement(`<${tagName} key={${idJson}}${attrsJsx()}>${nodeContent}</${tagName}>`);
  });

  const jsx = `(\n    <>\n${elements.join('\n')}\n    </>\n  )`;
  const stylesJson = JSON.stringify(
    Object.fromEntries(nodes.map((n) => [n.id, n.style])),
  );
  const hooksCode = hookBlocks
    .map((block) => String(block).split('\n').map((line) => `  ${line}`).join('\n'))
    .join('\n');
  return {
    hooksCode,
    jsx,
    needsUseState: needsChecked || needsRadio || needsExpanded || needsInputs || Boolean(opts.extraHooks),
    needsUseId: needsUid,
    styleMapCode: `const NODE_STYLES: Record<string, CSSProperties> = ${stylesJson} as unknown as Record<string, CSSProperties>;`,
    hasAnimated: nodes.some((n) => n.animation),
  };
}

function buildHtmlMeasuredNodesScript(nodes) {
  const normalizeColorForFlag = (raw) => {
    const s = String(raw || '').trim().toLowerCase().replace(/\s+/g, '');
    if (!s) return '';
    let m = /^#([0-9a-f]{3})$/.exec(s);
    if (m) {
      const [r, g, b] = m[1].split('').map((c) => parseInt(c + c, 16));
      return `rgb(${r},${g},${b})`;
    }
    m = /^#([0-9a-f]{6})(?:[0-9a-f]{2})?$/.exec(s);
    if (m) {
      const n = parseInt(m[1], 16);
      return `rgb(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255})`;
    }
    m = /^rgba?\(([^)]+)\)$/.exec(s);
    if (m) {
      const parts = m[1].split(',').slice(0, 3);
      if (parts.length === 3) return `rgb(${parts.join(',')})`;
    }
    return s;
  };
  const transparentRe = /^(?:transparent|none|rgba\(0,0,0,0\)|rgba\(255,255,255,0\))$/;
  const defaultAccentNorm = normalizeColorForFlag(DEFAULT_ACCENT_COLOR);
  const defaultTextNorm = normalizeColorForFlag(DEFAULT_TEXT_COLOR);
  const defaultMutedNorm = normalizeColorForFlag(safeMutedTextColor);
  const serializable = nodes.map((n) => {
    const bg = n.styles?.backgroundColor;
    const hasVisibleBg =
      Boolean(bg && !transparentRe.test(normalizeColorForFlag(bg).replace(/\s+/g, ''))) ||
      Boolean(n.styles?.backgroundImage && n.styles.backgroundImage !== 'none');
    const isInteractiveEl =
      n.tag === 'button' ||
      n.tag === 'a' ||
      ['button', 'tab', 'radio', 'switch', 'checkbox'].includes(String(n.role || '').toLowerCase());
    const isCheckboxLike = n.kind === 'checkbox-input' || (n.tag === 'input' && n.inputType === 'checkbox');
    const accentBg =
      isCheckboxLike ||
      Boolean(n.styles?.accentColor) ||
      (n.styles?.backgroundColor && normalizeColorForFlag(n.styles.backgroundColor) === defaultAccentNorm) ||
      (isInteractiveEl && hasVisibleBg);
    const switchLike = n.kind === 'switch' || String(n.role || '').toLowerCase() === 'switch';
    const colorNorm = normalizeColorForFlag(n.styles?.color);
    const textResponds =
      Boolean(n.styles?.color) && (colorNorm === defaultTextNorm || colorNorm === defaultMutedNorm);
    return {
      id: n.id,
      tag: n.tag,
      role: n.role,
      text: n.text,
      inputType: n.inputType,
      ariaLabel: n.ariaLabel,
      href: n.href,
      ariaSelected: n.ariaSelected,
      ariaPressed: n.ariaPressed,
      ariaExpanded: n.ariaExpanded,
      ariaChecked: n.ariaChecked,
      checked: n.checked,
      disabled: n.disabled,
      required: n.required,
      min: n.min,
      max: n.max,
      step: n.step,
      pattern: n.pattern,
      inputName: n.inputName,
      inputValue: n.inputValue,
      options: Array.isArray(n.options) ? n.options : [],
      radioGroup: n.radioGroup || null,
      placeholder: n.placeholder,
      buttonType: n.buttonType,
      htmlFor: n.htmlFor,
      forNodeId: n.forNodeId,
      labelNodeId: n.labelNodeId,
      controlledById: n.controlledById,
      kind: n.kind,
      style: n.style,
      svg: n.svg,
      thumbFor: n.thumbFor,
      thumbTravel: n.thumbTravel,
      controlledBy: n.controlledBy,
      hasAnimation: Boolean(n.animation),
      accentBg: Boolean(accentBg),
      checkboxLike: Boolean(isCheckboxLike),
      switchLike: Boolean(switchLike),
      textResponds: Boolean(textResponds),
    };
  });
  const hasSvg = nodes.some((n) => n.svg);
  const svgHelper = hasSvg
    ? `function buildSafeSvgNode(desc) {
  const SVGNS = 'http://www.w3.org/2000/svg';
  if (!desc) return null;
  if (desc.type === 'text') return document.createTextNode(desc.value || '');
  const el = document.createElementNS(SVGNS, desc.tag);
  for (const a of desc.attrs || []) el.setAttribute(a.domName, a.value);
  for (const c of desc.children || []) {
    const child = buildSafeSvgNode(c);
    if (child) el.appendChild(child);
  }
  return el;
}`
    : '';
  return `let __uuiInstSeq = 0;
const DEFAULT_ACCENT_COLOR = ${JSON.stringify(DEFAULT_ACCENT_COLOR)};
const DEFAULT_SURFACE_COLOR = ${JSON.stringify(DEFAULT_SURFACE_COLOR)};
const DEFAULT_TEXT_COLOR = ${JSON.stringify(DEFAULT_TEXT_COLOR)};
${svgHelper}
const MEASURED_NODES = ${JSON.stringify(serializable)};
const SWITCH_ON_STYLE = ${JSON.stringify(
    (() => {
      const out = {};
      for (const key of ['backgroundColor', 'backgroundImage', 'borderColor', 'border']) {
        if (typeof selectedCtrlStyles[key] === 'string' && selectedCtrlStyles[key]) out[key] = selectedCtrlStyles[key];
      }
      return out;
    })(),
  )};
const SWITCH_OFF_STYLE = ${JSON.stringify(
    (() => {
      const out = {};
      for (const key of ['backgroundColor', 'backgroundImage', 'borderColor', 'border']) {
        if (typeof unselectedCtrlStyles[key] === 'string' && unselectedCtrlStyles[key]) out[key] = unselectedCtrlStyles[key];
      }
      return out;
    })(),
  )};
function mountMeasuredNodes(root, opts = {}, extraHooks = {}) {
  const uid = opts.uid || ('uui-${cssPrefix}-' + (++__uuiInstSeq));
  const created = new Map();
  const createdList = [];
  const thumbs = [];
  const controlled = [];
  const radios = [];
  const checkboxes = [];
  const switches = [];
  const expandedEls = [];
  const animatedEls = [];
  const animatedDelayMap = new Map();
  const origStyles = new WeakMap();
  const accentAllowed = Array.isArray(extraHooks.accentNodeIds) ? new Set(extraHooks.accentNodeIds) : null;
  const applyStyleTo = (el, styleObj) => {
    for (const k of Object.keys(styleObj || {})) {
      const v = styleObj[k];
      if (v === undefined || v === null) continue;
      if (typeof v === 'number') el.style[k] = v + 'px';
      else el.style[k] = String(v);
    }
  };
  const radioGroupOf = (node) => String(node.radioGroup || node.inputName || 'default');
  const radioOrderFor = (node) => {
    const groupKey = radioGroupOf(node);
    return MEASURED_NODES.filter(
      (n) => (n.kind === 'radio' || n.kind === 'radio-input') && radioGroupOf(n) === groupKey,
    ).map((n) => n.id);
  };
  const radioOrder = MEASURED_NODES.filter((n) => n.kind === 'radio' || n.kind === 'radio-input').map((n) => n.id);
  const selectRadioEl = (el, node, moveFocus) => {
    const groupKey = radioGroupOf(node);
    for (const r of radios) {
      if (radioGroupOf(r.node) !== groupKey) continue;
      const isSel = r.el === el;
      r.el.setAttribute('aria-checked', String(isSel));
      r.el.tabIndex = isSel ? 0 : -1;
      if (r.el.tagName && r.el.tagName.toLowerCase() === 'input') r.el.checked = isSel;
    }
    if (moveFocus && el && typeof el.focus === 'function') el.focus();
    if (typeof extraHooks.onRadioChange === 'function') extraHooks.onRadioChange(node.id, node.text || '');
  };
  const moveRadio = (el, node, delta) => {
    const radioOrder = radioOrderFor(node);
    if (radioOrder.length === 0) return;
    let idx = radioOrder.indexOf(node.id);
    if (idx < 0) idx = 0;
    let nextIdx = idx;
    if (delta === 'first') nextIdx = 0;
    else if (delta === 'last') nextIdx = radioOrder.length - 1;
    else nextIdx = (idx + delta + radioOrder.length) % radioOrder.length;
    const nextId = radioOrder[nextIdx];
    const nextEntry = radios.find((r) => r.node.id === nextId);
    if (nextEntry) selectRadioEl(nextEntry.el, nextEntry.node, true);
  };
  for (const node of MEASURED_NODES) {
    const style = { ...node.style };
    let el;
    if (node.svg) {
      el = document.createElement('div');
    } else if (node.tag === 'input') {
      el = document.createElement('input');
      if (node.inputType) el.type = node.inputType;
    } else if (node.tag === 'img') {
      el = document.createElement('img');
      el.alt = node.ariaLabel || '';
    } else if (node.tag === 'a') {
      if (node.href) el = document.createElement('a'); else el = document.createElement('span');
      if (node.href) el.setAttribute('href', node.href);
    } else if (node.tag === 'textarea') {
      el = document.createElement('textarea');
    } else if (node.tag === 'select') {
      el = document.createElement('select');
    } else if (node.tag === 'output') {
      el = document.createElement('output');
    } else if (node.tag && node.tag !== 'html' && node.tag !== 'body') {
      try { el = document.createElement(node.tag); } catch { el = document.createElement('div'); }
    } else {
      el = document.createElement('div');
    }
    applyStyleTo(el, style);
    if (node.kind === 'checkbox' || node.kind === 'radio' || node.kind === 'switch' || node.kind === 'expanded' || node.kind === 'button') {
      if (el.tagName.toLowerCase() !== 'button') {
        const replacement = document.createElement('button');
        replacement.type = 'button';
        if (el.id) replacement.id = el.id;
        applyStyleTo(replacement, style);
        el = replacement;
      } else {
        el.type = 'button';
      }
    }
    if (node.id && (node.tag === 'label' || node.tag === 'input' || node.tag === 'textarea' || node.tag === 'select' || node.tag === 'output' || node.tag === 'button' || node.tag === 'form' || node.kind === 'expanded' || node.kind === 'radio' || node.kind === 'checkbox' || node.kind === 'switch' || node.kind === 'checkbox-input' || node.kind === 'radio-input' || node.controlledBy || node.controlledById)) {
      el.id = uid + '-' + node.id;
    }
    if (node.tag === 'label' && node.forNodeId) el.htmlFor = uid + '-' + node.forNodeId;
    if (node.role) el.setAttribute('role', node.role);
    if (node.ariaLabel) el.setAttribute('aria-label', node.ariaLabel);
    if (node.ariaSelected !== null && node.ariaSelected !== undefined) el.setAttribute('aria-selected', String(node.ariaSelected));
    if (node.ariaPressed !== null && node.ariaPressed !== undefined) el.setAttribute('aria-pressed', String(node.ariaPressed));
    if (node.ariaExpanded !== null && node.ariaExpanded !== undefined) el.setAttribute('aria-expanded', String(node.ariaExpanded));
    if (node.ariaChecked !== null && node.ariaChecked !== undefined) el.setAttribute('aria-checked', String(node.ariaChecked));
    if (node.tag === 'input' || node.tag === 'textarea') {
      if (node.placeholder) el.setAttribute('placeholder', node.placeholder);
      if (node.inputName) el.setAttribute('name', node.inputName);
      if (node.required) el.required = true;
      if (node.disabled) el.disabled = true;
      if (node.min !== null && node.min !== undefined && node.min !== '') el.setAttribute('min', node.min);
      if (node.max !== null && node.max !== undefined && node.max !== '') el.setAttribute('max', node.max);
      if (node.step !== null && node.step !== undefined && node.step !== '') el.setAttribute('step', node.step);
      if (node.pattern) el.setAttribute('pattern', node.pattern);
      if (node.tag === 'textarea') {
        el.value = node.inputValue !== null && node.inputValue !== undefined ? String(node.inputValue) : '';
      } else if (node.inputType === 'checkbox' || node.inputType === 'radio') {
        el.checked = node.checked === true || node.ariaChecked === true;
      } else if (!['submit', 'button', 'reset'].includes(node.inputType || '')) {
        el.value = node.inputValue !== null && node.inputValue !== undefined ? String(node.inputValue) : (node.inputType === 'range' ? '50' : '');
      }
    }
    if (node.tag === 'button') {
      el.type = node.buttonType || 'button';
      if (node.disabled) el.disabled = true;
    }
    if (node.tag === 'select') {
      for (const opt of Array.isArray(node.options) ? node.options : []) {
        const optionEl = document.createElement('option');
        optionEl.value = String(opt.value ?? '');
        optionEl.textContent = String(opt.text ?? '');
        if (opt.disabled) optionEl.disabled = true;
        if (opt.selected) optionEl.selected = true;
        el.appendChild(optionEl);
      }
      if (node.inputName) el.setAttribute('name', node.inputName);
      if (node.disabled) el.disabled = true;
      if (node.required) el.required = true;
      if (node.inputValue !== null && node.inputValue !== undefined) el.value = String(node.inputValue);
    }
    if (
      (node.kind === 'switch' || node.kind === 'checkbox' || node.kind === 'checkbox-input') &&
      extraHooks.initialChecked &&
      extraHooks.initialChecked[node.id] !== undefined
    ) {
      el.setAttribute('aria-checked', String(Boolean(extraHooks.initialChecked[node.id])));
      if (el.tagName.toLowerCase() === 'input') el.checked = Boolean(extraHooks.initialChecked[node.id]);
    }
    if (node.svg) {
      const svgEl = buildSafeSvgNode(node.svg);
      if (svgEl) el.appendChild(svgEl);
    } else if (node.kind === 'checkbox-input') {
      checkboxes.push({ el, node });
      el.checked = extraHooks.initialChecked && extraHooks.initialChecked[node.id] !== undefined
        ? Boolean(extraHooks.initialChecked[node.id])
        : (node.checked === true || node.ariaChecked === true);
      const onChange = () => {
        el.setAttribute('aria-checked', String(Boolean(el.checked)));
        applyTheme();
        if (typeof extraHooks.onCheckedChange === 'function') extraHooks.onCheckedChange(node.id, Boolean(el.checked));
      };
      el.addEventListener('change', onChange);
      el.addEventListener('click', (e) => e.stopPropagation());
    } else if (node.kind === 'radio-input') {
      el.name = uid + '-radio-' + radioGroupOf(node).replace(/[^a-zA-Z0-9_-]/g, '-');
      radios.push({ el, node });
      if (node.disabled) el.disabled = true;
      el.checked = node.checked === true || node.ariaChecked === true;
      el.tabIndex = el.checked ? 0 : -1;
      el.addEventListener('change', () => selectRadioEl(el, node, false));
      el.addEventListener('click', (e) => e.stopPropagation());
      el.addEventListener('keydown', (e) => {
        if (e.key === 'ArrowDown' || e.key === 'ArrowRight') { e.preventDefault(); moveRadio(el, node, 1); }
        else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') { e.preventDefault(); moveRadio(el, node, -1); }
        else if (e.key === 'Home') { e.preventDefault(); moveRadio(el, node, 'first'); }
        else if (e.key === 'End') { e.preventDefault(); moveRadio(el, node, 'last'); }
        else if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); selectRadioEl(el, node, false); }
      });
    } else if (node.kind === 'radio') {
      radios.push({ el, node });
      el.setAttribute('aria-checked', String(node.checked === true || node.ariaChecked === true));
      el.tabIndex = node.checked === true || node.ariaChecked === true ? 0 : -1;
      el.addEventListener('click', () => selectRadioEl(el, node, false));
      el.addEventListener('keydown', (e) => {
        if (e.key === 'ArrowDown' || e.key === 'ArrowRight') { e.preventDefault(); moveRadio(el, node, 1); }
        else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') { e.preventDefault(); moveRadio(el, node, -1); }
        else if (e.key === 'Home') { e.preventDefault(); moveRadio(el, node, 'first'); }
        else if (e.key === 'End') { e.preventDefault(); moveRadio(el, node, 'last'); }
        else if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); selectRadioEl(el, node, false); }
      });
    } else if (node.kind === 'switch' || node.kind === 'checkbox') {
      switches.push({ el, node });
      el.addEventListener('click', () => {
        if (el.disabled) return;
        const next = el.getAttribute('aria-checked') !== 'true';
        el.setAttribute('aria-checked', String(next));
        for (const t of thumbs) {
          if (t.node.thumbFor === node.id) {
            const initChecked = node.checked === true || node.ariaChecked === true;
            t.el.style.transform =
              next === initChecked ? '' : 'translateX(' + (initChecked ? -t.node.thumbTravel : t.node.thumbTravel) + 'px)';
          }
        }
        applyTheme();
        if (typeof extraHooks.onCheckedChange === 'function') extraHooks.onCheckedChange(node.id, next);
      });
    } else if (node.kind === 'expanded') {
      expandedEls.push({ el, node });
      const target = MEASURED_NODES.find((n) => n.controlledBy === node.id);
      if (target) {
        el.setAttribute('aria-controls', uid + '-' + target.id);
        if (target.role === 'menu' || target.role === 'listbox') el.setAttribute('aria-haspopup', target.role);
      }
      el.addEventListener('click', () => {
        if (el.disabled) return;
        const next = el.getAttribute('aria-expanded') !== 'true';
        el.setAttribute('aria-expanded', String(next));
        for (const c of controlled) {
          if (c.node.controlledBy === node.id) {
            c.el.style.display = next ? (c.node.style.display && c.node.style.display !== 'none' ? c.node.style.display : '') : 'none';
          }
        }
      });
    } else {
      if (node.tag === 'form') {
        el.addEventListener('submit', (e) => {
          e.preventDefault();
          const vals = {};
          try {
            new FormData(el).forEach((v, k) => { vals[k] = String(v); });
          } catch {}
          if (typeof opts.onSubmit === 'function') opts.onSubmit(vals);
          if (typeof extraHooks.onSubmit === 'function') extraHooks.onSubmit(vals);
        });
      } else if (node.tag === 'button') {
        el.addEventListener('click', (e) => {
          e.stopPropagation();
          if (el.disabled || opts.disabled) return;
          if (typeof opts.onClick === 'function') opts.onClick(node.id, node.text || '');
        });
      } else if (node.tag === 'input' || node.tag === 'textarea' || node.tag === 'select') {
        const onVal = () => {
          if (typeof extraHooks.onInput === 'function') extraHooks.onInput(node.id, el.value);
        };
        el.addEventListener('input', onVal);
        el.addEventListener('change', onVal);
        el.addEventListener('click', (e) => e.stopPropagation());
      }
    }
    if (node.text && !node.svg && node.tag !== 'select' && node.kind !== 'checkbox-input' && node.kind !== 'radio-input') {
      el.textContent = node.text;
    }
    if (node.kind === 'checkbox-input' || node.kind === 'radio-input' || node.kind === 'switch' || node.kind === 'checkbox' || node.kind === 'radio') {
      el.addEventListener('click', (e) => e.stopPropagation());
    }
    if (node.tag === 'input' || node.tag === 'textarea' || node.tag === 'select') {
      el.addEventListener('click', (e) => e.stopPropagation());
    }
    if (node.tag === 'a' && node.href) {
      el.addEventListener('click', (e) => e.stopPropagation());
    }
    origStyles.set(el, {
      backgroundColor: el.style.backgroundColor,
      backgroundImage: el.style.backgroundImage,
      border: el.style.border,
      borderColor: el.style.borderColor,
      color: el.style.color,
      accentColor: el.style.accentColor,
      display: el.style.display,
    });
    if (node.thumbFor) thumbs.push({ el, node });
    if (node.controlledBy) controlled.push({ el, node });
    if (node.hasAnimation) {
      animatedEls.push(el);
      animatedDelayMap.set(el, node.style.animationDelay || '');
    }
    if (typeof extraHooks.onElement === 'function') extraHooks.onElement(node, el, created);
    root.appendChild(el);
    created.set(node.id, el);
    createdList.push({ el, node });
  }
  for (const t of thumbs) {
    const sw = MEASURED_NODES.find((n) => n.id === t.node.thumbFor);
    if (sw && sw.ariaChecked !== null && sw.ariaChecked !== undefined) {
      const swEl = created.get(sw.id);
      if (swEl) swEl.setAttribute('aria-checked', String(swEl.getAttribute('aria-checked') ?? sw.ariaChecked));
    }
  }
  function applyTheme() {
    for (const { el, node } of createdList) {
      const orig = origStyles.get(el);
      if (!orig) continue;
      if (node.switchLike) {
        const isChecked = el.getAttribute('aria-checked') === 'true';
        const custom = Boolean(opts.accentColor) && opts.accentColor !== DEFAULT_ACCENT_COLOR;
        if (custom && isChecked) {
          el.style.backgroundColor = opts.accentColor;
          el.style.backgroundImage = 'none';
          el.style.borderColor = opts.accentColor;
        } else {
          const stateStyle = isChecked ? SWITCH_ON_STYLE : SWITCH_OFF_STYLE;
          el.style.backgroundColor = stateStyle.backgroundColor || orig.backgroundColor;
          el.style.backgroundImage = stateStyle.backgroundImage || orig.backgroundImage;
          el.style.border = stateStyle.border || orig.border;
          el.style.borderColor = stateStyle.borderColor || orig.borderColor;
        }
      } else if (node.accentBg && (!accentAllowed || accentAllowed.has(node.id))) {
        const custom = Boolean(opts.accentColor) && opts.accentColor !== DEFAULT_ACCENT_COLOR;
        if (custom) {
          if (node.checkboxLike) {
            el.style.accentColor = opts.accentColor;
          } else {
            el.style.backgroundColor = opts.accentColor;
            el.style.backgroundImage = 'none';
            el.style.borderColor = opts.accentColor;
          }
        } else {
          if (node.checkboxLike) el.style.accentColor = orig.accentColor;
          else {
            el.style.backgroundColor = orig.backgroundColor;
            el.style.backgroundImage = orig.backgroundImage;
            el.style.borderColor = orig.borderColor;
          }
        }
      }
      if (node.textResponds) {
        const customText = Boolean(opts.textColor) && opts.textColor !== DEFAULT_TEXT_COLOR;
        el.style.color = customText ? opts.textColor : orig.color;
      }
    }
    for (const t of thumbs) {
      const sw = MEASURED_NODES.find((n) => n.id === t.node.thumbFor);
      if (!sw) continue;
      const swEl = created.get(sw.id);
      if (!swEl) continue;
      const next = swEl.getAttribute('aria-checked') === 'true';
      const initChecked = sw.checked === true || sw.ariaChecked === true;
      t.el.style.transform =
        next === initChecked ? '' : 'translateX(' + (initChecked ? -t.node.thumbTravel : t.node.thumbTravel) + 'px)';
    }
    for (const c of controlled) {
      const trigNode = MEASURED_NODES.find((n) => n.id === c.node.controlledBy);
      const trigEl = trigNode ? created.get(trigNode.id) : null;
      if (!trigEl) continue;
      const expanded = trigEl.getAttribute('aria-expanded') === 'true';
      c.el.style.display = expanded ? (c.node.style.display && c.node.style.display !== 'none' ? c.node.style.display : '') : 'none';
    }
  }
  applyTheme();
  return {
    animatedEls,
    elements: created,
    applyTheme,
    applyTime(t) {
      const hasT = t !== undefined && t !== null && Number.isFinite(Number(t));
      for (const el of animatedEls) {
        el.style.animationDelay = hasT ? '-' + Number(t) + 's' : (animatedDelayMap.get(el) || '');
        el.style.animationPlayState = hasT ? 'paused' : '';
      }
    },
    setPaused(paused) {
      for (const el of animatedEls) {
        el.style.animationPlayState = paused ? 'paused' : '';
      }
    },
  };
}`;
}


function buildReactInteractiveDom(withFramer) {
  const cssImport = withFramer ? '' : `import './${componentName}.css';\n`;
  const framerImport = withFramer ? `import { addPropertyControls, ControlType } from 'framer';\n` : '';
  const framerFooter = withFramer ? buildFramerControlsBlock() : '';

  if (domKind === 'tabs' || domKind === 'segmented') {
    const isSegmented = domKind === 'segmented';
    const segmentedNodeTexts = measuredSegmentedNodes.map((n) => n.text).filter(Boolean);
    const defaultItems =
      isSegmented && segmentedNodeTexts.length >= 2 ? segmentedNodeTexts : extractDefaultTabItems();
    const tabNodeSource = isSegmented ? measuredSegmentedNodes : measuredTabNodes;
    const selectedNodeIdx = tabNodeSource.findIndex((n) => n.ariaSelected === true || n.ariaPressed === true);
    const defaultIdx = Math.max(
      0,
      Math.min(
        defaultItems.length - 1,
        Number.isInteger(primaryControl?.activeIndex) && Number(primaryControl.activeIndex) >= 0
          ? Number(primaryControl.activeIndex)
          : selectedNodeIdx >= 0
            ? selectedNodeIdx
            : 0,
      ),
    );
    const selectedTabNode = tabNodeSource[selectedNodeIdx >= 0 ? selectedNodeIdx : defaultIdx] || tabNodeSource[0] || null;
    const unselectedTabNode = tabNodeSource.find((n) => n !== selectedTabNode) || selectedTabNode;
    const tabGeometry = tabNodeSource.map((n) => ({
      width: n.rect.w,
      height: n.rect.h,
      flex: '0 0 auto',
      boxSizing: 'border-box',
      margin: 0,
      appearance: 'none',
      padding: n.styles.padding,
      borderRadius: n.styles.borderRadius,
      border: n.styles.border,
      borderTop: n.styles.borderTop,
      borderRight: n.styles.borderRight,
      borderBottom: n.styles.borderBottom,
      borderLeft: n.styles.borderLeft,
      fontFamily: n.styles.fontFamily,
      fontSize: n.styles.fontSize,
      fontWeight: n.styles.fontWeight,
      lineHeight: n.styles.lineHeight,
      letterSpacing: n.styles.letterSpacing,
      textTransform: n.styles.textTransform,
      whiteSpace: n.styles.whiteSpace,
      cursor: 'pointer',
    }));
    const tabVisual = (node) =>
      node
        ? {
            ...node.styles,
            backgroundColor: node.styles.backgroundColor || 'transparent',
            backgroundImage: node.styles.backgroundImage || 'none',
            boxShadow: node.styles.boxShadow || 'none',
            color: node.styles.color || undefined,
          }
        : {};
    const hasMeasured = tabNodeSource.length >= 2;
    const measuredTabCss = hasMeasured
      ? `const TAB_GEOMETRY: CSSProperties[] = ${JSON.stringify(tabGeometry)} as unknown as CSSProperties[];
const TAB_SELECTED_STYLE: CSSProperties = ${JSON.stringify(tabVisual(selectedTabNode))} as unknown as CSSProperties;
const TAB_UNSELECTED_STYLE: CSSProperties = ${JSON.stringify(tabVisual(unselectedTabNode))} as unknown as CSSProperties;
`
      : '';
    const tabStyleDecl = hasMeasured
      ? `        const isSelected = idx === currentIndex;
        const tabStyle: CSSProperties = {
          ...(TAB_GEOMETRY[Math.min(idx, TAB_GEOMETRY.length - 1)] || {}),
          ...(isSelected ? TAB_SELECTED_STYLE : TAB_UNSELECTED_STYLE),
          ...(accentColor !== DEFAULT_ACCENT_COLOR && isSelected
            ? { backgroundColor: accentColor, backgroundImage: 'none', borderColor: accentColor, borderBottomColor: accentColor }
            : {}),
          ...(textColor !== DEFAULT_TEXT_COLOR ? { color: textColor } : {}),
        };`
      : `        const isSelected = idx === currentIndex;
        const tabStyle: CSSProperties = {
          ...(accentColor !== DEFAULT_ACCENT_COLOR && isSelected
            ? { backgroundColor: accentColor, borderColor: accentColor }
            : {}),
          ...(textColor !== DEFAULT_TEXT_COLOR ? { color: textColor } : {}),
        };`;
    const tabStyleAttr = '            style={tabStyle}\n';
    const rootRole = isSegmented ? 'group' : 'tablist';
    const rootAriaLabel = structure.ariaLabel || componentName;
    return `${hasMeasured ? '' : ''}import { type CSSProperties, type KeyboardEvent, useEffect, useLayoutEffect, useRef, useState } from 'react';
${framerImport}${cssImport}
export interface ${componentName}Props {
  items?: string[];
  activeIndex?: number;
  defaultActiveIndex?: number;
  onChange?: (index: number, label: string) => void;
  accentColor?: string;
  surfaceColor?: string;
  textColor?: string;
  disabled?: boolean;
  className?: string;
  style?: CSSProperties;
  time?: number;
  paused?: boolean;
}

const DEFAULT_ITEMS: string[] = ${JSON.stringify(defaultItems)};
const DEFAULT_ACCENT_COLOR = ${JSON.stringify(DEFAULT_ACCENT_COLOR)};
const DEFAULT_SURFACE_COLOR = ${JSON.stringify(DEFAULT_SURFACE_COLOR)};
const DEFAULT_TEXT_COLOR = ${JSON.stringify(DEFAULT_TEXT_COLOR)};
${measuredTabCss}
export function ${componentName}({
  items = DEFAULT_ITEMS,
  activeIndex,
  defaultActiveIndex = ${defaultIdx},
  onChange,
  accentColor = DEFAULT_ACCENT_COLOR,
  surfaceColor = DEFAULT_SURFACE_COLOR,
  textColor = DEFAULT_TEXT_COLOR,
  disabled = false,
  className = '',
  style,
}: ${componentName}Props) {
  const safeItems = items.length > 0 ? items : DEFAULT_ITEMS;
  const [internalIndex, setInternalIndex] = useState<number>(
    Math.max(0, Math.min(safeItems.length - 1, activeIndex !== undefined ? activeIndex : defaultActiveIndex)),
  );
  useEffect(() => {
    if (activeIndex !== undefined) {
      setInternalIndex(Math.max(0, Math.min(safeItems.length - 1, activeIndex)));
    }
  }, [activeIndex, safeItems.length]);
  const currentIndex = Math.max(0, Math.min(safeItems.length - 1, internalIndex));

  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const [indicator, setIndicator] = useState<{ left: number; width: number }>({ left: 4, width: 0 });

  const measureIndicator = () => {
    const btn = tabRefs.current[currentIndex];
    if (!btn) return;
    setIndicator({ left: btn.offsetLeft, width: btn.offsetWidth });
  };

  useLayoutEffect(() => {
    measureIndicator();
  }, [currentIndex, safeItems.length]);

  useEffect(() => {
    const onResize = () => measureIndicator();
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [currentIndex, safeItems.length]);

  const selectIndex = (nextIdx: number, moveFocus = false) => {
    if (disabled || safeItems.length === 0) return;
    const clamped = ((nextIdx % safeItems.length) + safeItems.length) % safeItems.length;
    setInternalIndex(clamped);
    onChange?.(clamped, safeItems[clamped]);
    if (moveFocus) tabRefs.current[clamped]?.focus();
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLButtonElement>, idx: number) => {
    if (disabled) return;
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
      e.preventDefault();
      selectIndex(idx + 1, true);
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
      e.preventDefault();
      selectIndex(idx - 1, true);
    } else if (e.key === 'Home') {
      e.preventDefault();
      selectIndex(0, true);
    } else if (e.key === 'End') {
      e.preventDefault();
      selectIndex(safeItems.length - 1, true);
    } else if (${isSegmented ? 'true' : 'false'} && (e.key === ' ' || e.key === 'Enter')) {
      e.preventDefault();
      selectIndex(idx, false);
    }
  };

  const cssVars = {
    '--${cssPrefix}-accent': accentColor,
    '--${cssPrefix}-surface': surfaceColor,
    '--${cssPrefix}-text': textColor,
  } as CSSProperties;
  const themeStyle: CSSProperties = {
    ...(surfaceColor !== DEFAULT_SURFACE_COLOR ? { backgroundColor: surfaceColor, backgroundImage: 'none' } : {}),
    ...(textColor !== DEFAULT_TEXT_COLOR ? { color: textColor } : {}),
  };

  return (
    <div
      data-uui-target=""
      role="${rootRole}"
      aria-label={${JSON.stringify(rootAriaLabel)}}
      className={\`${cssPrefix} \${className}\`.trim()}
      style={{ ...cssVars, ...themeStyle, ...style }}
    >
      {indicator.width > 0 && (
        <span
          aria-hidden="true"
          className="${cssPrefix}__indicator"
          style={{
            width: indicator.width,
            transform: \`translateX(\${indicator.left}px)\`,
            ...(accentColor !== DEFAULT_ACCENT_COLOR ? { background: accentColor } : {}),
          }}
        />
      )}
      {safeItems.map((label, idx) => {
${tabStyleDecl}
        return (
          <button
            key={\`\${idx}-\${label}\`}
            ref={(el) => {
              tabRefs.current[idx] = el;
            }}
            type="button"
            ${isSegmented ? 'aria-pressed={isSelected}\n            ' : 'role="tab"\n            aria-selected={isSelected}\n            '}tabIndex={isSelected ? 0 : -1}
            disabled={disabled}
            className="${cssPrefix}__tab"
${tabStyleAttr}            onClick={() => selectIndex(idx, false)}
            onKeyDown={(e) => handleKeyDown(e, idx)}
          >
            {label}
          </button>
        );
      })}
    </div>
  );
}

export default ${componentName};
${framerFooter}`;
  }

  if (domKind === 'checkbox-group') {
    const cg = extractCheckboxGroupData();
    const rootTag = String(structure.rootTag || 'div').toLowerCase() === 'fieldset' ? 'fieldset' : 'div';
    const labelStyles = cg.items.map((it) => it.labelStyle || {});
    const inputStyles = cg.items.map((it) => it.inputStyle || {});
    const itemIds = cg.items.map((it) => it.itemId);
    const labelIds = cg.items.map((it) => it.labelId);
    const disabledItems = cg.items.map((it) => it.disabled);
    return `import { type CSSProperties, useEffect, useId, useState } from 'react';
${framerImport}${cssImport}
export interface ${componentName}Props {
  items?: string[];
  checked?: boolean[];
  defaultChecked?: boolean[];
  onChange?: (checked: boolean[]) => void;
  accentColor?: string;
  surfaceColor?: string;
  textColor?: string;
  disabled?: boolean;
  className?: string;
  style?: CSSProperties;
  time?: number;
  paused?: boolean;
}

const DEFAULT_ITEMS: string[] = ${JSON.stringify(cg.items.map((it) => it.label))};
const DEFAULT_CHECKED: boolean[] = ${JSON.stringify(cg.items.map((it) => it.checked))};
const ITEM_DISABLED: boolean[] = ${JSON.stringify(disabledItems)};
const ITEM_IDS: string[] = ${JSON.stringify(itemIds)};
const LABEL_IDS: string[] = ${JSON.stringify(labelIds)};
const LABEL_STYLES: CSSProperties[] = ${JSON.stringify(labelStyles)} as unknown as CSSProperties[];
const INPUT_STYLES: CSSProperties[] = ${JSON.stringify(inputStyles)} as unknown as CSSProperties[];
const DEFAULT_ACCENT_COLOR = ${JSON.stringify(DEFAULT_ACCENT_COLOR)};
const DEFAULT_SURFACE_COLOR = ${JSON.stringify(DEFAULT_SURFACE_COLOR)};
const DEFAULT_TEXT_COLOR = ${JSON.stringify(DEFAULT_TEXT_COLOR)};

export function ${componentName}({
  items = DEFAULT_ITEMS,
  checked,
  defaultChecked,
  onChange,
  accentColor = DEFAULT_ACCENT_COLOR,
  surfaceColor = DEFAULT_SURFACE_COLOR,
  textColor = DEFAULT_TEXT_COLOR,
  disabled = false,
  className = '',
  style,
}: ${componentName}Props) {
  const rawUid = useId();
  const uid = 'uui-' + String(rawUid).replace(/[^a-zA-Z0-9_-]/g, '');
  const safeItems = items.length > 0 ? items : DEFAULT_ITEMS;
  const initialChecked = (): boolean[] => {
    if (Array.isArray(defaultChecked) && defaultChecked.length > 0) return defaultChecked.slice();
    if (Array.isArray(checked) && checked.length > 0) return checked.slice();
    return DEFAULT_CHECKED.slice();
  };
  const [internalChecked, setInternalChecked] = useState<boolean[]>(initialChecked);
  useEffect(() => {
    if (Array.isArray(checked)) setInternalChecked(checked.slice());
  }, [checked]);

  const toggle = (idx: number) => {
    if (disabled || ITEM_DISABLED[idx]) return;
    const next = safeItems.map((_, i) => Boolean(internalChecked[i]));
    next[idx] = !next[idx];
    setInternalChecked(next);
    onChange?.(next);
  };

  const accentCustom = accentColor !== DEFAULT_ACCENT_COLOR;
  const cssVars = {
    '--${cssPrefix}-accent': accentColor,
    '--${cssPrefix}-surface': surfaceColor,
    '--${cssPrefix}-text': textColor,
  } as CSSProperties;
  const themeStyle: CSSProperties = {
    ...(surfaceColor !== DEFAULT_SURFACE_COLOR ? { backgroundColor: surfaceColor, backgroundImage: 'none' } : {}),
    ...(textColor !== DEFAULT_TEXT_COLOR ? { color: textColor } : {}),
  };

  return (
    <${rootTag}
      data-uui-target=""
      className={\`${cssPrefix} \${className}\`.trim()}
      style={{ ...cssVars, ...themeStyle, ...style }}
    >
      {safeItems.map((label, idx) => {
        const inputId = \`\${uid}-\${ITEM_IDS[idx] || 'checkbox-' + idx}\`;
        const labelId = \`\${uid}-\${LABEL_IDS[idx] || 'checkbox-label-' + idx}\`;
        const isChecked = Boolean(internalChecked[idx]);
        const isDisabled = disabled || Boolean(ITEM_DISABLED[idx]);
        return (
          <label
            key={idx}
            id={labelId}
            htmlFor={inputId}
            className="${cssPrefix}__check-label"
            style={{
              ...(LABEL_STYLES[Math.min(idx, LABEL_STYLES.length - 1)] || {}),
              ...(textColor !== DEFAULT_TEXT_COLOR ? { color: textColor } : {}),
            }}
          >
            <input
              id={inputId}
              type="checkbox"
              className="${cssPrefix}__checkbox"
              checked={isChecked}
              disabled={isDisabled}
              onChange={() => toggle(idx)}
              style={{
                ...(INPUT_STYLES[Math.min(idx, INPUT_STYLES.length - 1)] || {}),
                ...(accentCustom ? { accentColor } : {}),
              }}
            />
            <span>{label}</span>
          </label>
        );
      })}
    </${rootTag}>
  );
}

export default ${componentName};
${framerFooter}`;
  }

  if (domKind === 'radiogroup') {
    const rg = extractRadioGroupData();
    const optionStyles = rg.items.map((it) => it.style || {});
    const optionWidths = rg.items.map((it) => it.width);
    const optionHeights = rg.items.map((it) => it.height);
    const disabledItems = rg.items.map((it) => it.disabled);
    const selectedIdx = rg.initial;
    const selectedSource = optionStyles[selectedIdx] || optionStyles[0] || {};
    const unselectedSource = optionStyles.find((_, idx) => idx !== selectedIdx) || selectedSource;
    return `import { type CSSProperties, type KeyboardEvent, useEffect, useId, useRef, useState } from 'react';
${framerImport}${cssImport}
export interface ${componentName}Props {
  items?: string[];
  value?: number;
  defaultValue?: number;
  onChange?: (value: number, label: string) => void;
  accentColor?: string;
  surfaceColor?: string;
  textColor?: string;
  disabled?: boolean;
  className?: string;
  style?: CSSProperties;
  time?: number;
  paused?: boolean;
}

const DEFAULT_ITEMS: string[] = ${JSON.stringify(rg.items.map((it) => it.label))};
const ITEM_DISABLED: boolean[] = ${JSON.stringify(disabledItems)};
const OPTION_STYLES: CSSProperties[] = ${JSON.stringify(optionStyles)} as unknown as CSSProperties[];
const OPTION_WIDTHS: Array<number | null> = ${JSON.stringify(optionWidths)};
const OPTION_HEIGHTS: Array<number | null> = ${JSON.stringify(optionHeights)};
const SELECTED_STYLE: CSSProperties = ${JSON.stringify(selectedSource)} as unknown as CSSProperties;
const UNSELECTED_STYLE: CSSProperties = ${JSON.stringify(unselectedSource)} as unknown as CSSProperties;
const DEFAULT_VALUE = ${selectedIdx};
const DEFAULT_ACCENT_COLOR = ${JSON.stringify(DEFAULT_ACCENT_COLOR)};
const DEFAULT_SURFACE_COLOR = ${JSON.stringify(DEFAULT_SURFACE_COLOR)};
const DEFAULT_TEXT_COLOR = ${JSON.stringify(DEFAULT_TEXT_COLOR)};

export function ${componentName}({
  items = DEFAULT_ITEMS,
  value,
  defaultValue = DEFAULT_VALUE,
  onChange,
  accentColor = DEFAULT_ACCENT_COLOR,
  surfaceColor = DEFAULT_SURFACE_COLOR,
  textColor = DEFAULT_TEXT_COLOR,
  disabled = false,
  className = '',
  style,
}: ${componentName}Props) {
  const rawUid = useId();
  const uid = 'uui-' + String(rawUid).replace(/[^a-zA-Z0-9_-]/g, '');
  const safeItems = items.length > 0 ? items : DEFAULT_ITEMS;
  const [internalValue, setInternalValue] = useState<number>(
    Number.isFinite(Number(value !== undefined ? value : defaultValue)) ? Number(value !== undefined ? value : defaultValue) : 0,
  );
  useEffect(() => {
    if (value !== undefined && Number.isFinite(Number(value))) setInternalValue(Number(value));
  }, [value]);
  const current = Math.max(0, Math.min(safeItems.length - 1, internalValue));
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const select = (idx: number, moveFocus = false) => {
    if (disabled || ITEM_DISABLED[idx]) return;
    const clamped = ((idx % safeItems.length) + safeItems.length) % safeItems.length;
    setInternalValue(clamped);
    onChange?.(clamped, safeItems[clamped]);
    if (moveFocus) optionRefs.current[clamped]?.focus();
  };

  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>, idx: number) => {
    if (disabled) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowRight') {
      e.preventDefault();
      select(idx + 1, true);
    } else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') {
      e.preventDefault();
      select(idx - 1, true);
    } else if (e.key === 'Home') {
      e.preventDefault();
      select(0, true);
    } else if (e.key === 'End') {
      e.preventDefault();
      select(safeItems.length - 1, true);
    } else if (e.key === ' ' || e.key === 'Enter') {
      e.preventDefault();
      select(idx, false);
    }
  };

  const accentCustom = accentColor !== DEFAULT_ACCENT_COLOR;
  const cssVars = {
    '--${cssPrefix}-accent': accentColor,
    '--${cssPrefix}-surface': surfaceColor,
    '--${cssPrefix}-text': textColor,
  } as CSSProperties;
  const themeStyle: CSSProperties = {
    ...(surfaceColor !== DEFAULT_SURFACE_COLOR ? { backgroundColor: surfaceColor, backgroundImage: 'none' } : {}),
    ...(textColor !== DEFAULT_TEXT_COLOR ? { color: textColor } : {}),
  };
  const selectedAccentStyle: CSSProperties = accentCustom
    ? { backgroundColor: accentColor, backgroundImage: 'none', borderColor: accentColor, color: '#ffffff' }
    : {};

  return (
    <div
      data-uui-target=""
      role="radiogroup"
      aria-label={${JSON.stringify(structure.ariaLabel || componentName)}}
      className={\`${cssPrefix} \${className}\`.trim()}
      style={{ ...cssVars, ...themeStyle, ...style }}
    >
      {safeItems.map((label, idx) => {
        const isSelected = idx === current;
        const isDisabled = disabled || Boolean(ITEM_DISABLED[idx]);
        const width = OPTION_WIDTHS[Math.min(idx, OPTION_WIDTHS.length - 1)];
        const height = OPTION_HEIGHTS[Math.min(idx, OPTION_HEIGHTS.length - 1)];
        const optionStyle: CSSProperties = {
          ...(OPTION_STYLES[Math.min(idx, OPTION_STYLES.length - 1)] || {}),
          ...(isSelected ? SELECTED_STYLE : UNSELECTED_STYLE),
          ...(width ? { width: '100%', maxWidth: width } : {}),
          ...(height ? { minHeight: height } : {}),
          ...(isSelected && accentCustom ? selectedAccentStyle : {}),
          ...(textColor !== DEFAULT_TEXT_COLOR ? { color: isSelected && accentCustom ? '#ffffff' : textColor } : {}),
        };
        return (
          <button
            key={idx}
            id={\`\${uid}-option-\${idx}\`}
            ref={(el) => {
              optionRefs.current[idx] = el;
            }}
            type="button"
            role="radio"
            aria-checked={isSelected}
            tabIndex={isSelected ? 0 : -1}
            disabled={isDisabled}
            className="${cssPrefix}__radio"
            style={optionStyle}
            onClick={() => select(idx, false)}
            onKeyDown={(e) => onKeyDown(e, idx)}
          >
            {label}
          </button>
        );
      })}
    </div>
  );
}

export default ${componentName};
${framerFooter}`;
  }

  if (domKind === 'stepper') {
    const st = extractStepperData();
    const outputId = st.outputNode?.id || null;
    const decId = st.decrementNode?.id || null;
    const incId = st.incrementNode?.id || null;
    const extraHooks = `const [current, setCurrent] = useState<number>(value !== undefined ? Number(value) : Number(defaultValue));
  useEffect(() => {
    if (value !== undefined && Number.isFinite(Number(value))) setCurrent(Number(value));
  }, [value]);
  const clampValue = (raw: number) => Math.max(Number(min), Math.min(Number(max), Number(raw.toFixed(6))));
  const stepBy = (delta: number) => {
    if (disabled) return;
    const next = clampValue(current + delta * Number(step));
    setCurrent(next);
    onChange?.(next);
  };
  const valueLabel = \`\${current}\${unit}\`;`;
    const contentById = {};
    if (outputId) contentById[outputId] = 'valueLabel';
    const clickById = {};
    if (decId) clickById[decId] = 'stepBy(-1)';
    if (incId) clickById[incId] = 'stepBy(1)';
    const ariaLabelById = {};
    if (decId) ariaLabelById[decId] = st.decrementAria;
    if (incId) ariaLabelById[incId] = st.incrementAria;
    const stepperPlan = createStepperPlan();
    const measuredContent =
      stepperPlan.nodes.length > 0
        ? buildReactMeasuredContent(stepperPlan, {
            disabledExpr: 'disabled',
            extraHooks,
            contentById,
            clickById,
            ariaLabelById,
            theme: true,
            accentNodeIds: [decId, incId].filter(Boolean),
            scopeIds: true,
          })
        : null;
    const reactImport = measuredContent
      ? `import { ${measuredContent.needsUseState ? 'useState, ' : ''}${measuredContent.needsUseId ? 'useId, ' : ''}type CSSProperties, useEffect } from 'react';`
      : `import { type CSSProperties, useEffect, useState } from 'react';`;
    const inner = measuredContent
      ? `${measuredContent.hooksCode}
  const measuredInner = ${measuredContent.jsx};`
      : `${extraHooks}
  const measuredInner = (
    <div className="${cssPrefix}__fallback" style={{ display: 'inline-flex', alignItems: 'center', gap: 12 }}>
      <button type="button" className="${cssPrefix}__step-btn" aria-label={${JSON.stringify(st.decrementAria)}} disabled={disabled} onClick={() => stepBy(-1)}>−</button>
      <output className="${cssPrefix}__output">{valueLabel}</output>
      <button type="button" className="${cssPrefix}__step-btn" aria-label={${JSON.stringify(st.incrementAria)}} disabled={disabled} onClick={() => stepBy(1)}>+</button>
    </div>
  );`;
    return `${reactImport}
${framerImport}${cssImport}
export interface ${componentName}Props {
  value?: number;
  defaultValue?: number;
  min?: number;
  max?: number;
  step?: number;
  unit?: string;
  onChange?: (value: number) => void;
  accentColor?: string;
  surfaceColor?: string;
  textColor?: string;
  disabled?: boolean;
  className?: string;
  style?: CSSProperties;
  time?: number;
  paused?: boolean;
}

const DEFAULT_ACCENT_COLOR = ${JSON.stringify(DEFAULT_ACCENT_COLOR)};
const DEFAULT_SURFACE_COLOR = ${JSON.stringify(DEFAULT_SURFACE_COLOR)};
const DEFAULT_TEXT_COLOR = ${JSON.stringify(DEFAULT_TEXT_COLOR)};
${measuredContent ? measuredContent.styleMapCode : ''}

export function ${componentName}({
  value,
  defaultValue = ${st.defaultValue},
  min = ${st.min},
  max = ${st.max},
  step = ${st.step},
  unit = ${JSON.stringify(st.unit)},
  onChange,
  accentColor = DEFAULT_ACCENT_COLOR,
  surfaceColor = DEFAULT_SURFACE_COLOR,
  textColor = DEFAULT_TEXT_COLOR,
  disabled = false,
  className = '',
  style,
}: ${componentName}Props) {
${inner}
  const cssVars = {
    '--${cssPrefix}-accent': accentColor,
    '--${cssPrefix}-surface': surfaceColor,
    '--${cssPrefix}-text': textColor,
  } as CSSProperties;
  const themeStyle: CSSProperties = {
    ...(surfaceColor !== DEFAULT_SURFACE_COLOR ? { backgroundColor: surfaceColor, backgroundImage: 'none' } : {}),
    ...(textColor !== DEFAULT_TEXT_COLOR ? { color: textColor } : {}),
  };

  return (
    <div
      data-uui-target=""
      className={\`${cssPrefix} \${className}\`.trim()}
      style={{ ...cssVars, ...themeStyle, ...style }}
    >
      {measuredInner}
    </div>
  );
}

export default ${componentName};
${framerFooter}`;
  }

  if (domKind === 'dropdown') {
    const dd = extractDropdownData();
    const itemLabels = dd.items.map((it) => it.label);
    const itemDisabled = dd.items.map((it) => it.disabled);
    const triggerIndicator = dd.triggerIndicator || null;
    const menuRole = dd.menuRole;
    const itemRole = dd.itemRole;
    const defaultOpen = dd.defaultOpen;
    const defaultSelected = dd.defaultSelected;
    return `import { type CSSProperties, type KeyboardEvent, useEffect, useId, useRef, useState } from 'react';
${framerImport}${cssImport}
export interface ${componentName}Props {
  items?: string[];
  open?: boolean;
  defaultOpen?: boolean;
  selectedIndex?: number;
  onSelect?: (index: number, label: string) => void;
  onOpenChange?: (open: boolean) => void;
  accentColor?: string;
  surfaceColor?: string;
  textColor?: string;
  disabled?: boolean;
  className?: string;
  style?: CSSProperties;
  time?: number;
  paused?: boolean;
}

const DEFAULT_ITEMS: string[] = ${JSON.stringify(itemLabels)};
const ITEM_DISABLED: boolean[] = ${JSON.stringify(itemDisabled)};
const DEFAULT_OPEN = ${JSON.stringify(defaultOpen)};
const DEFAULT_SELECTED = ${defaultSelected};
const DEFAULT_TRIGGER_LABEL = ${JSON.stringify(dd.triggerLabel)};
const DEFAULT_INDICATOR = ${JSON.stringify(triggerIndicator)};
const TRIGGER_STYLE: CSSProperties = ${JSON.stringify({ ...dd.triggerStyle, boxSizing: 'border-box' })} as unknown as CSSProperties;
const MENU_STYLE: CSSProperties = ${JSON.stringify({ ...dd.menuStyle })} as unknown as CSSProperties;
const ITEM_STYLE: CSSProperties = ${JSON.stringify({ ...dd.itemStyle })} as unknown as CSSProperties;
const DEFAULT_ACCENT_COLOR = ${JSON.stringify(DEFAULT_ACCENT_COLOR)};
const DEFAULT_SURFACE_COLOR = ${JSON.stringify(DEFAULT_SURFACE_COLOR)};
const DEFAULT_TEXT_COLOR = ${JSON.stringify(DEFAULT_TEXT_COLOR)};

export function ${componentName}({
  items = DEFAULT_ITEMS,
  open,
  defaultOpen = DEFAULT_OPEN,
  selectedIndex,
  onSelect,
  onOpenChange,
  accentColor = DEFAULT_ACCENT_COLOR,
  surfaceColor = DEFAULT_SURFACE_COLOR,
  textColor = DEFAULT_TEXT_COLOR,
  disabled = false,
  className = '',
  style,
}: ${componentName}Props) {
  const rawUid = useId();
  const uid = 'uui-' + String(rawUid).replace(/[^a-zA-Z0-9_-]/g, '');
  const safeItems = items.length > 0 ? items : DEFAULT_ITEMS;
  const [internalOpen, setInternalOpen] = useState<boolean>(
    typeof open === 'boolean' ? open : Boolean(defaultOpen),
  );
  const [internalSelected, setInternalSelected] = useState<number>(
    Number.isFinite(Number(selectedIndex)) ? Number(selectedIndex) : DEFAULT_SELECTED,
  );
  useEffect(() => {
    if (typeof open === 'boolean') setInternalOpen(open);
  }, [open]);
  useEffect(() => {
    if (selectedIndex !== undefined && Number.isFinite(Number(selectedIndex))) {
      setInternalSelected(Number(selectedIndex));
    }
  }, [selectedIndex]);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const setOpenState = (next: boolean) => {
    setInternalOpen(next);
    onOpenChange?.(next);
  };

  useEffect(() => {
    if (!internalOpen) return;
    const onDocPointerDown = (e: Event) => {
      const root = rootRef.current;
      const target = e.target;
      if (root && target instanceof Node && !root.contains(target)) {
        setInternalOpen(false);
        onOpenChange?.(false);
      }
    };
    const onDocKeyDown = (e: Event) => {
      const key = (e as globalThis.KeyboardEvent).key;
      if (key === 'Escape') {
        setInternalOpen(false);
        onOpenChange?.(false);
        triggerRef.current?.focus();
      }
    };
    document.addEventListener('pointerdown', onDocPointerDown, true);
    document.addEventListener('keydown', onDocKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onDocPointerDown, true);
      document.removeEventListener('keydown', onDocKeyDown);
    };
  }, [internalOpen]);

  const focusItem = (index: number) => {
    if (safeItems.length === 0) return;
    const idx = ((index % safeItems.length) + safeItems.length) % safeItems.length;
    const el = itemRefs.current[idx];
    if (el) el.focus();
  };

  const selectItem = (idx: number) => {
    if (disabled || ITEM_DISABLED[idx]) return;
    setInternalSelected(idx);
    onSelect?.(idx, safeItems[idx]);
    setInternalOpen(false);
    onOpenChange?.(false);
    triggerRef.current?.focus();
  };

  const onTriggerKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (disabled) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (!internalOpen) setOpenState(true);
      requestAnimationFrame(() => focusItem(0));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (!internalOpen) setOpenState(true);
      requestAnimationFrame(() => focusItem(safeItems.length - 1));
    } else if (e.key === 'Escape' && internalOpen) {
      e.preventDefault();
      setOpenState(false);
    }
  };

  const onMenuKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const active = document.activeElement;
    const currentIdx = itemRefs.current.findIndex((el) => el === active);
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      focusItem(currentIdx < 0 ? 0 : currentIdx + 1);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      focusItem(currentIdx < 0 ? safeItems.length - 1 : currentIdx - 1);
    } else if (e.key === 'Home') {
      e.preventDefault();
      focusItem(0);
    } else if (e.key === 'End') {
      e.preventDefault();
      focusItem(safeItems.length - 1);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      setOpenState(false);
      triggerRef.current?.focus();
    }
  };

  const accentCustom = accentColor !== DEFAULT_ACCENT_COLOR;
  const surfaceCustom = surfaceColor !== DEFAULT_SURFACE_COLOR;
  const textCustom = textColor !== DEFAULT_TEXT_COLOR;
  const cssVars = {
    '--${cssPrefix}-accent': accentColor,
    '--${cssPrefix}-surface': surfaceColor,
    '--${cssPrefix}-text': textColor,
  } as CSSProperties;
  const themeStyle: CSSProperties = {
    ...(textCustom ? { color: textColor } : {}),
  };
  const triggerStyle: CSSProperties = {
    ...TRIGGER_STYLE,
    ...(accentCustom ? { borderColor: accentColor } : {}),
    ...(textCustom ? { color: textColor } : {}),
  };
  const menuStyle: CSSProperties = {
    ...MENU_STYLE,
    ...(surfaceCustom ? { backgroundColor: surfaceColor, backgroundImage: 'none' } : {}),
    ...(textCustom ? { color: textColor } : {}),
  };

  return (
    <div
      ref={rootRef}
      data-uui-target=""
      className={\`${cssPrefix} \${className}\`.trim()}
      style={{ ...cssVars, ...themeStyle, ...style }}
    >
      <button
        ref={triggerRef}
        id={uid + '-trigger'}
        type="button"
        className="${cssPrefix}__dropdown-trigger"
        style={triggerStyle}
        disabled={disabled}
        aria-haspopup="${menuRole}"
        aria-expanded={internalOpen}
        aria-controls={uid + '-menu'}
        onClick={() => {
          if (disabled) return;
          setOpenState(!internalOpen);
        }}
        onKeyDown={onTriggerKeyDown}
      >
        <span>{DEFAULT_TRIGGER_LABEL}</span>
        {DEFAULT_INDICATOR ? <span aria-hidden="true">{DEFAULT_INDICATOR}</span> : null}
      </button>
      {internalOpen && (
        <div
          id={uid + '-menu'}
          role="${menuRole}"
          aria-labelledby={uid + '-trigger'}
          className="${cssPrefix}__dropdown-menu"
          style={menuStyle}
          onKeyDown={onMenuKeyDown}
        >
          {safeItems.map((label, idx) => {
            const isSelected = idx === internalSelected;
            const isDisabled = disabled || Boolean(ITEM_DISABLED[idx]);
            return (
              <button
                key={idx}
                id={uid + '-item-' + idx}
                ref={(el) => {
                  itemRefs.current[idx] = el;
                }}
                type="button"
                role="${itemRole}"
                aria-selected={isSelected}
                disabled={isDisabled}
                className="${cssPrefix}__dropdown-item"
                style={{
                  ...ITEM_STYLE,
                  ...(isSelected
                    ? accentCustom
                      ? { backgroundColor: accentColor, backgroundImage: 'none', color: '#ffffff' }
                      : { outline: \`2px solid \${accentColor}\`, outlineOffset: '-2px' }
                    : {}),
                  ...(textCustom && !(isSelected && accentCustom) ? { color: textColor } : {}),
                }}
                onClick={() => selectItem(idx)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    selectItem(idx);
                  }
                }}
              >
                {label}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

export default ${componentName};
${framerFooter}`;
  }

  if (domKind === 'toggle') {
    const defaultLabel = primaryControl?.labels?.[0] || slots.title || componentName;
    const togglePlan = measuredNodePlan;
    const toggleSwitchNodes = togglePlan.nodes.filter((n) => n.kind === 'switch');
    const primarySwitch = toggleSwitchNodes[0] || null;
    if (primarySwitch) {
      const toggleLabelNode =
        (primarySwitch.labelNodeId && togglePlan.byId.get(primarySwitch.labelNodeId)) ||
        togglePlan.nodes.find(
          (n) =>
            n.id !== primarySwitch.id &&
            n.text &&
            n.text.trim() === String(defaultLabel).trim() &&
            n.tag !== 'input' &&
            n.tag !== 'button',
        ) ||
        togglePlan.nodes.find(
          (n) =>
            n.id !== primarySwitch.id &&
            n.text &&
            n.text.trim() === String(defaultLabel).trim(),
        ) ||
        null;
      const checkedInitEntries = togglePlan.nodes
        .filter((n) => ['checkbox-input', 'checkbox', 'switch'].includes(n.kind))
        .map((n) =>
          n.id === primarySwitch.id
            ? `${JSON.stringify(n.id)}: checked !== undefined ? checked : defaultChecked`
            : `${JSON.stringify(n.id)}: ${n.ariaChecked === true}`,
        );
      const content = buildReactMeasuredContent(togglePlan, {
        disabledExpr: 'disabled',
        checkedMapInitExpr: `{ ${checkedInitEntries.join(', ')} }`,
        scopeIds: true,
        theme: true,
        switchStateStyles: true,
        ...(toggleLabelNode ? { contentById: { [toggleLabelNode.id]: 'label' } } : {}),
        checkedExpr: (node) => {
          const init = node.checked === true || node.ariaChecked === true;
          if (node.id === primarySwitch.id) {
            return `(checked !== undefined ? checked : (checkedMap[${JSON.stringify(node.id)}] ?? ${init}))`;
          }
          return `(checkedMap[${JSON.stringify(node.id)}] ?? ${init})`;
        },
        toggleCheckedCode: (node) => {
          if (node.id === primarySwitch.id) {
            return `toggleSwitch(${JSON.stringify(node.id)}, ${node.checked === true || node.ariaChecked === true})`;
          }
          const idJson = JSON.stringify(node.id);
          const init = node.checked === true || node.ariaChecked === true;
          return `setCheckedMap((prev) => ({ ...prev, ${idJson}: !(prev[${idJson}] ?? ${init}) }))`;
        },
      });
      const toggleImports = [
        'type CSSProperties',
        content.needsUseId ? 'useId' : '',
        content.needsUseState ? 'useState' : '',
      ].filter(Boolean).join(', ');
      return `import { ${toggleImports} } from 'react';
${framerImport}${cssImport}
export interface ${componentName}Props {
  checked?: boolean;
  defaultChecked?: boolean;
  onChange?: (checked: boolean) => void;
  label?: string;
  accentColor?: string;
  surfaceColor?: string;
  textColor?: string;
  disabled?: boolean;
  className?: string;
  style?: CSSProperties;
  time?: number;
  paused?: boolean;
}

const DEFAULT_ACCENT_COLOR = ${JSON.stringify(DEFAULT_ACCENT_COLOR)};
const DEFAULT_SURFACE_COLOR = ${JSON.stringify(DEFAULT_SURFACE_COLOR)};
const DEFAULT_TEXT_COLOR = ${JSON.stringify(DEFAULT_TEXT_COLOR)};
${content.styleMapCode}

export function ${componentName}({
  checked,
  defaultChecked = ${Boolean(primaryControl?.checked)},
  onChange,
  label = ${JSON.stringify(defaultLabel)},
  accentColor = DEFAULT_ACCENT_COLOR,
  surfaceColor = DEFAULT_SURFACE_COLOR,
  textColor = DEFAULT_TEXT_COLOR,
  disabled = false,
  className = '',
  style,
}: ${componentName}Props) {
${content.hooksCode}
  const measuredInner = ${content.jsx};

  const toggleSwitch = (id: string, fallback: boolean) => {
    if (disabled) return;
    const current = checked !== undefined ? checked : (checkedMap[id] ?? fallback);
    const next = !current;
    if (checked === undefined) setCheckedMap((prev) => ({ ...prev, [id]: next }));
    onChange?.(next);
  };

  const cssVars = {
    '--${cssPrefix}-accent': accentColor,
    '--${cssPrefix}-surface': surfaceColor,
    '--${cssPrefix}-text': textColor,
  } as CSSProperties;
  const themeStyle: CSSProperties = {
    ...(surfaceColor !== DEFAULT_SURFACE_COLOR ? { backgroundColor: surfaceColor, backgroundImage: 'none' } : {}),
    ...(textColor !== DEFAULT_TEXT_COLOR ? { color: textColor } : {}),
  };

  return (
    <div
      data-uui-target=""
      ${toggleLabelNode ? '' : 'aria-label={label}'}
      className={\`${cssPrefix} \${className}\`.trim()}
      style={{ ...cssVars, ...themeStyle, ...style }}
    >
      {measuredInner}
    </div>
  );
}

export default ${componentName};
${framerFooter}`;
    }
    return `import { type CSSProperties, useId, useState } from 'react';
${framerImport}${cssImport}
export interface ${componentName}Props {
  checked?: boolean;
  defaultChecked?: boolean;
  onChange?: (checked: boolean) => void;
  label?: string;
  accentColor?: string;
  surfaceColor?: string;
  textColor?: string;
  disabled?: boolean;
  className?: string;
  style?: CSSProperties;
  time?: number;
  paused?: boolean;
}

export function ${componentName}({
  checked,
  defaultChecked = ${Boolean(primaryControl?.checked)},
  onChange,
  label = ${JSON.stringify(defaultLabel)},
  accentColor = ${JSON.stringify(safeAccentColor)},
  surfaceColor = ${JSON.stringify(safeSurfaceBg)},
  textColor = ${JSON.stringify(safeTextColor)},
  disabled = false,
  className = '',
  style,
}: ${componentName}Props) {
  const labelId = useId();
  const [internalChecked, setInternalChecked] = useState<boolean>(defaultChecked);
  const isChecked = checked !== undefined ? checked : internalChecked;

  const toggle = () => {
    if (disabled) return;
    const next = !isChecked;
    if (checked === undefined) setInternalChecked(next);
    onChange?.(next);
  };

  const cssVars = {
    '--${cssPrefix}-accent': accentColor,
    '--${cssPrefix}-surface': surfaceColor,
    '--${cssPrefix}-text': textColor,
  } as CSSProperties;

  return (
    <div
      data-uui-target=""
      className={\`${cssPrefix} \${className}\`.trim()}
      style={{ ...cssVars, ...style }}
    >
      <button
        type="button"
        role="switch"
        aria-checked={isChecked}
        aria-labelledby={label ? labelId : undefined}
        disabled={disabled}
        className="${cssPrefix}__switch"
        onClick={toggle}
        onKeyDown={(e) => {
          if (e.key === ' ' || e.key === 'Enter') {
            e.preventDefault();
            toggle();
          }
        }}
      >
        <span aria-hidden="true" className="${cssPrefix}__thumb" />
      </button>
      {label && (
        <span id={labelId} className="${cssPrefix}__label">
          {label}
        </span>
      )}
    </div>
  );
}

export default ${componentName};
${framerFooter}`;
  }

  if (domKind === 'accordion') {
    const acc = extractAccordionData();
    const defaultExpanded = acc.expandedIndices;
    const allowMultipleDefault = acc.allowMultiple;
    return `import { type CSSProperties, type KeyboardEvent, useEffect, useId, useState } from 'react';
${framerImport}${cssImport}
export interface ${componentName}Item {
  title: string;
  content: string;
  indicator?: string;
}

export interface ${componentName}Props {
  items?: Array<${componentName}Item | string>;
  expanded?: number[];
  defaultExpanded?: number[];
  allowMultiple?: boolean;
  onToggle?: (index: number, openIndices: number[]) => void;
  onChange?: (openIndices: number[]) => void;
  accentColor?: string;
  surfaceColor?: string;
  textColor?: string;
  disabled?: boolean;
  className?: string;
  style?: CSSProperties;
  time?: number;
  paused?: boolean;
}

const DEFAULT_ITEMS: ${componentName}Item[] = ${JSON.stringify(acc.items)};
const DEFAULT_EXPANDED: number[] = ${JSON.stringify(defaultExpanded)};
const ITEM_STYLES: Array<CSSProperties | null> = ${JSON.stringify(acc.itemStyles)} as unknown as Array<CSSProperties | null>;
const TRIGGER_STYLES: CSSProperties[] = ${JSON.stringify(acc.triggerStyles)} as unknown as CSSProperties[];
const PANEL_STYLES: Array<CSSProperties | null> = ${JSON.stringify(acc.panelStyles)} as unknown as Array<CSSProperties | null>;
const INDICATOR_STYLES: Array<CSSProperties | null> = ${JSON.stringify(acc.indicatorStyles)} as unknown as Array<CSSProperties | null>;
const DEFAULT_INDICATOR_OPEN = ${JSON.stringify(acc.indicatorOpen)};
const DEFAULT_INDICATOR_CLOSED = ${JSON.stringify(acc.indicatorClosed)};
const DEFAULT_ACCENT_COLOR = ${JSON.stringify(DEFAULT_ACCENT_COLOR)};
const DEFAULT_SURFACE_COLOR = ${JSON.stringify(DEFAULT_SURFACE_COLOR)};
const DEFAULT_TEXT_COLOR = ${JSON.stringify(DEFAULT_TEXT_COLOR)};

export function ${componentName}({
  items = DEFAULT_ITEMS,
  expanded,
  defaultExpanded,
  allowMultiple = ${JSON.stringify(allowMultipleDefault)},
  onToggle,
  onChange,
  accentColor = DEFAULT_ACCENT_COLOR,
  surfaceColor = DEFAULT_SURFACE_COLOR,
  textColor = DEFAULT_TEXT_COLOR,
  disabled = false,
  className = '',
  style,
}: ${componentName}Props) {
  const rawUid = useId();
  const baseId = 'uui-' + String(rawUid).replace(/[^a-zA-Z0-9_-]/g, '');
  const normalized: ${componentName}Item[] = items.map((item) =>
    typeof item === 'string' ? { title: item, content: '' } : item,
  );
  const initialOpen = (): number[] => {
    const src = Array.isArray(expanded)
      ? expanded
      : Array.isArray(defaultExpanded)
        ? defaultExpanded
        : DEFAULT_EXPANDED;
    return [...new Set(src.filter((v) => Number.isInteger(v) && v >= 0 && v < normalized.length))];
  };
  const [internalOpen, setInternalOpen] = useState<number[]>(initialOpen);
  useEffect(() => {
    if (Array.isArray(expanded)) {
      setInternalOpen([...new Set(expanded.filter((v) => Number.isInteger(v) && v >= 0 && v < normalized.length))]);
    }
  }, [expanded, normalized.length]);
  const openIndices = internalOpen;

  const toggleIndex = (idx: number) => {
    if (disabled) return;
    let next: number[];
    if (allowMultiple) {
      next = openIndices.includes(idx)
        ? openIndices.filter((i) => i !== idx)
        : [...openIndices, idx].sort((a, b) => a - b);
    } else {
      next = openIndices.length === 1 && openIndices[0] === idx ? [] : [idx];
    }
    setInternalOpen(next);
    onToggle?.(idx, next);
    onChange?.(next);
  };

  const onTriggerKeyDown = (e: KeyboardEvent<HTMLButtonElement>, idx: number) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      toggleIndex(idx);
    }
  };

  const accentCustom = accentColor !== DEFAULT_ACCENT_COLOR;
  const surfaceCustom = surfaceColor !== DEFAULT_SURFACE_COLOR;
  const textCustom = textColor !== DEFAULT_TEXT_COLOR;
  const cssVars = {
    '--${cssPrefix}-accent': accentColor,
    '--${cssPrefix}-surface': surfaceColor,
    '--${cssPrefix}-text': textColor,
  } as CSSProperties;
  const themeStyle: CSSProperties = {
    ...(surfaceCustom ? { backgroundColor: surfaceColor, backgroundImage: 'none' } : {}),
    ...(textCustom ? { color: textColor } : {}),
  };

  return (
    <div
      data-uui-target=""
      className={\`${cssPrefix} \${className}\`.trim()}
      style={{ ...cssVars, ...themeStyle, ...style }}
    >
      {normalized.map((item, idx) => {
        const isOpen = openIndices.includes(idx);
        const triggerId = \`\${baseId}-trigger-\${idx}\`;
        const panelId = \`\${baseId}-panel-\${idx}\`;
        const itemBase = ITEM_STYLES.length ? ITEM_STYLES[Math.min(idx, ITEM_STYLES.length - 1)] : null;
        const itemStyle: CSSProperties | undefined = itemBase
          ? { ...itemBase, ...(surfaceCustom ? { backgroundColor: surfaceColor, backgroundImage: 'none' } : {}) }
          : undefined;
        const triggerStyle = TRIGGER_STYLES.length
          ? {
              ...TRIGGER_STYLES[Math.min(idx, TRIGGER_STYLES.length - 1)],
              ...(textCustom ? { color: textColor } : {}),
            }
          : undefined;
        const panelBase = PANEL_STYLES.length ? PANEL_STYLES[Math.min(idx, PANEL_STYLES.length - 1)] : null;
        const panelStyle: CSSProperties | undefined = panelBase
          ? { ...panelBase, ...(textCustom ? { color: textColor } : {}) }
          : undefined;
        const indicatorBase = INDICATOR_STYLES.length ? INDICATOR_STYLES[Math.min(idx, INDICATOR_STYLES.length - 1)] : null;
        const indicatorStyle: CSSProperties = {
          ...(indicatorBase || {}),
          ...(accentCustom ? { color: accentColor } : {}),
        };
        const indicatorChar =
          typeof item.indicator === 'string' && item.indicator.length > 0
            ? item.indicator
            : isOpen
              ? DEFAULT_INDICATOR_OPEN
              : DEFAULT_INDICATOR_CLOSED;
        return (
          <div key={\`\${idx}-\${item.title}\`} className="${cssPrefix}__item" style={itemStyle}>
            <button
              id={triggerId}
              type="button"
              aria-expanded={isOpen}
              aria-controls={panelId}
              disabled={disabled}
              className="${cssPrefix}__trigger"
              style={triggerStyle}
              onClick={() => toggleIndex(idx)}
              onKeyDown={(e) => onTriggerKeyDown(e, idx)}
            >
              <span>{item.title}</span>
              <span aria-hidden="true" className="${cssPrefix}__chevron" style={indicatorStyle}>
                {indicatorChar}
              </span>
            </button>
            {isOpen && (
              <div id={panelId} role="region" aria-labelledby={triggerId} className="${cssPrefix}__panel" style={panelStyle}>
                {item.content}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

export default ${componentName};
${framerFooter}`;
  }

  if (domKind === 'slider') {
    const defaultLabel = primaryControl?.labels?.[0] || slots.title || 'Value';
    const percentText = measuredNodes.find((n) => /^\d+(?:\.\d+)?%$/.test(n.text))?.text || '';
    const sliderUnit = percentText ? '%' : '';
    const sliderDefault =
      primaryControl?.value !== undefined && Number.isFinite(Number(primaryControl.value))
        ? Number(primaryControl.value)
        : percentText
          ? Number.parseFloat(percentText)
          : 50;
    const sliderMin = primaryControl?.min !== null && primaryControl?.min !== undefined && Number.isFinite(Number(primaryControl.min)) ? Number(primaryControl.min) : 0;
    const sliderMax = primaryControl?.max !== null && primaryControl?.max !== undefined && Number.isFinite(Number(primaryControl.max)) ? Number(primaryControl.max) : 100;
    const sliderStep = primaryControl?.step !== null && primaryControl?.step !== undefined && Number(primaryControl.step) > 0 ? Number(primaryControl.step) : 1;
    const sliderLabelNode =
      measuredNodes.find((n) => n.text === defaultLabel) ||
      measuredNodes.find((n) => n.text && !/^\d+(?:\.\d+)?%$/.test(n.text));
    const sliderValueNode = percentText ? measuredNodes.find((n) => n.text === percentText) : null;
    const sliderStyleConst = `const SLIDER_LABEL_STYLE: CSSProperties = ${JSON.stringify(sliderLabelNode?.styles || {})} as unknown as CSSProperties;
const SLIDER_VALUE_STYLE: CSSProperties = ${JSON.stringify(sliderValueNode?.styles || {})} as unknown as CSSProperties;
`;
    return `import { type CSSProperties, useEffect, useRef, useState } from 'react';
${framerImport}${cssImport}
export interface ${componentName}Props {
  value?: number;
  defaultValue?: number;
  min?: number;
  max?: number;
  step?: number;
  onChange?: (value: number) => void;
  label?: string;
  accentColor?: string;
  surfaceColor?: string;
  textColor?: string;
  disabled?: boolean;
  className?: string;
  style?: CSSProperties;
  time?: number;
  paused?: boolean;
}

${sliderStyleConst}
export function ${componentName}({
  value,
  defaultValue = ${Number.isFinite(sliderDefault) ? sliderDefault : 50},
  min = ${sliderMin},
  max = ${sliderMax},
  step = ${sliderStep},
  onChange,
  label = ${JSON.stringify(defaultLabel)},
  accentColor = ${JSON.stringify(safeAccentColor)},
  surfaceColor = ${JSON.stringify(safeSurfaceBg)},
  textColor = ${JSON.stringify(safeTextColor)},
  disabled = false,
  className = '',
  style,
}: ${componentName}Props) {
  const trackRef = useRef<HTMLDivElement>(null);
  const [internalVal, setInternalVal] = useState<number>(value !== undefined ? Number(value) : defaultValue);
  useEffect(() => {
    if (value !== undefined && Number.isFinite(Number(value))) setInternalVal(Number(value));
  }, [value]);
  const current = Math.max(min, Math.min(max, internalVal));
  const pct = max > min ? ((current - min) / (max - min)) * 100 : 0;

  const commit = (raw: number) => {
    if (disabled) return;
    const stepped = Math.round((raw - min) / Math.max(1e-6, step)) * step + min;
    const clamped = Math.max(min, Math.min(max, Number(stepped.toFixed(4))));
    setInternalVal(clamped);
    onChange?.(clamped);
  };

  const updateFromClientX = (clientX: number) => {
    const el = trackRef.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (clientX - r.left) / Math.max(1, r.width)));
    commit(min + ratio * (max - min));
  };

  const cssVars = {
    '--${cssPrefix}-accent': accentColor,
    '--${cssPrefix}-surface': surfaceColor,
    '--${cssPrefix}-text': textColor,
  } as CSSProperties;
  const themeStyle: CSSProperties = {
    ...(surfaceColor !== ${JSON.stringify(safeSurfaceBg)} ? { backgroundColor: surfaceColor, backgroundImage: 'none' } : {}),
    ...(textColor !== ${JSON.stringify(safeTextColor)} ? { color: textColor } : {}),
  };

  return (
    <div
      data-uui-target=""
      className={\`${cssPrefix} \${className}\`.trim()}
      style={{ ...cssVars, ...themeStyle, ...style }}
    >
      <div className="${cssPrefix}__header">
        <span style={SLIDER_LABEL_STYLE}>{label}</span>
        <span style={SLIDER_VALUE_STYLE}>{\`\${current}${sliderUnit}\`}</span>
      </div>
      <div
        ref={trackRef}
        className="${cssPrefix}__track"
        onPointerDown={(e) => {
          if (disabled) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          updateFromClientX(e.clientX);
        }}
        onPointerMove={(e) => {
          if (disabled || !e.currentTarget.hasPointerCapture(e.pointerId)) return;
          updateFromClientX(e.clientX);
        }}
      >
        <div className="${cssPrefix}__fill" style={{ width: \`\${pct}%\` }} />
        <div
          role="slider"
          aria-label={label}
          aria-valuemin={min}
          aria-valuemax={max}
          aria-valuenow={current}
          aria-disabled={disabled}
          tabIndex={disabled ? -1 : 0}
          className="${cssPrefix}__thumb"
          style={{ left: \`\${pct}%\` }}
          onKeyDown={(e) => {
            if (disabled) return;
            if (e.key === 'ArrowRight' || e.key === 'ArrowUp') {
              e.preventDefault();
              commit(current + step);
            } else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') {
              e.preventDefault();
              commit(current - step);
            } else if (e.key === 'Home') {
              e.preventDefault();
              commit(min);
            } else if (e.key === 'End') {
              e.preventDefault();
              commit(max);
            }
          }}
        />
      </div>
    </div>
  );
}

export default ${componentName};
${framerFooter}`;
  }

  // General semantic DOM / Button / CSS Backdrop
  const isButtonRoot =
    structure.rootTag === 'button' ||
    structure.role === 'button' ||
    (domKind === 'button' && measuredNodePlan.nodes.length === 0);
  const allowedGeneralRootTags = new Set(['div', 'section', 'article', 'nav', 'header', 'footer', 'main', 'aside', 'form', 'fieldset']);
  const rawGeneralRootTag = String(structure.rootTag || 'div').toLowerCase();
  const generalRootTag = allowedGeneralRootTags.has(rawGeneralRootTag) ? rawGeneralRootTag : 'div';
  const defaultTitle = slots.title || componentName;
  const defaultSubtitle = slots.subtitle || '';
  const generalTextNodes = measuredNodePlan.nodes.filter((n) => n.text && !n.inputType && !n.svg);
  const titleNode =
    generalTextNodes.find((n) => n.text === defaultTitle) ||
    (slots.title ? generalTextNodes.find((n) => n.text === slots.title) : null) ||
    null;
  const subtitleText = defaultSubtitle || (slots.subtitle ? String(slots.subtitle) : '');
  const subtitleNode = subtitleText
    ? generalTextNodes.find((n) => n.id !== titleNode?.id && n.text === subtitleText) || null
    : null;
  const generalButtonOrder = measuredNodePlan.nodes
    .filter((n) => n.kind === 'button' || n.tag === 'button')
    .map((n) => n.id);
  const usesOnSubmit =
    generalRootTag === 'form' ||
    measuredNodePlan.nodes.some((n) => n.tag === 'form') ||
    (isButtonRoot && structure.rootTag === 'form');
  const measuredContent =
    measuredNodePlan.nodes.length > 0
      ? buildReactMeasuredContent(measuredNodePlan, {
          disabledExpr: 'disabled',
          scopeIds: true,
          theme: true,
          hasOnSubmit: usesOnSubmit,
          contentById: {
            ...(titleNode ? { [titleNode.id]: 'title' } : {}),
            ...(subtitleNode ? { [subtitleNode.id]: 'subtitle' } : {}),
          },
          buttonClickCode: (node) => {
            if (node.kind !== 'button' && node.tag !== 'button') return '';
            const idx = generalButtonOrder.indexOf(node.id);
            return `onClick?.(${idx}, ${JSON.stringify(node.text || '')}); onAction?.();`;
          },
        })
      : null;
  const hasMeasuredContent = Boolean(measuredContent);
  const pointerEnabled = pointerEffectKind !== 'none';
  const usesTitle = !hasMeasuredContent || Boolean(titleNode);
  const usesSubtitle = !hasMeasuredContent || Boolean(subtitleNode);
  const importNames = ['type CSSProperties', 'type ReactNode'];
  if (measuredContent?.needsUseState || pointerEnabled) importNames.push('useState');
  if (measuredContent?.needsUseId) importNames.push('useId');
  if (pointerEnabled) importNames.push('useEffect');
  const reactImport = `import { ${importNames.join(', ')} } from 'react';`;
  const constantLines = [
    usesTitle ? `const DEFAULT_TITLE = ${JSON.stringify(defaultTitle)};` : '',
    usesSubtitle ? `const DEFAULT_SUBTITLE = ${JSON.stringify(defaultSubtitle)};` : '',
    `const DEFAULT_ACCENT_COLOR = ${JSON.stringify(DEFAULT_ACCENT_COLOR)};`,
    `const DEFAULT_SURFACE_COLOR = ${JSON.stringify(DEFAULT_SURFACE_COLOR)};`,
    `const DEFAULT_TEXT_COLOR = ${JSON.stringify(DEFAULT_TEXT_COLOR)};`,
    pointerEnabled ? `const DEFAULT_TILT_DEGREES = ${defaultTiltDegrees};` : '',
    measuredContent ? measuredContent.styleMapCode : '',
  ].filter(Boolean);
  const measuredConstants = `${constantLines.join('\n')}\n`;
  const destructureLines = [
    usesTitle ? '  title = DEFAULT_TITLE,' : '',
    usesSubtitle ? '  subtitle = DEFAULT_SUBTITLE,' : '',
    '  accentColor = DEFAULT_ACCENT_COLOR,',
    '  surfaceColor = DEFAULT_SURFACE_COLOR,',
    '  textColor = DEFAULT_TEXT_COLOR,',
    '  interactive = true,',
    '  disabled = false,',
    '  onClick,',
    '  onAction,',
    usesOnSubmit ? '  onSubmit,' : '',
    pointerEnabled ? '  tiltDegrees = DEFAULT_TILT_DEGREES,' : '',
    pointerEnabled ? '  magnetStrength = 1,' : '',
    pointerEnabled ? '  reducedMotion,' : '',
    '  children,',
    "  className = '',",
    '  style,',
  ].filter(Boolean);
  const propsDestructure = destructureLines.join('\n');
  const innerBlock = hasMeasuredContent
    ? `${measuredContent.hooksCode}
  const measuredInner = ${measuredContent.jsx};
  const inner = children ?? measuredInner;`
    : isButtonRoot
      ? `  const fallbackInner = (
    <>
      {title}
      {subtitle && <div className="${cssPrefix}__subtitle">{subtitle}</div>}
    </>
  );
  const inner = children ?? fallbackInner;`
      : `  const fallbackInner = (
    <>
      <span aria-hidden="true" className="${cssPrefix}__accent-bar" />
      {title && <div className="${cssPrefix}__title">{title}</div>}
      {subtitle && <div className="${cssPrefix}__subtitle">{subtitle}</div>}
    </>
  );
  const inner = children ?? fallbackInner;`;
  const pointerHooks = pointerEnabled
    ? `  const POINTER_EFFECT: string = ${JSON.stringify(pointerEffectKind)};
  const TILT_DIR_X = ${tiltDirXDefault};
  const TILT_DIR_Y = ${tiltDirYDefault};
  const MAGNET_RANGE_X = ${magnetRangeXDefault};
  const MAGNET_RANGE_Y = ${magnetRangeYDefault};
  const MAGNET_DIR_X = ${magnetDirXDefault};
  const MAGNET_DIR_Y = ${magnetDirYDefault};
  const [pointerTransform, setPointerTransform] = useState<string>('none');
  const [prefersReducedMotion, setPrefersReducedMotion] = useState<boolean>(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(prefers-reduced-motion: reduce)').matches
      : false,
  );
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const onChange = () => setPrefersReducedMotion(mq.matches);
    mq.addEventListener?.('change', onChange);
    return () => mq.removeEventListener?.('change', onChange);
  }, []);
  const isReducedMotion = reducedMotion ?? prefersReducedMotion;
  const handlePointerMove = (e: { clientX: number; clientY: number; currentTarget: EventTarget & Element }) => {
    if (!interactive || disabled || isReducedMotion || POINTER_EFFECT === 'none') return;
    const r = e.currentTarget.getBoundingClientRect();
    const nx = (e.clientX - r.left) / Math.max(1, r.width) - 0.5;
    const ny = (e.clientY - r.top) / Math.max(1, r.height) - 0.5;
    if (POINTER_EFFECT === 'tilt') {
      const rotY = nx * 2 * Number(tiltDegrees) * (TILT_DIR_X || 1);
      const rotX = ny * 2 * Number(tiltDegrees) * (TILT_DIR_Y || -1);
      setPointerTransform(\`perspective(700px) rotateX(\${rotX.toFixed(2)}deg) rotateY(\${rotY.toFixed(2)}deg)\`);
    } else if (POINTER_EFFECT === 'magnetic') {
      const dx = nx * MAGNET_RANGE_X * Number(magnetStrength) * (MAGNET_DIR_X || 1);
      const dy = ny * MAGNET_RANGE_Y * Number(magnetStrength) * (MAGNET_DIR_Y || 1);
      setPointerTransform(\`translate3d(\${dx.toFixed(2)}px, \${dy.toFixed(2)}px, 0)\`);
    }
  };
  const handlePointerLeave = () => {
    if (POINTER_EFFECT !== 'none') setPointerTransform('none');
  };`
    : '';
  const pointerHandlersJsx = pointerEnabled
    ? `\n      onPointerMove={handlePointerMove}\n      onPointerLeave={handlePointerLeave}`
    : '';
  const rootTransformStyle = pointerEnabled ? 'transform: pointerTransform, ' : '';
  const rootRoleAttr = structure.role
    ? `role={${JSON.stringify(structure.role)}}`
    : `role={interactive && onClick ? 'button' : undefined}`;
  const rootAriaLabelAttr = structure.ariaLabel
    ? `aria-label={${JSON.stringify(structure.ariaLabel)}}`
    : '';
  const rootFormAttrs =
    generalRootTag === 'form'
      ? `\n      onSubmit={(e) => {\n        e.preventDefault();\n        const fd = new FormData(e.currentTarget);\n        const vals: Record<string, string> = {};\n        fd.forEach((v, k) => {\n          vals[k] = String(v);\n        });\n        onSubmit?.(vals);\n      }}`
      : '';
  const buttonFormAttrs =
    isButtonRoot && structure.rootTag === 'form'
      ? `\n        onSubmit={(e) => {\n          e.preventDefault();\n          const fd = new FormData(e.currentTarget);\n          const vals: Record<string, string> = {};\n          fd.forEach((v, k) => {\n            vals[k] = String(v);\n          });\n          onSubmit?.(vals);\n        }}`
      : '';

  return `${reactImport}
${framerImport}${cssImport}
export interface ${componentName}Props {
  title?: string;
  subtitle?: string;
  accentColor?: string;
  surfaceColor?: string;
  textColor?: string;
  interactive?: boolean;
  disabled?: boolean;
  onClick?: (index?: number, label?: string) => void;
  onAction?: () => void;
  onSubmit?: (values: Record<string, string>) => void;
  tiltDegrees?: number;
  magnetStrength?: number;
  reducedMotion?: boolean;
  children?: ReactNode;
  className?: string;
  style?: CSSProperties;
  time?: number;
  paused?: boolean;
}

${measuredConstants}
export function ${componentName}({
${propsDestructure}
}: ${componentName}Props) {
  const cssVars = {
    '--${cssPrefix}-accent': accentColor,
    '--${cssPrefix}-surface': surfaceColor,
    '--${cssPrefix}-text': textColor,
  } as CSSProperties;
  const accentCustom = accentColor !== DEFAULT_ACCENT_COLOR;
  const surfaceCustom = surfaceColor !== DEFAULT_SURFACE_COLOR;
  const textCustom = textColor !== DEFAULT_TEXT_COLOR;
  const themeStyle: CSSProperties = {
    ...(surfaceCustom ? { backgroundColor: surfaceColor, backgroundImage: 'none' } : {}),
    ...(textCustom ? { color: textColor } : {}),
    ...(${isButtonRoot ? 'true' : 'false'} && accentCustom
      ? { backgroundColor: accentColor, backgroundImage: 'none', borderColor: accentColor }
      : {}),
  };
${pointerHooks}

  const classes = \`${cssPrefix} \${interactive ? '${cssPrefix}--interactive' : ''} \${className}\`.trim();

${innerBlock}

  if (${isButtonRoot ? 'true' : 'false'}) {
    return (
      <button
        type="button"
        data-uui-target=""
        ${rootAriaLabelAttr}
        disabled={disabled}
        onClick={() => {
          if (disabled) return;
          onClick?.();
          onAction?.();
        }}${pointerHandlersJsx}
        className={classes}
        style={{ ...cssVars, ...themeStyle, ${rootTransformStyle}...style }}
      >
        {inner}
      </button>
    );
  }

  return (
    <${generalRootTag}
      data-uui-target=""
      ${rootRoleAttr}
      ${rootAriaLabelAttr}
      tabIndex={interactive && onClick && !disabled ? 0 : undefined}
      onClick={() => {
        if (!interactive || disabled) return;
        onClick?.();
        onAction?.();
      }}${rootFormAttrs}${pointerHandlersJsx}
      onKeyDown={(e) => {
        if (interactive && !disabled && onClick && (e.key === 'Enter' || e.key === ' ')) {
          e.preventDefault();
          onClick();
        }
      }}
      className={classes}
      style={{ ...cssVars, ...themeStyle, ${rootTransformStyle}...style }}
    >
      {inner}
    </${generalRootTag}>
  );
}

export default ${componentName};
${framerFooter}`;
}

function buildReactKineticDom(withFramer) {
  const cssImport = withFramer ? '' : `import './${componentName}.css';\n`;
  const framerImport = withFramer ? `import { addPropertyControls, ControlType } from 'framer';\n` : '';
  const framerFooter = withFramer ? buildFramerControlsBlock() : '';

  if (hasMeasuredDomCssMotion && measuredNodePlan.nodes.length > 0) {
    const content = buildReactMeasuredContent(measuredNodePlan, {
      timeAware: true,
      pausedExpr: 'paused',
    });
    const kineticImportParts = ['type CSSProperties', 'type ReactNode'];
    if (content.needsUseState) kineticImportParts.unshift('useState');
    if (content.needsUseId) kineticImportParts.push('useId');
    const reactImport = `import { ${kineticImportParts.join(', ')} } from 'react';`;
    const timeParamLine = content.hasAnimated ? `  time,\n` : '';
    return `${reactImport}
${framerImport}${cssImport}
export interface ${componentName}Props {
  width?: number;
  height?: number;
  time?: number;
  paused?: boolean;
  loop?: boolean;
  stiffness?: number;
  damping?: number;
  durationMs?: number;
  accentColor?: string;
  backgroundColor?: string;
  reducedMotion?: boolean;
  className?: string;
  style?: CSSProperties;
  children?: ReactNode;
}

${content.styleMapCode}

export function ${componentName}({
  width = ${stageWidth},
  height = ${stageHeight},
${timeParamLine}  paused = false,
  backgroundColor = ${JSON.stringify(safeSurfaceBg)},
  className = '',
  style,
}: ${componentName}Props) {
${content.hooksCode}
  const measuredInner = ${content.jsx};

  return (
    <div
      data-uui-target=""
      data-uui-paused={paused ? 'true' : undefined}
      className={\`${cssPrefix} \${className}\`.trim()}
      style={{ width, height, backgroundColor, ...style }}
    >
      {measuredInner}
    </div>
  );
}

export default ${componentName};
${framerFooter}`;
  }

  return `import { type CSSProperties, type ReactNode, useEffect, useRef, useState } from 'react';
${framerImport}${cssImport}
export interface ${componentName}Props {
  width?: number;
  height?: number;
  time?: number;
  paused?: boolean;
  loop?: boolean;
  stiffness?: number;
  damping?: number;
  durationMs?: number;
  accentColor?: string;
  backgroundColor?: string;
  reducedMotion?: boolean;
  className?: string;
  style?: CSSProperties;
  children?: ReactNode;
}

interface TrajectoryKeyframe {
  t: number;
  x: number;
  y: number;
  w: number;
  h: number;
  opacity: number;
  scale: number;
  rotationDeg?: number;
}

interface RotationalMotionSpec {
  is_rotational: boolean;
  shape: string;
  angular_vel_deg_s: number;
  direction: number;
  start_angle_deg: number;
  arc_sweep_deg: number;
  outer_radius: number;
  inner_radius: number;
  stroke_width: number;
  ring_color: string;
  track_color: string | null;
  center_x: number;
  center_y: number;
  cycle_duration_s: number;
  loop: boolean;
  total_rotation_deg: number;
}

interface TrajectorySpec {
  id: string;
  label: string;
  color: string;
  shape: 'pill' | 'rect' | 'circle' | 'spinner-arc';
  width: number;
  height: number;
  borderRadius: number;
  startX: number;
  startY: number;
  endX: number;
  endY: number;
  keyframes: TrajectoryKeyframe[];
  rotationalMotion?: RotationalMotionSpec;
}

const DEFAULT_STIFFNESS = ${k.stiffness};
const DEFAULT_DAMPING = ${k.damping};
const DEFAULT_MASS = ${k.mass || 1};
const DEFAULT_DURATION_MS = ${defaultDurationMs};
const TRAJECTORIES: TrajectorySpec[] = ${JSON.stringify(trajectories)};

function evalSpring(tSec: number, stiffness: number, damping: number, mass: number): number {
  if (tSec <= 0) return 0;
  const kVal = Math.max(1, stiffness);
  const cVal = Math.max(0.1, damping);
  const mVal = Math.max(0.05, mass);
  const w0 = Math.sqrt(kVal / mVal);
  const zeta = cVal / (2 * Math.sqrt(kVal * mVal));

  if (zeta < 0.999) {
    const wd = w0 * Math.sqrt(1 - zeta * zeta);
    const env = Math.exp(-zeta * w0 * tSec);
    return 1 - env * (Math.cos(wd * tSec) + (zeta / Math.sqrt(1 - zeta * zeta)) * Math.sin(wd * tSec));
  }
  if (zeta <= 1.001) {
    return 1 - Math.exp(-w0 * tSec) * (1 + w0 * tSec);
  }
  const s = Math.sqrt(zeta * zeta - 1);
  const r1 = -w0 * (zeta - s);
  const r2 = -w0 * (zeta + s);
  return 1 - (r2 * Math.exp(r1 * tSec) - r1 * Math.exp(r2 * tSec)) / (r2 - r1);
}

function sampleTrajectory(
  tr: TrajectorySpec,
  tSec: number,
  durationSec: number,
  stiffness: number,
  damping: number,
  useSpringOverride: boolean,
): { x: number; y: number; w: number; h: number; opacity: number; scale: number; rotationDeg: number } {
  const kfs = tr.keyframes;
  const hasRotKeyframes = kfs.some((kf) => typeof kf.rotationDeg === 'number');
  const rm = tr.rotationalMotion;
  if (!useSpringOverride && kfs.length >= 2) {
    const tFirst = kfs[0].t;
    const tLast = kfs[kfs.length - 1].t;
    const span = Math.max(1e-4, tLast - tFirst);
    const normT = Math.max(0, Math.min(1, tSec / Math.max(0.05, durationSec)));
    const targetT = tFirst + normT * span;
    let hi = 1;
    while (hi < kfs.length - 1 && kfs[hi].t < targetT) hi++;
    const a = kfs[hi - 1];
    const b = kfs[hi];
    const seg = Math.max(1e-5, b.t - a.t);
    const u = Math.max(0, Math.min(1, (targetT - a.t) / seg));
    let rotationDeg = 0;
    if (hasRotKeyframes) {
      const ra = typeof a.rotationDeg === 'number' ? a.rotationDeg : 0;
      const rb = typeof b.rotationDeg === 'number' ? b.rotationDeg : 0;
      rotationDeg = ra + (rb - ra) * u;
    } else if (rm) {
      rotationDeg = rm.angular_vel_deg_s * tSec * (rm.direction >= 0 ? 1 : -1);
    }
    return {
      x: a.x + (b.x - a.x) * u,
      y: a.y + (b.y - a.y) * u,
      w: a.w + (b.w - a.w) * u,
      h: a.h + (b.h - a.h) * u,
      opacity: a.opacity + (b.opacity - a.opacity) * u,
      scale: a.scale + (b.scale - a.scale) * u,
      rotationDeg,
    };
  }
  const p = evalSpring(tSec, stiffness, damping, DEFAULT_MASS);
  return {
    x: tr.startX + (tr.endX - tr.startX) * p,
    y: tr.startY + (tr.endY - tr.startY) * p,
    w: tr.width,
    h: tr.height,
    opacity: 1,
    scale: 1,
    rotationDeg: rm ? rm.angular_vel_deg_s * tSec * (rm.direction >= 0 ? 1 : -1) : 0,
  };
}

export function ${componentName}({
  width = ${stageWidth},
  height = ${stageHeight},
  time,
  paused = false,
  loop = ${Boolean(k.loop)},
  stiffness = DEFAULT_STIFFNESS,
  damping = DEFAULT_DAMPING,
  durationMs = DEFAULT_DURATION_MS,
  accentColor = ${JSON.stringify(trajectories[0]?.color || safeAccentColor)},
  backgroundColor = ${JSON.stringify(safeBg)},
  reducedMotion,
  className = '',
  style,
  children,
}: ${componentName}Props) {
  const [prefersReduced, setPrefersReduced] = useState<boolean>(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(prefers-reduced-motion: reduce)').matches
      : false,
  );
  const isReduced = reducedMotion ?? prefersReduced;
  const itemRefs = useRef<Array<HTMLDivElement | null>>([]);
  const elapsedRef = useRef<number>(0);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const onChange = () => setPrefersReduced(mq.matches);
    mq.addEventListener?.('change', onChange);
    return () => mq.removeEventListener?.('change', onChange);
  }, []);

  const applyFrame = (rawSec: number) => {
    const durSec = Math.max(0.05, durationMs / 1000);
    const localSec = isReduced
      ? durSec
      : loop
        ? ((rawSec % durSec) + durSec) % durSec
        : Math.max(0, Math.min(durSec, rawSec));
    const useSpringOverride =
      Math.abs(stiffness - DEFAULT_STIFFNESS) > 0.5 || Math.abs(damping - DEFAULT_DAMPING) > 0.5;

    for (let i = 0; i < TRAJECTORIES.length; i++) {
      const el = itemRefs.current[i];
      if (!el) continue;
      const tr = TRAJECTORIES[i];
      const sample = sampleTrajectory(tr, localSec, durSec, stiffness, damping, useSpringOverride);
      el.style.width = \`\${sample.w.toFixed(2)}px\`;
      el.style.height = \`\${sample.h.toFixed(2)}px\`;
      el.style.opacity = String(sample.opacity.toFixed(3));
      el.style.transform = \`translate3d(\${sample.x.toFixed(2)}px, \${sample.y.toFixed(2)}px, 0) scale(\${sample.scale.toFixed(3)})\`;
      const rm = tr.rotationalMotion;
      if (rm) {
        const arc = el.querySelector('[data-uui-arc]') as SVGCircleElement | null;
        if (arc) {
          const c = Math.max(1, Math.max(tr.width, tr.height) / 2);
          const angle = rm.start_angle_deg + sample.rotationDeg - rm.arc_sweep_deg / 2;
          arc.setAttribute('transform', \`rotate(\${angle.toFixed(2)} \${c.toFixed(2)} \${c.toFixed(2)})\`);
        }
      }
    }
  };

  useEffect(() => {
    if (time !== undefined) {
      elapsedRef.current = time;
      applyFrame(time);
      return;
    }
    if (isReduced || paused) {
      applyFrame(isReduced ? durationMs / 1000 : elapsedRef.current);
      return;
    }

    let raf = 0;
    let last = performance.now();
    const tick = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      elapsedRef.current += dt;
      applyFrame(elapsedRef.current);
      raf = requestAnimationFrame(tick);
    };
    applyFrame(elapsedRef.current);
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [time, paused, loop, stiffness, damping, durationMs, isReduced]);

  return (
    <div
      data-uui-target=""
      className={\`${cssPrefix} \${className}\`.trim()}
      style={{
        width,
        height,
        background: backgroundColor,
        ...style,
      }}
    >
      {TRAJECTORIES.map((tr, idx) => {
        const rm = tr.rotationalMotion;
        if (tr.shape === 'spinner-arc' && rm) {
          const size = Math.max(8, Math.max(tr.width, tr.height));
          const c = size / 2;
          const rMid = Math.max(1, (rm.outer_radius + rm.inner_radius) / 2);
          const trackWidth = Math.max(1.5, rm.stroke_width * 0.18);
          const trackRadius = Math.max(trackWidth, rm.outer_radius - rm.stroke_width * 0.28);
          const circumference = 2 * Math.PI * rMid;
          const sweep = Math.max(0, Math.min(360, rm.arc_sweep_deg));
          const arcLen = circumference * (sweep / 360);
          const startRotation = rm.start_angle_deg - sweep / 2;
          return (
            <div
              key={tr.id}
              ref={(el) => {
                itemRefs.current[idx] = el;
              }}
              className="${cssPrefix}__item"
              style={{
                width: tr.width,
                height: tr.height,
                borderRadius: 0,
                background: 'transparent',
                boxShadow: 'none',
                transform: \`translate3d(\${tr.startX}px, \${tr.startY}px, 0)\`,
              }}
            >
              <svg
                width={size}
                height={size}
                viewBox={\`0 0 \${size} \${size}\`}
                style={{ display: 'block', overflow: 'visible' }}
                aria-hidden="true"
              >
                {rm.track_color ? (
                  <circle
                    cx={c}
                    cy={c}
                    r={trackRadius}
                    fill="none"
                    stroke={rm.track_color}
                    strokeWidth={trackWidth}
                  />
                ) : null}
                <circle
                  data-uui-arc="true"
                  cx={c}
                  cy={c}
                  r={rMid}
                  fill="none"
                  stroke={idx === 0 ? accentColor : rm.ring_color}
                  strokeWidth={rm.stroke_width}
                  strokeLinecap="round"
                  strokeDasharray={circumference}
                  strokeDashoffset={Math.max(0, circumference - arcLen)}
                  transform={\`rotate(\${startRotation.toFixed(2)} \${c.toFixed(2)} \${c.toFixed(2)})\`}
                />
              </svg>
            </div>
          );
        }
        return (
          <div
            key={tr.id}
            ref={(el) => {
              itemRefs.current[idx] = el;
            }}
            className="${cssPrefix}__item"
            style={{
              width: tr.width,
              height: tr.height,
              borderRadius: tr.borderRadius,
              background: idx === 0 ? accentColor : tr.color,
              transform: \`translate3d(\${tr.startX}px, \${tr.startY}px, 0)\`,
            }}
          >
            {${isVideoMotionStage ? 'null' : 'idx === 0 && tr.label ? tr.label : null'}}
          </div>
        );
      })}
      {children ? <div className="${cssPrefix}__slot">{children}</div> : null}
    </div>
  );
}

export default ${componentName};
${framerFooter}`;
}

function buildReactSvgGlass(withFramer) {
  const cssImport = withFramer ? '' : `import './${componentName}.css';\n`;
  const framerImport = withFramer ? `import { addPropertyControls, ControlType } from 'framer';\n` : '';
  const framerFooter = withFramer ? buildFramerControlsBlock() : '';
  const svgMeasured =
    measuredNodePlan.nodes.length > 0
      ? buildReactMeasuredContent(measuredNodePlan, { disabledExpr: 'false' })
      : null;
  const svgHasMeasured = Boolean(svgMeasured);
  const svgMeasuredConst = svgMeasured ? `${svgMeasured.styleMapCode}\n` : '';
  const svgTitleSubProps = svgHasMeasured
    ? ''
    : `  title = ${JSON.stringify(slots.title || '')},
  subtitle = ${JSON.stringify(slots.subtitle || '')},
`;
  const svgInnerBlock = svgHasMeasured
    ? `${svgMeasured.hooksCode}
  const measuredInner = ${svgMeasured.jsx};`
    : '';
  const svgContentExpr = svgHasMeasured
    ? `{children ?? measuredInner}`
    : `{children ?? (
          <>
            {title && <div className="${cssPrefix}__title">{title}</div>}
            {subtitle && <div className="${cssPrefix}__subtitle">{subtitle}</div>}
          </>
        )}`;
  const svgBackdropChain = safeBackdropFilter
    ? /url\s*\(/i.test(safeBackdropFilter)
      ? safeBackdropFilter.replace(/url\(\s*['"]?#[^)]*\)/gi, '__UUI_FILTER__')
      : `__UUI_FILTER__ ${safeBackdropFilter}`
    : '__UUI_FILTER__ saturate(1.25)';

  return `import { type CSSProperties, type ReactNode, useEffect, useId, useRef, useState } from 'react';
${framerImport}${cssImport}
export interface ${componentName}Props {
  width?: number;
  height?: number;
  radius?: number;
  bevelWidth?: number;
  displacementScale?: number;
  tiltDegrees?: number;
  draggable?: boolean;
  interactive?: boolean;
  reducedMotion?: boolean;
  title?: string;
  subtitle?: string;
  time?: number;
  paused?: boolean;
  className?: string;
  style?: CSSProperties;
  children?: ReactNode;
}

${svgMeasuredConst}function generateNormalMapUrl(w: number, h: number, radius: number, bevel: number, bevelExp: number): string {
  if (typeof document === 'undefined') return '';
  const cw = Math.max(32, Math.round(w));
  const ch = Math.max(32, Math.round(h));
  const canvas = document.createElement('canvas');
  canvas.width = cw;
  canvas.height = ch;
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';

  const img = ctx.createImageData(cw, ch);
  const hx = cw / 2;
  const hy = ch / 2;
  const r = Math.min(Math.max(0, radius), hx, hy);
  const bv = Math.max(4, bevel);
  const sd = (x: number, y: number) => {
    const qx = Math.abs(x - hx) - (hx - r);
    const qy = Math.abs(y - hy) - (hy - r);
    return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
  };

  for (let y = 0; y < ch; y++) {
    for (let x = 0; x < cw; x++) {
      const d = sd(x + 0.5, y + 0.5);
      let dx = 0;
      let dy = 0;
      if (d < 0) {
        const edge = Math.min(1, -d / bv);
        const slope = Math.pow(Math.max(0, 1 - edge), bevelExp);
        const gx = sd(x + 1.5, y + 0.5) - sd(x - 0.5, y + 0.5);
        const gy = sd(x + 0.5, y + 1.5) - sd(x + 0.5, y - 0.5);
        const len = Math.hypot(gx, gy) || 1;
        dx = -(gx / len) * slope;
        dy = -(gy / len) * slope;
      }
      const idx = (y * cw + x) * 4;
      img.data[idx] = Math.round(128 + dx * 127);
      img.data[idx + 1] = Math.round(128 + dy * 127);
      img.data[idx + 2] = 128;
      img.data[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  return canvas.toDataURL('image/png');
}

export function ${componentName}({
  width = ${g.width},
  height = ${g.height},
  radius = ${g.radius},
  bevelWidth = ${g.bevelWidth},
  displacementScale = ${o.svgDisplacementScale},
  tiltDegrees = ${k.tiltDegrees},
  draggable = ${Boolean(k.draggable)},
  interactive = true,
  reducedMotion,
${svgTitleSubProps}  className = '',
  style,
  children,
}: ${componentName}Props) {
  const rawId = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const filterId = \`uui-svg-\${rawId}\`;
  const svgBackdropCss = (${JSON.stringify(svgBackdropChain)}).replace(/__UUI_FILTER__/g, \`url(#\${filterId})\`);
${svgInnerBlock}
  const rootRef = useRef<HTMLDivElement>(null);
  const [normalMapUrl, setNormalMapUrl] = useState<string>('');
  const [hovered, setHovered] = useState<boolean>(false);
  const [tilt, setTilt] = useState<{ rx: number; ry: number }>({ rx: 0, ry: 0 });
  const [drag, setDrag] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const dragOriginRef = useRef<{ active: boolean; sx: number; sy: number }>({ active: false, sx: 0, sy: 0 });
  const [prefersReduced, setPrefersReduced] = useState<boolean>(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(prefers-reduced-motion: reduce)').matches
      : false,
  );
  const isReduced = reducedMotion ?? prefersReduced;

  useEffect(() => {
    setNormalMapUrl(generateNormalMapUrl(width, height, radius, bevelWidth, ${o.bevelExponent}));
  }, [width, height, radius, bevelWidth]);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const onChange = () => setPrefersReduced(mq.matches);
    mq.addEventListener?.('change', onChange);
    return () => mq.removeEventListener?.('change', onChange);
  }, []);

  useEffect(() => {
    const onUp = () => {
      dragOriginRef.current.active = false;
    };
    window.addEventListener('pointerup', onUp);
    return () => window.removeEventListener('pointerup', onUp);
  }, []);

  const transformCss =
    !isReduced && interactive
      ? \`translate3d(\${drag.x.toFixed(1)}px, \${drag.y.toFixed(1)}px, 0) perspective(900px) rotateX(\${tilt.rx.toFixed(2)}deg) rotateY(\${tilt.ry.toFixed(2)}deg) scale(\${hovered ? 1.015 : 1})\`
      : undefined;

  return (
    <div
      ref={rootRef}
      data-uui-target=""
      className={\`${cssPrefix} \${className}\`.trim()}
      onPointerEnter={() => interactive && setHovered(true)}
      onPointerLeave={() => {
        setHovered(false);
        setTilt({ rx: 0, ry: 0 });
      }}
      onPointerDown={(e) => {
        if (!interactive || !draggable || isReduced) return;
        dragOriginRef.current = { active: true, sx: e.clientX - drag.x, sy: e.clientY - drag.y };
      }}
      onPointerMove={(e) => {
        if (!interactive || isReduced || !rootRef.current) return;
        const r = rootRef.current.getBoundingClientRect();
        const nx = (e.clientX - r.left) / Math.max(1, r.width) - 0.5;
        const ny = (e.clientY - r.top) / Math.max(1, r.height) - 0.5;
        setTilt({ rx: -ny * tiltDegrees, ry: nx * tiltDegrees });
        if (draggable && dragOriginRef.current.active) {
          setDrag({
            x: e.clientX - dragOriginRef.current.sx,
            y: e.clientY - dragOriginRef.current.sy,
          });
        }
      }}
      style={{
        width,
        height,
        borderRadius: radius,
        cursor: draggable && interactive ? 'grab' : interactive ? 'pointer' : 'default',
        backdropFilter: svgBackdropCss,
        WebkitBackdropFilter: svgBackdropCss,
        transform: transformCss,
        ...style,
      }}
    >
      <svg className="${cssPrefix}__svg-defs" width="0" height="0" aria-hidden="true">
        <defs>
          <filter id={filterId} x="0%" y="0%" width="100%" height="100%" colorInterpolationFilters="sRGB">
            {normalMapUrl ? (
              <feImage
                href={normalMapUrl}
                result="normalMap"
                x="0"
                y="0"
                width="100%"
                height="100%"
                preserveAspectRatio="none"
              />
            ) : null}
            <feDisplacementMap
              in="SourceGraphic"
              in2="normalMap"
              scale={displacementScale}
              xChannelSelector="R"
              yChannelSelector="G"
              result="refracted"
            />
            <feColorMatrix in="refracted" type="saturate" values="1.25" />
          </filter>
        </defs>
      </svg>
      <div className="${cssPrefix}__content">
        ${svgContentExpr}
      </div>
    </div>
  );
}

export default ${componentName};
${framerFooter}`;
}

function buildReactWebGL(withFramer) {
  const cssImport = withFramer ? '' : `import './${componentName}.css';\n`;
  const framerImport = withFramer ? `import { addPropertyControls, ControlType } from 'framer';\n` : '';
  const framerFooter = withFramer ? buildFramerControlsBlock() : '';
  const multiPassBanner = isMultiPassUnsupported
    ? `// NOTE: Source shader used a multi-pass pipeline; this component renders the final pass.\n`
    : '';
  const nonSamplerUniforms = shaderManifest.uniforms
    .filter((u) => u.kind !== 'sampler')
    .map((u) => ({ name: u.name, glslType: u.glslType, source: u.source }));

  return `${multiPassBanner}import { type CSSProperties, type ReactNode, useEffect, useRef, useState } from 'react';
${framerImport}${cssImport}
export interface ${componentName}Props {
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
  bloom?: number;
  grain?: number;
  glitter?: number;
  curl?: number;
  tint?: string;
  interactive?: boolean;
  reducedMotion?: boolean;
  time?: number;
  paused?: boolean;
  pointer?: [number, number];
  title?: string;
  subtitle?: string;
  className?: string;
  style?: CSSProperties;
  children?: ReactNode;
}

interface UniformEntry {
  name: string;
  glslType: string;
  source: string;
}

const VERTEX_SHADER = ${JSON.stringify(shaderManifest.vertex)};
const FRAGMENT_SHADER = ${JSON.stringify(shaderManifest.fragment)};
const UNIFORM_MANIFEST: UniformEntry[] = ${JSON.stringify(nonSamplerUniforms)};
const CONSTANT_UNIFORMS: Record<string, number | number[] | boolean> = ${JSON.stringify(constantUniforms)};

function parseColorToRgb(color: string, fallback: [number, number, number]): [number, number, number] {
  const s = String(color || '').trim();
  const m6 = /^#([0-9a-f]{6})(?:[0-9a-f]{2})?$/i.exec(s);
  if (m6) {
    const n = parseInt(m6[1], 16);
    return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
  }
  const m3 = /^#([0-9a-f]{3})$/i.exec(s);
  if (m3) {
    return [
      parseInt(m3[1][0] + m3[1][0], 16) / 255,
      parseInt(m3[1][1] + m3[1][1], 16) / 255,
      parseInt(m3[1][2] + m3[1][2], 16) / 255,
    ];
  }
  const rgba = /^rgba?\\(\\s*([\\d.]+)\\s*,\\s*([\\d.]+)\\s*,\\s*([\\d.]+)/i.exec(s);
  if (rgba) {
    return [
      Math.max(0, Math.min(255, Number(rgba[1]))) / 255,
      Math.max(0, Math.min(255, Number(rgba[2]))) / 255,
      Math.max(0, Math.min(255, Number(rgba[3]))) / 255,
    ];
  }
  return fallback;
}

export function ${componentName}(props: ${componentName}Props) {
  const {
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
    bloom = ${o.bloom},
    grain = ${o.grain},
    glitter = ${o.glitter},
    curl = ${o.curl},
    tint = ${JSON.stringify(tintHex)},
    interactive = ${Boolean(k.pointerReactive)},
    reducedMotion,
    time,
    paused = false,
    pointer,
    title = ${JSON.stringify(slots.title || '')},
    subtitle = ${JSON.stringify(slots.subtitle || '')},
    className = '',
    style,
    children,
  } = props;

  const rootRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const pointerRef = useRef<{ x: number; y: number; vx: number; vy: number }>({
    x: 0.5,
    y: 0.5,
    vx: 0,
    vy: 0,
  });
  const hoveredRef = useRef<boolean>(false);
  const drawRef = useRef<((overrideTime?: number) => void) | null>(null);
  const [hovered, setHovered] = useState<boolean>(false);
  const [prefersReduced, setPrefersReduced] = useState<boolean>(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(prefers-reduced-motion: reduce)').matches
      : false,
  );
  const isReduced = reducedMotion ?? prefersReduced;

  const liveRef = useRef({
    radius,
    bevelWidth,
    squircleN,
    refraction,
    dispersion,
    metalness,
    iridescence,
    rippleScale,
    speed,
    bloom,
    grain,
    glitter,
    curl,
    tint,
    interactive,
    isReduced,
    time,
    paused,
    pointer,
  });
  liveRef.current = {
    radius,
    bevelWidth,
    squircleN,
    refraction,
    dispersion,
    metalness,
    iridescence,
    rippleScale,
    speed,
    bloom,
    grain,
    glitter,
    curl,
    tint,
    interactive,
    isReduced,
    time,
    paused,
    pointer,
  };

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const onChange = () => setPrefersReduced(mq.matches);
    mq.addEventListener?.('change', onChange);
    return () => mq.removeEventListener?.('change', onChange);
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    const root = rootRef.current;
    if (!canvas || !root) return;
    const gl = canvas.getContext('webgl2', {
      alpha: true,
      antialias: true,
      preserveDrawingBuffer: true,
    });
    if (!gl) return;

    const compile = (type: number, src: string): WebGLShader | null => {
      const sh = gl.createShader(type);
      if (!sh) return null;
      gl.shaderSource(sh, src);
      gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
        gl.deleteShader(sh);
        return null;
      }
      return sh;
    };

    const vs = compile(gl.VERTEX_SHADER, VERTEX_SHADER);
    const fs = compile(gl.FRAGMENT_SHADER, FRAGMENT_SHADER);
    if (!vs || !fs) {
      if (vs) gl.deleteShader(vs);
      if (fs) gl.deleteShader(fs);
      return;
    }

    const prog = gl.createProgram();
    if (!prog) {
      gl.deleteShader(vs);
      gl.deleteShader(fs);
      return;
    }
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      gl.deleteProgram(prog);
      gl.deleteShader(vs);
      gl.deleteShader(fs);
      return;
    }

    const locs = new Map<string, WebGLUniformLocation | null>();
    for (const u of UNIFORM_MANIFEST) {
      locs.set(u.name, gl.getUniformLocation(prog, u.name));
    }

    let quadVbo: WebGLBuffer | null = null;
    const attrCount = Number(gl.getProgramParameter(prog, gl.ACTIVE_ATTRIBUTES) || 0);
    if (attrCount > 0) {
      quadVbo = gl.createBuffer();
      if (quadVbo) {
        gl.bindBuffer(gl.ARRAY_BUFFER, quadVbo);
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
        for (let ai = 0; ai < attrCount; ai += 1) {
          const info = gl.getActiveAttrib(prog, ai);
          if (!info || info.name.startsWith('gl_')) continue;
          const aloc = gl.getAttribLocation(prog, info.name);
          if (aloc >= 0) {
            gl.enableVertexAttribArray(aloc);
            gl.vertexAttribPointer(aloc, 2, gl.FLOAT, false, 0, 0);
          }
        }
      }
    }

    let elapsed = 0;
    const bindUniform = (u: UniformEntry, tSec: number) => {
      const loc = locs.get(u.name);
      if (loc === null || loc === undefined) return;
      const p = liveRef.current;
      const ptr = p.pointer
        ? { x: p.pointer[0], y: p.pointer[1], vx: 0, vy: 0 }
        : pointerRef.current;
      const rgb = parseColorToRgb(p.tint, [${o.tint.join(', ')}]);
      const effTime = p.isReduced ? 0 : tSec;
      const effSpeed = p.isReduced ? 0 : p.speed;

      switch (u.name) {
        case 'uResolution':
        case 'iResolution':
        case 'u_resolution':
        case 'resolution':
          if (u.glslType === 'vec3') gl.uniform3f(loc, canvas.width, canvas.height, 1);
          else gl.uniform2f(loc, canvas.width, canvas.height);
          return;
        case 'uTime':
        case 'iTime':
        case 'u_time':
        case 'time':
          gl.uniform1f(loc, effTime);
          return;
        case 'uPointer':
        case 'u_pointer':
        case 'uMouse':
        case 'iMouse':
        case 'u_mouse':
          if (u.glslType === 'vec4') gl.uniform4f(loc, ptr.x * canvas.width, ptr.y * canvas.height, 0, 0);
          else gl.uniform2f(loc, ptr.x, ptr.y);
          return;
        case 'uPointerVel':
          gl.uniform2f(loc, ptr.vx, ptr.vy);
          return;
        case 'uHasBg':
          gl.uniform1f(loc, 0);
          return;
        case 'uRefraction':
          gl.uniform1f(loc, p.refraction);
          return;
        case 'uDispersion':
          gl.uniform1f(loc, p.dispersion);
          return;
        case 'uBevel':
          gl.uniform1f(loc, p.bevelWidth);
          return;
        case 'uBevelExp':
          gl.uniform1f(loc, ${o.bevelExponent});
          return;
        case 'uRadius':
          gl.uniform1f(loc, p.radius);
          return;
        case 'uSquircleN':
          gl.uniform1f(loc, p.squircleN);
          return;
        case 'uFresnelPower':
          gl.uniform1f(loc, ${o.fresnelPower});
          return;
        case 'uRimIntensity':
          gl.uniform1f(loc, ${o.rimIntensity} + (hoveredRef.current ? 0.14 : 0));
          return;
        case 'uMetaball':
          gl.uniform1f(loc, ${g.metaball ? 1 : 0});
          return;
        case 'uTint':
          gl.uniform3f(loc, rgb[0], rgb[1], rgb[2]);
          return;
        case 'uSpeed':
          gl.uniform1f(loc, effSpeed);
          return;
        case 'uMetalness':
          gl.uniform1f(loc, p.metalness);
          return;
        case 'uIridescence':
          gl.uniform1f(loc, p.iridescence);
          return;
        case 'uRippleScale':
          gl.uniform1f(loc, p.rippleScale);
          return;
        case 'uDarkHorizon':
          gl.uniform1f(loc, ${o.darkHorizon});
          return;
        case 'uKeyAngle':
          gl.uniform1f(loc, ${o.keyAngle});
          return;
        case 'uKeySharpness':
          gl.uniform1f(loc, ${o.keySharpness});
          return;
        case 'uContrast':
          gl.uniform1f(loc, ${o.contrast});
          return;
        case 'uBloom':
          gl.uniform1f(loc, p.bloom);
          return;
        case 'uGrain':
          gl.uniform1f(loc, p.grain);
          return;
        case 'uGlitter':
          gl.uniform1f(loc, p.glitter);
          return;
        case 'uCurl':
          gl.uniform1f(loc, p.curl);
          return;
        default: {
          const val = CONSTANT_UNIFORMS[u.name];
          if (val === undefined) return;
          if (u.glslType === 'int' || u.glslType === 'bool') {
            gl.uniform1i(loc, Number(val));
          } else if (u.glslType === 'float') {
            gl.uniform1f(loc, Number(val));
          } else if (Array.isArray(val)) {
            if (u.glslType === 'vec2') gl.uniform2f(loc, Number(val[0] ?? 0), Number(val[1] ?? 0));
            else if (u.glslType === 'vec3') gl.uniform3f(loc, Number(val[0] ?? 0), Number(val[1] ?? 0), Number(val[2] ?? 0));
            else if (u.glslType === 'vec4') gl.uniform4f(loc, Number(val[0] ?? 0), Number(val[1] ?? 0), Number(val[2] ?? 0), Number(val[3] ?? 1));
            else if (u.glslType === 'mat2') gl.uniformMatrix2fv(loc, false, new Float32Array(val));
            else if (u.glslType === 'mat3') gl.uniformMatrix3fv(loc, false, new Float32Array(val));
            else if (u.glslType === 'mat4') gl.uniformMatrix4fv(loc, false, new Float32Array(val));
          }
        }
      }
    };

    const draw = (overrideTime?: number) => {
      const tSec = overrideTime !== undefined ? overrideTime : liveRef.current.time ?? elapsed;
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.useProgram(prog);
      for (const u of UNIFORM_MANIFEST) {
        bindUniform(u, tSec);
      }
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    };
    drawRef.current = draw;

    const resize = () => {
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const r = root.getBoundingClientRect();
      const nextW = Math.max(2, Math.round(r.width * dpr));
      const nextH = Math.max(2, Math.round(r.height * dpr));
      if (canvas.width !== nextW || canvas.height !== nextH) {
        canvas.width = nextW;
        canvas.height = nextH;
      }
      draw();
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(root);

    let raf = 0;
    let last = performance.now();
    const tick = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      const p = liveRef.current;
      if (!p.isReduced && !p.paused && p.time === undefined) {
        elapsed += dt;
        pointerRef.current.vx *= Math.exp(-dt * 6);
        pointerRef.current.vy *= Math.exp(-dt * 6);
        draw(elapsed);
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);

    return () => {
      drawRef.current = null;
      cancelAnimationFrame(raf);
      ro.disconnect();
      if (quadVbo) gl.deleteBuffer(quadVbo);
      gl.deleteProgram(prog);
      gl.deleteShader(vs);
      gl.deleteShader(fs);
    };
  }, []);

  useEffect(() => {
    drawRef.current?.(time);
  }, [
    width,
    height,
    radius,
    bevelWidth,
    squircleN,
    refraction,
    dispersion,
    metalness,
    iridescence,
    rippleScale,
    speed,
    bloom,
    grain,
    glitter,
    curl,
    tint,
    isReduced,
    time,
    paused,
    pointer,
  ]);

  return (
    <div
      ref={rootRef}
      data-uui-target=""
      onPointerEnter={() => {
        if (!interactive) return;
        hoveredRef.current = true;
        setHovered(true);
        drawRef.current?.(time);
      }}
      onPointerLeave={() => {
        hoveredRef.current = false;
        setHovered(false);
        pointerRef.current = { x: 0.5, y: 0.5, vx: 0, vy: 0 };
        drawRef.current?.(time);
      }}
      onPointerMove={(e) => {
        if (!interactive || !rootRef.current) return;
        const r = rootRef.current.getBoundingClientRect();
        const nx = Math.max(0, Math.min(1, (e.clientX - r.left) / Math.max(1, r.width)));
        const ny = Math.max(0, Math.min(1, 1 - (e.clientY - r.top) / Math.max(1, r.height)));
        pointerRef.current = {
          x: nx,
          y: ny,
          vx: (nx - pointerRef.current.x) * 8,
          vy: (ny - pointerRef.current.y) * 8,
        };
        drawRef.current?.(time);
      }}
      className={\`${cssPrefix} \${className}\`.trim()}
      style={{
        position: 'relative',
        overflow: 'hidden',
        width,
        height,
        borderRadius: radius,
        transform: !isReduced && hovered && interactive ? 'scale(1.015)' : 'scale(1)',
        ...style,
      }}
    >
      <canvas
        ref={canvasRef}
        className="${cssPrefix}__canvas"
        style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', display: 'block' }}
      />
      {(children || title || subtitle) && (
        <div className="${cssPrefix}__content">
          {children ?? (
            <>
              {title && <div className="${cssPrefix}__title">{title}</div>}
              {subtitle && <div className="${cssPrefix}__subtitle">{subtitle}</div>}
            </>
          )}
        </div>
      )}
    </div>
  );
}

export default ${componentName};
${framerFooter}`;
}

function buildReactComponent(withFramer = false) {
  if (strategyPath === 'interactive-dom') return buildReactInteractiveDom(withFramer);
  if (strategyPath === 'kinetic-dom') return buildReactKineticDom(withFramer);
  if (strategyPath === 'svg-glass') return buildReactSvgGlass(withFramer);
  return buildReactWebGL(withFramer);
}

function buildReactExample() {
  let sampleUsage = `<${componentName} />`;
  if (strategyPath === 'interactive-dom' && domKind === 'tabs') {
    sampleUsage = `<${componentName}\n        defaultActiveIndex={0}\n        onChange={(index, label) => {\n          void index;\n          void label;\n        }}\n      />`;
  } else if (strategyPath === 'interactive-dom' && domKind === 'toggle') {
    sampleUsage = `<${componentName}\n        defaultChecked={false}\n        onChange={(next) => {\n          void next;\n        }}\n      />`;
  } else if (strategyPath === 'kinetic-dom') {
    sampleUsage = `<${componentName} loop={true} />`;
  } else if (strategyPath === 'svg-glass') {
    sampleUsage = `<${componentName} displacementScale={${o.svgDisplacementScale}} />`;
  }

  return `import { ${componentName} } from './${componentName}';

export function Example() {
  return (
    <div
      style={{
        minHeight: '100vh',
        display: 'grid',
        placeItems: 'center',
        background: ${JSON.stringify(safeBg)},
        padding: 24,
      }}
    >
      ${sampleUsage}
    </div>
  );
}

export default Example;
`;
}

// ============================================================================
// Path 1..4 STANDALONE HTML / ESM EMITTER (`mount<Name>(container, options)`)
// ============================================================================

function buildHtmlModule() {
  if (strategyPath === 'interactive-dom') {
    if (domKind === 'tabs' || domKind === 'segmented') {
      const isSegmented = domKind === 'segmented';
      const segmentedTexts = measuredSegmentedNodes.map((n) => n.text).filter(Boolean);
      const defaultItems =
        isSegmented && segmentedTexts.length >= 2 ? segmentedTexts : extractDefaultTabItems();
      const tabNodeSource = isSegmented ? measuredSegmentedNodes : measuredTabNodes;
      const selectedNodeIdx = tabNodeSource.findIndex((n) => n.ariaSelected === true || n.ariaPressed === true);
      const defaultIdx = Math.max(
        0,
        Math.min(
          defaultItems.length - 1,
          Number.isInteger(primaryControl?.activeIndex) && Number(primaryControl.activeIndex) >= 0
            ? Number(primaryControl.activeIndex)
            : selectedNodeIdx >= 0
              ? selectedNodeIdx
              : 0,
        ),
      );
      const selectedTabNode = tabNodeSource[selectedNodeIdx >= 0 ? selectedNodeIdx : defaultIdx] || tabNodeSource[0] || null;
      const unselectedTabNode = tabNodeSource.find((n) => n !== selectedTabNode) || selectedTabNode;
      const tabGeometryHtml = tabNodeSource.map((n) => ({
        width: n.rect.w,
        height: n.rect.h,
        flex: '0 0 auto',
        boxSizing: 'border-box',
        margin: '0',
        appearance: 'none',
        padding: n.styles.padding,
        borderRadius: n.styles.borderRadius,
        border: n.styles.border,
        borderTop: n.styles.borderTop,
        borderRight: n.styles.borderRight,
        borderBottom: n.styles.borderBottom,
        borderLeft: n.styles.borderLeft,
        fontFamily: n.styles.fontFamily,
        fontSize: n.styles.fontSize,
        fontWeight: n.styles.fontWeight,
        lineHeight: n.styles.lineHeight,
        letterSpacing: n.styles.letterSpacing,
        textTransform: n.styles.textTransform,
        whiteSpace: n.styles.whiteSpace,
        cursor: 'pointer',
      }));
      const tabVisualHtml = (node) =>
        node
          ? {
              ...node.styles,
              backgroundColor: node.styles.backgroundColor || 'transparent',
              backgroundImage: node.styles.backgroundImage || 'none',
              boxShadow: node.styles.boxShadow || 'none',
              color: node.styles.color || undefined,
            }
          : {};
      const hasMeasuredHtml = tabNodeSource.length >= 2;
      const htmlTabConst = hasMeasuredHtml
        ? `  const TAB_GEOMETRY = ${JSON.stringify(tabGeometryHtml)};
  const TAB_SELECTED_STYLE = ${JSON.stringify(tabVisualHtml(selectedTabNode))};
  const TAB_UNSELECTED_STYLE = ${JSON.stringify(tabVisualHtml(unselectedTabNode))};`
        : '';
      const htmlTabStyleApply = hasMeasuredHtml
        ? `      const tabStyle = Object.assign({}, TAB_GEOMETRY[Math.min(idx, TAB_GEOMETRY.length - 1)] || {}, sel ? TAB_SELECTED_STYLE : TAB_UNSELECTED_STYLE);
      applyStyleObj(btn, tabStyle);
      if (sel && opts.accentColor !== DEFAULT_ACCENT_COLOR) {
        btn.style.backgroundColor = opts.accentColor;
        btn.style.backgroundImage = 'none';
        btn.style.borderColor = opts.accentColor;
      }
      if (opts.textColor !== DEFAULT_TEXT_COLOR) btn.style.color = opts.textColor;`
        : `      if (sel && opts.accentColor !== DEFAULT_ACCENT_COLOR) {
        btn.style.backgroundColor = opts.accentColor;
        btn.style.borderColor = opts.accentColor;
      }
      if (opts.textColor !== DEFAULT_TEXT_COLOR) btn.style.color = opts.textColor;`;
      return `// Standalone ESM component generated by unmake-ui v3.0 (${componentName})
const DEFAULT_ITEMS = ${JSON.stringify(defaultItems)};
const DEFAULT_ACCENT_COLOR = ${JSON.stringify(DEFAULT_ACCENT_COLOR)};
const DEFAULT_SURFACE_COLOR = ${JSON.stringify(DEFAULT_SURFACE_COLOR)};
const DEFAULT_TEXT_COLOR = ${JSON.stringify(DEFAULT_TEXT_COLOR)};
export function mount${componentName}(container, options = {}) {
${htmlTabConst}
  const opts = {
    items: DEFAULT_ITEMS,
    activeIndex: ${defaultIdx},
    accentColor: DEFAULT_ACCENT_COLOR,
    surfaceColor: DEFAULT_SURFACE_COLOR,
    textColor: DEFAULT_TEXT_COLOR,
    disabled: false,
    onChange: null,
    ...options,
  };
  let currentIndex = Math.max(0, Math.min(DEFAULT_ITEMS.length - 1, Number(opts.activeIndex) || 0));
  const applyStyleObj = (el, obj) => {
    for (const k of Object.keys(obj || {})) {
      const v = obj[k];
      if (v === undefined || v === null) continue;
      el.style[k] = typeof v === 'number' ? v + 'px' : String(v);
    }
  };

  const root = document.createElement('div');
  root.setAttribute('data-uui-target', '');
  root.setAttribute('role', '${isSegmented ? 'group' : 'tablist'}');
  root.setAttribute('aria-label', ${JSON.stringify(structure.ariaLabel || componentName)});
  root.className = '${cssPrefix}';

  const indicator = document.createElement('span');
  indicator.className = '${cssPrefix}__indicator';
  indicator.setAttribute('aria-hidden', 'true');
  root.appendChild(indicator);

  let buttons = [];
  const updateIndicator = () => {
    const activeBtn = buttons[currentIndex];
    if (!activeBtn) return;
    indicator.style.width = activeBtn.offsetWidth + 'px';
    indicator.style.transform = 'translateX(' + activeBtn.offsetLeft + 'px)';
    if (opts.accentColor !== DEFAULT_ACCENT_COLOR) indicator.style.background = opts.accentColor;
    else indicator.style.background = '';
  };

  const selectIndex = (nextIdx, moveFocus = false) => {
    if (opts.disabled || buttons.length === 0) return;
    const len = buttons.length;
    currentIndex = ((nextIdx % len) + len) % len;
    opts.activeIndex = currentIndex;
    buttons.forEach((btn, i) => {
      const sel = i === currentIndex;
      if (${isSegmented ? 'true' : 'false'}) {
        btn.setAttribute('aria-pressed', String(sel));
      } else {
        btn.setAttribute('aria-selected', String(sel));
      }
      btn.tabIndex = sel ? 0 : -1;
    });
    updateIndicator();
    if (moveFocus) buttons[currentIndex]?.focus();
    if (typeof opts.onChange === 'function') opts.onChange(currentIndex, (opts.items || DEFAULT_ITEMS)[currentIndex]);
  };

  const render = () => {
    root.style.setProperty('--${cssPrefix}-accent', String(opts.accentColor));
    root.style.setProperty('--${cssPrefix}-surface', String(opts.surfaceColor));
    root.style.setProperty('--${cssPrefix}-text', String(opts.textColor));
    if (opts.surfaceColor !== DEFAULT_SURFACE_COLOR) {
      root.style.backgroundColor = opts.surfaceColor;
      root.style.backgroundImage = 'none';
    } else {
      root.style.backgroundColor = '';
      root.style.backgroundImage = '';
    }
    if (opts.textColor !== DEFAULT_TEXT_COLOR) root.style.color = opts.textColor;
    else root.style.color = '';
    for (const b of buttons) b.remove();
    buttons = [];
    const list = Array.isArray(opts.items) && opts.items.length > 0 ? opts.items : DEFAULT_ITEMS;
    currentIndex = Math.max(0, Math.min(list.length - 1, Number(currentIndex) || 0));
    opts.activeIndex = currentIndex;
    list.forEach((label, idx) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = '${cssPrefix}__tab';
      ${isSegmented ? '' : "btn.setAttribute('role', 'tab');"}
      const sel = idx === currentIndex;
      if (${isSegmented ? 'true' : 'false'}) {
        btn.setAttribute('aria-pressed', String(sel));
      } else {
        btn.setAttribute('aria-selected', String(sel));
      }
      btn.tabIndex = sel ? 0 : -1;
      btn.disabled = Boolean(opts.disabled);
${htmlTabStyleApply}
      btn.textContent = String(label);
      btn.addEventListener('click', () => selectIndex(idx, false));
      btn.addEventListener('keydown', (e) => {
        if (e.key === 'ArrowRight' || e.key === 'ArrowDown') { e.preventDefault(); selectIndex(idx + 1, true); }
        else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') { e.preventDefault(); selectIndex(idx - 1, true); }
        else if (e.key === 'Home') { e.preventDefault(); selectIndex(0, true); }
        else if (e.key === 'End') { e.preventDefault(); selectIndex(list.length - 1, true); }
        else if (${isSegmented ? 'true' : 'false'} && (e.key === ' ' || e.key === 'Enter')) { e.preventDefault(); selectIndex(idx, false); }
      });
      root.appendChild(btn);
      buttons.push(btn);
    });
    if (rafId) cancelAnimationFrame(rafId);
    rafId = requestAnimationFrame(updateIndicator);
  };
  let rafId = 0;

  container.appendChild(root);
  render();
  const onResize = () => updateIndicator();
  window.addEventListener('resize', onResize);

  return {
    update(next = {}) { Object.assign(opts, next); if (next.activeIndex !== undefined) currentIndex = Number(next.activeIndex); render(); },
    renderAt(_t = 0, overrides = {}) { Object.assign(opts, overrides); if (overrides.activeIndex !== undefined) currentIndex = Number(overrides.activeIndex); render(); },
    resume() {},
    destroy() { if (rafId) cancelAnimationFrame(rafId); window.removeEventListener('resize', onResize); root.remove(); },
  };
}
export default mount${componentName};
`;
    }

    if (domKind === 'checkbox-group') {
      const cg = extractCheckboxGroupData();
      const rootTag = String(structure.rootTag || 'div').toLowerCase() === 'fieldset' ? 'fieldset' : 'div';
      return `// Standalone ESM component generated by unmake-ui v3.0 (${componentName})
let __uuiMountSeq = 0;
const DEFAULT_ITEMS = ${JSON.stringify(cg.items.map((it) => it.label))};
const DEFAULT_CHECKED = ${JSON.stringify(cg.items.map((it) => it.checked))};
const ITEM_DISABLED = ${JSON.stringify(cg.items.map((it) => it.disabled))};
const ITEM_IDS = ${JSON.stringify(cg.items.map((it) => it.itemId))};
const LABEL_IDS = ${JSON.stringify(cg.items.map((it) => it.labelId))};
const LABEL_STYLES = ${JSON.stringify(cg.items.map((it) => it.labelStyle || {}))};
const INPUT_STYLES = ${JSON.stringify(cg.items.map((it) => it.inputStyle || {}))};
const DEFAULT_ACCENT_COLOR = ${JSON.stringify(DEFAULT_ACCENT_COLOR)};
const DEFAULT_SURFACE_COLOR = ${JSON.stringify(DEFAULT_SURFACE_COLOR)};
const DEFAULT_TEXT_COLOR = ${JSON.stringify(DEFAULT_TEXT_COLOR)};

export function mount${componentName}(container, options = {}) {
  const uid = 'uui-${cssPrefix}-' + (++__uuiMountSeq);
  const opts = {
    items: DEFAULT_ITEMS,
    checked: null,
    defaultChecked: null,
    accentColor: DEFAULT_ACCENT_COLOR,
    surfaceColor: DEFAULT_SURFACE_COLOR,
    textColor: DEFAULT_TEXT_COLOR,
    disabled: false,
    onChange: null,
    ...options,
  };
  let stateChecked = (Array.isArray(opts.defaultChecked) && opts.defaultChecked.length > 0
    ? opts.defaultChecked
    : Array.isArray(opts.checked) && opts.checked.length > 0
      ? opts.checked
      : DEFAULT_CHECKED).slice();

  const root = document.createElement('${rootTag}');
  root.setAttribute('data-uui-target', '');
  root.className = '${cssPrefix}';

  const render = () => {
    root.style.setProperty('--${cssPrefix}-accent', String(opts.accentColor));
    root.style.setProperty('--${cssPrefix}-surface', String(opts.surfaceColor));
    root.style.setProperty('--${cssPrefix}-text', String(opts.textColor));
    if (opts.surfaceColor !== DEFAULT_SURFACE_COLOR) {
      root.style.backgroundColor = opts.surfaceColor;
      root.style.backgroundImage = 'none';
    } else {
      root.style.backgroundColor = '';
      root.style.backgroundImage = '';
    }
    if (opts.textColor !== DEFAULT_TEXT_COLOR) root.style.color = opts.textColor;
    else root.style.color = '';
    root.textContent = '';
    const list = Array.isArray(opts.items) && opts.items.length > 0 ? opts.items : DEFAULT_ITEMS;
    if (stateChecked.length < list.length) {
      stateChecked = list.map((_, i) => Boolean(stateChecked[i]));
    }
    const accentCustom = opts.accentColor !== DEFAULT_ACCENT_COLOR;
    list.forEach((label, idx) => {
      const inputId = uid + '-' + (ITEM_IDS[idx] || ('checkbox-' + idx));
      const labelId = uid + '-' + (LABEL_IDS[idx] || ('checkbox-label-' + idx));
      const labelEl = document.createElement('label');
      labelEl.id = labelId;
      labelEl.htmlFor = inputId;
      labelEl.className = '${cssPrefix}__check-label';
      Object.assign(labelEl.style, LABEL_STYLES[Math.min(idx, LABEL_STYLES.length - 1)] || {});
      if (opts.textColor !== DEFAULT_TEXT_COLOR) labelEl.style.color = opts.textColor;
      const input = document.createElement('input');
      input.id = inputId;
      input.type = 'checkbox';
      input.className = '${cssPrefix}__checkbox';
      input.checked = Boolean(stateChecked[idx]);
      input.disabled = Boolean(opts.disabled || ITEM_DISABLED[idx]);
      Object.assign(input.style, INPUT_STYLES[Math.min(idx, INPUT_STYLES.length - 1)] || {});
      if (accentCustom) input.style.accentColor = opts.accentColor;
      input.addEventListener('change', () => {
        const next = list.map((_, i) => Boolean(stateChecked[i]));
        next[idx] = Boolean(input.checked);
        stateChecked = next;
        if (typeof opts.onChange === 'function') opts.onChange(next.slice());
      });
      const textSpan = document.createElement('span');
      textSpan.textContent = String(label);
      labelEl.append(input, textSpan);
      root.appendChild(labelEl);
    });
  };

  container.appendChild(root);
  render();
  return {
    update(next = {}) {
      Object.assign(opts, next);
      if (next.checked !== undefined && Array.isArray(next.checked)) stateChecked = next.checked.slice();
      if (next.defaultChecked !== undefined && Array.isArray(next.defaultChecked)) stateChecked = next.defaultChecked.slice();
      render();
    },
    renderAt(_t = 0, overrides = {}) {
      Object.assign(opts, overrides);
      if (overrides.checked !== undefined && Array.isArray(overrides.checked)) stateChecked = overrides.checked.slice();
      render();
    },
    resume() {},
    destroy() { root.remove(); },
  };
}
export default mount${componentName};
`;
    }

    if (domKind === 'radiogroup') {
      const rg = extractRadioGroupData();
      const selectedIdx = rg.initial;
      const selectedSource = rg.items[selectedIdx]?.style || rg.items[0]?.style || {};
      const unselectedSource = rg.items.find((_, idx) => idx !== selectedIdx)?.style || selectedSource;
      return `// Standalone ESM component generated by unmake-ui v3.0 (${componentName})
let __uuiMountSeq = 0;
const DEFAULT_ITEMS = ${JSON.stringify(rg.items.map((it) => it.label))};
const ITEM_DISABLED = ${JSON.stringify(rg.items.map((it) => it.disabled))};
const OPTION_STYLES = ${JSON.stringify(rg.items.map((it) => it.style || {}))};
const OPTION_WIDTHS = ${JSON.stringify(rg.items.map((it) => it.width))};
const OPTION_HEIGHTS = ${JSON.stringify(rg.items.map((it) => it.height))};
const SELECTED_STYLE = ${JSON.stringify(selectedSource)};
const UNSELECTED_STYLE = ${JSON.stringify(unselectedSource)};
const DEFAULT_VALUE = ${selectedIdx};
const DEFAULT_ACCENT_COLOR = ${JSON.stringify(DEFAULT_ACCENT_COLOR)};
const DEFAULT_SURFACE_COLOR = ${JSON.stringify(DEFAULT_SURFACE_COLOR)};
const DEFAULT_TEXT_COLOR = ${JSON.stringify(DEFAULT_TEXT_COLOR)};

export function mount${componentName}(container, options = {}) {
  const uid = 'uui-${cssPrefix}-' + (++__uuiMountSeq);
  const opts = {
    items: DEFAULT_ITEMS,
    value: DEFAULT_VALUE,
    defaultValue: DEFAULT_VALUE,
    accentColor: DEFAULT_ACCENT_COLOR,
    surfaceColor: DEFAULT_SURFACE_COLOR,
    textColor: DEFAULT_TEXT_COLOR,
    disabled: false,
    onChange: null,
    ...options,
  };
  let current = Number.isFinite(Number(opts.value !== undefined ? opts.value : opts.defaultValue))
    ? Number(opts.value !== undefined ? opts.value : opts.defaultValue)
    : DEFAULT_VALUE;
  const root = document.createElement('div');
  root.setAttribute('data-uui-target', '');
  root.setAttribute('role', 'radiogroup');
  root.setAttribute('aria-label', ${JSON.stringify(structure.ariaLabel || componentName)});
  root.className = '${cssPrefix}';
  let buttons = [];

  const styleOption = (btn, idx, selected) => {
    const width = OPTION_WIDTHS[Math.min(idx, OPTION_WIDTHS.length - 1)];
    const height = OPTION_HEIGHTS[Math.min(idx, OPTION_HEIGHTS.length - 1)];
    const base = Object.assign({}, OPTION_STYLES[Math.min(idx, OPTION_STYLES.length - 1)] || {}, selected ? SELECTED_STYLE : UNSELECTED_STYLE);
    btn.removeAttribute('style');
    Object.assign(btn.style, base);
    if (width) { btn.style.width = '100%'; btn.style.maxWidth = width + 'px'; }
    if (height) btn.style.minHeight = height + 'px';
    const accentCustom = opts.accentColor !== DEFAULT_ACCENT_COLOR;
    if (selected && accentCustom) {
      btn.style.backgroundColor = opts.accentColor;
      btn.style.backgroundImage = 'none';
      btn.style.borderColor = opts.accentColor;
      btn.style.color = '#ffffff';
    }
    if (opts.textColor !== DEFAULT_TEXT_COLOR) {
      btn.style.color = selected && accentCustom ? '#ffffff' : opts.textColor;
    }
  };

  const updateSelection = (focusIdx) => {
    const list = Array.isArray(opts.items) && opts.items.length > 0 ? opts.items : DEFAULT_ITEMS;
    current = Math.max(0, Math.min(list.length - 1, Number(current) || 0));
    buttons.forEach((btn, idx) => {
      const selected = idx === current;
      btn.setAttribute('aria-checked', String(selected));
      btn.tabIndex = selected ? 0 : -1;
      styleOption(btn, idx, selected);
    });
    if (focusIdx !== undefined && focusIdx !== null) {
      const target = buttons[((focusIdx % list.length) + list.length) % list.length];
      if (target) target.focus();
    }
  };

  const selectIndex = (idx, focus = false) => {
    const list = Array.isArray(opts.items) && opts.items.length > 0 ? opts.items : DEFAULT_ITEMS;
    if (opts.disabled || list.length === 0) return;
    const clamped = ((idx % list.length) + list.length) % list.length;
    if (ITEM_DISABLED[clamped]) return;
    current = clamped;
    opts.value = clamped;
    updateSelection(focus ? clamped : undefined);
    if (typeof opts.onChange === 'function') opts.onChange(clamped, list[clamped]);
  };

  const render = () => {
    root.style.setProperty('--${cssPrefix}-accent', String(opts.accentColor));
    root.style.setProperty('--${cssPrefix}-surface', String(opts.surfaceColor));
    root.style.setProperty('--${cssPrefix}-text', String(opts.textColor));
    if (opts.surfaceColor !== DEFAULT_SURFACE_COLOR) {
      root.style.backgroundColor = opts.surfaceColor;
      root.style.backgroundImage = 'none';
    } else {
      root.style.backgroundColor = '';
      root.style.backgroundImage = '';
    }
    if (opts.textColor !== DEFAULT_TEXT_COLOR) root.style.color = opts.textColor;
    else root.style.color = '';
    root.textContent = '';
    buttons = [];
    const list = Array.isArray(opts.items) && opts.items.length > 0 ? opts.items : DEFAULT_ITEMS;
    current = Math.max(0, Math.min(list.length - 1, Number(current) || 0));
    list.forEach((label, idx) => {
      const btn = document.createElement('button');
      btn.id = uid + '-option-' + idx;
      btn.type = 'button';
      btn.setAttribute('role', 'radio');
      btn.setAttribute('aria-checked', String(idx === current));
      btn.tabIndex = idx === current ? 0 : -1;
      btn.disabled = Boolean(opts.disabled || ITEM_DISABLED[idx]);
      btn.className = '${cssPrefix}__radio';
      btn.textContent = String(label);
      styleOption(btn, idx, idx === current);
      btn.addEventListener('click', () => selectIndex(idx, false));
      btn.addEventListener('keydown', (e) => {
        if (e.key === 'ArrowDown' || e.key === 'ArrowRight') { e.preventDefault(); selectIndex(idx + 1, true); }
        else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') { e.preventDefault(); selectIndex(idx - 1, true); }
        else if (e.key === 'Home') { e.preventDefault(); selectIndex(0, true); }
        else if (e.key === 'End') { e.preventDefault(); selectIndex(list.length - 1, true); }
        else if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); selectIndex(idx, false); }
      });
      root.appendChild(btn);
      buttons.push(btn);
    });
  };

  container.appendChild(root);
  render();
  return {
    update(next = {}) {
      Object.assign(opts, next);
      if (next.value !== undefined || next.defaultValue !== undefined) {
        const raw = next.value !== undefined ? next.value : next.defaultValue;
        if (Number.isFinite(Number(raw))) current = Number(raw);
      }
      render();
    },
    renderAt(_t = 0, overrides = {}) {
      Object.assign(opts, overrides);
      if (overrides.value !== undefined && Number.isFinite(Number(overrides.value))) current = Number(overrides.value);
      render();
    },
    resume() {},
    destroy() { root.remove(); },
  };
}
export default mount${componentName};
`;
    }

    if (domKind === 'stepper') {
      const st = extractStepperData();
      const outputId = st.outputNode?.id || null;
      const decId = st.decrementNode?.id || null;
      const incId = st.incrementNode?.id || null;
      const stepperPlan = createStepperPlan();
      const measuredScript = stepperPlan.nodes.length > 0 ? buildHtmlMeasuredNodesScript(stepperPlan.nodes) : '';
      const hasMeasured = stepperPlan.nodes.length > 0;
      return `// Standalone ESM component generated by unmake-ui v3.0 (${componentName})
${measuredScript}
let __uuiMountSeq = 0;
const DEC_OUTPUT_ID = ${JSON.stringify(outputId)};
const DEC_BUTTON_ID = ${JSON.stringify(decId)};
const INC_BUTTON_ID = ${JSON.stringify(incId)};
const DEC_ARIA = ${JSON.stringify(st.decrementAria)};
const INC_ARIA = ${JSON.stringify(st.incrementAria)};
${hasMeasured ? '' : `const DEFAULT_ACCENT_COLOR = ${JSON.stringify(DEFAULT_ACCENT_COLOR)};
const DEFAULT_SURFACE_COLOR = ${JSON.stringify(DEFAULT_SURFACE_COLOR)};
const DEFAULT_TEXT_COLOR = ${JSON.stringify(DEFAULT_TEXT_COLOR)};`}

export function mount${componentName}(container, options = {}) {
  const opts = {
    value: ${st.defaultValue},
    defaultValue: ${st.defaultValue},
    min: ${st.min},
    max: ${st.max},
    step: ${st.step},
    unit: ${JSON.stringify(st.unit)},
    accentColor: DEFAULT_ACCENT_COLOR,
    surfaceColor: DEFAULT_SURFACE_COLOR,
    textColor: DEFAULT_TEXT_COLOR,
    disabled: false,
    onChange: null,
    ...options,
  };
  let current = Number.isFinite(Number(opts.value !== undefined ? opts.value : opts.defaultValue))
    ? Number(opts.value !== undefined ? opts.value : opts.defaultValue)
    : ${st.defaultValue};
  const root = document.createElement('div');
  root.setAttribute('data-uui-target', '');
  root.className = '${cssPrefix}';
  let hooks = null;
  let outputEl = null;
  let decEl = null;
  let incEl = null;

  const valueLabel = () => String(current) + String(opts.unit || '');
  const clampValue = (raw) => Math.max(Number(opts.min), Math.min(Number(opts.max), Number(Number(raw).toFixed(6))));
  const stepBy = (delta) => {
    if (opts.disabled) return;
    const next = clampValue(current + delta * Number(opts.step || 1));
    current = next;
    opts.value = next;
    render();
    if (typeof opts.onChange === 'function') opts.onChange(next);
  };
  const render = () => {
    root.style.setProperty('--${cssPrefix}-accent', String(opts.accentColor));
    root.style.setProperty('--${cssPrefix}-surface', String(opts.surfaceColor));
    root.style.setProperty('--${cssPrefix}-text', String(opts.textColor));
    if (opts.surfaceColor !== DEFAULT_SURFACE_COLOR) {
      root.style.backgroundColor = opts.surfaceColor;
      root.style.backgroundImage = 'none';
    } else {
      root.style.backgroundColor = '';
      root.style.backgroundImage = '';
    }
    if (opts.textColor !== DEFAULT_TEXT_COLOR) root.style.color = opts.textColor;
    else root.style.color = '';
    if (outputEl) {
      outputEl.textContent = valueLabel();
      if (typeof outputEl.value === 'string') outputEl.value = valueLabel();
    }
    if (decEl) decEl.disabled = Boolean(opts.disabled) || current <= Number(opts.min);
    if (incEl) incEl.disabled = Boolean(opts.disabled) || current >= Number(opts.max);
    if (hooks && typeof hooks.applyTheme === 'function') hooks.applyTheme();
  };
  if (${hasMeasured ? 'true' : 'false'}) {
    hooks = mountMeasuredNodes(root, opts, {
      accentNodeIds: ${JSON.stringify([decId, incId].filter(Boolean))},
      onElement(node, el) {
        if (node.id === DEC_OUTPUT_ID) {
          outputEl = el;
          if (!el.classList.contains('${cssPrefix}__output')) el.classList.add('${cssPrefix}__output');
        }
        if (node.id === DEC_BUTTON_ID) {
          decEl = el;
          el.setAttribute('aria-label', DEC_ARIA);
          el.addEventListener('click', (e) => { e.stopPropagation(); stepBy(-1); });
        }
        if (node.id === INC_BUTTON_ID) {
          incEl = el;
          el.setAttribute('aria-label', INC_ARIA);
          el.addEventListener('click', (e) => { e.stopPropagation(); stepBy(1); });
        }
      },
    });
  } else {
    const wrap = document.createElement('div');
    wrap.style.display = 'inline-flex';
    wrap.style.alignItems = 'center';
    wrap.style.gap = '12px';
    const decBtn = document.createElement('button');
    decBtn.type = 'button';
    decBtn.className = '${cssPrefix}__step-btn';
    decBtn.setAttribute('aria-label', DEC_ARIA);
    decBtn.textContent = '−';
    decBtn.addEventListener('click', () => stepBy(-1));
    decEl = decBtn;
    const out = document.createElement('output');
    out.className = '${cssPrefix}__output';
    outputEl = out;
    const incBtn = document.createElement('button');
    incBtn.type = 'button';
    incBtn.className = '${cssPrefix}__step-btn';
    incBtn.setAttribute('aria-label', INC_ARIA);
    incBtn.textContent = '+';
    incBtn.addEventListener('click', () => stepBy(1));
    incEl = incBtn;
    wrap.append(decBtn, out, incBtn);
    root.appendChild(wrap);
  }

  container.appendChild(root);
  render();
  return {
    update(next = {}) {
      Object.assign(opts, next);
      if (next.value !== undefined || next.defaultValue !== undefined) {
        const raw = next.value !== undefined ? next.value : next.defaultValue;
        if (Number.isFinite(Number(raw))) current = Number(raw);
      }
      render();
    },
    renderAt(_t = 0, overrides = {}) {
      Object.assign(opts, overrides);
      if (overrides.value !== undefined && Number.isFinite(Number(overrides.value))) current = Number(overrides.value);
      render();
    },
    resume() {},
    destroy() { root.remove(); },
  };
}
export default mount${componentName};
`;
    }

    if (domKind === 'dropdown') {
      const dd = extractDropdownData();
      const itemLabels = dd.items.map((it) => it.label);
      const itemDisabled = dd.items.map((it) => it.disabled);
      return `// Standalone ESM component generated by unmake-ui v3.0 (${componentName})
let __uuiMountSeq = 0;
const DEFAULT_ITEMS = ${JSON.stringify(itemLabels)};
const ITEM_DISABLED = ${JSON.stringify(itemDisabled)};
const DEFAULT_OPEN = ${JSON.stringify(dd.defaultOpen)};
const DEFAULT_SELECTED = ${dd.defaultSelected};
const TRIGGER_LABEL = ${JSON.stringify(dd.triggerLabel)};
const TRIGGER_INDICATOR = ${JSON.stringify(dd.triggerIndicator || null)};
const TRIGGER_STYLE = ${JSON.stringify({ ...dd.triggerStyle, boxSizing: 'border-box' })};
const MENU_STYLE = ${JSON.stringify({ ...dd.menuStyle })};
const ITEM_STYLE = ${JSON.stringify({ ...dd.itemStyle })};
const MENU_ROLE = ${JSON.stringify(dd.menuRole)};
const ITEM_ROLE = ${JSON.stringify(dd.itemRole)};
const DEFAULT_ACCENT_COLOR = ${JSON.stringify(DEFAULT_ACCENT_COLOR)};
const DEFAULT_SURFACE_COLOR = ${JSON.stringify(DEFAULT_SURFACE_COLOR)};
const DEFAULT_TEXT_COLOR = ${JSON.stringify(DEFAULT_TEXT_COLOR)};

export function mount${componentName}(container, options = {}) {
  const uid = 'uui-${cssPrefix}-' + (++__uuiMountSeq);
  const opts = {
    items: DEFAULT_ITEMS,
    open: DEFAULT_OPEN,
    defaultOpen: DEFAULT_OPEN,
    selectedIndex: DEFAULT_SELECTED,
    accentColor: DEFAULT_ACCENT_COLOR,
    surfaceColor: DEFAULT_SURFACE_COLOR,
    textColor: DEFAULT_TEXT_COLOR,
    disabled: false,
    onSelect: null,
    onOpenChange: null,
    ...options,
  };
  let isOpen = typeof opts.open === 'boolean' ? opts.open : Boolean(opts.defaultOpen);
  let selected = Number.isFinite(Number(opts.selectedIndex)) ? Number(opts.selectedIndex) : DEFAULT_SELECTED;
  const root = document.createElement('div');
  root.setAttribute('data-uui-target', '');
  root.className = '${cssPrefix}';

  const trigger = document.createElement('button');
  trigger.id = uid + '-trigger';
  trigger.type = 'button';
  trigger.className = '${cssPrefix}__dropdown-trigger';
  Object.assign(trigger.style, TRIGGER_STYLE);
  const labelSpan = document.createElement('span');
  labelSpan.textContent = TRIGGER_LABEL;
  trigger.appendChild(labelSpan);
  if (TRIGGER_INDICATOR) {
    const indSpan = document.createElement('span');
    indSpan.setAttribute('aria-hidden', 'true');
    indSpan.textContent = TRIGGER_INDICATOR;
    trigger.appendChild(indSpan);
  }
  const menu = document.createElement('div');
  menu.id = uid + '-menu';
  menu.setAttribute('role', MENU_ROLE);
  menu.setAttribute('aria-labelledby', uid + '-trigger');
  menu.className = '${cssPrefix}__dropdown-menu';
  Object.assign(menu.style, MENU_STYLE);
  root.append(trigger, menu);

  let itemEls = [];
  const setOpenState = (next, focusTrigger) => {
    isOpen = Boolean(next);
    opts.open = isOpen;
    if (focusTrigger) trigger.focus();
    if (typeof opts.onOpenChange === 'function') opts.onOpenChange(isOpen);
  };
  const focusItem = (idx) => {
    if (itemEls.length === 0) return;
    const target = itemEls[((idx % itemEls.length) + itemEls.length) % itemEls.length];
    if (target) target.focus();
  };
  const selectItem = (idx) => {
    const list = Array.isArray(opts.items) && opts.items.length > 0 ? opts.items : DEFAULT_ITEMS;
    if (opts.disabled || ITEM_DISABLED[idx] || !list[idx]) return;
    selected = idx;
    opts.selectedIndex = idx;
    setOpenState(false, true);
    render();
    if (typeof opts.onSelect === 'function') opts.onSelect(idx, list[idx]);
  };

  const renderItems = () => {
    menu.textContent = '';
    itemEls = [];
    const list = Array.isArray(opts.items) && opts.items.length > 0 ? opts.items : DEFAULT_ITEMS;
    list.forEach((label, idx) => {
      const btn = document.createElement('button');
      btn.id = uid + '-item-' + idx;
      btn.type = 'button';
      btn.setAttribute('role', ITEM_ROLE);
      btn.setAttribute('aria-selected', String(idx === selected));
      btn.disabled = Boolean(opts.disabled || ITEM_DISABLED[idx]);
      btn.className = '${cssPrefix}__dropdown-item';
      Object.assign(btn.style, ITEM_STYLE);
      if (idx === selected) {
        if (opts.accentColor !== DEFAULT_ACCENT_COLOR) {
          btn.style.backgroundColor = opts.accentColor;
          btn.style.backgroundImage = 'none';
          btn.style.color = '#ffffff';
        } else {
          btn.style.outline = '2px solid ' + opts.accentColor;
          btn.style.outlineOffset = '-2px';
        }
      }
      if (opts.textColor !== DEFAULT_TEXT_COLOR && !(idx === selected && opts.accentColor !== DEFAULT_ACCENT_COLOR)) {
        btn.style.color = opts.textColor;
      }
      btn.textContent = String(label);
      btn.addEventListener('click', () => selectItem(idx));
      btn.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); selectItem(idx); }
      });
      menu.appendChild(btn);
      itemEls.push(btn);
    });
  };

  const render = () => {
    root.style.setProperty('--${cssPrefix}-accent', String(opts.accentColor));
    root.style.setProperty('--${cssPrefix}-surface', String(opts.surfaceColor));
    root.style.setProperty('--${cssPrefix}-text', String(opts.textColor));
    if (opts.textColor !== DEFAULT_TEXT_COLOR) root.style.color = opts.textColor;
    else root.style.color = '';
    trigger.disabled = Boolean(opts.disabled);
    trigger.setAttribute('aria-haspopup', MENU_ROLE);
    trigger.setAttribute('aria-expanded', String(isOpen));
    trigger.setAttribute('aria-controls', uid + '-menu');
    Object.assign(trigger.style, TRIGGER_STYLE);
    if (opts.accentColor !== DEFAULT_ACCENT_COLOR) trigger.style.borderColor = opts.accentColor;
    if (opts.textColor !== DEFAULT_TEXT_COLOR) trigger.style.color = opts.textColor;
    Object.assign(menu.style, MENU_STYLE);
    if (opts.surfaceColor !== DEFAULT_SURFACE_COLOR) {
      menu.style.backgroundColor = opts.surfaceColor;
      menu.style.backgroundImage = 'none';
    }
    if (opts.textColor !== DEFAULT_TEXT_COLOR) menu.style.color = opts.textColor;
    menu.hidden = !isOpen;
    menu.style.display = isOpen ? '' : 'none';
    renderItems();
  };

  trigger.addEventListener('click', () => {
    if (opts.disabled) return;
    setOpenState(!isOpen);
    render();
  });
  trigger.addEventListener('keydown', (e) => {
    if (opts.disabled) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (!isOpen) { setOpenState(true); render(); }
      focusItem(0);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (!isOpen) { setOpenState(true); render(); }
      const list = Array.isArray(opts.items) && opts.items.length > 0 ? opts.items : DEFAULT_ITEMS;
      focusItem(list.length - 1);
    } else if (e.key === 'Escape' && isOpen) {
      e.preventDefault();
      setOpenState(false);
      render();
    }
  });
  menu.addEventListener('keydown', (e) => {
    const activeIdx = itemEls.indexOf(document.activeElement);
    if (e.key === 'ArrowDown') { e.preventDefault(); focusItem(activeIdx < 0 ? 0 : activeIdx + 1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); focusItem(activeIdx < 0 ? itemEls.length - 1 : activeIdx - 1); }
    else if (e.key === 'Home') { e.preventDefault(); focusItem(0); }
    else if (e.key === 'End') { e.preventDefault(); focusItem(itemEls.length - 1); }
    else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      setOpenState(false, true);
      render();
    }
  });
  const onDocPointerDown = (e) => {
    if (!isOpen) return;
    if (!root.contains(e.target)) {
      setOpenState(false);
      render();
    }
  };
  const onDocKeyDown = (e) => {
    if (isOpen && e.key === 'Escape') {
      setOpenState(false, true);
      render();
    }
  };
  document.addEventListener('pointerdown', onDocPointerDown, true);
  document.addEventListener('keydown', onDocKeyDown);

  container.appendChild(root);
  render();
  return {
    update(next = {}) {
      Object.assign(opts, next);
      if (typeof next.open === 'boolean') isOpen = next.open;
      if (typeof next.defaultOpen === 'boolean' && next.open === undefined) isOpen = next.defaultOpen;
      if (next.selectedIndex !== undefined && Number.isFinite(Number(next.selectedIndex))) selected = Number(next.selectedIndex);
      render();
    },
    renderAt(_t = 0, overrides = {}) {
      Object.assign(opts, overrides);
      if (typeof overrides.open === 'boolean') isOpen = overrides.open;
      if (overrides.selectedIndex !== undefined && Number.isFinite(Number(overrides.selectedIndex))) selected = Number(overrides.selectedIndex);
      render();
    },
    resume() {},
    destroy() {
      document.removeEventListener('pointerdown', onDocPointerDown, true);
      document.removeEventListener('keydown', onDocKeyDown);
      root.remove();
    },
  };
}
export default mount${componentName};
`;
    }

    if (domKind === 'toggle') {
      const defaultLabel = primaryControl?.labels?.[0] || slots.title || componentName;
      const toggleSwitchNodesHtml = measuredNodePlan.nodes.filter((n) => n.kind === 'switch');
      const primarySwitchHtml = toggleSwitchNodesHtml[0] || null;
      if (primarySwitchHtml) {
        const initialCheckedHtml =
          primaryControl?.checked !== undefined
            ? Boolean(primaryControl.checked)
            : primarySwitchHtml.ariaChecked === true;
        const toggleLabelNodeHtml =
          (primarySwitchHtml.labelNodeId && measuredNodePlan.byId.get(primarySwitchHtml.labelNodeId)) ||
          measuredNodePlan.nodes.find(
            (n) =>
              n.id !== primarySwitchHtml.id &&
              n.text &&
              n.text.trim() === String(defaultLabel).trim() &&
              n.tag !== 'input' &&
              n.tag !== 'button',
          ) ||
          measuredNodePlan.nodes.find(
            (n) =>
              n.id !== primarySwitchHtml.id &&
              n.text &&
              n.text.trim() === String(defaultLabel).trim(),
          ) ||
          null;
        const toggleLabelNodeIdHtml = toggleLabelNodeHtml?.id || null;
        const measuredScript = buildHtmlMeasuredNodesScript(measuredNodePlan.nodes);
        return `// Standalone ESM component generated by unmake-ui v3.0 (${componentName})
${measuredScript}

export function mount${componentName}(container, options = {}) {
  const opts = {
    checked: ${initialCheckedHtml},
    label: ${JSON.stringify(defaultLabel)},
    accentColor: ${JSON.stringify(safeAccentColor)},
    surfaceColor: ${JSON.stringify(safeSurfaceBg)},
    textColor: ${JSON.stringify(safeTextColor)},
    disabled: false,
    onChange: null,
    ...options,
  };
  const root = document.createElement('div');
  root.setAttribute('data-uui-target', '');
  root.className = '${cssPrefix}';
  const mountHooks = mountMeasuredNodes(root, opts, {
    initialChecked: { ${JSON.stringify(primarySwitchHtml.id)}: Boolean(opts.checked) },
    onCheckedChange: (id, next) => {
      opts.checked = next;
      if (typeof opts.onChange === 'function') opts.onChange(next);
    },
  });
  const primarySwitchEl = mountHooks.elements.get(${JSON.stringify(primarySwitchHtml.id)}) || null;
  const labelEl = ${toggleLabelNodeIdHtml ? `mountHooks.elements.get(${JSON.stringify(toggleLabelNodeIdHtml)}) || null` : 'null'};
  const render = () => {
    root.style.setProperty('--${cssPrefix}-accent', String(opts.accentColor));
    root.style.setProperty('--${cssPrefix}-surface', String(opts.surfaceColor));
    root.style.setProperty('--${cssPrefix}-text', String(opts.textColor));
    if (opts.surfaceColor !== DEFAULT_SURFACE_COLOR) {
      root.style.backgroundColor = opts.surfaceColor;
      root.style.backgroundImage = 'none';
    } else {
      root.style.backgroundColor = '';
      root.style.backgroundImage = '';
    }
    if (opts.textColor !== DEFAULT_TEXT_COLOR) root.style.color = opts.textColor;
    else root.style.color = '';
    if (primarySwitchEl) primarySwitchEl.setAttribute('aria-checked', String(Boolean(opts.checked)));
    if (labelEl) labelEl.textContent = String(opts.label || '');
    if (typeof mountHooks.applyTheme === 'function') mountHooks.applyTheme();
  };
  container.appendChild(root);
  render();

  return {
    update(next = {}) { Object.assign(opts, next); render(); },
    renderAt(_t = 0, overrides = {}) { Object.assign(opts, overrides); render(); },
    resume() {},
    destroy() { root.remove(); },
  };
}
export default mount${componentName};
`;
      }
      return `// Standalone ESM component generated by unmake-ui v3.0 (${componentName})
export function mount${componentName}(container, options = {}) {
  const opts = {
    checked: ${Boolean(primaryControl?.checked)},
    label: ${JSON.stringify(defaultLabel)},
    accentColor: ${JSON.stringify(safeAccentColor)},
    surfaceColor: ${JSON.stringify(safeSurfaceBg)},
    textColor: ${JSON.stringify(safeTextColor)},
    disabled: false,
    onChange: null,
    ...options,
  };
  const root = document.createElement('div');
  root.setAttribute('data-uui-target', '');
  root.className = '${cssPrefix}';

  const btn = document.createElement('button');
  btn.type = 'button';
  btn.setAttribute('role', 'switch');
  btn.className = '${cssPrefix}__switch';
  const thumb = document.createElement('span');
  thumb.className = '${cssPrefix}__thumb';
  thumb.setAttribute('aria-hidden', 'true');
  btn.appendChild(thumb);

  const lbl = document.createElement('span');
  lbl.className = '${cssPrefix}__label';
  root.append(btn, lbl);

  const render = () => {
    root.style.setProperty('--${cssPrefix}-accent', String(opts.accentColor));
    root.style.setProperty('--${cssPrefix}-surface', String(opts.surfaceColor));
    root.style.setProperty('--${cssPrefix}-text', String(opts.textColor));
    btn.setAttribute('aria-checked', String(Boolean(opts.checked)));
    btn.disabled = Boolean(opts.disabled);
    lbl.textContent = String(opts.label || '');
  };
  const toggle = () => {
    if (opts.disabled) return;
    opts.checked = !opts.checked;
    render();
    if (typeof opts.onChange === 'function') opts.onChange(opts.checked);
  };
  btn.addEventListener('click', toggle);
  container.appendChild(root);
  render();

  return {
    update(next = {}) { Object.assign(opts, next); render(); },
    renderAt(_t = 0, overrides = {}) { Object.assign(opts, overrides); render(); },
    resume() {},
    destroy() { root.remove(); },
  };
}
export default mount${componentName};
`;
    }

    if (domKind === 'accordion') {
      const acc = extractAccordionData();
      return `// Standalone ESM component generated by unmake-ui v3.0 (${componentName})
let __uuiMountSeq = 0;
const DEFAULT_ITEMS = ${JSON.stringify(acc.configItems.map((it) => ({ title: it.title, content: it.content })))};
const DEFAULT_INDICATORS = ${JSON.stringify(acc.configItems.map((it) => it.indicator || null))};
const DEFAULT_EXPANDED = ${JSON.stringify(acc.expandedIndices)};
const ITEM_STYLES = ${JSON.stringify(acc.itemStyles)};
const TRIGGER_STYLES = ${JSON.stringify(acc.triggerStyles)};
const PANEL_STYLES = ${JSON.stringify(acc.panelStyles)};
const INDICATOR_STYLES = ${JSON.stringify(acc.indicatorStyles)};
const INDICATOR_OPEN = ${JSON.stringify(acc.indicatorOpen)};
const INDICATOR_CLOSED = ${JSON.stringify(acc.indicatorClosed)};
const DEFAULT_ACCENT_COLOR = ${JSON.stringify(DEFAULT_ACCENT_COLOR)};
const DEFAULT_SURFACE_COLOR = ${JSON.stringify(DEFAULT_SURFACE_COLOR)};
const DEFAULT_TEXT_COLOR = ${JSON.stringify(DEFAULT_TEXT_COLOR)};

export function mount${componentName}(container, options = {}) {
  const uid = 'uui-${cssPrefix}-' + (++__uuiMountSeq);
  const opts = {
    items: DEFAULT_ITEMS,
    expanded: null,
    defaultExpanded: DEFAULT_EXPANDED,
    allowMultiple: ${JSON.stringify(acc.allowMultiple)},
    accentColor: DEFAULT_ACCENT_COLOR,
    surfaceColor: DEFAULT_SURFACE_COLOR,
    textColor: DEFAULT_TEXT_COLOR,
    disabled: false,
    onToggle: null,
    onChange: null,
    ...options,
  };
  let openIndices = (Array.isArray(opts.expanded) ? opts.expanded : Array.isArray(opts.defaultExpanded) ? opts.defaultExpanded : DEFAULT_EXPANDED)
    .filter((v, i, arr) => Number.isInteger(v) && v >= 0 && arr.indexOf(v) === i);
  const root = document.createElement('div');
  root.setAttribute('data-uui-target', '');
  root.className = '${cssPrefix}';

  const normalize = () => {
    const list = Array.isArray(opts.items) && opts.items.length > 0 ? opts.items : DEFAULT_ITEMS;
    return list.map((item) => (typeof item === 'string' ? { title: item, content: '' } : item));
  };
  const toggleIndex = (idx) => {
    if (opts.disabled) return;
    let next;
    if (opts.allowMultiple) {
      next = openIndices.includes(idx)
        ? openIndices.filter((i) => i !== idx)
        : openIndices.concat([idx]).sort((a, b) => a - b);
    } else {
      next = openIndices.length === 1 && openIndices[0] === idx ? [] : [idx];
    }
    openIndices = next;
    opts.expanded = next.slice();
    render();
    if (typeof opts.onToggle === 'function') opts.onToggle(idx, next.slice());
    if (typeof opts.onChange === 'function') opts.onChange(next.slice());
  };

  const render = () => {
    const activeId = document.activeElement && root.contains(document.activeElement) ? document.activeElement.id : null;
    root.style.setProperty('--${cssPrefix}-accent', String(opts.accentColor));
    root.style.setProperty('--${cssPrefix}-surface', String(opts.surfaceColor));
    root.style.setProperty('--${cssPrefix}-text', String(opts.textColor));
    if (opts.surfaceColor !== DEFAULT_SURFACE_COLOR) {
      root.style.backgroundColor = opts.surfaceColor;
      root.style.backgroundImage = 'none';
    } else {
      root.style.backgroundColor = '';
      root.style.backgroundImage = '';
    }
    if (opts.textColor !== DEFAULT_TEXT_COLOR) root.style.color = opts.textColor;
    else root.style.color = '';
    root.textContent = '';
    const list = normalize();
    openIndices = openIndices.filter((idx) => idx >= 0 && idx < list.length);
    const accentCustom = opts.accentColor !== DEFAULT_ACCENT_COLOR;
    const surfaceCustom = opts.surfaceColor !== DEFAULT_SURFACE_COLOR;
    const textCustom = opts.textColor !== DEFAULT_TEXT_COLOR;
    list.forEach((item, idx) => {
      const isOpen = openIndices.includes(idx);
      const itemEl = document.createElement('div');
      itemEl.className = '${cssPrefix}__item';
      if (ITEM_STYLES[idx]) {
        Object.assign(itemEl.style, ITEM_STYLES[idx]);
        if (surfaceCustom) {
          itemEl.style.backgroundColor = opts.surfaceColor;
          itemEl.style.backgroundImage = 'none';
        }
      }
      const triggerId = uid + '-trigger-' + idx;
      const panelId = uid + '-panel-' + idx;
      const trig = document.createElement('button');
      trig.id = triggerId;
      trig.type = 'button';
      trig.className = '${cssPrefix}__trigger';
      trig.setAttribute('aria-expanded', String(isOpen));
      trig.setAttribute('aria-controls', panelId);
      trig.disabled = Boolean(opts.disabled);
      if (TRIGGER_STYLES[idx]) {
        Object.assign(trig.style, TRIGGER_STYLES[idx]);
        if (textCustom) trig.style.color = opts.textColor;
      }
      const titleSpan = document.createElement('span');
      titleSpan.textContent = String(item.title || '');
      const chev = document.createElement('span');
      chev.setAttribute('aria-hidden', 'true');
      chev.className = '${cssPrefix}__chevron';
      if (INDICATOR_STYLES[idx]) Object.assign(chev.style, INDICATOR_STYLES[idx]);
      if (accentCustom) chev.style.color = opts.accentColor;
      chev.textContent = typeof item.indicator === 'string' && item.indicator.length > 0
        ? item.indicator
        : (isOpen ? INDICATOR_OPEN : INDICATOR_CLOSED);
      trig.append(titleSpan, chev);
      trig.addEventListener('click', () => toggleIndex(idx));
      trig.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          toggleIndex(idx);
        }
      });
      itemEl.appendChild(trig);
      if (isOpen) {
        const panel = document.createElement('div');
        panel.id = panelId;
        panel.setAttribute('role', 'region');
        panel.setAttribute('aria-labelledby', triggerId);
        panel.className = '${cssPrefix}__panel';
        if (PANEL_STYLES[idx]) {
          Object.assign(panel.style, PANEL_STYLES[idx]);
          if (textCustom) panel.style.color = opts.textColor;
        }
        panel.textContent = String(item.content || '');
        itemEl.appendChild(panel);
      }
      root.appendChild(itemEl);
    });
    if (activeId) {
      const restored = document.getElementById(activeId);
      if (restored && root.contains(restored) && typeof restored.focus === 'function') restored.focus();
    }
  };

  container.appendChild(root);
  render();
  return {
    update(next = {}) {
      Object.assign(opts, next);
      if (Array.isArray(next.expanded)) openIndices = next.expanded.slice();
      if (Array.isArray(next.defaultExpanded) && next.expanded === undefined) openIndices = next.defaultExpanded.slice();
      render();
    },
    renderAt(_t = 0, overrides = {}) {
      Object.assign(opts, overrides);
      if (Array.isArray(overrides.expanded)) openIndices = overrides.expanded.slice();
      render();
    },
    resume() {},
    destroy() { root.remove(); },
  };
}
export default mount${componentName};
`;
    }

    if (domKind === 'slider') {
      const defaultLabel = primaryControl?.labels?.[0] || slots.title || 'Value';
      const percentText = measuredNodes.find((n) => /^\d+(?:\.\d+)?%$/.test(n.text))?.text || '';
      const sliderUnit = percentText ? '%' : '';
      const sliderDefault =
        primaryControl?.value !== undefined && Number.isFinite(Number(primaryControl.value))
          ? Number(primaryControl.value)
          : percentText
            ? Number.parseFloat(percentText)
            : 50;
      const sliderMin =
        primaryControl?.min !== null && primaryControl?.min !== undefined && Number.isFinite(Number(primaryControl.min))
          ? Number(primaryControl.min)
          : 0;
      const sliderMax =
        primaryControl?.max !== null && primaryControl?.max !== undefined && Number.isFinite(Number(primaryControl.max))
          ? Number(primaryControl.max)
          : 100;
      const sliderStep =
        primaryControl?.step !== null && primaryControl?.step !== undefined && Number(primaryControl.step) > 0
          ? Number(primaryControl.step)
          : 1;
      const sliderLabelNode =
        measuredNodes.find((n) => n.text === defaultLabel) ||
        measuredNodes.find((n) => n.text && !/^\d+(?:\.\d+)?%$/.test(n.text));
      const sliderValueNode = percentText ? measuredNodes.find((n) => n.text === percentText) : null;
      return `// Standalone ESM component generated by unmake-ui v3.0 (${componentName})
const SLIDER_LABEL_STYLE = ${JSON.stringify(sliderLabelNode?.styles || {})};
const SLIDER_VALUE_STYLE = ${JSON.stringify(sliderValueNode?.styles || {})};
export function mount${componentName}(container, options = {}) {
  const opts = {
    value: ${Number.isFinite(sliderDefault) ? sliderDefault : 50},
    min: ${sliderMin},
    max: ${sliderMax},
    step: ${sliderStep},
    label: ${JSON.stringify(defaultLabel)},
    accentColor: ${JSON.stringify(safeAccentColor)},
    surfaceColor: ${JSON.stringify(safeSurfaceBg)},
    textColor: ${JSON.stringify(safeTextColor)},
    disabled: false,
    onChange: null,
    ...options,
  };
  const root = document.createElement('div');
  root.setAttribute('data-uui-target', '');
  root.className = '${cssPrefix}';

  const header = document.createElement('div');
  header.className = '${cssPrefix}__header';
  const labelEl = document.createElement('span');
  Object.assign(labelEl.style, SLIDER_LABEL_STYLE);
  const valueEl = document.createElement('span');
  Object.assign(valueEl.style, SLIDER_VALUE_STYLE);
  header.append(labelEl, valueEl);
  const track = document.createElement('div');
  track.className = '${cssPrefix}__track';
  const fill = document.createElement('div');
  fill.className = '${cssPrefix}__fill';
  const thumb = document.createElement('div');
  thumb.className = '${cssPrefix}__thumb';
  thumb.setAttribute('role', 'slider');
  thumb.tabIndex = 0;
  track.append(fill, thumb);
  root.append(header, track);

  let current = Number(opts.value);
  const clamp = (v) => Math.max(Number(opts.min), Math.min(Number(opts.max), v));
  const commit = (raw) => {
    if (opts.disabled) return;
    const min = Number(opts.min);
    const max = Number(opts.max);
    const step = Math.max(1e-6, Number(opts.step) || 1);
    const stepped = Math.round((raw - min) / step) * step + min;
    current = clamp(Number(stepped.toFixed(4)));
    opts.value = current;
    update();
    if (typeof opts.onChange === 'function') opts.onChange(current);
  };
  const update = () => {
    root.style.setProperty('--${cssPrefix}-accent', String(opts.accentColor));
    root.style.setProperty('--${cssPrefix}-surface', String(opts.surfaceColor));
    root.style.setProperty('--${cssPrefix}-text', String(opts.textColor));
    const min = Number(opts.min);
    const max = Number(opts.max);
    current = clamp(Number.isFinite(current) ? current : min);
    const pct = max > min ? ((current - min) / (max - min)) * 100 : 0;
    labelEl.textContent = String(opts.label || '');
    valueEl.textContent = String(current) + '${sliderUnit}';
    fill.style.width = pct + '%';
    thumb.style.left = pct + '%';
    thumb.setAttribute('aria-label', String(opts.label || ''));
    thumb.setAttribute('aria-valuemin', String(min));
    thumb.setAttribute('aria-valuemax', String(max));
    thumb.setAttribute('aria-valuenow', String(current));
    thumb.setAttribute('aria-disabled', String(Boolean(opts.disabled)));
    thumb.tabIndex = opts.disabled ? -1 : 0;
    track.style.opacity = opts.disabled ? '0.5' : '';
  };
  const updateFromClientX = (clientX) => {
    const r = track.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (clientX - r.left) / Math.max(1, r.width)));
    commit(Number(opts.min) + ratio * (Number(opts.max) - Number(opts.min)));
  };
  track.addEventListener('pointerdown', (e) => {
    if (opts.disabled) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    updateFromClientX(e.clientX);
  });
  track.addEventListener('pointermove', (e) => {
    if (opts.disabled || !e.currentTarget.hasPointerCapture(e.pointerId)) return;
    updateFromClientX(e.clientX);
  });
  thumb.addEventListener('keydown', (e) => {
    if (opts.disabled) return;
    const step = Number(opts.step) || 1;
    if (e.key === 'ArrowRight' || e.key === 'ArrowUp') { e.preventDefault(); commit(current + step); }
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') { e.preventDefault(); commit(current - step); }
    else if (e.key === 'Home') { e.preventDefault(); commit(Number(opts.min)); }
    else if (e.key === 'End') { e.preventDefault(); commit(Number(opts.max)); }
  });

  container.appendChild(root);
  update();
  return {
    update(next = {}) { Object.assign(opts, next); if (next.value !== undefined) current = Number(next.value); update(); },
    renderAt(_t = 0, overrides = {}) { Object.assign(opts, overrides); if (overrides.value !== undefined) current = Number(overrides.value); update(); },
    resume() {},
    destroy() { root.remove(); },
  };
}
export default mount${componentName};
`;
    }

    // General / Button / Checkbox / Radio / Dropdown / Card / CSS Backdrop ESM
    const isButtonRootHtml =
      structure.rootTag === 'button' ||
      structure.role === 'button' ||
      (domKind === 'button' && measuredNodePlan.nodes.length === 0);
    const allowedGeneralRootTagsHtml = new Set(['div', 'section', 'article', 'nav', 'header', 'footer', 'main', 'aside', 'form', 'fieldset']);
    const rawGeneralRootTagHtml = String(structure.rootTag || 'div').toLowerCase();
    const generalRootTagHtml = allowedGeneralRootTagsHtml.has(rawGeneralRootTagHtml) ? rawGeneralRootTagHtml : 'div';
    const htmlRootTagExpr = isButtonRootHtml ? 'button' : generalRootTagHtml;
    const htmlPointerEffect = pointerEffectKind;
    const htmlPointerScript =
      htmlPointerEffect !== 'none'
        ? `  const POINTER_EFFECT = ${JSON.stringify(htmlPointerEffect)};
  const TILT_DIR_X = ${tiltDirXDefault};
  const TILT_DIR_Y = ${tiltDirYDefault};
  const MAGNET_RANGE_X = ${magnetRangeXDefault};
  const MAGNET_RANGE_Y = ${magnetRangeYDefault};
  const MAGNET_DIR_X = ${magnetDirXDefault};
  const MAGNET_DIR_Y = ${magnetDirYDefault};
  let pointerTransform = 'none';
  const prefersReducedNow = () => {
    if (typeof opts.reducedMotion === 'boolean') return opts.reducedMotion;
    try {
      return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    } catch {
      return false;
    }
  };
  const handlePointerMove = (e) => {
    if (POINTER_EFFECT === 'none' || !opts.interactive || opts.disabled || prefersReducedNow()) return;
    const r = root.getBoundingClientRect();
    const nx = (e.clientX - r.left) / Math.max(1, r.width) - 0.5;
    const ny = (e.clientY - r.top) / Math.max(1, r.height) - 0.5;
    if (POINTER_EFFECT === 'tilt') {
      const rotY = nx * 2 * Number(opts.tiltDegrees) * (TILT_DIR_X || 1);
      const rotX = ny * 2 * Number(opts.tiltDegrees) * (TILT_DIR_Y || -1);
      pointerTransform = 'perspective(700px) rotateX(' + rotX.toFixed(2) + 'deg) rotateY(' + rotY.toFixed(2) + 'deg)';
    } else if (POINTER_EFFECT === 'magnetic') {
      const dx = nx * MAGNET_RANGE_X * Number(opts.magnetStrength) * (MAGNET_DIR_X || 1);
      const dy = ny * MAGNET_RANGE_Y * Number(opts.magnetStrength) * (MAGNET_DIR_Y || 1);
      pointerTransform = 'translate3d(' + dx.toFixed(2) + 'px, ' + dy.toFixed(2) + 'px, 0)';
    }
    root.style.transform = pointerTransform;
  };
  const handlePointerLeave = () => {
    pointerTransform = 'none';
    if (POINTER_EFFECT !== 'none') root.style.transform = 'none';
  };
  root.addEventListener('pointermove', handlePointerMove);
  root.addEventListener('pointerleave', handlePointerLeave);
`
        : '';
    const htmlPointerCleanup =
      htmlPointerEffect !== 'none'
        ? `root.removeEventListener('pointermove', handlePointerMove);
      root.removeEventListener('pointerleave', handlePointerLeave);`
        : '';
    const htmlPointerStyleLine = htmlPointerEffect !== 'none' ? `root.style.transform = pointerTransform;` : '';
    const htmlFormSubmitScript =
      generalRootTagHtml === 'form'
        ? `root.addEventListener('submit', (e) => {
    e.preventDefault();
    if (typeof opts.onSubmit !== 'function') return;
    const vals = {};
    try {
      new FormData(root).forEach((v, k) => { vals[k] = String(v); });
    } catch {}
    opts.onSubmit(vals);
  });`
        : '';
    const htmlGeneralOpts = `    title: ${JSON.stringify(slots.title || componentName)},
    subtitle: ${JSON.stringify(slots.subtitle || '')},
    accentColor: ${JSON.stringify(safeAccentColor)},
    surfaceColor: ${JSON.stringify(safeSurfaceBg)},
    textColor: ${JSON.stringify(safeTextColor)},
    interactive: true,
    disabled: false,
    onClick: null,
    onAction: null,
    onSubmit: null,
    tiltDegrees: ${defaultTiltDegrees},
    magnetStrength: 1,
    reducedMotion: undefined,`;
    const htmlGeneralRenderBody = `    root.style.setProperty('--${cssPrefix}-accent', String(opts.accentColor));
    root.style.setProperty('--${cssPrefix}-surface', String(opts.surfaceColor));
    root.style.setProperty('--${cssPrefix}-text', String(opts.textColor));
    if (opts.surfaceColor !== DEFAULT_SURFACE_COLOR) {
      root.style.backgroundColor = opts.surfaceColor;
      root.style.backgroundImage = 'none';
    } else {
      root.style.backgroundColor = '';
      root.style.backgroundImage = '';
    }
    if (opts.textColor !== DEFAULT_TEXT_COLOR) root.style.color = opts.textColor;
    else root.style.color = '';
    if (${isButtonRootHtml ? 'true' : 'false'} && opts.accentColor !== DEFAULT_ACCENT_COLOR) {
      root.style.backgroundColor = opts.accentColor;
      root.style.backgroundImage = 'none';
      root.style.borderColor = opts.accentColor;
    } else if (${isButtonRootHtml ? 'true' : 'false'}) {
      root.style.backgroundColor = '';
      root.style.backgroundImage = '';
      root.style.borderColor = '';
    }
    root.className = opts.interactive ? '${cssPrefix}${isButtonRootHtml ? '' : ` ${cssPrefix}--interactive`}' : '${cssPrefix}';
    ${htmlPointerStyleLine}`;
    if (measuredNodePlan.nodes.length > 0) {
      const measuredScript = buildHtmlMeasuredNodesScript(measuredNodePlan.nodes);
      return `// Standalone ESM component generated by unmake-ui v3.0 (${componentName})
${measuredScript}

export function mount${componentName}(container, options = {}) {
  const opts = {
${htmlGeneralOpts}
    ...options,
  };
  const root = document.createElement('${htmlRootTagExpr}');
  ${isButtonRootHtml ? "root.type = 'button';" : ''}
  root.setAttribute('data-uui-target', '');
  ${structure.role ? `root.setAttribute('role', ${JSON.stringify(structure.role)});` : ''}
  ${structure.ariaLabel ? `root.setAttribute('aria-label', ${JSON.stringify(structure.ariaLabel)});` : ''}
  root.className = '${cssPrefix}${isButtonRootHtml ? '' : ` ${cssPrefix}--interactive`}';
  const handleRootClick = () => {
    if (!opts.interactive || opts.disabled) return;
    if (typeof opts.onClick === 'function') opts.onClick();
    if (typeof opts.onAction === 'function') opts.onAction();
  };
  root.addEventListener('click', handleRootClick);
  ${htmlFormSubmitScript}
${htmlPointerScript}
  const hooks = mountMeasuredNodes(root, opts, {});
  const render = () => {
${htmlGeneralRenderBody}
    if (hooks && typeof hooks.applyTheme === 'function') hooks.applyTheme();
  };
  container.appendChild(root);
  render();

  return {
    update(next = {}) { Object.assign(opts, next); render(); },
    renderAt(t = 0, overrides = {}) { Object.assign(opts, overrides); hooks.applyTime(t); render(); },
    resume() { hooks.applyTime(undefined); },
    destroy() {
      root.removeEventListener('click', handleRootClick);
      ${htmlPointerCleanup}
      root.remove();
    },
  };
}
export default mount${componentName};
`;
    }
    return `// Standalone ESM component generated by unmake-ui v3.0 (${componentName})
${measuredNodePlan.nodes.length > 0 ? '' : `const DEFAULT_ACCENT_COLOR = ${JSON.stringify(DEFAULT_ACCENT_COLOR)};
const DEFAULT_SURFACE_COLOR = ${JSON.stringify(DEFAULT_SURFACE_COLOR)};
const DEFAULT_TEXT_COLOR = ${JSON.stringify(DEFAULT_TEXT_COLOR)};`}
export function mount${componentName}(container, options = {}) {
  const opts = {
${htmlGeneralOpts}
    ...options,
  };
  const root = document.createElement('${htmlRootTagExpr}');
  ${isButtonRootHtml ? "root.type = 'button';" : ''}
  root.setAttribute('data-uui-target', '');
  ${structure.role ? `root.setAttribute('role', ${JSON.stringify(structure.role)});` : ''}
  ${structure.ariaLabel ? `root.setAttribute('aria-label', ${JSON.stringify(structure.ariaLabel)});` : ''}
  root.className = '${cssPrefix}${isButtonRootHtml ? '' : ` ${cssPrefix}--interactive`}';
  let titleEl = null;
  let subEl = null;
  if (${isButtonRootHtml ? 'true' : 'false'}) {
    root.textContent = String(opts.title || '');
  } else {
    const bar = document.createElement('span');
    bar.className = '${cssPrefix}__accent-bar';
    titleEl = document.createElement('div');
    titleEl.className = '${cssPrefix}__title';
    subEl = document.createElement('div');
    subEl.className = '${cssPrefix}__subtitle';
    root.append(bar, titleEl, subEl);
  }

${htmlPointerScript}
  const handleRootClick = () => {
    if (!opts.interactive || opts.disabled) return;
    if (typeof opts.onClick === 'function') opts.onClick();
    if (typeof opts.onAction === 'function') opts.onAction();
  };
  root.addEventListener('click', handleRootClick);
  const render = () => {
${htmlGeneralRenderBody}
    root.disabled = Boolean(opts.disabled);
    if (${isButtonRootHtml ? 'true' : 'false'}) {
      root.textContent = String(opts.title || '');
    } else if (titleEl && subEl) {
      titleEl.textContent = String(opts.title || '');
      subEl.textContent = String(opts.subtitle || '');
      subEl.style.display = opts.subtitle ? '' : 'none';
    }
  };
  container.appendChild(root);
  render();

  return {
    update(next = {}) { Object.assign(opts, next); render(); },
    renderAt(_t = 0, overrides = {}) { Object.assign(opts, overrides); render(); },
    resume() {},
    destroy() {
      root.removeEventListener('click', handleRootClick);
      ${htmlPointerCleanup}
      root.remove();
    },
  };
}
export default mount${componentName};
`;
  }

  if (strategyPath === 'kinetic-dom') {
    if (hasMeasuredDomCssMotion && measuredNodePlan.nodes.length > 0) {
      const measuredScript = buildHtmlMeasuredNodesScript(measuredNodePlan.nodes);
      return `// Standalone ESM CSS-Animation DOM component generated by unmake-ui v3.0 (${componentName})
${measuredScript}

export function mount${componentName}(container, options = {}) {
  const opts = {
    width: ${stageWidth},
    height: ${stageHeight},
    backgroundColor: ${JSON.stringify(safeSurfaceBg)},
    paused: false,
    ...options,
  };
  const root = document.createElement('div');
  root.setAttribute('data-uui-target', '');
  root.className = '${cssPrefix}';
  container.appendChild(root);
  const hooks = mountMeasuredNodes(root, {});

  const applyFrame = (t) => {
    root.style.width = opts.width + 'px';
    root.style.height = opts.height + 'px';
    root.style.backgroundColor = opts.backgroundColor;
    hooks.applyTime(t);
  };
  applyFrame(undefined);

  return {
    update(next = {}) { Object.assign(opts, next); applyFrame(undefined); },
    renderAt(t = 0, overrides = {}) {
      opts.paused = true;
      Object.assign(opts, overrides);
      applyFrame(Number(t) || 0);
    },
    resume() { opts.paused = false; applyFrame(undefined); },
    destroy() { root.remove(); },
  };
}
export default mount${componentName};
`;
    }
    return `// Standalone ESM Motion/Trajectory component generated by unmake-ui v3.0 (${componentName})
const DEFAULT_STIFFNESS = ${k.stiffness};
const DEFAULT_DAMPING = ${k.damping};
const DEFAULT_MASS = ${k.mass || 1};
const TRAJECTORIES = ${JSON.stringify(trajectories)};

function evalSpring(tSec, stiffness, damping, mass) {
  if (tSec <= 0) return 0;
  const kVal = Math.max(1, stiffness);
  const cVal = Math.max(0.1, damping);
  const mVal = Math.max(0.05, mass);
  const w0 = Math.sqrt(kVal / mVal);
  const zeta = cVal / (2 * Math.sqrt(kVal * mVal));
  if (zeta < 0.999) {
    const wd = w0 * Math.sqrt(1 - zeta * zeta);
    return 1 - Math.exp(-zeta * w0 * tSec) * (Math.cos(wd * tSec) + (zeta / Math.sqrt(1 - zeta * zeta)) * Math.sin(wd * tSec));
  }
  if (zeta <= 1.001) return 1 - Math.exp(-w0 * tSec) * (1 + w0 * tSec);
  const s = Math.sqrt(zeta * zeta - 1);
  const r1 = -w0 * (zeta - s);
  const r2 = -w0 * (zeta + s);
  return 1 - (r2 * Math.exp(r1 * tSec) - r1 * Math.exp(r2 * tSec)) / (r2 - r1);
}

function sampleTrajectory(tr, tSec, durSec, stiffness, damping, useSpring) {
  const kfs = tr.keyframes || [];
  const rm = tr.rotationalMotion || null;
  const hasRotKeyframes = kfs.some((kf) => typeof kf.rotationDeg === 'number');
  if (!useSpring && kfs.length >= 2) {
    const tFirst = kfs[0].t;
    const tLast = kfs[kfs.length - 1].t;
    const span = Math.max(1e-4, tLast - tFirst);
    const normT = Math.max(0, Math.min(1, tSec / Math.max(0.05, durSec)));
    const targetT = tFirst + normT * span;
    let hi = 1;
    while (hi < kfs.length - 1 && kfs[hi].t < targetT) hi++;
    const a = kfs[hi - 1];
    const b = kfs[hi];
    const u = Math.max(0, Math.min(1, (targetT - a.t) / Math.max(1e-5, b.t - a.t)));
    let rotationDeg = 0;
    if (hasRotKeyframes) {
      const ra = typeof a.rotationDeg === 'number' ? a.rotationDeg : 0;
      const rb = typeof b.rotationDeg === 'number' ? b.rotationDeg : 0;
      rotationDeg = ra + (rb - ra) * u;
    } else if (rm) {
      rotationDeg = rm.angular_vel_deg_s * tSec * (rm.direction >= 0 ? 1 : -1);
    }
    return {
      x: a.x + (b.x - a.x) * u,
      y: a.y + (b.y - a.y) * u,
      w: a.w + (b.w - a.w) * u,
      h: a.h + (b.h - a.h) * u,
      opacity: a.opacity + (b.opacity - a.opacity) * u,
      scale: a.scale + (b.scale - a.scale) * u,
      rotationDeg,
    };
  }
  const p = evalSpring(tSec, stiffness, damping, DEFAULT_MASS);
  return {
    x: tr.startX + (tr.endX - tr.startX) * p,
    y: tr.startY + (tr.endY - tr.startY) * p,
    w: tr.width,
    h: tr.height,
    opacity: 1,
    scale: 1,
    rotationDeg: rm ? rm.angular_vel_deg_s * tSec * (rm.direction >= 0 ? 1 : -1) : 0,
  };
}

export function mount${componentName}(container, options = {}) {
  const opts = {
    width: ${stageWidth},
    height: ${stageHeight},
    stiffness: DEFAULT_STIFFNESS,
    damping: DEFAULT_DAMPING,
    durationMs: ${defaultDurationMs},
    loop: ${Boolean(k.loop)},
    paused: false,
    accentColor: ${JSON.stringify(trajectories[0]?.color || safeAccentColor)},
    backgroundColor: ${JSON.stringify(safeBg)},
    ...options,
  };
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const root = document.createElement('div');
  root.setAttribute('data-uui-target', '');
  root.className = '${cssPrefix}';

  const SVG_NS = 'http://www.w3.org/2000/svg';
  const els = TRAJECTORIES.map((tr, idx) => {
    const el = document.createElement('div');
    el.className = '${cssPrefix}__item';
    const rm = tr.rotationalMotion;
    if (tr.shape === 'spinner-arc' && rm) {
      const size = Math.max(8, Math.max(tr.width, tr.height));
      const c = size / 2;
      const rMid = Math.max(1, (rm.outer_radius + rm.inner_radius) / 2);
      const circumference = 2 * Math.PI * rMid;
      const sweep = Math.max(0, Math.min(360, rm.arc_sweep_deg));
      const arcLen = circumference * (sweep / 360);
      el.style.borderRadius = '0px';
      el.style.background = 'transparent';
      el.style.boxShadow = 'none';
      const svg = document.createElementNS(SVG_NS, 'svg');
      svg.setAttribute('width', String(size));
      svg.setAttribute('height', String(size));
      svg.setAttribute('viewBox', '0 0 ' + size + ' ' + size);
      svg.setAttribute('aria-hidden', 'true');
      svg.style.display = 'block';
      svg.style.overflow = 'visible';
      if (rm.track_color) {
        const track = document.createElementNS(SVG_NS, 'circle');
        const trackWidth = Math.max(1.5, rm.stroke_width * 0.18);
        const trackRadius = Math.max(trackWidth, rm.outer_radius - rm.stroke_width * 0.28);
        track.setAttribute('cx', String(c));
        track.setAttribute('cy', String(c));
        track.setAttribute('r', String(trackRadius));
        track.setAttribute('fill', 'none');
        track.setAttribute('stroke', rm.track_color);
        track.setAttribute('stroke-width', String(trackWidth));
        svg.appendChild(track);
      }
      const arc = document.createElementNS(SVG_NS, 'circle');
      arc.setAttribute('data-uui-arc', 'true');
      arc.setAttribute('cx', String(c));
      arc.setAttribute('cy', String(c));
      arc.setAttribute('r', String(rMid));
      arc.setAttribute('fill', 'none');
      arc.setAttribute('stroke', idx === 0 ? opts.accentColor : rm.ring_color);
      arc.setAttribute('stroke-width', String(rm.stroke_width));
      arc.setAttribute('stroke-linecap', 'round');
      arc.setAttribute('stroke-dasharray', String(circumference));
      arc.setAttribute('stroke-dashoffset', String(Math.max(0, circumference - arcLen)));
      arc.setAttribute('transform', 'rotate(' + (rm.start_angle_deg - sweep / 2).toFixed(2) + ' ' + c.toFixed(2) + ' ' + c.toFixed(2) + ')');
      svg.appendChild(arc);
      el.appendChild(svg);
    } else {
      el.style.borderRadius = tr.borderRadius + 'px';
      el.style.background = idx === 0 ? opts.accentColor : tr.color;
      ${isVideoMotionStage ? '' : 'if (idx === 0 && tr.label) el.textContent = tr.label;'}
    }
    root.appendChild(el);
    return el;
  });

  let elapsed = 0;
  let raf = 0;
  let last = performance.now();

  const applyFrame = (rawSec) => {
    root.style.width = opts.width + 'px';
    root.style.height = opts.height + 'px';
    root.style.background = opts.backgroundColor;
    if (els[0] && !(TRAJECTORIES[0] && TRAJECTORIES[0].shape === 'spinner-arc')) {
      els[0].style.background = opts.accentColor;
    }

    const durSec = Math.max(0.05, Number(opts.durationMs) / 1000);
    const localSec = reducedMotion
      ? durSec
      : opts.loop
        ? ((rawSec % durSec) + durSec) % durSec
        : Math.max(0, Math.min(durSec, rawSec));
    const useSpring =
      Math.abs(opts.stiffness - DEFAULT_STIFFNESS) > 0.5 || Math.abs(opts.damping - DEFAULT_DAMPING) > 0.5;

    TRAJECTORIES.forEach((tr, i) => {
      const s = sampleTrajectory(tr, localSec, durSec, opts.stiffness, opts.damping, useSpring);
      const el = els[i];
      el.style.width = s.w.toFixed(2) + 'px';
      el.style.height = s.h.toFixed(2) + 'px';
      el.style.opacity = s.opacity.toFixed(3);
      el.style.transform = \`translate3d(\${s.x.toFixed(2)}px, \${s.y.toFixed(2)}px, 0) scale(\${s.scale.toFixed(3)})\`;
      const rm = tr.rotationalMotion;
      if (rm) {
        const arc = el.querySelector('[data-uui-arc]');
        if (arc) {
          const c = Math.max(1, Math.max(tr.width, tr.height) / 2);
          const angle = rm.start_angle_deg + s.rotationDeg - rm.arc_sweep_deg / 2;
          arc.setAttribute('transform', 'rotate(' + angle.toFixed(2) + ' ' + c.toFixed(2) + ' ' + c.toFixed(2) + ')');
          if (i === 0) arc.setAttribute('stroke', opts.accentColor);
        }
      }
    });
  };

  container.appendChild(root);
  applyFrame(0);

  const tick = (now) => {
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    if (!opts.paused && !reducedMotion) {
      elapsed += dt;
      applyFrame(elapsed);
    }
    raf = requestAnimationFrame(tick);
  };
  if (!reducedMotion) raf = requestAnimationFrame(tick);

  return {
    update(next = {}) { Object.assign(opts, next); applyFrame(elapsed); },
    renderAt(t = 0, overrides = {}) { opts.paused = true; Object.assign(opts, overrides); elapsed = Number(t) || 0; applyFrame(elapsed); },
    resume() { opts.paused = false; last = performance.now(); },
    destroy() { cancelAnimationFrame(raf); root.remove(); },
  };
}
export default mount${componentName};
`;
  }

  if (strategyPath === 'svg-glass') {
    const hasMeasuredSvgHtml = measuredNodePlan.nodes.length > 0;
    const measuredSvgScript = hasMeasuredSvgHtml
      ? `${buildHtmlMeasuredNodesScript(measuredNodePlan.nodes)}\n`
      : '';
    const svgHtmlBackdropChain = safeBackdropFilter
      ? /url\s*\(/i.test(safeBackdropFilter)
        ? safeBackdropFilter.replace(/url\(\s*['"]?#[^)]*\)/gi, '__UUI_FILTER__')
        : `__UUI_FILTER__ ${safeBackdropFilter}`
      : '__UUI_FILTER__ saturate(1.25)';
    return `// Standalone ESM SVG Glass component generated by unmake-ui v3.0 (${componentName})
const SVG_NS = 'http://www.w3.org/2000/svg';
${measuredSvgScript}

function buildNormalMap(w, h, r, bevel, exp) {
  const cw = Math.max(32, Math.round(w));
  const ch = Math.max(32, Math.round(h));
  const c = document.createElement('canvas');
  c.width = cw; c.height = ch;
  const ctx = c.getContext('2d');
  if (!ctx) return '';
  const img = ctx.createImageData(cw, ch);
  const hx = cw / 2, hy = ch / 2, rad = Math.min(Math.max(0, r), hx, hy), bv = Math.max(4, bevel);
  const sd = (x, y) => {
    const qx = Math.abs(x - hx) - (hx - rad), qy = Math.abs(y - hy) - (hy - rad);
    return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - rad;
  };
  for (let y = 0; y < ch; y++) {
    for (let x = 0; x < cw; x++) {
      const d = sd(x + 0.5, y + 0.5);
      let dx = 0, dy = 0;
      if (d < 0) {
        const edge = Math.min(1, -d / bv);
        const slope = Math.pow(Math.max(0, 1 - edge), exp);
        const gx = sd(x + 1.5, y + 0.5) - sd(x - 0.5, y + 0.5);
        const gy = sd(x + 0.5, y + 1.5) - sd(x + 0.5, y - 0.5);
        const len = Math.hypot(gx, gy) || 1;
        dx = -(gx / len) * slope; dy = -(gy / len) * slope;
      }
      const i = (y * cw + x) * 4;
      img.data[i] = Math.round(128 + dx * 127);
      img.data[i + 1] = Math.round(128 + dy * 127);
      img.data[i + 2] = 128; img.data[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  return c.toDataURL('image/png');
}

export function mount${componentName}(container, options = {}) {
  const opts = {
    width: ${g.width},
    height: ${g.height},
    radius: ${g.radius},
    bevelWidth: ${g.bevelWidth},
    displacementScale: ${o.svgDisplacementScale},
    tiltDegrees: ${k.tiltDegrees},
    draggable: ${Boolean(k.draggable)},
    interactive: true,
    title: ${JSON.stringify(slots.title || '')},
    subtitle: ${JSON.stringify(slots.subtitle || '')},
    ...options,
  };
  const filterId = 'uui-svg-' + Math.random().toString(36).slice(2, 10);
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  const root = document.createElement('div');
  root.setAttribute('data-uui-target', '');
  root.className = '${cssPrefix}';

  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('class', '${cssPrefix}__svg-defs');
  svg.setAttribute('width', '0');
  svg.setAttribute('height', '0');
  svg.setAttribute('aria-hidden', 'true');
  const defs = document.createElementNS(SVG_NS, 'defs');
  const filter = document.createElementNS(SVG_NS, 'filter');
  filter.setAttribute('id', filterId);
  filter.setAttribute('color-interpolation-filters', 'sRGB');
  const feImg = document.createElementNS(SVG_NS, 'feImage');
  feImg.setAttribute('result', 'normalMap');
  feImg.setAttribute('x', '0'); feImg.setAttribute('y', '0');
  feImg.setAttribute('width', '100%'); feImg.setAttribute('height', '100%');
  feImg.setAttribute('preserveAspectRatio', 'none');
  const feDisp = document.createElementNS(SVG_NS, 'feDisplacementMap');
  feDisp.setAttribute('in', 'SourceGraphic');
  feDisp.setAttribute('in2', 'normalMap');
  feDisp.setAttribute('xChannelSelector', 'R');
  feDisp.setAttribute('yChannelSelector', 'G');
  feDisp.setAttribute('result', 'refracted');
  const feSat = document.createElementNS(SVG_NS, 'feColorMatrix');
  feSat.setAttribute('in', 'refracted');
  feSat.setAttribute('type', 'saturate');
  feSat.setAttribute('values', '1.25');
  filter.append(feImg, feDisp, feSat);
  defs.appendChild(filter);
  svg.appendChild(defs);

  const content = document.createElement('div');
  content.className = '${cssPrefix}__content';
  ${hasMeasuredSvgHtml ? 'mountMeasuredNodes(content, {});' : `const titleEl = document.createElement('div');
  titleEl.className = '${cssPrefix}__title';
  const subEl = document.createElement('div');
  subEl.className = '${cssPrefix}__subtitle';
  content.append(titleEl, subEl);`}
  root.append(svg, content);

  const backdropCss = (${JSON.stringify(svgHtmlBackdropChain)}).replace(/__UUI_FILTER__/g, 'url(#' + filterId + ')');
  const apply = () => {
    root.style.width = opts.width + 'px';
    root.style.height = opts.height + 'px';
    root.style.borderRadius = opts.radius + 'px';
    root.style.backdropFilter = backdropCss;
    root.style.webkitBackdropFilter = backdropCss;
    feDisp.setAttribute('scale', String(opts.displacementScale));
    feImg.setAttribute('href', buildNormalMap(opts.width, opts.height, opts.radius, opts.bevelWidth, ${o.bevelExponent}));
    ${hasMeasuredSvgHtml ? '' : `titleEl.textContent = String(opts.title || '');
    subEl.textContent = String(opts.subtitle || '');`}
  };

  let drag = { active: false, x: 0, y: 0, sx: 0, sy: 0 };
  const onUp = () => { drag.active = false; };
  root.addEventListener('pointerdown', (e) => {
    if (!opts.interactive || !opts.draggable || reducedMotion) return;
    drag.active = true; drag.sx = e.clientX - drag.x; drag.sy = e.clientY - drag.y;
  });
  root.addEventListener('pointermove', (e) => {
    if (!opts.interactive || reducedMotion) return;
    const r = root.getBoundingClientRect();
    const nx = (e.clientX - r.left) / Math.max(1, r.width) - 0.5;
    const ny = (e.clientY - r.top) / Math.max(1, r.height) - 0.5;
    if (drag.active && opts.draggable) { drag.x = e.clientX - drag.sx; drag.y = e.clientY - drag.sy; }
    root.style.transform = \`translate3d(\${drag.x.toFixed(1)}px, \${drag.y.toFixed(1)}px, 0) perspective(900px) rotateX(\${(-ny * opts.tiltDegrees).toFixed(2)}deg) rotateY(\${(nx * opts.tiltDegrees).toFixed(2)}deg) scale(1.015)\`;
  });
  root.addEventListener('pointerleave', () => {
    if (!reducedMotion) root.style.transform = \`translate3d(\${drag.x.toFixed(1)}px, \${drag.y.toFixed(1)}px, 0)\`;
  });
  window.addEventListener('pointerup', onUp);

  container.appendChild(root);
  apply();
  return {
    update(next = {}) { Object.assign(opts, next); apply(); },
    renderAt(_t = 0, overrides = {}) { Object.assign(opts, overrides); apply(); },
    resume() {},
    destroy() { window.removeEventListener('pointerup', onUp); root.remove(); },
  };
}
export default mount${componentName};
`;
  }

  // WebGL2 ESM
  const nonSamplerUniforms = shaderManifest.uniforms
    .filter((u) => u.kind !== 'sampler')
    .map((u) => ({ name: u.name, glslType: u.glslType }));

  return `// Standalone ESM WebGL2 component generated by unmake-ui v3.0 (${componentName})
const VERTEX_SHADER = ${JSON.stringify(shaderManifest.vertex)};
const FRAGMENT_SHADER = ${JSON.stringify(shaderManifest.fragment)};
const UNIFORM_MANIFEST = ${JSON.stringify(nonSamplerUniforms)};
const CONSTANT_UNIFORMS = ${JSON.stringify(constantUniforms)};

function parseColorToRgb(color, fallback) {
  const s = String(color || '').trim();
  const m6 = /^#([0-9a-f]{6})(?:[0-9a-f]{2})?$/i.exec(s);
  if (m6) {
    const n = parseInt(m6[1], 16);
    return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
  }
  const m3 = /^#([0-9a-f]{3})$/i.exec(s);
  if (m3) return [parseInt(m3[1][0]+m3[1][0], 16)/255, parseInt(m3[1][1]+m3[1][1], 16)/255, parseInt(m3[1][2]+m3[1][2], 16)/255];
  const rgba = /^rgba?\\(\\s*([\\d.]+)\\s*,\\s*([\\d.]+)\\s*,\\s*([\\d.]+)/i.exec(s);
  if (rgba) return [Number(rgba[1])/255, Number(rgba[2])/255, Number(rgba[3])/255];
  return fallback;
}

export function mount${componentName}(container, options = {}) {
  const opts = {
    width: ${g.width},
    height: ${g.height},
    radius: ${g.radius},
    bevelWidth: ${g.bevelWidth},
    squircleN: ${g.squircleN},
    refraction: ${o.refraction},
    dispersion: ${o.dispersion},
    metalness: ${o.metalness},
    iridescence: ${o.iridescence},
    rippleScale: ${o.rippleScale},
    speed: ${o.speed},
    bloom: ${o.bloom},
    grain: ${o.grain},
    glitter: ${o.glitter},
    curl: ${o.curl},
    tint: ${JSON.stringify(tintHex)},
    interactive: ${Boolean(k.pointerReactive)},
    title: ${JSON.stringify(slots.title || '')},
    subtitle: ${JSON.stringify(slots.subtitle || '')},
    paused: false,
    ...options,
  };

  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const root = document.createElement('div');
  root.setAttribute('data-uui-target', '');
  root.className = '${cssPrefix}';
  Object.assign(root.style, {
    width: opts.width + 'px',
    height: opts.height + 'px',
    borderRadius: opts.radius + 'px',
  });

  const canvas = document.createElement('canvas');
  canvas.className = '${cssPrefix}__canvas';
  root.appendChild(canvas);

  const content = document.createElement('div');
  content.className = '${cssPrefix}__content';
  const titleEl = document.createElement('div');
  titleEl.className = '${cssPrefix}__title';
  const subEl = document.createElement('div');
  subEl.className = '${cssPrefix}__subtitle';
  if (opts.title || opts.subtitle) {
    titleEl.textContent = String(opts.title || '');
    subEl.textContent = String(opts.subtitle || '');
    content.append(titleEl, subEl);
    root.appendChild(content);
  }
  container.appendChild(root);

  const gl = canvas.getContext('webgl2', { alpha: true, antialias: true, preserveDrawingBuffer: true });
  let prog = null, vs = null, fs = null;
  const locs = new Map();
  if (gl) {
    const compile = (type, src) => {
      const sh = gl.createShader(type);
      gl.shaderSource(sh, src);
      gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) { gl.deleteShader(sh); return null; }
      return sh;
    };
    vs = compile(gl.VERTEX_SHADER, VERTEX_SHADER);
    fs = compile(gl.FRAGMENT_SHADER, FRAGMENT_SHADER);
    if (vs && fs) {
      prog = gl.createProgram();
      gl.attachShader(prog, vs);
      gl.attachShader(prog, fs);
      gl.linkProgram(prog);
      if (gl.getProgramParameter(prog, gl.LINK_STATUS)) {
        for (const u of UNIFORM_MANIFEST) locs.set(u.name, gl.getUniformLocation(prog, u.name));
        const attrCount = Number(gl.getProgramParameter(prog, gl.ACTIVE_ATTRIBUTES) || 0);
        if (attrCount > 0) {
          const vbo = gl.createBuffer();
          if (vbo) {
            gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
            gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
            for (let ai = 0; ai < attrCount; ai += 1) {
              const info = gl.getActiveAttrib(prog, ai);
              if (!info || info.name.startsWith('gl_')) continue;
              const aloc = gl.getAttribLocation(prog, info.name);
              if (aloc >= 0) { gl.enableVertexAttribArray(aloc); gl.vertexAttribPointer(aloc, 2, gl.FLOAT, false, 0, 0); }
            }
          }
        }
      } else {
        gl.deleteProgram(prog); prog = null;
      }
    }
  }

  const ptr = { x: 0.5, y: 0.5, vx: 0, vy: 0 };
  let hovered = false;
  let elapsed = 0;

  const draw = (tSec = elapsed) => {
    root.style.width = opts.width + 'px';
    root.style.height = opts.height + 'px';
    root.style.borderRadius = opts.radius + 'px';
    if (!gl || !prog) return;
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.useProgram(prog);
    const rgb = parseColorToRgb(opts.tint, [${o.tint.join(', ')}]);
    const effT = reducedMotion ? 0 : tSec;
    const effSpeed = reducedMotion ? 0 : opts.speed;

    for (const u of UNIFORM_MANIFEST) {
      const loc = locs.get(u.name);
      if (loc === null || loc === undefined) continue;
      switch (u.name) {
        case 'uResolution': case 'iResolution': case 'u_resolution': case 'resolution':
          if (u.glslType === 'vec3') gl.uniform3f(loc, canvas.width, canvas.height, 1);
          else gl.uniform2f(loc, canvas.width, canvas.height);
          break;
        case 'uTime': case 'iTime': case 'u_time': case 'time': gl.uniform1f(loc, effT); break;
        case 'uPointer': case 'u_pointer': case 'uMouse': case 'iMouse': case 'u_mouse':
          if (u.glslType === 'vec4') gl.uniform4f(loc, ptr.x * canvas.width, ptr.y * canvas.height, 0, 0);
          else gl.uniform2f(loc, ptr.x, ptr.y);
          break;
        case 'uPointerVel': gl.uniform2f(loc, ptr.vx, ptr.vy); break;
        case 'uHasBg': gl.uniform1f(loc, 0); break;
        case 'uRefraction': gl.uniform1f(loc, opts.refraction); break;
        case 'uDispersion': gl.uniform1f(loc, opts.dispersion); break;
        case 'uBevel': gl.uniform1f(loc, opts.bevelWidth); break;
        case 'uBevelExp': gl.uniform1f(loc, ${o.bevelExponent}); break;
        case 'uRadius': gl.uniform1f(loc, opts.radius); break;
        case 'uSquircleN': gl.uniform1f(loc, opts.squircleN); break;
        case 'uFresnelPower': gl.uniform1f(loc, ${o.fresnelPower}); break;
        case 'uRimIntensity': gl.uniform1f(loc, ${o.rimIntensity} + (hovered ? 0.14 : 0)); break;
        case 'uMetaball': gl.uniform1f(loc, ${g.metaball ? 1 : 0}); break;
        case 'uTint': gl.uniform3f(loc, rgb[0], rgb[1], rgb[2]); break;
        case 'uSpeed': gl.uniform1f(loc, effSpeed); break;
        case 'uMetalness': gl.uniform1f(loc, opts.metalness); break;
        case 'uIridescence': gl.uniform1f(loc, opts.iridescence); break;
        case 'uRippleScale': gl.uniform1f(loc, opts.rippleScale); break;
        case 'uDarkHorizon': gl.uniform1f(loc, ${o.darkHorizon}); break;
        case 'uKeyAngle': gl.uniform1f(loc, ${o.keyAngle}); break;
        case 'uKeySharpness': gl.uniform1f(loc, ${o.keySharpness}); break;
        case 'uContrast': gl.uniform1f(loc, ${o.contrast}); break;
        case 'uBloom': gl.uniform1f(loc, opts.bloom); break;
        case 'uGrain': gl.uniform1f(loc, opts.grain); break;
        case 'uGlitter': gl.uniform1f(loc, opts.glitter); break;
        case 'uCurl': gl.uniform1f(loc, opts.curl); break;
        default: {
          const val = CONSTANT_UNIFORMS[u.name];
          if (val === undefined) break;
          if (u.glslType === 'int' || u.glslType === 'bool') gl.uniform1i(loc, Number(val));
          else if (u.glslType === 'float') gl.uniform1f(loc, Number(val));
          else if (Array.isArray(val)) {
            if (u.glslType === 'vec2') gl.uniform2f(loc, val[0] ?? 0, val[1] ?? 0);
            else if (u.glslType === 'vec3') gl.uniform3f(loc, val[0] ?? 0, val[1] ?? 0, val[2] ?? 0);
            else if (u.glslType === 'vec4') gl.uniform4f(loc, val[0] ?? 0, val[1] ?? 0, val[2] ?? 0, val[3] ?? 1);
          }
        }
      }
    }
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  };

  const resize = () => {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const r = root.getBoundingClientRect();
    const w = Math.max(2, Math.round((r.width || opts.width) * dpr));
    const h = Math.max(2, Math.round((r.height || opts.height) * dpr));
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
    draw(elapsed);
  };
  const ro = new ResizeObserver(resize);
  ro.observe(root);
  resize();

  root.addEventListener('pointerenter', () => { if (!opts.interactive) return; hovered = true; draw(elapsed); });
  root.addEventListener('pointerleave', () => { hovered = false; ptr.x = 0.5; ptr.y = 0.5; ptr.vx = 0; ptr.vy = 0; draw(elapsed); });
  root.addEventListener('pointermove', (e) => {
    if (!opts.interactive) return;
    const r = root.getBoundingClientRect();
    const nx = Math.max(0, Math.min(1, (e.clientX - r.left) / Math.max(1, r.width)));
    const ny = Math.max(0, Math.min(1, 1 - (e.clientY - r.top) / Math.max(1, r.height)));
    ptr.vx = (nx - ptr.x) * 8; ptr.vy = (ny - ptr.y) * 8; ptr.x = nx; ptr.y = ny;
    draw(elapsed);
  });

  let raf = 0;
  let last = performance.now();
  const loop = (now) => {
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    if (!opts.paused && !reducedMotion) {
      elapsed += dt;
      ptr.vx *= Math.exp(-dt * 6);
      ptr.vy *= Math.exp(-dt * 6);
      draw(elapsed);
    }
    raf = requestAnimationFrame(loop);
  };
  if (!reducedMotion) raf = requestAnimationFrame(loop);

  return {
    update(next = {}) { Object.assign(opts, next); resize(); },
    renderAt(t = 0, overrides = {}) {
      opts.paused = true;
      if (Array.isArray(overrides.pointer)) { ptr.x = Number(overrides.pointer[0]); ptr.y = Number(overrides.pointer[1]); }
      Object.assign(opts, overrides);
      elapsed = Number(t) || 0;
      draw(elapsed);
    },
    resume() { opts.paused = false; last = performance.now(); },
    destroy() {
      cancelAnimationFrame(raf);
      ro.disconnect();
      if (gl && prog) gl.deleteProgram(prog);
      if (gl && vs) gl.deleteShader(vs);
      if (gl && fs) gl.deleteShader(fs);
      root.remove();
    },
  };
}
export default mount${componentName};
`;
}

// ============================================================================
// VUE 3 SFC EMITTER (4 Paths + Full Uniform Manifest + ResizeObserver)
// ============================================================================

function buildVueSfc() {
  if (strategyPath === 'interactive-dom') {
    if (domKind === 'tabs') {
      const defaultItems = extractDefaultTabItems();
      return `<script setup lang="ts">
import { ref } from 'vue';

interface Props {
  items?: string[];
  defaultActiveIndex?: number;
  accentColor?: string;
  surfaceColor?: string;
  textColor?: string;
  disabled?: boolean;
}

const props = withDefaults(defineProps<Props>(), {
  items: () => ${JSON.stringify(defaultItems)},
  defaultActiveIndex: ${Number(primaryControl?.activeIndex) || 0},
  accentColor: ${JSON.stringify(safeAccentColor)},
  surfaceColor: ${JSON.stringify(safeSurfaceBg)},
  textColor: ${JSON.stringify(safeTextColor)},
  disabled: false,
});

const emit = defineEmits<{ (e: 'change', index: number, label: string): void }>();
const activeIndex = ref(props.defaultActiveIndex);

function select(idx: number) {
  if (props.disabled) return;
  const len = props.items.length;
  activeIndex.value = ((idx % len) + len) % len;
  emit('change', activeIndex.value, props.items[activeIndex.value]);
}
</script>

<template>
  <div
    data-uui-target
    role="tablist"
    class="${cssPrefix}"
    :style="{ '--${cssPrefix}-accent': accentColor, '--${cssPrefix}-surface': surfaceColor, '--${cssPrefix}-text': textColor }"
  >
    <button
      v-for="(item, idx) in items"
      :key="idx"
      type="button"
      role="tab"
      :aria-selected="idx === activeIndex"
      :tabindex="idx === activeIndex ? 0 : -1"
      :disabled="disabled"
      class="${cssPrefix}__tab"
      :class="{ 'is-selected': idx === activeIndex }"
      @click="select(idx)"
      @keydown.arrow-right.prevent="select(idx + 1)"
      @keydown.arrow-left.prevent="select(idx - 1)"
      @keydown.home.prevent="select(0)"
      @keydown.end.prevent="select(items.length - 1)"
    >
      {{ item }}
    </button>
  </div>
</template>

<style scoped>
${buildComponentCss()}
.${cssPrefix}__tab.is-selected {
  background: var(--${cssPrefix}-accent, ${safeAccentColor});
  color: #ffffff;
}
</style>
`;
    }

    return `<script setup lang="ts">
interface Props {
  title?: string;
  subtitle?: string;
  accentColor?: string;
  surfaceColor?: string;
  textColor?: string;
  interactive?: boolean;
}

withDefaults(defineProps<Props>(), {
  title: ${JSON.stringify(slots.title || componentName)},
  subtitle: ${JSON.stringify(slots.subtitle || '')},
  accentColor: ${JSON.stringify(safeAccentColor)},
  surfaceColor: ${JSON.stringify(safeSurfaceBg)},
  textColor: ${JSON.stringify(safeTextColor)},
  interactive: true,
});
</script>

<template>
  <div
    data-uui-target
    class="${cssPrefix}"
    :class="{ '${cssPrefix}--interactive': interactive }"
    :style="{ '--${cssPrefix}-accent': accentColor, '--${cssPrefix}-surface': surfaceColor, '--${cssPrefix}-text': textColor }"
  >
    <slot>
      <span aria-hidden="true" class="${cssPrefix}__accent-bar" />
      <div v-if="title" class="${cssPrefix}__title">{{ title }}</div>
      <div v-if="subtitle" class="${cssPrefix}__subtitle">{{ subtitle }}</div>
    </slot>
  </div>
</template>

<style scoped>
${buildComponentCss()}
</style>
`;
  }

  if (strategyPath === 'kinetic-dom') {
    return `<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue';

interface Props {
  width?: number;
  height?: number;
  stiffness?: number;
  damping?: number;
  durationMs?: number;
  loop?: boolean;
  accentColor?: string;
  backgroundColor?: string;
}

const props = withDefaults(defineProps<Props>(), {
  width: ${stageWidth},
  height: ${stageHeight},
  stiffness: ${k.stiffness},
  damping: ${k.damping},
  durationMs: ${defaultDurationMs},
  loop: ${Boolean(k.loop || true)},
  accentColor: ${JSON.stringify(trajectories[0]?.color || safeAccentColor)},
  backgroundColor: ${JSON.stringify(safeBg)},
});

const TRAJECTORIES = ${JSON.stringify(trajectories)};
const DEFAULT_STIFFNESS = ${k.stiffness};
const DEFAULT_DAMPING = ${k.damping};
const DEFAULT_MASS = ${k.mass || 1};
const itemEls = ref<HTMLDivElement[]>([]);
let raf = 0;

function evalSpring(tSec: number, stiffness: number, damping: number): number {
  if (tSec <= 0) return 0;
  const kVal = Math.max(1, stiffness);
  const cVal = Math.max(0.1, damping);
  const mVal = Math.max(0.05, DEFAULT_MASS);
  const w0 = Math.sqrt(kVal / mVal);
  const zeta = cVal / (2 * Math.sqrt(kVal * mVal));
  if (zeta < 0.999) {
    const wd = w0 * Math.sqrt(1 - zeta * zeta);
    return 1 - Math.exp(-zeta * w0 * tSec) * (Math.cos(wd * tSec) + (zeta / Math.sqrt(1 - zeta * zeta)) * Math.sin(wd * tSec));
  }
  if (zeta <= 1.001) return 1 - Math.exp(-w0 * tSec) * (1 + w0 * tSec);
  const s = Math.sqrt(zeta * zeta - 1);
  const r1 = -w0 * (zeta - s);
  const r2 = -w0 * (zeta + s);
  return 1 - (r2 * Math.exp(r1 * tSec) - r1 * Math.exp(r2 * tSec)) / (r2 - r1);
}

function sampleTrajectory(tr: (typeof TRAJECTORIES)[number], tSec: number, durSec: number, stiffness: number, damping: number, useSpring: boolean) {
  const kfs = tr.keyframes || [];
  if (!useSpring && kfs.length >= 2) {
    const tFirst = kfs[0].t;
    const tLast = kfs[kfs.length - 1].t;
    const span = Math.max(1e-4, tLast - tFirst);
    const normT = Math.max(0, Math.min(1, tSec / Math.max(0.05, durSec)));
    const targetT = tFirst + normT * span;
    let hi = 1;
    while (hi < kfs.length - 1 && kfs[hi].t < targetT) hi++;
    const a = kfs[hi - 1];
    const b = kfs[hi];
    const u = Math.max(0, Math.min(1, (targetT - a.t) / Math.max(1e-5, b.t - a.t)));
    return {
      x: a.x + (b.x - a.x) * u,
      y: a.y + (b.y - a.y) * u,
      w: a.w + (b.w - a.w) * u,
      h: a.h + (b.h - a.h) * u,
      opacity: a.opacity + (b.opacity - a.opacity) * u,
      scale: a.scale + (b.scale - a.scale) * u,
    };
  }
  const p = evalSpring(tSec, stiffness, damping);
  return {
    x: tr.startX + (tr.endX - tr.startX) * p,
    y: tr.startY + (tr.endY - tr.startY) * p,
    w: tr.width,
    h: tr.height,
    opacity: 1,
    scale: 1,
  };
}

onMounted(() => {
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  let elapsed = 0;
  let last = performance.now();
  const draw = (tSec: number) => {
    const dur = Math.max(0.05, props.durationMs / 1000);
    const local = reduced ? dur : props.loop ? ((tSec % dur) + dur) % dur : Math.max(0, Math.min(dur, tSec));
    const useSpring = Math.abs(props.stiffness - DEFAULT_STIFFNESS) > 0.5 || Math.abs(props.damping - DEFAULT_DAMPING) > 0.5;
    TRAJECTORIES.forEach((tr, i) => {
      const el = itemEls.value[i];
      if (!el) return;
      const s = sampleTrajectory(tr, local, dur, props.stiffness, props.damping, useSpring);
      el.style.width = s.w.toFixed(2) + 'px';
      el.style.height = s.h.toFixed(2) + 'px';
      el.style.opacity = s.opacity.toFixed(3);
      el.style.transform = \`translate3d(\${s.x.toFixed(2)}px, \${s.y.toFixed(2)}px, 0) scale(\${s.scale.toFixed(3)})\`;
    });
  };
  draw(0);
  if (!reduced) {
    const tick = (now: number) => {
      elapsed += Math.min(0.05, (now - last) / 1000);
      last = now;
      draw(elapsed);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
  }
});

onBeforeUnmount(() => cancelAnimationFrame(raf));
</script>

<template>
  <div data-uui-target class="${cssPrefix}" :style="{ width: width + 'px', height: height + 'px', background: backgroundColor }">
    <div
      v-for="(tr, idx) in TRAJECTORIES"
      :key="tr.id"
      :ref="(el) => { if (el) itemEls[idx] = el as HTMLDivElement; }"
      class="${cssPrefix}__item"
      :style="{ width: tr.width + 'px', height: tr.height + 'px', borderRadius: tr.borderRadius + 'px', background: idx === 0 ? accentColor : tr.color }"
    >
      {{ idx === 0 ? tr.label : '' }}
    </div>
  </div>
</template>

<style scoped>
${buildComponentCss()}
</style>
`;
  }

  if (strategyPath === 'svg-glass') {
    return `<script setup lang="ts">
import { onMounted, ref } from 'vue';

interface Props {
  width?: number;
  height?: number;
  radius?: number;
  displacementScale?: number;
  title?: string;
  subtitle?: string;
}

const props = withDefaults(defineProps<Props>(), {
  width: ${g.width},
  height: ${g.height},
  radius: ${g.radius},
  displacementScale: ${o.svgDisplacementScale},
  title: ${JSON.stringify(slots.title || '')},
  subtitle: ${JSON.stringify(slots.subtitle || '')},
});

const filterId = 'uui-svg-' + Math.random().toString(36).slice(2, 10);
const normalMap = ref('');

onMounted(() => {
  const w = Math.max(32, Math.round(props.width));
  const h = Math.max(32, Math.round(props.height));
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const ctx = c.getContext('2d');
  if (!ctx) return;
  const img = ctx.createImageData(w, h);
  const hx = w / 2, hy = h / 2, r = Math.min(props.radius, hx, hy), bv = Math.max(4, ${g.bevelWidth});
  const sd = (x: number, y: number) => {
    const qx = Math.abs(x - hx) - (hx - r), qy = Math.abs(y - hy) - (hy - r);
    return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
  };
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const d = sd(x + 0.5, y + 0.5);
      let dx = 0, dy = 0;
      if (d < 0) {
        const slope = Math.pow(Math.max(0, 1 - Math.min(1, -d / bv)), ${o.bevelExponent});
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
  normalMap.value = c.toDataURL('image/png');
});
</script>

<template>
  <div
    data-uui-target
    class="${cssPrefix}"
    :style="{ width: width + 'px', height: height + 'px', borderRadius: radius + 'px', backdropFilter: \`url(#\${filterId}) saturate(1.25)\` }"
  >
    <svg class="${cssPrefix}__svg-defs" width="0" height="0" aria-hidden="true">
      <defs>
        <filter :id="filterId" color-interpolation-filters="sRGB">
          <feImage v-if="normalMap" :href="normalMap" result="normalMap" x="0" y="0" width="100%" height="100%" preserveAspectRatio="none" />
          <feDisplacementMap in="SourceGraphic" in2="normalMap" :scale="displacementScale" xChannelSelector="R" yChannelSelector="G" />
        </filter>
      </defs>
    </svg>
    <div class="${cssPrefix}__content">
      <slot>
        <div v-if="title" class="${cssPrefix}__title">{{ title }}</div>
        <div v-if="subtitle" class="${cssPrefix}__subtitle">{{ subtitle }}</div>
      </slot>
    </div>
  </div>
</template>

<style scoped>
${buildComponentCss()}
</style>
`;
  }

  // Vue 3 WebGL2 with FULL uniform manifest binding & ResizeObserver
  const nonSamplerUniforms = shaderManifest.uniforms
    .filter((u) => u.kind !== 'sampler')
    .map((u) => ({ name: u.name, glslType: u.glslType }));

  return `<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue';

interface Props {
  width?: number;
  height?: number;
  radius?: number;
  bevelWidth?: number;
  speed?: number;
  metalness?: number;
  iridescence?: number;
  refraction?: number;
  dispersion?: number;
  rippleScale?: number;
  tint?: string;
  interactive?: boolean;
}

const props = withDefaults(defineProps<Props>(), {
  width: ${g.width},
  height: ${g.height},
  radius: ${g.radius},
  bevelWidth: ${g.bevelWidth},
  speed: ${o.speed},
  metalness: ${o.metalness},
  iridescence: ${o.iridescence},
  refraction: ${o.refraction},
  dispersion: ${o.dispersion},
  rippleScale: ${o.rippleScale},
  tint: ${JSON.stringify(tintHex)},
  interactive: ${Boolean(k.pointerReactive)},
});

const VERT = ${JSON.stringify(shaderManifest.vertex)};
const FRAG = ${JSON.stringify(shaderManifest.fragment)};
const UNIFORMS = ${JSON.stringify(nonSamplerUniforms)};
const CONSTANTS: Record<string, number | number[] | boolean> = ${JSON.stringify(constantUniforms)};

const rootRef = ref<HTMLDivElement | null>(null);
const canvasRef = ref<HTMLCanvasElement | null>(null);
const ptr = { x: 0.5, y: 0.5, vx: 0, vy: 0 };
let raf = 0;
let cleanup: (() => void) | null = null;

function parseColor(color: string): [number, number, number] {
  const m = /^#([0-9a-f]{6})$/i.exec(color.trim());
  if (!m) return [${o.tint.join(', ')}];
  const n = parseInt(m[1], 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

function onPointerMove(e: PointerEvent) {
  if (!props.interactive || !rootRef.value) return;
  const r = rootRef.value.getBoundingClientRect();
  const nx = Math.max(0, Math.min(1, (e.clientX - r.left) / Math.max(1, r.width)));
  const ny = Math.max(0, Math.min(1, 1 - (e.clientY - r.top) / Math.max(1, r.height)));
  ptr.vx = (nx - ptr.x) * 8;
  ptr.vy = (ny - ptr.y) * 8;
  ptr.x = nx;
  ptr.y = ny;
}

function onPointerLeave() {
  ptr.x = 0.5; ptr.y = 0.5; ptr.vx = 0; ptr.vy = 0;
}

onMounted(() => {
  const canvas = canvasRef.value;
  const root = rootRef.value;
  if (!canvas || !root) return;
  const gl = canvas.getContext('webgl2', { alpha: true, antialias: true });
  if (!gl) return;

  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const compile = (t: number, s: string) => {
    const sh = gl.createShader(t);
    if (!sh) return null;
    gl.shaderSource(sh, s);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) { gl.deleteShader(sh); return null; }
    return sh;
  };
  const vs = compile(gl.VERTEX_SHADER, VERT);
  const fs = compile(gl.FRAGMENT_SHADER, FRAG);
  if (!vs || !fs) return;
  const prog = gl.createProgram()!;
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return;

  const locs = new Map<string, WebGLUniformLocation | null>();
  for (const u of UNIFORMS) locs.set(u.name, gl.getUniformLocation(prog, u.name));
  const attrCount = Number(gl.getProgramParameter(prog, gl.ACTIVE_ATTRIBUTES) || 0);
  if (attrCount > 0) {
    const vbo = gl.createBuffer();
    if (vbo) {
      gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
      for (let ai = 0; ai < attrCount; ai += 1) {
        const info = gl.getActiveAttrib(prog, ai);
        if (!info || info.name.startsWith('gl_')) continue;
        const aloc = gl.getAttribLocation(prog, info.name);
        if (aloc >= 0) { gl.enableVertexAttribArray(aloc); gl.vertexAttribPointer(aloc, 2, gl.FLOAT, false, 0, 0); }
      }
    }
  }

  let elapsed = 0;
  const draw = (tSec: number) => {
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.useProgram(prog);
    const rgb = parseColor(props.tint);
    for (const u of UNIFORMS) {
      const loc = locs.get(u.name);
      if (!loc) continue;
      switch (u.name) {
        case 'uResolution': gl.uniform2f(loc, canvas.width, canvas.height); break;
        case 'uTime': gl.uniform1f(loc, reduced ? 0 : tSec); break;
        case 'uPointer': gl.uniform2f(loc, ptr.x, ptr.y); break;
        case 'uPointerVel': gl.uniform2f(loc, ptr.vx, ptr.vy); break;
        case 'uHasBg': gl.uniform1f(loc, 0); break;
        case 'uRefraction': gl.uniform1f(loc, props.refraction); break;
        case 'uDispersion': gl.uniform1f(loc, props.dispersion); break;
        case 'uBevel': gl.uniform1f(loc, props.bevelWidth); break;
        case 'uBevelExp': gl.uniform1f(loc, ${o.bevelExponent}); break;
        case 'uRadius': gl.uniform1f(loc, props.radius); break;
        case 'uSquircleN': gl.uniform1f(loc, ${g.squircleN}); break;
        case 'uFresnelPower': gl.uniform1f(loc, ${o.fresnelPower}); break;
        case 'uRimIntensity': gl.uniform1f(loc, ${o.rimIntensity}); break;
        case 'uMetaball': gl.uniform1f(loc, ${g.metaball ? 1 : 0}); break;
        case 'uTint': gl.uniform3f(loc, rgb[0], rgb[1], rgb[2]); break;
        case 'uSpeed': gl.uniform1f(loc, reduced ? 0 : props.speed); break;
        case 'uMetalness': gl.uniform1f(loc, props.metalness); break;
        case 'uIridescence': gl.uniform1f(loc, props.iridescence); break;
        case 'uRippleScale': gl.uniform1f(loc, props.rippleScale); break;
        case 'uDarkHorizon': gl.uniform1f(loc, ${o.darkHorizon}); break;
        case 'uKeyAngle': gl.uniform1f(loc, ${o.keyAngle}); break;
        case 'uKeySharpness': gl.uniform1f(loc, ${o.keySharpness}); break;
        case 'uContrast': gl.uniform1f(loc, ${o.contrast}); break;
        case 'uBloom': gl.uniform1f(loc, ${o.bloom}); break;
        case 'uGrain': gl.uniform1f(loc, ${o.grain}); break;
        case 'uGlitter': gl.uniform1f(loc, ${o.glitter}); break;
        case 'uCurl': gl.uniform1f(loc, ${o.curl}); break;
        default: {
          const val = CONSTANTS[u.name];
          if (typeof val === 'number') gl.uniform1f(loc, val);
          else if (Array.isArray(val) && u.glslType === 'vec3') gl.uniform3f(loc, val[0] ?? 0, val[1] ?? 0, val[2] ?? 0);
        }
      }
    }
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  };

  const resize = () => {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const r = root.getBoundingClientRect();
    canvas.width = Math.max(2, Math.round(r.width * dpr));
    canvas.height = Math.max(2, Math.round(r.height * dpr));
    draw(elapsed);
  };
  const ro = new ResizeObserver(resize);
  ro.observe(root);
  resize();

  let last = performance.now();
  const loop = (now: number) => {
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    if (!reduced) {
      elapsed += dt;
      ptr.vx *= Math.exp(-dt * 6);
      ptr.vy *= Math.exp(-dt * 6);
      draw(elapsed);
      raf = requestAnimationFrame(loop);
    }
  };
  if (!reduced) raf = requestAnimationFrame(loop);

  cleanup = () => {
    cancelAnimationFrame(raf);
    ro.disconnect();
    gl.deleteProgram(prog);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
  };
});

onBeforeUnmount(() => cleanup?.());
</script>

<template>
  <div
    ref="rootRef"
    data-uui-target
    class="${cssPrefix}"
    :style="{ width: width + 'px', height: height + 'px', borderRadius: radius + 'px' }"
    @pointermove="onPointerMove"
    @pointerleave="onPointerLeave"
  >
    <canvas ref="canvasRef" class="${cssPrefix}__canvas" />
    <div class="${cssPrefix}__content"><slot /></div>
  </div>
</template>

<style scoped>
${buildComponentCss()}
</style>
`;
}

// ============================================================================
// SVELTE 5 COMPONENT EMITTER (4 Paths + Full Uniform Manifest + ResizeObserver)
// ============================================================================

function buildSvelteComponent() {
  if (strategyPath === 'interactive-dom') {
    if (domKind === 'tabs') {
      const defaultItems = extractDefaultTabItems();
      return `<script lang="ts">
  interface Props {
    items?: string[];
    defaultActiveIndex?: number;
    accentColor?: string;
    surfaceColor?: string;
    textColor?: string;
    disabled?: boolean;
    onchange?: (index: number, label: string) => void;
  }
  let {
    items = ${JSON.stringify(defaultItems)},
    defaultActiveIndex = ${Number(primaryControl?.activeIndex) || 0},
    accentColor = ${JSON.stringify(safeAccentColor)},
    surfaceColor = ${JSON.stringify(safeSurfaceBg)},
    textColor = ${JSON.stringify(safeTextColor)},
    disabled = false,
    onchange,
  }: Props = $props();

  let activeIndex = $state(defaultActiveIndex);
  function select(idx: number) {
    if (disabled || items.length === 0) return;
    activeIndex = ((idx % items.length) + items.length) % items.length;
    onchange?.(activeIndex, items[activeIndex]);
  }
</script>

<div
  data-uui-target
  role="tablist"
  class="${cssPrefix}"
  style:--${cssPrefix}-accent={accentColor}
  style:--${cssPrefix}-surface={surfaceColor}
  style:--${cssPrefix}-text={textColor}
>
  {#each items as item, idx}
    <button
      type="button"
      role="tab"
      aria-selected={idx === activeIndex}
      tabindex={idx === activeIndex ? 0 : -1}
      {disabled}
      class="${cssPrefix}__tab"
      class:is-selected={idx === activeIndex}
      onclick={() => select(idx)}
      onkeydown={(e) => {
        if (e.key === 'ArrowRight') { e.preventDefault(); select(idx + 1); }
        else if (e.key === 'ArrowLeft') { e.preventDefault(); select(idx - 1); }
        else if (e.key === 'Home') { e.preventDefault(); select(0); }
        else if (e.key === 'End') { e.preventDefault(); select(items.length - 1); }
      }}
    >
      {item}
    </button>
  {/each}
</div>

<style>
${buildComponentCss()}
.${cssPrefix}__tab.is-selected {
  background: var(--${cssPrefix}-accent, ${safeAccentColor});
  color: #ffffff;
}
</style>
`;
    }

    return `<script lang="ts">
  interface Props {
    title?: string;
    subtitle?: string;
    accentColor?: string;
    surfaceColor?: string;
    textColor?: string;
    children?: import('svelte').Snippet;
  }
  let {
    title = ${JSON.stringify(slots.title || componentName)},
    subtitle = ${JSON.stringify(slots.subtitle || '')},
    accentColor = ${JSON.stringify(safeAccentColor)},
    surfaceColor = ${JSON.stringify(safeSurfaceBg)},
    textColor = ${JSON.stringify(safeTextColor)},
    children,
  }: Props = $props();
</script>

<div
  data-uui-target
  class="${cssPrefix} ${cssPrefix}--interactive"
  style:--${cssPrefix}-accent={accentColor}
  style:--${cssPrefix}-surface={surfaceColor}
  style:--${cssPrefix}-text={textColor}
>
  {#if children}
    {@render children()}
  {:else}
    <span aria-hidden="true" class="${cssPrefix}__accent-bar"></span>
    {#if title}<div class="${cssPrefix}__title">{title}</div>{/if}
    {#if subtitle}<div class="${cssPrefix}__subtitle">{subtitle}</div>{/if}
  {/if}
</div>

<style>
${buildComponentCss()}
</style>
`;
  }

  if (strategyPath === 'kinetic-dom') {
    return `<script lang="ts">
  interface Props {
    width?: number;
    height?: number;
    stiffness?: number;
    damping?: number;
    durationMs?: number;
    loop?: boolean;
    accentColor?: string;
    backgroundColor?: string;
  }
  let {
    width = ${stageWidth},
    height = ${stageHeight},
    stiffness = ${k.stiffness},
    damping = ${k.damping},
    durationMs = ${defaultDurationMs},
    loop = ${Boolean(k.loop || true)},
    accentColor = ${JSON.stringify(trajectories[0]?.color || safeAccentColor)},
    backgroundColor = ${JSON.stringify(safeBg)},
  }: Props = $props();

  const TRAJECTORIES = ${JSON.stringify(trajectories)};
  const DEFAULT_STIFFNESS = ${k.stiffness};
  const DEFAULT_DAMPING = ${k.damping};
  const DEFAULT_MASS = ${k.mass || 1};
  let els: HTMLDivElement[] = [];

  $effect(() => {
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    let raf = 0, elapsed = 0, last = performance.now();
    const evalSpring = (tSec: number) => {
      const kVal = Math.max(1, stiffness);
      const cVal = Math.max(0.1, damping);
      const mVal = Math.max(0.05, DEFAULT_MASS);
      const w0 = Math.sqrt(kVal / mVal);
      const zeta = cVal / (2 * Math.sqrt(kVal * mVal));
      if (zeta < 0.999) {
        const wd = w0 * Math.sqrt(1 - zeta * zeta);
        return 1 - Math.exp(-zeta * w0 * tSec) * (Math.cos(wd * tSec) + (zeta / Math.sqrt(1 - zeta * zeta)) * Math.sin(wd * tSec));
      }
      if (zeta <= 1.001) return 1 - Math.exp(-w0 * tSec) * (1 + w0 * tSec);
      const s = Math.sqrt(zeta * zeta - 1);
      const r1 = -w0 * (zeta - s);
      const r2 = -w0 * (zeta + s);
      return 1 - (r2 * Math.exp(r1 * tSec) - r1 * Math.exp(r2 * tSec)) / (r2 - r1);
    };
    const sampleTrajectory = (tr: (typeof TRAJECTORIES)[number], tSec: number, durSec: number, useSpring: boolean) => {
      const kfs = tr.keyframes || [];
      if (!useSpring && kfs.length >= 2) {
        const tFirst = kfs[0].t;
        const tLast = kfs[kfs.length - 1].t;
        const span = Math.max(1e-4, tLast - tFirst);
        const normT = Math.max(0, Math.min(1, tSec / Math.max(0.05, durSec)));
        const targetT = tFirst + normT * span;
        let hi = 1;
        while (hi < kfs.length - 1 && kfs[hi].t < targetT) hi++;
        const a = kfs[hi - 1];
        const b = kfs[hi];
        const u = Math.max(0, Math.min(1, (targetT - a.t) / Math.max(1e-5, b.t - a.t)));
        return {
          x: a.x + (b.x - a.x) * u,
          y: a.y + (b.y - a.y) * u,
          w: a.w + (b.w - a.w) * u,
          h: a.h + (b.h - a.h) * u,
          opacity: a.opacity + (b.opacity - a.opacity) * u,
          scale: a.scale + (b.scale - a.scale) * u,
        };
      }
      const p = evalSpring(tSec);
      return {
        x: tr.startX + (tr.endX - tr.startX) * p,
        y: tr.startY + (tr.endY - tr.startY) * p,
        w: tr.width,
        h: tr.height,
        opacity: 1,
        scale: 1,
      };
    };
    const draw = (tSec: number) => {
      const dur = Math.max(0.05, durationMs / 1000);
      const local = reduced ? dur : loop ? ((tSec % dur) + dur) % dur : Math.max(0, Math.min(dur, tSec));
      const useSpring = Math.abs(stiffness - DEFAULT_STIFFNESS) > 0.5 || Math.abs(damping - DEFAULT_DAMPING) > 0.5;
      TRAJECTORIES.forEach((tr, i) => {
        const el = els[i];
        if (!el) return;
        const s = sampleTrajectory(tr, local, dur, useSpring);
        el.style.width = s.w.toFixed(2) + 'px';
        el.style.height = s.h.toFixed(2) + 'px';
        el.style.opacity = s.opacity.toFixed(3);
        el.style.transform = \`translate3d(\${s.x.toFixed(2)}px, \${s.y.toFixed(2)}px, 0) scale(\${s.scale.toFixed(3)})\`;
      });
    };
    draw(0);
    if (!reduced) {
      const tick = (now: number) => {
        elapsed += Math.min(0.05, (now - last) / 1000);
        last = now;
        draw(elapsed);
        raf = requestAnimationFrame(tick);
      };
      raf = requestAnimationFrame(tick);
    }
    return () => cancelAnimationFrame(raf);
  });
</script>

<div data-uui-target class="${cssPrefix}" style:width="{width}px" style:height="{height}px" style:background={backgroundColor}>
  {#each TRAJECTORIES as tr, idx}
    <div
      bind:this={els[idx]}
      class="${cssPrefix}__item"
      style:width="{tr.width}px"
      style:height="{tr.height}px"
      style:border-radius="{tr.borderRadius}px"
      style:background={idx === 0 ? accentColor : tr.color}
    >
      {idx === 0 ? tr.label : ''}
    </div>
  {/each}
</div>

<style>
${buildComponentCss()}
</style>
`;
  }

  if (strategyPath === 'svg-glass') {
    return `<script lang="ts">
  interface Props {
    width?: number;
    height?: number;
    radius?: number;
    displacementScale?: number;
    title?: string;
    subtitle?: string;
    children?: import('svelte').Snippet;
  }
  let {
    width = ${g.width},
    height = ${g.height},
    radius = ${g.radius},
    displacementScale = ${o.svgDisplacementScale},
    title = ${JSON.stringify(slots.title || '')},
    subtitle = ${JSON.stringify(slots.subtitle || '')},
    children,
  }: Props = $props();

  const filterId = 'uui-svg-' + Math.random().toString(36).slice(2, 10);
  let normalMap = $state('');

  $effect(() => {
    const w = Math.max(32, Math.round(width));
    const h = Math.max(32, Math.round(height));
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    const ctx = c.getContext('2d');
    if (!ctx) return;
    const img = ctx.createImageData(w, h);
    const hx = w / 2, hy = h / 2, r = Math.min(radius, hx, hy), bv = Math.max(4, ${g.bevelWidth});
    const sd = (x: number, y: number) => {
      const qx = Math.abs(x - hx) - (hx - r), qy = Math.abs(y - hy) - (hy - r);
      return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
    };
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const d = sd(x + 0.5, y + 0.5);
        let dx = 0, dy = 0;
        if (d < 0) {
          const slope = Math.pow(Math.max(0, 1 - Math.min(1, -d / bv)), ${o.bevelExponent});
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
    normalMap = c.toDataURL('image/png');
  });
</script>

<div
  data-uui-target
  class="${cssPrefix}"
  style:width="{width}px"
  style:height="{height}px"
  style:border-radius="{radius}px"
  style:backdrop-filter="url(#{filterId}) saturate(1.25)"
>
  <svg class="${cssPrefix}__svg-defs" width="0" height="0" aria-hidden="true">
    <defs>
      <filter id={filterId} color-interpolation-filters="sRGB">
        {#if normalMap}
          <feImage href={normalMap} result="normalMap" x="0" y="0" width="100%" height="100%" preserveAspectRatio="none" />
        {/if}
        <feDisplacementMap in="SourceGraphic" in2="normalMap" scale={displacementScale} xChannelSelector="R" yChannelSelector="G" />
      </filter>
    </defs>
  </svg>
  <div class="${cssPrefix}__content">
    {#if children}
      {@render children()}
    {:else}
      {#if title}<div class="${cssPrefix}__title">{title}</div>{/if}
      {#if subtitle}<div class="${cssPrefix}__subtitle">{subtitle}</div>{/if}
    {/if}
  </div>
</div>

<style>
${buildComponentCss()}
</style>
`;
  }

  // Svelte 5 WebGL2 with FULL uniform manifest & ResizeObserver
  const nonSamplerUniforms = shaderManifest.uniforms
    .filter((u) => u.kind !== 'sampler')
    .map((u) => ({ name: u.name, glslType: u.glslType }));

  return `<script lang="ts">
  interface Props {
    width?: number;
    height?: number;
    radius?: number;
    bevelWidth?: number;
    speed?: number;
    metalness?: number;
    iridescence?: number;
    refraction?: number;
    dispersion?: number;
    rippleScale?: number;
    tint?: string;
    interactive?: boolean;
    children?: import('svelte').Snippet;
  }
  let {
    width = ${g.width},
    height = ${g.height},
    radius = ${g.radius},
    bevelWidth = ${g.bevelWidth},
    speed = ${o.speed},
    metalness = ${o.metalness},
    iridescence = ${o.iridescence},
    refraction = ${o.refraction},
    dispersion = ${o.dispersion},
    rippleScale = ${o.rippleScale},
    tint = ${JSON.stringify(tintHex)},
    interactive = ${Boolean(k.pointerReactive)},
    children,
  }: Props = $props();

  const VERT = ${JSON.stringify(shaderManifest.vertex)};
  const FRAG = ${JSON.stringify(shaderManifest.fragment)};
  const UNIFORMS = ${JSON.stringify(nonSamplerUniforms)};
  const CONSTANTS: Record<string, number | number[] | boolean> = ${JSON.stringify(constantUniforms)};

  let root: HTMLDivElement;
  let canvas: HTMLCanvasElement;
  const ptr = { x: 0.5, y: 0.5, vx: 0, vy: 0 };

  function parseColor(color: string): [number, number, number] {
    const m = /^#([0-9a-f]{6})$/i.exec(color.trim());
    if (!m) return [${o.tint.join(', ')}];
    const n = parseInt(m[1], 16);
    return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
  }

  $effect(() => {
    const gl = canvas?.getContext('webgl2', { alpha: true, antialias: true });
    if (!gl || !root) return;
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const compile = (t: number, s: string) => {
      const sh = gl.createShader(t);
      if (!sh) return null;
      gl.shaderSource(sh, s);
      gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) { gl.deleteShader(sh); return null; }
      return sh;
    };
    const vs = compile(gl.VERTEX_SHADER, VERT);
    const fs = compile(gl.FRAGMENT_SHADER, FRAG);
    if (!vs || !fs) return;
    const prog = gl.createProgram()!;
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return;

    const locs = new Map<string, WebGLUniformLocation | null>();
    for (const u of UNIFORMS) locs.set(u.name, gl.getUniformLocation(prog, u.name));

    let elapsed = 0;
    const draw = (tSec: number) => {
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.useProgram(prog);
      const rgb = parseColor(tint);
      for (const u of UNIFORMS) {
        const loc = locs.get(u.name);
        if (!loc) continue;
        switch (u.name) {
          case 'uResolution': gl.uniform2f(loc, canvas.width, canvas.height); break;
          case 'uTime': gl.uniform1f(loc, reduced ? 0 : tSec); break;
          case 'uPointer': gl.uniform2f(loc, ptr.x, ptr.y); break;
          case 'uPointerVel': gl.uniform2f(loc, ptr.vx, ptr.vy); break;
          case 'uHasBg': gl.uniform1f(loc, 0); break;
          case 'uRefraction': gl.uniform1f(loc, refraction); break;
          case 'uDispersion': gl.uniform1f(loc, dispersion); break;
          case 'uBevel': gl.uniform1f(loc, bevelWidth); break;
          case 'uBevelExp': gl.uniform1f(loc, ${o.bevelExponent}); break;
          case 'uRadius': gl.uniform1f(loc, radius); break;
          case 'uSquircleN': gl.uniform1f(loc, ${g.squircleN}); break;
          case 'uFresnelPower': gl.uniform1f(loc, ${o.fresnelPower}); break;
          case 'uRimIntensity': gl.uniform1f(loc, ${o.rimIntensity}); break;
          case 'uMetaball': gl.uniform1f(loc, ${g.metaball ? 1 : 0}); break;
          case 'uTint': gl.uniform3f(loc, rgb[0], rgb[1], rgb[2]); break;
          case 'uSpeed': gl.uniform1f(loc, reduced ? 0 : speed); break;
          case 'uMetalness': gl.uniform1f(loc, metalness); break;
          case 'uIridescence': gl.uniform1f(loc, iridescence); break;
          case 'uRippleScale': gl.uniform1f(loc, rippleScale); break;
          case 'uDarkHorizon': gl.uniform1f(loc, ${o.darkHorizon}); break;
          case 'uKeyAngle': gl.uniform1f(loc, ${o.keyAngle}); break;
          case 'uKeySharpness': gl.uniform1f(loc, ${o.keySharpness}); break;
          case 'uContrast': gl.uniform1f(loc, ${o.contrast}); break;
          case 'uBloom': gl.uniform1f(loc, ${o.bloom}); break;
          case 'uGrain': gl.uniform1f(loc, ${o.grain}); break;
          case 'uGlitter': gl.uniform1f(loc, ${o.glitter}); break;
          case 'uCurl': gl.uniform1f(loc, ${o.curl}); break;
          default: {
            const val = CONSTANTS[u.name];
            if (typeof val === 'number') gl.uniform1f(loc, val);
            else if (Array.isArray(val) && u.glslType === 'vec3') gl.uniform3f(loc, val[0] ?? 0, val[1] ?? 0, val[2] ?? 0);
          }
        }
      }
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    };

    const resize = () => {
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const r = root.getBoundingClientRect();
      canvas.width = Math.max(2, Math.round(r.width * dpr));
      canvas.height = Math.max(2, Math.round(r.height * dpr));
      draw(elapsed);
    };
    const ro = new ResizeObserver(resize);
    ro.observe(root);
    resize();

    let raf = 0;
    let last = performance.now();
    const tick = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      if (!reduced) {
        elapsed += dt;
        ptr.vx *= Math.exp(-dt * 6);
        ptr.vy *= Math.exp(-dt * 6);
        draw(elapsed);
        raf = requestAnimationFrame(tick);
      }
    };
    if (!reduced) raf = requestAnimationFrame(tick);

    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      gl.deleteProgram(prog);
      gl.deleteShader(vs);
      gl.deleteShader(fs);
    };
  });
</script>

<div
  bind:this={root}
  data-uui-target
  class="${cssPrefix}"
  style:width="{width}px"
  style:height="{height}px"
  style:border-radius="{radius}px"
  onpointermove={(e) => {
    if (!interactive || !root) return;
    const r = root.getBoundingClientRect();
    const nx = Math.max(0, Math.min(1, (e.clientX - r.left) / Math.max(1, r.width)));
    const ny = Math.max(0, Math.min(1, 1 - (e.clientY - r.top) / Math.max(1, r.height)));
    ptr.vx = (nx - ptr.x) * 8; ptr.vy = (ny - ptr.y) * 8; ptr.x = nx; ptr.y = ny;
  }}
  onpointerleave={() => { ptr.x = 0.5; ptr.y = 0.5; ptr.vx = 0; ptr.vy = 0; }}
>
  <canvas bind:this={canvas} class="${cssPrefix}__canvas"></canvas>
  <div class="${cssPrefix}__content">{@render children?.()}</div>
</div>

<style>
${buildComponentCss()}
</style>
`;
}

// ============================================================================
// NATIVE / MOBILE TARGETS (SwiftUI, React Native Skia, Flutter)
// Manifest-driven uniform binding for shader paths, native scaffolds for DOM!
// ============================================================================

function uniformDefaultValues(u) {
  switch (u.name) {
    case 'uResolution': return ['width', 'height'];
    case 'uTime': return ['t'];
    case 'uPointer': return ['pointer.x', 'pointer.y'];
    case 'uPointerVel': return ['0.0', '0.0'];
    case 'uHasBg': return ['0.0'];
    case 'uRefraction': return [String(o.refraction)];
    case 'uDispersion': return [String(o.dispersion)];
    case 'uBevel': return [String(g.bevelWidth)];
    case 'uBevelExp': return [String(o.bevelExponent)];
    case 'uRadius': return [String(g.radius)];
    case 'uSquircleN': return [String(g.squircleN)];
    case 'uFresnelPower': return [String(o.fresnelPower)];
    case 'uRimIntensity': return [String(o.rimIntensity)];
    case 'uMetaball': return [g.metaball ? '1.0' : '0.0'];
    case 'uTint': return o.tint.map((v) => String(v));
    case 'uSpeed': return [String(o.speed)];
    case 'uMetalness': return [String(o.metalness)];
    case 'uIridescence': return [String(o.iridescence)];
    case 'uRippleScale': return [String(o.rippleScale)];
    case 'uDarkHorizon': return [String(o.darkHorizon)];
    case 'uKeyAngle': return [String(o.keyAngle)];
    case 'uKeySharpness': return [String(o.keySharpness)];
    case 'uContrast': return [String(o.contrast)];
    case 'uBloom': return [String(o.bloom)];
    case 'uGrain': return [String(o.grain)];
    case 'uGlitter': return [String(o.glitter)];
    case 'uCurl': return [String(o.curl)];
    default: {
      const c = constantUniforms[u.name];
      if (typeof c === 'number') return [String(c)];
      if (typeof c === 'boolean') return [c ? '1.0' : '0.0'];
      if (Array.isArray(c) && c.length >= u.floatCount) return c.slice(0, u.floatCount).map((n) => String(Number(n) || 0));
      return Array.from({ length: Math.max(1, u.floatCount) }, () => '0.0');
    }
  }
}

function buildSwiftUiPair() {
  const header = `// EXPERIMENTAL: Source-generated, not runtime-verified on Apple device.\n`;

  if (strategyPath !== 'webgl') {
    const titleStr = JSON.stringify(slots.title || componentName);
    const subtitleStr = JSON.stringify(slots.subtitle || '');
    if (domKind === 'tabs') {
      const items = extractDefaultTabItems();
      const swift = `${header}import SwiftUI

public struct ${componentName}View: View {
  public var items: [String] = ${JSON.stringify(items)}
  @State private var selectedIndex: Int = ${Number(primaryControl?.activeIndex) || 0}

  public init() {}

  public var body: some View {
    HStack(spacing: 6) {
      ForEach(Array(items.enumerated()), id: \\.offset) { idx, label in
        Button(action: {
          withAnimation(.spring(response: 0.3, dampingFraction: 0.8)) {
            selectedIndex = idx
          }
        }) {
          Text(label)
            .font(.system(size: 14, weight: .medium))
            .padding(.horizontal, 14)
            .padding(.vertical, 8)
            .background(selectedIndex == idx ? Color.accentColor : Color.clear)
            .foregroundColor(selectedIndex == idx ? .white : .primary)
            .clipShape(RoundedRectangle(cornerRadius: ${Math.max(4, g.radius - 4)}, style: .continuous))
        }
        .buttonStyle(.plain)
      }
    }
    .padding(4)
    .background(.ultraThinMaterial, in: RoundedRectangle(cornerRadius: ${g.radius}, style: .continuous))
  }
}
`;
      return { metal: null, swift };
    }

    const materialModifier =
      strategyPath === 'svg-glass' || isCssBackdrop ? '.background(.ultraThinMaterial)' : '.background(Color.secondary.opacity(0.14))';
    const swift = `${header}import SwiftUI

public struct ${componentName}View: View {
  @Environment(\\.accessibilityReduceMotion) private var reduceMotion
  public var title: String = ${titleStr}
  public var subtitle: String = ${subtitleStr}

  public init() {}

  public var body: some View {
    VStack(alignment: .leading, spacing: 6) {
      Text(title)
        .font(.headline)
      if !subtitle.isEmpty {
        Text(subtitle)
          .font(.subheadline)
          .opacity(0.75)
      }
    }
    .padding(20)
    .frame(width: ${g.width}, height: ${g.height}, alignment: .bottomLeading)
    ${materialModifier}
    .clipShape(RoundedRectangle(cornerRadius: ${g.radius}, style: .continuous))
  }
}
`;
    return { metal: null, swift };
  }

  const fnName = `${componentName[0].toLowerCase()}${componentName.slice(1)}Shader`;
  const transpiled = transpileShaderWithManifest(shaderManifest.fragment, 'metal', { fnName });
  const nonSamplers = transpiled.uniforms.filter((u) => u.kind !== 'sampler');

  const argLines = nonSamplers.map((u) => {
    const vals = uniformDefaultValues(u);
    const swiftExpr = (v) => {
      if (v === 'width') return 'Float(width)';
      if (v === 'height') return 'Float(height)';
      if (v === 't') return 'Float(t)';
      if (v === 'pointer.x') return 'Float(pointer.x)';
      if (v === 'pointer.y') return 'Float(pointer.y)';
      return `Float(${v})`;
    };
    if (u.glslType === 'vec2') return `            .float2(${swiftExpr(vals[0])}, ${swiftExpr(vals[1])})`;
    if (u.glslType === 'vec3') return `            .float3(${swiftExpr(vals[0])}, ${swiftExpr(vals[1])}, ${swiftExpr(vals[2])})`;
    if (u.glslType === 'vec4') return `            .float4(${swiftExpr(vals[0])}, ${swiftExpr(vals[1])}, ${swiftExpr(vals[2])}, ${swiftExpr(vals[3])})`;
    return `            .float(${swiftExpr(vals[0])})`;
  });

  const swift = `${header}import SwiftUI

public struct ${componentName}View: View {
  @Environment(\\.accessibilityReduceMotion) private var reduceMotion
  public var width: CGFloat = ${g.width}
  public var height: CGFloat = ${g.height}
  public var radius: CGFloat = ${g.radius}
  @State private var pointer = CGPoint(x: 0.5, y: 0.5)

  public init() {}

  public var body: some View {
    TimelineView(.animation(paused: reduceMotion)) { timeline in
      let t = reduceMotion ? 0.0 : timeline.date.timeIntervalSinceReferenceDate.truncatingRemainder(dividingBy: 3600)
      RoundedRectangle(cornerRadius: radius, style: .continuous)
        .fill(.clear)
        .frame(width: width, height: height)
        .layerEffect(
          ShaderLibrary.${fnName}(
${argLines.join(',\n')}
          ),
          maxSampleOffset: CGSize(width: 48, height: 48)
        )
        .gesture(DragGesture(minimumDistance: 0).onChanged { v in
          let nx = max(0, min(1, v.location.x / max(1, width)))
          let ny = max(0, min(1, 1.0 - v.location.y / max(1, height)))
          pointer = CGPoint(x: nx, y: ny)
        })
    }
  }
}
`;
  return { metal: `${header}${transpiled.code}`, swift };
}

function buildRnSkiaComponent() {
  const header = `// EXPERIMENTAL: Source-generated, not runtime-verified on mobile device.\n`;

  if (strategyPath !== 'webgl') {
    if (domKind === 'tabs') {
      const items = extractDefaultTabItems();
      return `${header}import React, { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

export interface ${componentName}Props {
  items?: string[];
  defaultActiveIndex?: number;
  onChange?: (index: number, label: string) => void;
}

export function ${componentName}({
  items = ${JSON.stringify(items)},
  defaultActiveIndex = ${Number(primaryControl?.activeIndex) || 0},
  onChange,
}: ${componentName}Props) {
  const [active, setActive] = useState(defaultActiveIndex);
  return (
    <View style={styles.root} accessibilityRole="tablist">
      {items.map((label, idx) => (
        <Pressable
          key={\`\${idx}-\${label}\`}
          accessibilityRole="tab"
          accessibilityState={{ selected: idx === active }}
          onPress={() => {
            setActive(idx);
            onChange?.(idx, label);
          }}
          style={[styles.tab, idx === active && styles.tabActive]}
        >
          <Text style={[styles.text, idx === active && styles.textActive]}>{label}</Text>
        </Pressable>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flexDirection: 'row', padding: 4, borderRadius: ${g.radius}, backgroundColor: 'rgba(255,255,255,0.08)' },
  tab: { flex: 1, paddingVertical: 8, paddingHorizontal: 14, borderRadius: ${Math.max(4, g.radius - 4)}, alignItems: 'center' },
  tabActive: { backgroundColor: ${JSON.stringify(safeAccentColor)} },
  text: { color: '#cbd5e1', fontSize: 14, fontWeight: '500' },
  textActive: { color: '#ffffff' },
});
`;
    }

    return `${header}import React from 'react';
import { StyleSheet, Text, View } from 'react-native';

export interface ${componentName}Props {
  title?: string;
  subtitle?: string;
}

export function ${componentName}({
  title = ${JSON.stringify(slots.title || componentName)},
  subtitle = ${JSON.stringify(slots.subtitle || '')},
}: ${componentName}Props) {
  return (
    <View style={styles.root}>
      {title ? <Text style={styles.title}>{title}</Text> : null}
      {subtitle ? <Text style={styles.subtitle}>{subtitle}</Text> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    width: ${g.width},
    minHeight: ${g.height},
    borderRadius: ${g.radius},
    padding: 20,
    backgroundColor: 'rgba(255,255,255,0.08)',
    justifyContent: 'flex-end',
  },
  title: { color: '#f8fafc', fontSize: 18, fontWeight: '600' },
  subtitle: { color: 'rgba(248,250,252,0.72)', fontSize: 13, marginTop: 4 },
});
`;
  }

  const transpiled = transpileShaderWithManifest(shaderManifest.fragment, 'sksl');
  const nonSamplers = transpiled.uniforms.filter((u) => u.kind !== 'sampler');

  const uniformEntries = nonSamplers.map((u) => {
    const vals = uniformDefaultValues(u).map((v) => {
      if (v === 't') return 'time.value';
      if (v === 'pointer.x') return 'px.value';
      if (v === 'pointer.y') return 'py.value';
      return v;
    });
    if (u.floatCount > 1) return `    ${u.name}: [${vals.join(', ')}],`;
    return `    ${u.name}: ${vals[0]},`;
  });

  return `${header}import React, { useEffect } from 'react';
import { Canvas, Fill, Shader, Skia } from '@shopify/react-native-skia';
import {
  Easing,
  useDerivedValue,
  useReducedMotion,
  useSharedValue,
  withRepeat,
  withTiming,
} from 'react-native-reanimated';

const SHADER = Skia.RuntimeEffect.Make(${JSON.stringify(transpiled.code)});

export interface ${componentName}Props {
  width?: number;
  height?: number;
}

export function ${componentName}({
  width = ${g.width},
  height = ${g.height},
}: ${componentName}Props) {
  const reducedMotion = useReducedMotion();
  const time = useSharedValue(0);
  const px = useSharedValue(0.5);
  const py = useSharedValue(0.5);

  useEffect(() => {
    if (reducedMotion) {
      time.value = 0;
      return;
    }
    time.value = withRepeat(
      withTiming(3600, { duration: 3600000, easing: Easing.linear }),
      -1,
      false,
    );
  }, [reducedMotion, time]);

  const uniforms = useDerivedValue(() => ({
${uniformEntries.join('\n')}
  }));

  if (!SHADER) return null;

  return (
    <Canvas style={{ width, height, borderRadius: ${g.radius} }}>
      <Fill>
        <Shader source={SHADER} uniforms={uniforms} />
      </Fill>
    </Canvas>
  );
}
`;
}

function buildFlutterPair() {
  const header = `// EXPERIMENTAL: Source-generated, not runtime-verified on Flutter runtime.\n`;

  if (strategyPath !== 'webgl') {
    if (domKind === 'tabs') {
      const items = extractDefaultTabItems();
      const dart = `${header}import 'package:flutter/material.dart';

class ${componentName}Widget extends StatefulWidget {
  const ${componentName}Widget({super.key, this.items = const ${JSON.stringify(items)}, this.onChanged});
  final List<String> items;
  final ValueChanged<int>? onChanged;

  @override
  State<${componentName}Widget> createState() => _${componentName}WidgetState();
}

class _${componentName}WidgetState extends State<${componentName}Widget> {
  int _selected = ${Number(primaryControl?.activeIndex) || 0};

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.all(4),
      decoration: BoxDecoration(
        color: Colors.white.withValues(alpha: 0.08),
        borderRadius: BorderRadius.circular(${g.radius}.0),
      ),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: List.generate(widget.items.length, (i) {
          final selected = i == _selected;
          return GestureDetector(
            onTap: () {
              setState(() => _selected = i);
              widget.onChanged?.(i);
            },
            child: AnimatedContainer(
              duration: MediaQuery.disableAnimationsOf(context) ? Duration.zero : const Duration(milliseconds: 220),
              padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 8),
              decoration: BoxDecoration(
                color: selected ? Colors.lightBlueAccent : Colors.transparent,
                borderRadius: BorderRadius.circular(${Math.max(4, g.radius - 4)}.0),
              ),
              child: Text(widget.items[i], style: TextStyle(color: selected ? Colors.white : Colors.white70)),
            ),
          );
        }),
      ),
    );
  }
}
`;
      return { frag: null, dart };
    }

    const dart = `${header}import 'package:flutter/material.dart';

class ${componentName}Widget extends StatelessWidget {
  const ${componentName}Widget({
    super.key,
    this.title = ${JSON.stringify(slots.title || componentName)},
    this.subtitle = ${JSON.stringify(slots.subtitle || '')},
  });
  final String title;
  final String subtitle;

  @override
  Widget build(BuildContext context) {
    return Container(
      width: ${g.width}.0,
      height: ${g.height}.0,
      padding: const EdgeInsets.all(20),
      decoration: BoxDecoration(
        color: Colors.white.withValues(alpha: 0.08),
        borderRadius: BorderRadius.circular(${g.radius}.0),
      ),
      child: Column(
        mainAxisAlignment: MainAxisAlignment.end,
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          if (title.isNotEmpty) Text(title, style: const TextStyle(fontSize: 18, fontWeight: FontWeight.w600, color: Colors.white)),
          if (subtitle.isNotEmpty) Text(subtitle, style: const TextStyle(fontSize: 13, color: Colors.white70)),
        ],
      ),
    );
  }
}
`;
    return { frag: null, dart };
  }

  const transpiled = transpileShaderWithManifest(shaderManifest.fragment, 'flutter');
  const nonSamplers = transpiled.uniforms.filter((u) => u.kind !== 'sampler');

  const setFloatLines = [];
  for (const u of nonSamplers) {
    const vals = uniformDefaultValues(u);
    for (let i = 0; i < u.floatCount; i++) {
      const idx = u.floatOffset + i;
      const raw = vals[i] ?? '0.0';
      let expr;
      if (raw === 'width') expr = 'size.width';
      else if (raw === 'height') expr = 'size.height';
      else if (raw === 't') expr = 'time';
      else if (raw === 'pointer.x') expr = '0.5';
      else if (raw === 'pointer.y') expr = '0.5';
      else expr = `${Number(raw) || 0}`;
      setFloatLines.push(`    shader.setFloat(${idx}, (${expr}).toDouble()); // ${u.name}[${i}]`);
    }
  }

  const dart = `${header}import 'dart:ui' as ui;
import 'package:flutter/material.dart';

class ${componentName}Widget extends StatefulWidget {
  const ${componentName}Widget({super.key, this.width = ${g.width}, this.height = ${g.height}});
  final double width;
  final double height;

  @override
  State<${componentName}Widget> createState() => _${componentName}WidgetState();
}

class _${componentName}WidgetState extends State<${componentName}Widget> with SingleTickerProviderStateMixin {
  ui.FragmentShader? _shader;
  late final AnimationController _ctrl;

  @override
  void initState() {
    super.initState();
    _ctrl = AnimationController(vsync: this, duration: const Duration(seconds: 60));
    ui.FragmentProgram.fromAsset('shaders/${kebabName}.frag').then((program) {
      if (!mounted) return;
      setState(() => _shader = program.fragmentShader());
    });
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    final disableAnim = MediaQuery.disableAnimationsOf(context);
    if (disableAnim && _ctrl.isAnimating) {
      _ctrl.stop();
    } else if (!disableAnim && !_ctrl.isAnimating) {
      _ctrl.repeat();
    }
  }

  @override
  void dispose() {
    _ctrl.dispose();
    _shader?.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final shader = _shader;
    if (shader == null) return SizedBox(width: widget.width, height: widget.height);
    final disableAnim = MediaQuery.disableAnimationsOf(context);
    return AnimatedBuilder(
      animation: _ctrl,
      builder: (_, __) => CustomPaint(
        size: Size(widget.width, widget.height),
        painter: _${componentName}Painter(shader, disableAnim ? 0.0 : _ctrl.value * 60.0),
      ),
    );
  }
}

class _${componentName}Painter extends CustomPainter {
  _${componentName}Painter(this.shader, this.time);
  final ui.FragmentShader shader;
  final double time;

  @override
  void paint(Canvas canvas, Size size) {
${setFloatLines.join('\n')}
    canvas.drawRect(Offset.zero & size, Paint()..shader = shader);
  }

  @override
  bool shouldRepaint(covariant _${componentName}Painter old) => old.time != time;
}
`;
  return { frag: transpiled.code, dart };
}

// ============================================================================
// README.md Builder
// ============================================================================

function buildReadme(target, files) {
  const propRows = workbenchProps
    .map((p) => `| \`${p.name}\` | \`${p.type}\` | \`${JSON.stringify(p.defaultValue)}\` | ${p.description || '-'} |`)
    .join('\n');
  const limitations =
    ir.strategy.limitations.length > 0
      ? ir.strategy.limitations.map((l) => `- ${l}`).join('\n')
      : '- No known strategy limitations recorded.';

  const usageSnippet =
    target === 'react'
      ? `\`\`\`tsx
import { ${componentName} } from './${componentName}';

export function App() {
  return <${componentName} />;
}
\`\`\``
      : target === 'html'
        ? `\`\`\`html
<link rel="stylesheet" href="./${componentName}.css" />
<div id="mount"></div>
<script type="module">
  import { mount${componentName} } from './${componentName}.js';
  const instance = mount${componentName}(document.getElementById('mount'));
</script>
\`\`\``
        : `See emitted files: ${files.map((f) => `\`${f}\``).join(', ')}`;

  return `# ${componentName}

Generated by **unmake-ui v3.0** (\`strategy: ${ir.strategy.primary}\`, \`archetype: ${ir.archetype}\`, \`target: ${target}\`).

## Usage

${usageSnippet}

## Preview Workbench

Serve this directory locally and open \`preview.html\` (or \`preview.html?bare=1\` for the clean uncontaminated component stage).

## Customization Props

| Prop | Type | Default | Description |
| --- | --- | --- | --- |
${propRows || '| - | - | - | - |'}

## Verification & Limitations

- Run \`verify.mjs\` against this directory to generate \`./verification/report.json\` and visual diffs.
${limitations}
`;
}

// ============================================================================
// Emit Output Files + Local Bundle + Optional ZIP Packager
// ============================================================================

const emittedFiles = [];
const packageFiles = [];
const hasInitialVerificationReport = existsSync(join(outDir, 'verification', 'report.json'));
const componentCss = buildComponentCss();

if (values.target === 'react') {
  const tsxCode = buildReactComponent(false);
  const exampleCode = buildReactExample();
  const entryCode = buildReactPreviewEntry({
    ir,
    componentName,
    strategyPath,
    deliveredCode: tsxCode,
    deliveredCss: componentCss,
    workbenchProps,
    hasInitialVerificationReport,
  });
  const previewHtml = buildReactPreviewHtml({ ir, componentName });

  await writeFile(join(outDir, `${componentName}.tsx`), tsxCode, 'utf8');
  await writeFile(join(outDir, `${componentName}.css`), componentCss, 'utf8');
  await writeFile(join(outDir, 'Example.tsx'), exampleCode, 'utf8');
  await writeFile(join(outDir, 'preview-entry.tsx'), entryCode, 'utf8');
  await writeFile(join(outDir, 'preview.html'), previewHtml, 'utf8');

  const bundleRes = await ensureReactPreviewBundle(outDir, { force: true });
  if (!bundleRes.bundled) {
    fail(`Failed to build local React preview bundle: ${bundleRes.reason || bundleRes.error || 'unknown error'}`);
  }
  if (!existsSync(join(outDir, 'preview.bundle.css'))) {
    await writeFile(join(outDir, 'preview.bundle.css'), componentCss, 'utf8');
  }

  emittedFiles.push(
    `${componentName}.tsx`,
    `${componentName}.css`,
    'Example.tsx',
    'preview-entry.tsx',
    'preview.bundle.js',
    'preview.bundle.css',
    'preview.html',
  );
  const readme = buildReadme('react', emittedFiles);
  await writeFile(join(outDir, 'README.md'), readme, 'utf8');
  emittedFiles.push('README.md');

  packageFiles.push(
    `${componentName}.tsx`,
    `${componentName}.css`,
    'Example.tsx',
    'README.md',
    'preview-entry.tsx',
    'preview.html',
    'preview.bundle.js',
    'preview.bundle.css',
  );
} else if (values.target === 'html') {
  const jsCode = buildHtmlModule();
  const previewHtml = buildHtmlPreviewHtml({
    ir,
    componentName,
    moduleFile: `${componentName}.js`,
    cssFile: `${componentName}.css`,
    strategyPath,
    deliveredCode: jsCode,
    deliveredCss: componentCss,
    workbenchProps,
    hasInitialVerificationReport,
  });

  await writeFile(join(outDir, `${componentName}.js`), jsCode, 'utf8');
  await writeFile(join(outDir, `${componentName}.css`), componentCss, 'utf8');
  await writeFile(join(outDir, 'preview.html'), previewHtml, 'utf8');

  emittedFiles.push(`${componentName}.js`, `${componentName}.css`, 'preview.html');
  const readme = buildReadme('html', emittedFiles);
  await writeFile(join(outDir, 'README.md'), readme, 'utf8');
  emittedFiles.push('README.md');

  packageFiles.push(`${componentName}.js`, `${componentName}.css`, 'preview.html', 'README.md');
} else {
  // Additional targets: framer, vue, svelte, swiftui, rn-skia, flutter
  let deliveredDisplayCode = '';
  let deliveredDisplayName = '';

  if (values.target === 'framer') {
    const code = buildReactComponent(true);
    await writeFile(join(outDir, `${componentName}.tsx`), code, 'utf8');
    emittedFiles.push(`${componentName}.tsx`);
    packageFiles.push(`${componentName}.tsx`);
    deliveredDisplayCode = code;
    deliveredDisplayName = `${componentName}.tsx`;
  } else if (values.target === 'vue') {
    const code = buildVueSfc();
    await writeFile(join(outDir, `${componentName}.vue`), code, 'utf8');
    emittedFiles.push(`${componentName}.vue`);
    packageFiles.push(`${componentName}.vue`);
    deliveredDisplayCode = code;
    deliveredDisplayName = `${componentName}.vue`;
  } else if (values.target === 'svelte') {
    const code = buildSvelteComponent();
    await writeFile(join(outDir, `${componentName}.svelte`), code, 'utf8');
    emittedFiles.push(`${componentName}.svelte`);
    packageFiles.push(`${componentName}.svelte`);
    deliveredDisplayCode = code;
    deliveredDisplayName = `${componentName}.svelte`;
  } else if (values.target === 'swiftui') {
    const { metal, swift } = buildSwiftUiPair();
    await writeFile(join(outDir, `${componentName}View.swift`), swift, 'utf8');
    emittedFiles.push(`${componentName}View.swift`);
    packageFiles.push(`${componentName}View.swift`);
    if (metal) {
      await writeFile(join(outDir, `${componentName}.metal`), metal, 'utf8');
      emittedFiles.push(`${componentName}.metal`);
      packageFiles.push(`${componentName}.metal`);
    }
    deliveredDisplayCode = swift;
    deliveredDisplayName = `${componentName}View.swift`;
  } else if (values.target === 'rn-skia') {
    const code = buildRnSkiaComponent();
    await writeFile(join(outDir, `${componentName}.tsx`), code, 'utf8');
    emittedFiles.push(`${componentName}.tsx`);
    packageFiles.push(`${componentName}.tsx`);
    deliveredDisplayCode = code;
    deliveredDisplayName = `${componentName}.tsx`;
  } else if (values.target === 'flutter') {
    const { frag, dart } = buildFlutterPair();
    await writeFile(join(outDir, `${kebabName}.dart`), dart, 'utf8');
    emittedFiles.push(`${kebabName}.dart`);
    packageFiles.push(`${kebabName}.dart`);
    if (frag) {
      await mkdir(join(outDir, 'shaders'), { recursive: true });
      await writeFile(join(outDir, 'shaders', `${kebabName}.frag`), frag, 'utf8');
      emittedFiles.push(`shaders/${kebabName}.frag`);
      packageFiles.push(`shaders/${kebabName}.frag`);
    }
    deliveredDisplayCode = dart;
    deliveredDisplayName = `${kebabName}.dart`;
  }

  // Companion local ESM preview workbench for interactive inspection
  const runtimeJs = buildHtmlModule();
  const previewCssFile = `_preview-${kebabName}.css`;
  const previewJsFile = `_preview-${kebabName}.js`;
  await writeFile(join(outDir, previewJsFile), runtimeJs, 'utf8');
  await writeFile(join(outDir, previewCssFile), componentCss, 'utf8');
  const previewHtml = buildHtmlPreviewHtml({
    ir,
    componentName,
    moduleFile: previewJsFile,
    cssFile: previewCssFile,
    strategyPath,
    deliveredCode: deliveredDisplayCode,
    deliveredCss: componentCss,
    workbenchProps,
    hasInitialVerificationReport,
  });
  await writeFile(join(outDir, 'preview.html'), previewHtml, 'utf8');
  emittedFiles.push(previewJsFile, previewCssFile, 'preview.html');

  const readme = buildReadme(values.target, emittedFiles);
  await writeFile(join(outDir, 'README.md'), readme, 'utf8');
  emittedFiles.push('README.md');
  packageFiles.push(previewJsFile, previewCssFile, 'preview.html', 'README.md');
  void deliveredDisplayName;
}

// Optional --package flag: fresh atomic component.zip inside outDir with zero shell injection.
// Never merges into an existing archive and never touches unrelated user files in outDir.
if (values.package) {
  const zipName = 'component.zip';
  const zipPath = join(outDir, zipName);
  const tmpZipPath = join(outDir, `.component-${process.pid}-${Date.now()}.zip`);
  const missingPackageFiles = packageFiles.filter((rel) => !existsSync(join(outDir, rel)));
  if (missingPackageFiles.length > 0) {
    fail(`Cannot package component.zip: missing required file(s): ${missingPackageFiles.join(', ')}`);
  }
  const packageList = packageFiles.slice();
  const pyScript = `
import os, sys, zipfile
out_dir, tmp_path = sys.argv[1], sys.argv[2]
files = sys.argv[3:]
with zipfile.ZipFile(tmp_path, 'w', zipfile.ZIP_DEFLATED) as zf:
    for rel in files:
        full = os.path.join(out_dir, rel)
        if os.path.isdir(full):
            for root, dirs, names in os.walk(full):
                dirs.sort()
                for name in sorted(names):
                    fpath = os.path.join(root, name)
                    arc = os.path.relpath(fpath, out_dir).replace(os.sep, '/')
                    zf.write(fpath, arc)
        else:
            zf.write(full, rel.replace(os.sep, '/'))
`;
  const verifyScript = `
import os, sys, zipfile
out_dir, zip_path = sys.argv[1], sys.argv[2]
files = sys.argv[3:]
with zipfile.ZipFile(zip_path, 'r') as zf:
    names = zf.namelist()
expected = []
for rel in files:
    full = os.path.join(out_dir, rel)
    if os.path.isdir(full):
        for root, dirs, subnames in os.walk(full):
            dirs.sort()
            for name in sorted(subnames):
                expected.append(os.path.relpath(os.path.join(root, name), out_dir).replace(os.sep, '/'))
    else:
        expected.append(rel.replace(os.sep, '/'))
if sorted(names) != sorted(expected):
    sys.stderr.write('zip file list mismatch: ' + repr(sorted(names)) + ' != ' + repr(sorted(expected)))
    sys.exit(3)
`;
  try {
    try {
      execFileSync('zip', ['-q', '-r', tmpZipPath, ...packageList], {
        cwd: outDir,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      if (!existsSync(tmpZipPath)) throw new Error('zip binary produced no archive');
    } catch {
      await unlink(tmpZipPath).catch(() => {});
      execFileSync('python3', ['-c', pyScript, outDir, tmpZipPath, ...packageList], {
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    }
    execFileSync('python3', ['-c', verifyScript, outDir, tmpZipPath, ...packageList], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    await rename(tmpZipPath, zipPath);
  } catch (err) {
    await unlink(tmpZipPath).catch(() => {});
    fail(`Failed to create atomic component.zip: ${err.message}`);
  }
  emittedFiles.push(zipName);
}

console.log(
  `Compiled ${componentName} (${ir.strategy.primary} / ${ir.archetype} -> path:${strategyPath}) for ${values.target} in ${outDir}/`,
);
console.log(`- Files: ${emittedFiles.join(', ')}`);
console.log(`- Preview ready: preview.html (workbench) and preview.html?bare=1 (clean stage) with window.renderAt(t, params)`);
