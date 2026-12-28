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
import { mkdir, readFile, writeFile } from 'node:fs/promises';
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
const domKind = (() => {
  if (strategyPath !== 'interactive-dom') return null;
  const kind = primaryControl?.kind;
  if (kind === 'tabs' || kind === 'segmented') return 'tabs';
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
    if (menuNodes > 0) return 'general';
    return 'accordion';
  }
  if (kind === 'slider') return 'slider';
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
];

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
    if (cleaned) out[prop] = cleaned;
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
    if (/\burl\s*\(/i.test(value) && !/url\s*\(\s*['"]?#[A-Za-z_][\w:.-]*['"]?\s*\)/i.test(value)) continue;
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
    if (out.length >= 48) break;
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
    if (rect.w < 1 || rect.h < 1) continue;
    const rawTag = String(n.tag || 'div').toLowerCase();
    const tag = MEASURED_TAGS.has(rawTag) ? rawTag : 'div';
    const role = n.role ? String(n.role).trim().toLowerCase().slice(0, 40) : null;
    const inputType = n.inputType ? String(n.inputType).toLowerCase() : null;
    const ariaSelected = normalizeAriaBool(n.ariaSelected);
    const ariaPressed = normalizeAriaBool(n.ariaPressed);
    const ariaExpanded = normalizeAriaBool(n.ariaExpanded);
    const ariaChecked = normalizeAriaBool(n.ariaChecked);
    const ariaLabel = n.ariaLabel ? String(n.ariaLabel).slice(0, 200) : null;
    const href = sanitizeSafeHref(n.href);
    const sanitizedStyles = sanitizeStyleRecord(n.styles || {});
    const style = buildMeasuredNodeStyle({ ...n, role, inputType }, sanitizedStyles, rect, tag);
    if (!style) continue;
    const svg = tag === 'svg' || n.svgMarkup ? parseSafeSvgMarkup(n.svgMarkup) : null;
    if (tag === 'svg' && !svg) continue;
    const text = String(n.text || '').trim().slice(0, 500);
    seen.add(id);
    out.push({
      id,
      tag,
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
      ariaLabel,
      href,
      svg,
    });
  }
  return out;
}

const measuredNodes = extractMeasuredNodes();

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

function extractDefaultAccordionItems() {
  const rawLabels =
    Array.isArray(primaryControl?.labels) && primaryControl.labels.length > 0
      ? primaryControl.labels.map(String)
      : ['Overview', 'Specifications', 'Details'];
  const labels = rawLabels.map((label) => label.replace(/\s*[-+−▾▴]\s*$/, '').trim() || label);
  const triggerNodes = measuredNodes
    .filter((n) => (n.tag === 'button' || n.tag === 'summary') && n.ariaExpanded !== null)
    .slice()
    .sort((a, b) => a.rect.y - b.rect.y);
  return labels.map((title, idx) => {
    const trig = triggerNodes[idx];
    const labelSet = new Set(labels);
    const panelCandidates = measuredNodes.filter((n) => {
      if (!n.text || n.text.length < 2 || labelSet.has(n.text)) return false;
      if (!trig) return false;
      return (
        n.rect.y >= trig.rect.y + trig.rect.h - 2 &&
        n.rect.x <= trig.rect.x + trig.rect.w &&
        n.rect.x + n.rect.w >= trig.rect.x
      );
    });
    panelCandidates.sort((a, b) => a.rect.y - b.rect.y);
    return {
      title,
      content:
        panelCandidates[0]?.text ||
        safeDomNodes[idx * 2 + 1]?.text ||
        slots.subtitle ||
        `Details for ${title}.`,
    };
  });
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
        .map((kf) => ({
          t: Number(kf.t) || 0,
          x: Number(kf.x) || 0,
          y: Number(kf.y) || 0,
          w: Number(kf.w) || width,
          h: Number(kf.h) || height,
          opacity: kf.opacity !== undefined ? Number(kf.opacity) : 1,
          scale: kf.scale !== undefined ? Number(kf.scale) : 1,
        }))
        .sort((a, b) => a.t - b.t);
      const startX = tr.startX !== undefined ? Number(tr.startX) || 0 : (keyframes[0]?.x ?? 0);
      const startY = tr.startY !== undefined ? Number(tr.startY) || 0 : (keyframes[0]?.y ?? 0);
      const endX = tr.endX !== undefined ? Number(tr.endX) || 0 : (keyframes[keyframes.length - 1]?.x ?? startX);
      const endY = tr.endY !== undefined ? Number(tr.endY) || 0 : (keyframes[keyframes.length - 1]?.y ?? startY);
      return {
        id: String(tr.id || `obj-${idx}`),
        label: String(tr.label || `Element ${idx + 1}`),
        color: sanitizeCssValue(tr.color, idx === 0 ? safeAccentColor : '#e2e8f0'),
        shape: ['pill', 'rect', 'circle'].includes(tr.shape) ? tr.shape : 'rect',
        width,
        height,
        borderRadius,
        startX,
        startY,
        endX,
        endY,
        keyframes,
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
    out.push({
      name,
      sourceName: String(anim.name || ''),
      durationMs: Number.isFinite(durationMs) && durationMs > 0 ? durationMs : 1000,
      easing,
      iterations,
      pseudoElement: anim.pseudoElement || null,
      stops,
    });
  }
  return out;
}

const measuredCssAnimations = normalizeCssAnimations();
const measuredCssKeyframes = measuredCssAnimations.filter((a) => a.stops.length > 0);

function buildCssKeyframesCss() {
  if (measuredCssKeyframes.length === 0) return '';
  return measuredCssKeyframes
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

const measuredTabNodes = (() => {
  const roleTabs = measuredNodes.filter((n) => n.role === 'tab');
  if (roleTabs.length >= 2) {
    return roleTabs.slice().sort((a, b) => (Math.abs(a.rect.y - b.rect.y) > 4 ? a.rect.y - b.rect.y : a.rect.x - b.rect.x));
  }
  const pressed = measuredNodes.filter((n) => n.ariaPressed !== null && n.tag === 'button');
  if (pressed.length >= 2) {
    return pressed.slice().sort((a, b) => (Math.abs(a.rect.y - b.rect.y) > 4 ? a.rect.y - b.rect.y : a.rect.x - b.rect.x));
  }
  return [];
})();

const measuredTabStyles = buildMeasuredTabStyles(measuredTabNodes);
const hasMeasuredTabs = measuredTabStyles.length >= 2;

const measuredAccordionTriggers = measuredNodes
  .filter((n) => (n.tag === 'button' || n.tag === 'summary') && n.ariaExpanded !== null)
  .slice()
  .sort((a, b) => a.rect.y - b.rect.y);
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

    if (domKind === 'tabs') {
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
.${cssPrefix}__tab[aria-selected="true"] {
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
  transition: transform 200ms ${bezierCss};
  color: var(--${cssPrefix}-accent, ${safeAccentColor});
}
.${cssPrefix}__trigger[aria-expanded="true"] .${cssPrefix}__chevron {
  transform: rotate(180deg);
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
    if (domKind === 'tabs') {
      const items = extractDefaultTabItems();
      return [
        { name: 'items', type: 'string[]', defaultValue: items, description: 'Tab labels' },
        { name: 'accentColor', type: 'color', defaultValue: safeAccentColor, description: 'Active indicator accent color' },
        { name: 'surfaceColor', type: 'color', defaultValue: safeSurfaceBg, description: 'Container surface color' },
        { name: 'textColor', type: 'color', defaultValue: safeTextColor, description: 'Text color' },
        { name: 'disabled', type: 'boolean', defaultValue: false, description: 'Disable interaction' },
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
    if (domKind === 'accordion') {
      return [
        { name: 'accentColor', type: 'color', defaultValue: safeAccentColor, description: 'Accent color' },
        { name: 'surfaceColor', type: 'color', defaultValue: safeSurfaceBg, description: 'Item surface background' },
        { name: 'textColor', type: 'color', defaultValue: safeTextColor, description: 'Text color' },
        { name: 'disabled', type: 'boolean', defaultValue: false, description: 'Disable accordion' },
      ];
    }
    if (domKind === 'slider') {
      return [
        { name: 'label', type: 'string', defaultValue: primaryControl?.labels?.[0] || slots.title || 'Value', description: 'Slider label' },
        { name: 'accentColor', type: 'color', defaultValue: safeAccentColor, description: 'Fill accent color' },
        { name: 'disabled', type: 'boolean', defaultValue: false, description: 'Disable slider' },
      ];
    }
    return [
      { name: 'title', type: 'string', defaultValue: slots.title || componentName, description: 'Primary heading text' },
      { name: 'subtitle', type: 'string', defaultValue: slots.subtitle || '', description: 'Secondary copy' },
      { name: 'accentColor', type: 'color', defaultValue: safeAccentColor, description: 'Accent color' },
      { name: 'surfaceColor', type: 'color', defaultValue: safeSurfaceBg, description: 'Surface background' },
      { name: 'textColor', type: 'color', defaultValue: safeTextColor, description: 'Text color' },
      { name: 'interactive', type: 'boolean', defaultValue: true, description: 'Enable interactive hover/active states' },
    ];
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
    }
  }
  return { nodes, byId };
}

const measuredNodePlan = prepareMeasuredNodePlan(measuredNodes);

function buildReactMeasuredContent(plan, opts = {}) {
  const nodes = plan.nodes;
  const timeAware = Boolean(opts.timeAware);
  const checkedNodes = nodes.filter((n) =>
    ['checkbox-input', 'checkbox', 'switch'].includes(n.kind),
  );
  const radioNodes = nodes.filter((n) => ['radio-input', 'radio'].includes(n.kind));
  const expandedNodes = nodes.filter((n) => n.kind === 'expanded');
  const needsChecked = checkedNodes.length > 0;
  const needsRadio = radioNodes.length > 0;
  const needsExpanded = expandedNodes.length > 0;

  const checkedExpr = (node) => {
    if (opts.checkedExpr) return opts.checkedExpr(node);
    const init = node.ariaChecked === true;
    return `(checkedMap[${JSON.stringify(node.id)}] ?? ${init})`;
  };
  const toggleCheckedCode = (node) => {
    if (opts.toggleCheckedCode) return opts.toggleCheckedCode(node, checkedExpr(node));
    const idJson = JSON.stringify(node.id);
    const init = node.ariaChecked === true;
    return `setCheckedMap((prev) => ({ ...prev, ${idJson}: !(prev[${idJson}] ?? ${init}) }))`;
  };
  const expandedExpr = (node) => `(expandedMap[${JSON.stringify(node.id)}] ?? ${node.ariaExpanded === true})`;
  const toggleExpandedCode = (node) => {
    const idJson = JSON.stringify(node.id);
    return `setExpandedMap((prev) => ({ ...prev, ${idJson}: !(prev[${idJson}] ?? ${node.ariaExpanded === true}) }))`;
  };

  const defaultRadioNode = radioNodes.find((n) => n.ariaChecked === true) || radioNodes[0] || null;
  const hooks = [];
  if (needsChecked) {
    let initMap = `{ ${checkedNodes
      .map((n) => `${JSON.stringify(n.id)}: ${n.ariaChecked === true}`)
      .join(', ')} }`;
    if (opts.checkedMapInitExpr) initMap = opts.checkedMapInitExpr;
    hooks.push(`  const [checkedMap, setCheckedMap] = useState<Record<string, boolean>>(${initMap});`);
  }
  if (needsRadio) {
    hooks.push(
      `  const [radioValue, setRadioValue] = useState<string>(${JSON.stringify(defaultRadioNode?.id || '')});`,
    );
  }
  if (needsExpanded) {
    const initMap = `{ ${expandedNodes
      .map((n) => `${JSON.stringify(n.id)}: ${n.ariaExpanded === true}`)
      .join(', ')} }`;
    hooks.push(`  const [expandedMap, setExpandedMap] = useState<Record<string, boolean>>(${initMap});`);
  }

  const styleExprForNode = (node) => {
    const idJson = JSON.stringify(node.id);
    const parts = [`...NODE_STYLES[${idJson}]`];
    if (node.thumbFor) {
      const sw = plan.byId.get(node.thumbFor);
      if (sw) {
        const swChecked = checkedExpr(sw);
        const initBool = sw.ariaChecked === true;
        const travel = node.thumbTravel || 1;
        const delta = initBool ? `translateX(-${travel}px)` : `translateX(${travel}px)`;
        parts.push(
          `transform: (${swChecked}) === ${initBool} ? NODE_STYLES[${idJson}].transform : ${JSON.stringify(delta)}`,
        );
      }
    }
    if (node.controlledBy) {
      const trig = plan.byId.get(node.controlledBy);
      if (trig) {
        parts.push(
          `...(${expandedExpr(trig)} === false ? { display: 'none' } : {})`,
        );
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

  const commonAttrs = (node, optsAttrs = {}) => {
    const attrs = [];
    if (node.role) attrs.push(`role=${JSON.stringify(node.role)}`);
    if (node.ariaLabel) attrs.push(`aria-label={${JSON.stringify(node.ariaLabel)}}`);
    if (node.ariaSelected !== null && !optsAttrs.skipAriaSelected) {
      attrs.push(`aria-selected={${node.ariaSelected}}`);
    }
    if (node.ariaPressed !== null && !optsAttrs.skipAriaPressed) {
      attrs.push(`aria-pressed={${node.ariaPressed}}`);
    }
    return attrs.length ? ` ${attrs.join(' ')}` : '';
  };

  const disabledAttr = opts.disabledExpr ? ` disabled={${opts.disabledExpr}}` : '';

  const elements = [];
  for (const node of nodes) {
    const idJson = JSON.stringify(node.id);
    const styleExpr = styleExprForNode(node);
    const text = node.text;
    if (node.svg) {
      const aria = node.ariaLabel ? ` aria-label={${JSON.stringify(node.ariaLabel)}}` : '';
      elements.push(
        `      <div key={${idJson}} style={${styleExpr}}${aria}${node.role ? ` role=${JSON.stringify(node.role)}` : ''}>${svgDescriptorToJsx(node.svg)}</div>`,
      );
      continue;
    }
    if (node.kind === 'checkbox-input' || node.kind === 'radio-input') {
      const inputType = node.kind === 'checkbox-input' ? 'checkbox' : 'radio';
      const aria = node.ariaLabel ? ` aria-label={${JSON.stringify(node.ariaLabel)}}` : '';
      if (inputType === 'checkbox') {
        const checked = checkedExpr(node);
        elements.push(
          `      <input key={${idJson}} type="checkbox" checked={${checked}} onChange={() => { ${toggleCheckedCode(node)}; }} style={${styleExpr}}${aria}${disabledAttr} />`,
        );
      } else {
        const radioChecked = `(radioValue === ${idJson})`;
        elements.push(
          `      <input key={${idJson}} type="radio" name={${JSON.stringify(`${cssPrefix}-radio-group`)}} checked={${radioChecked}} onChange={() => setRadioValue(${idJson})} style={${styleExpr}}${aria}${disabledAttr} />`,
        );
      }
      continue;
    }
    if (node.kind === 'switch' || node.kind === 'checkbox') {
      const checked = checkedExpr(node);
      const role = node.role || 'checkbox';
      const content = text ? `{${JSON.stringify(text)}}` : '';
      elements.push(
        `      <button key={${idJson}} type="button" role=${JSON.stringify(role)} aria-checked={${checked}} onClick={() => { ${toggleCheckedCode(node)}; }} style={${styleExpr}}${disabledAttr}${node.ariaLabel ? ` aria-label={${JSON.stringify(node.ariaLabel)}}` : ''}>${content}</button>`,
      );
      continue;
    }
    if (node.kind === 'radio') {
      const radioChecked = `(radioValue === ${idJson})`;
      const content = text ? `{${JSON.stringify(text)}}` : '';
      elements.push(
        `      <button key={${idJson}} type="button" role="radio" aria-checked={${radioChecked}} onClick={() => setRadioValue(${idJson})} style={${styleExpr}}${disabledAttr}${node.ariaLabel ? ` aria-label={${JSON.stringify(node.ariaLabel)}}` : ''}>${content}</button>`,
      );
      continue;
    }
    if (node.kind === 'expanded') {
      const exp = expandedExpr(node);
      const content = text ? `{${JSON.stringify(text)}}` : '';
      elements.push(
        `      <button key={${idJson}} type="button"${commonAttrs(node, { skipAriaSelected: true })} aria-expanded={${exp}} onClick={() => { ${toggleExpandedCode(node)}; }} style={${styleExpr}}${disabledAttr}>${content}</button>`,
      );
      continue;
    }
    if (node.tag === 'button' || node.kind === 'button') {
      const content = text ? `{${JSON.stringify(text)}}` : '';
      elements.push(
        `      <button key={${idJson}} type="button"${commonAttrs(node)} onClick={() => { ${opts.buttonClickCode || ''} }} style={${styleExpr}}${disabledAttr}>${content}</button>`,
      );
      continue;
    }
    if (node.tag === 'input') {
      const type = node.inputType || 'text';
      elements.push(
        `      <input key={${idJson}} type={${JSON.stringify(type)}}${commonAttrs(node)} style={${styleExpr}}${disabledAttr}${node.ariaLabel ? ` aria-label={${JSON.stringify(node.ariaLabel)}}` : ''} />`,
      );
      continue;
    }
    if (node.tag === 'img') {
      elements.push(
        `      <img key={${idJson}} alt={${JSON.stringify(node.ariaLabel || '')}}${commonAttrs(node)} style={${styleExpr}} />`,
      );
      continue;
    }
    const tag = node.tag === 'a' && !node.href ? 'span' : node.tag;
    const hrefAttr = node.tag === 'a' && node.href ? ` href={${JSON.stringify(node.href)}}` : '';
    const content = text ? `{${JSON.stringify(text)}}` : '';
    elements.push(
      `      <${tag} key={${idJson}}${hrefAttr}${commonAttrs(node)} style={${styleExpr}}>${content}</${tag}>`,
    );
  }

  const jsx = `(\n    <>\n${elements.join('\n')}\n    </>\n  )`;
  const stylesJson = JSON.stringify(
    Object.fromEntries(nodes.map((n) => [n.id, n.style])),
  );
  return {
    hooksCode: hooks.join('\n'),
    jsx,
    needsUseState: hooks.length > 0,
    styleMapCode: `const NODE_STYLES: Record<string, CSSProperties> = ${stylesJson} as unknown as Record<string, CSSProperties>;`,
    hasAnimated: nodes.some((n) => n.animation),
  };
}

function buildHtmlMeasuredNodesScript(nodes) {
  const serializable = nodes.map((n) => ({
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
    kind: n.kind,
    style: n.style,
    svg: n.svg,
    thumbFor: n.thumbFor,
    thumbTravel: n.thumbTravel,
    controlledBy: n.controlledBy,
    hasAnimation: Boolean(n.animation),
  }));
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
  return `${svgHelper}
const MEASURED_NODES = ${JSON.stringify(serializable)};
function mountMeasuredNodes(root, opts = {}, extraHooks = {}) {
  const created = new Map();
  const thumbs = [];
  const controlled = [];
  const radios = [];
  const checkboxes = [];
  const switches = [];
  const expanded = [];
  const animatedEls = [];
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
    } else if (node.tag === 'a' && node.href) {
      el = document.createElement('a');
      el.setAttribute('href', node.href);
    } else if (node.tag && node.tag !== 'html' && node.tag !== 'body') {
      try { el = document.createElement(node.tag); } catch { el = document.createElement('div'); }
    } else {
      el = document.createElement('div');
    }
    Object.assign(el.style, style);
    if (node.kind === 'checkbox' || node.kind === 'radio' || node.kind === 'switch' || node.kind === 'expanded' || node.kind === 'button') {
      if (el.tagName.toLowerCase() !== 'button') {
        try { el = document.createElement('button'); el.type = 'button'; Object.assign(el.style, style); } catch {}
      } else {
        el.type = 'button';
      }
    }
    if (node.role) el.setAttribute('role', node.role);
    if (node.ariaLabel) el.setAttribute('aria-label', node.ariaLabel);
    if (node.ariaSelected !== null && node.ariaSelected !== undefined) el.setAttribute('aria-selected', String(node.ariaSelected));
    if (node.ariaPressed !== null && node.ariaPressed !== undefined) el.setAttribute('aria-pressed', String(node.ariaPressed));
    if (node.ariaExpanded !== null && node.ariaExpanded !== undefined) el.setAttribute('aria-expanded', String(node.ariaExpanded));
    if (node.ariaChecked !== null && node.ariaChecked !== undefined) el.setAttribute('aria-checked', String(node.ariaChecked));
    if (
      (node.kind === 'switch' || node.kind === 'checkbox') &&
      extraHooks.initialChecked &&
      extraHooks.initialChecked[node.id] !== undefined
    ) {
      el.setAttribute('aria-checked', String(Boolean(extraHooks.initialChecked[node.id])));
    }
    if (node.svg) {
      const svgEl = buildSafeSvgNode(node.svg);
      if (svgEl) el.appendChild(svgEl);
    } else if (node.tag === 'input' && (node.kind === 'checkbox-input' || node.kind === 'radio-input')) {
      if (node.kind === 'checkbox-input') {
        el.checked = node.ariaChecked === true;
        el.addEventListener('change', () => {});
        checkboxes.push({ el, node });
      } else {
        el.name = '${cssPrefix}-radio-group';
        el.checked = node.ariaChecked === true;
        radios.push({ el, node });
        el.addEventListener('change', () => {
          for (const r of radios) r.el.checked = r.el === el;
        });
      }
    } else if (node.text) {
      el.textContent = node.text;
    }
    if (node.kind === 'switch' || node.kind === 'checkbox') {
      switches.push({ el, node });
      el.addEventListener('click', () => {
        const next = el.getAttribute('aria-checked') !== 'true';
        el.setAttribute('aria-checked', String(next));
        for (const t of thumbs) {
          if (t.node.thumbFor === node.id) {
            const sw = created.get(node.id);
            const initChecked = node.ariaChecked === true;
            t.el.style.transform =
              next === initChecked ? '' : 'translateX(' + (initChecked ? -t.node.thumbTravel : t.node.thumbTravel) + 'px)';
          }
        }
        if (typeof extraHooks.onCheckedChange === 'function') extraHooks.onCheckedChange(node.id, next);
      });
    } else if (node.kind === 'radio') {
      radios.push({ el, node });
      el.addEventListener('click', () => {
        for (const r of radios) {
          r.el.setAttribute('aria-checked', String(r.el === el));
          if (r.el.tagName.toLowerCase() === 'input') r.el.checked = r.el === el;
        }
      });
    } else if (node.kind === 'expanded') {
      expanded.push({ el, node });
      el.addEventListener('click', () => {
        const next = el.getAttribute('aria-expanded') !== 'true';
        el.setAttribute('aria-expanded', String(next));
        for (const c of controlled) {
          if (c.node.controlledBy === node.id) {
            c.el.style.display = next ? (c.node.style.display || '') : 'none';
          }
        }
      });
    } else if (node.kind === 'button' || node.tag === 'button') {
      el.addEventListener('click', () => {
        if (typeof opts.onClick === 'function') opts.onClick();
      });
    }
    if (node.thumbFor) thumbs.push({ el, node });
    if (node.controlledBy) controlled.push({ el, node });
    if (node.hasAnimation) animatedEls.push(el);
    root.appendChild(el);
    created.set(node.id, el);
  }
  for (const t of thumbs) {
    const sw = MEASURED_NODES.find((n) => n.id === t.node.thumbFor);
    if (sw && sw.ariaChecked !== null && sw.ariaChecked !== undefined) {
      const swEl = created.get(sw.id);
      if (swEl) swEl.setAttribute('aria-checked', String(swEl.getAttribute('aria-checked') ?? sw.ariaChecked));
    }
  }
  return {
    animatedEls,
    applyTime(t) {
      const hasT = t !== undefined && t !== null && Number.isFinite(Number(t));
      for (const el of animatedEls) {
        el.style.animationDelay = hasT ? '-' + Number(t) + 's' : '';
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

  if (domKind === 'tabs') {
    const defaultItems = extractDefaultTabItems();
    const defaultIdx = Math.max(0, Math.min(defaultItems.length - 1, Number(primaryControl?.activeIndex) || 0));
    const selectedTabNode =
      measuredTabNodes.find((n) => n.ariaSelected === true || n.ariaPressed === true) ||
      measuredTabNodes[defaultIdx] ||
      measuredTabNodes[0] ||
      null;
    const unselectedTabNode = measuredTabNodes.find((n) => n !== selectedTabNode) || selectedTabNode;
    const tabGeometry = measuredTabNodes.map((n) => ({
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
    const measuredTabCss = hasMeasuredTabs
      ? `const TAB_GEOMETRY: CSSProperties[] = ${JSON.stringify(tabGeometry)} as unknown as CSSProperties[];
const TAB_SELECTED_STYLE: CSSProperties = ${JSON.stringify(tabVisual(selectedTabNode))} as unknown as CSSProperties;
const TAB_UNSELECTED_STYLE: CSSProperties = ${JSON.stringify(tabVisual(unselectedTabNode))} as unknown as CSSProperties;
`
      : '';
    const tabStyleDecl = hasMeasuredTabs
      ? `        const isSelected = idx === currentIndex;
        const tabStyle: CSSProperties = {
          ...(TAB_GEOMETRY[Math.min(idx, TAB_GEOMETRY.length - 1)] || {}),
          ...(isSelected ? TAB_SELECTED_STYLE : TAB_UNSELECTED_STYLE),
        };`
      : `        const isSelected = idx === currentIndex;`;
    const tabStyleAttr = hasMeasuredTabs ? '            style={tabStyle}\n' : '';
    return `import { type CSSProperties, type KeyboardEvent, useEffect, useLayoutEffect, useRef, useState } from 'react';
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
${measuredTabCss}
export function ${componentName}({
  items = DEFAULT_ITEMS,
  activeIndex,
  defaultActiveIndex = ${defaultIdx},
  onChange,
  accentColor = ${JSON.stringify(safeAccentColor)},
  surfaceColor = ${JSON.stringify(safeSurfaceBg)},
  textColor = ${JSON.stringify(safeTextColor)},
  disabled = false,
  className = '',
  style,
}: ${componentName}Props) {
  const safeItems = items.length > 0 ? items : DEFAULT_ITEMS;
  const [internalIndex, setInternalIndex] = useState<number>(
    Math.max(0, Math.min(safeItems.length - 1, defaultActiveIndex)),
  );
  const currentIndex =
    activeIndex !== undefined
      ? Math.max(0, Math.min(safeItems.length - 1, activeIndex))
      : Math.max(0, Math.min(safeItems.length - 1, internalIndex));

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
    if (activeIndex === undefined) setInternalIndex(clamped);
    onChange?.(clamped, safeItems[clamped]);
    if (moveFocus) tabRefs.current[clamped]?.focus();
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLButtonElement>, idx: number) => {
    if (disabled) return;
    if (e.key === 'ArrowRight') {
      e.preventDefault();
      selectIndex(idx + 1, true);
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      selectIndex(idx - 1, true);
    } else if (e.key === 'Home') {
      e.preventDefault();
      selectIndex(0, true);
    } else if (e.key === 'End') {
      e.preventDefault();
      selectIndex(safeItems.length - 1, true);
    }
  };

  const cssVars = {
    '--${cssPrefix}-accent': accentColor,
    '--${cssPrefix}-surface': surfaceColor,
    '--${cssPrefix}-text': textColor,
  } as CSSProperties;

  return (
    <div
      data-uui-target=""
      role="tablist"
      aria-label={${JSON.stringify(structure.ariaLabel || componentName)}}
      className={\`${cssPrefix} \${className}\`.trim()}
      style={{ ...cssVars, ...style }}
    >
      {indicator.width > 0 && (
        <span
          aria-hidden="true"
          className="${cssPrefix}__indicator"
          style={{
            width: indicator.width,
            transform: \`translateX(\${indicator.left}px)\`,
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
            role="tab"
            aria-selected={isSelected}
            tabIndex={isSelected ? 0 : -1}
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

  if (domKind === 'toggle') {
    const defaultLabel = primaryControl?.labels?.[0] || slots.title || componentName;
    const togglePlan = measuredNodePlan;
    const toggleSwitchNodes = togglePlan.nodes.filter((n) => n.kind === 'switch');
    const primarySwitch = toggleSwitchNodes[0] || null;
    if (primarySwitch) {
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
        checkedExpr: (node) => {
          const init = node.ariaChecked === true;
          if (node.id === primarySwitch.id) {
            return `(checked !== undefined ? checked : (checkedMap[${JSON.stringify(node.id)}] ?? ${init}))`;
          }
          return `(checkedMap[${JSON.stringify(node.id)}] ?? ${init})`;
        },
        toggleCheckedCode: (node) => {
          if (node.id === primarySwitch.id) {
            return `toggleSwitch(${JSON.stringify(node.id)}, ${node.ariaChecked === true})`;
          }
          const idJson = JSON.stringify(node.id);
          const init = node.ariaChecked === true;
          return `setCheckedMap((prev) => ({ ...prev, ${idJson}: !(prev[${idJson}] ?? ${init}) }))`;
        },
      });
      return `import { type CSSProperties, useState } from 'react';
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

${content.styleMapCode}

export function ${componentName}({
  checked,
  defaultChecked = ${Boolean(primaryControl?.checked)},
  onChange,
  accentColor = ${JSON.stringify(safeAccentColor)},
  surfaceColor = ${JSON.stringify(safeSurfaceBg)},
  textColor = ${JSON.stringify(safeTextColor)},
  disabled = false,
  className = '',
  style,
}: ${componentName}Props) {
${content.hooksCode}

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

  return (
    <div
      data-uui-target=""
      className={\`${cssPrefix} \${className}\`.trim()}
      style={{ ...cssVars, ...style }}
    >
${content.jsx}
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
    const defaultItems = extractDefaultAccordionItems();
    const findAccContainer = (trigger) => {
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
    const accTriggerStyles = measuredAccordionTriggers.map((n) => ({
      width: '100%',
      boxSizing: 'border-box',
      appearance: 'none',
      margin: 0,
      cursor: 'pointer',
      ...n.styles,
      display: n.styles.display || 'flex',
      alignItems: n.styles.alignItems || 'center',
      justifyContent: n.styles.justifyContent || 'space-between',
    }));
    const accItemStyles = measuredAccordionTriggers.map((n) => {
      const container = findAccContainer(n);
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
    const accPanelStyles = defaultItems.map((item, idx) => {
      const trig = measuredAccordionTriggers[idx];
      const match = measuredNodes.find(
        (n) =>
          n.text &&
          n.text.length > 2 &&
          n.text !== item.title &&
          (n.text === item.content || (n.rect.y >= (trig?.rect.y ?? 0) && item.content && item.content.includes(n.text))),
      );
      return match ? match.styles : null;
    });
    const accOpenIdx = (() => {
      if (typeof primaryControl?.activeIndex === 'number' && primaryControl.activeIndex >= 0) {
        return Math.min(defaultItems.length - 1, primaryControl.activeIndex);
      }
      const activeTriggerIdx = measuredAccordionTriggers.findIndex((n) => n.ariaExpanded === true);
      return activeTriggerIdx >= 0 ? activeTriggerIdx : 0;
    })();
    const accConstCode =
      measuredAccordionTriggers.length > 0
        ? `const ACC_TRIGGER_STYLES: CSSProperties[] = ${JSON.stringify(accTriggerStyles)} as unknown as CSSProperties[];
const ACC_ITEM_STYLES: Array<CSSProperties | null> = ${JSON.stringify(accItemStyles)} as unknown as Array<CSSProperties | null>;
const ACC_PANEL_STYLES: Array<CSSProperties | null> = ${JSON.stringify(accPanelStyles)} as unknown as Array<CSSProperties | null>;
`
        : '';
    return `import { type CSSProperties, useId, useState } from 'react';
${framerImport}${cssImport}
export interface ${componentName}Item {
  title: string;
  content: string;
}

export interface ${componentName}Props {
  items?: Array<${componentName}Item | string>;
  openIndex?: number | null;
  defaultOpenIndex?: number | null;
  onChange?: (index: number | null) => void;
  accentColor?: string;
  surfaceColor?: string;
  textColor?: string;
  disabled?: boolean;
  className?: string;
  style?: CSSProperties;
  time?: number;
  paused?: boolean;
}

const DEFAULT_ITEMS: ${componentName}Item[] = ${JSON.stringify(defaultItems)};
${accConstCode}
export function ${componentName}({
  items = DEFAULT_ITEMS,
  openIndex,
  defaultOpenIndex = ${accOpenIdx},
  onChange,
  accentColor = ${JSON.stringify(safeAccentColor)},
  surfaceColor = ${JSON.stringify(safeSurfaceBg)},
  textColor = ${JSON.stringify(safeTextColor)},
  disabled = false,
  className = '',
  style,
}: ${componentName}Props) {
  const baseId = useId();
  const [internalOpen, setInternalOpen] = useState<number | null>(defaultOpenIndex);
  const activeOpen = openIndex !== undefined ? openIndex : internalOpen;

  const normalized: ${componentName}Item[] = items.map((item) =>
    typeof item === 'string' ? { title: item, content: '' } : item,
  );

  const toggleIndex = (idx: number) => {
    if (disabled) return;
    const next = activeOpen === idx ? null : idx;
    if (openIndex === undefined) setInternalOpen(next);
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
      {normalized.map((item, idx) => {
        const isOpen = activeOpen === idx;
        const panelId = \`\${baseId}-panel-\${idx}\`;
        return (
          <div
            key={\`\${idx}-\${item.title}\`}
            className="${cssPrefix}__item"
            style={${measuredAccordionTriggers.length > 0 ? `ACC_ITEM_STYLES[Math.min(idx, ACC_ITEM_STYLES.length - 1)] ?? undefined` : 'undefined'}}
          >
            <button
              type="button"
              aria-expanded={isOpen}
              aria-controls={panelId}
              disabled={disabled}
              className="${cssPrefix}__trigger"
              style={${measuredAccordionTriggers.length > 0 ? `ACC_TRIGGER_STYLES[Math.min(idx, ACC_TRIGGER_STYLES.length - 1)]` : 'undefined'}}
              onClick={() => toggleIndex(idx)}
            >
              <span>{item.title}</span>
              <span aria-hidden="true" className="${cssPrefix}__chevron">▾</span>
            </button>
            {isOpen && (
              <div
                id={panelId}
                role="region"
                className="${cssPrefix}__panel"
                style={${measuredAccordionTriggers.length > 0 ? `ACC_PANEL_STYLES[Math.min(idx, ACC_PANEL_STYLES.length - 1)] ?? undefined` : 'undefined'}}
              >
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
    const sliderDefault = percentText ? Number.parseFloat(percentText) : 50;
    const sliderLabelNode =
      measuredNodes.find((n) => n.text === defaultLabel) ||
      measuredNodes.find((n) => n.text && !/^\d+(?:\.\d+)?%$/.test(n.text));
    const sliderValueNode = percentText ? measuredNodes.find((n) => n.text === percentText) : null;
    const sliderStyleConst = `const SLIDER_LABEL_STYLE: CSSProperties = ${JSON.stringify(sliderLabelNode?.styles || {})} as unknown as CSSProperties;
const SLIDER_VALUE_STYLE: CSSProperties = ${JSON.stringify(sliderValueNode?.styles || {})} as unknown as CSSProperties;
`;
    return `import { type CSSProperties, useRef, useState } from 'react';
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
  min = 0,
  max = 100,
  step = 1,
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
  const [internalVal, setInternalVal] = useState<number>(defaultValue);
  const current = Math.max(min, Math.min(max, value !== undefined ? value : internalVal));
  const pct = max > min ? ((current - min) / (max - min)) * 100 : 0;

  const commit = (raw: number) => {
    if (disabled) return;
    const stepped = Math.round((raw - min) / Math.max(1e-6, step)) * step + min;
    const clamped = Math.max(min, Math.min(max, Number(stepped.toFixed(4))));
    if (value === undefined) setInternalVal(clamped);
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

  return (
    <div
      data-uui-target=""
      className={\`${cssPrefix} \${className}\`.trim()}
      style={{ ...cssVars, ...style }}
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
  const measuredContent =
    measuredNodePlan.nodes.length > 0
      ? buildReactMeasuredContent(measuredNodePlan, { disabledExpr: 'disabled' })
      : null;
  const hasMeasuredContent = Boolean(measuredContent);
  const reactImport = measuredContent?.needsUseState
    ? `import { useState, type CSSProperties, type ReactNode } from 'react';`
    : `import type { CSSProperties, ReactNode } from 'react';`;
  const measuredConstants = measuredContent ? `${measuredContent.styleMapCode}\n` : '';
  const propsDestructure = hasMeasuredContent
    ? `  accentColor = ${JSON.stringify(safeAccentColor)},
  surfaceColor = ${JSON.stringify(safeSurfaceBg)},
  textColor = ${JSON.stringify(safeTextColor)},
  interactive = true,
  disabled = false,
  onClick,
  children,
  className = '',
  style,`
    : `  title = ${JSON.stringify(defaultTitle)},
  subtitle = ${JSON.stringify(defaultSubtitle)},
  accentColor = ${JSON.stringify(safeAccentColor)},
  surfaceColor = ${JSON.stringify(safeSurfaceBg)},
  textColor = ${JSON.stringify(safeTextColor)},
  interactive = true,
  disabled = false,
  onClick,
  children,
  className = '',
  style,`;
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
  const rootRoleAttr = structure.role
    ? `role={${JSON.stringify(structure.role)}}`
    : `role={interactive && onClick ? 'button' : undefined}`;
  const rootAriaLabelAttr = structure.ariaLabel
    ? `aria-label={${JSON.stringify(structure.ariaLabel)}}`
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
  onClick?: () => void;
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

  const classes = \`${cssPrefix} \${interactive ? '${cssPrefix}--interactive' : ''} \${className}\`.trim();

${innerBlock}

  if (${isButtonRoot ? 'true' : 'false'}) {
    return (
      <button
        type="button"
        data-uui-target=""
        ${rootAriaLabelAttr}
        disabled={disabled}
        onClick={() => !disabled && onClick?.()}
        className={classes}
        style={{ ...cssVars, ...style }}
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
      onClick={() => interactive && !disabled && onClick?.()}
      onKeyDown={(e) => {
        if (interactive && !disabled && onClick && (e.key === 'Enter' || e.key === ' ')) {
          e.preventDefault();
          onClick();
        }
      }}
      className={classes}
      style={{ ...cssVars, ...style }}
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
    const reactImport = content.needsUseState
      ? `import { useState, type CSSProperties, type ReactNode } from 'react';`
      : `import type { CSSProperties, ReactNode } from 'react';`;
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

  return (
    <div
      data-uui-target=""
      data-uui-paused={paused ? 'true' : undefined}
      className={\`${cssPrefix} \${className}\`.trim()}
      style={{ width, height, backgroundColor, ...style }}
    >
${content.jsx}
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
}

interface TrajectorySpec {
  id: string;
  label: string;
  color: string;
  shape: 'pill' | 'rect' | 'circle';
  width: number;
  height: number;
  borderRadius: number;
  startX: number;
  startY: number;
  endX: number;
  endY: number;
  keyframes: TrajectoryKeyframe[];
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
): { x: number; y: number; w: number; h: number; opacity: number; scale: number } {
  const kfs = tr.keyframes;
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
    return {
      x: a.x + (b.x - a.x) * u,
      y: a.y + (b.y - a.y) * u,
      w: a.w + (b.w - a.w) * u,
      h: a.h + (b.h - a.h) * u,
      opacity: a.opacity + (b.opacity - a.opacity) * u,
      scale: a.scale + (b.scale - a.scale) * u,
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
      const sample = sampleTrajectory(TRAJECTORIES[i], localSec, durSec, stiffness, damping, useSpringOverride);
      el.style.width = \`\${sample.w.toFixed(2)}px\`;
      el.style.height = \`\${sample.h.toFixed(2)}px\`;
      el.style.opacity = String(sample.opacity.toFixed(3));
      el.style.transform = \`translate3d(\${sample.x.toFixed(2)}px, \${sample.y.toFixed(2)}px, 0) scale(\${sample.scale.toFixed(3)})\`;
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
      {TRAJECTORIES.map((tr, idx) => (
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
      ))}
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
    if (domKind === 'tabs') {
      const defaultItems = extractDefaultTabItems();
      const defaultIdx = Math.max(0, Math.min(defaultItems.length - 1, Number(primaryControl?.activeIndex) || 0));
      const selectedTabNode =
        measuredTabNodes.find((n) => n.ariaSelected === true || n.ariaPressed === true) ||
        measuredTabNodes[defaultIdx] ||
        measuredTabNodes[0] ||
        null;
      const unselectedTabNode = measuredTabNodes.find((n) => n !== selectedTabNode) || selectedTabNode;
      const tabGeometryHtml = measuredTabNodes.map((n) => ({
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
            }
          : {};
      const htmlTabConst = hasMeasuredTabs
        ? `  const TAB_GEOMETRY = ${JSON.stringify(tabGeometryHtml)};
  const TAB_SELECTED_STYLE = ${JSON.stringify(tabVisualHtml(selectedTabNode))};
  const TAB_UNSELECTED_STYLE = ${JSON.stringify(tabVisualHtml(unselectedTabNode))};`
        : '';
      const htmlTabStyleApply = hasMeasuredTabs
        ? `      const tabStyle = Object.assign({}, TAB_GEOMETRY[Math.min(idx, TAB_GEOMETRY.length - 1)] || {}, sel ? TAB_SELECTED_STYLE : TAB_UNSELECTED_STYLE);
      Object.assign(btn.style, tabStyle);`
        : '';
      return `// Standalone ESM component generated by unmake-ui v3.0 (${componentName})
export function mount${componentName}(container, options = {}) {
${htmlTabConst}
  const opts = {
    items: ${JSON.stringify(defaultItems)},
    activeIndex: ${defaultIdx},
    accentColor: ${JSON.stringify(safeAccentColor)},
    surfaceColor: ${JSON.stringify(safeSurfaceBg)},
    textColor: ${JSON.stringify(safeTextColor)},
    disabled: false,
    onChange: null,
    ...options,
  };

  const root = document.createElement('div');
  root.setAttribute('data-uui-target', '');
  root.setAttribute('role', 'tablist');
  root.setAttribute('aria-label', ${JSON.stringify(structure.ariaLabel || componentName)});
  root.className = '${cssPrefix}';

  const indicator = document.createElement('span');
  indicator.className = '${cssPrefix}__indicator';
  indicator.setAttribute('aria-hidden', 'true');
  root.appendChild(indicator);

  let buttons = [];
  const updateIndicator = () => {
    const activeBtn = buttons[opts.activeIndex];
    if (!activeBtn) return;
    indicator.style.width = activeBtn.offsetWidth + 'px';
    indicator.style.transform = 'translateX(' + activeBtn.offsetLeft + 'px)';
  };

  const selectIndex = (nextIdx, moveFocus = false) => {
    if (opts.disabled || buttons.length === 0) return;
    const len = buttons.length;
    opts.activeIndex = ((nextIdx % len) + len) % len;
    buttons.forEach((btn, i) => {
      const sel = i === opts.activeIndex;
      btn.setAttribute('aria-selected', String(sel));
      btn.tabIndex = sel ? 0 : -1;
    });
    updateIndicator();
    if (moveFocus) buttons[opts.activeIndex]?.focus();
    if (typeof opts.onChange === 'function') opts.onChange(opts.activeIndex, opts.items[opts.activeIndex]);
  };

  const render = () => {
    root.style.setProperty('--${cssPrefix}-accent', String(opts.accentColor));
    root.style.setProperty('--${cssPrefix}-surface', String(opts.surfaceColor));
    root.style.setProperty('--${cssPrefix}-text', String(opts.textColor));
    for (const b of buttons) b.remove();
    buttons = [];
    const list = Array.isArray(opts.items) && opts.items.length > 0 ? opts.items : ${JSON.stringify(defaultItems)};
    opts.activeIndex = Math.max(0, Math.min(list.length - 1, Number(opts.activeIndex) || 0));
    list.forEach((label, idx) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = '${cssPrefix}__tab';
      btn.setAttribute('role', 'tab');
      const sel = idx === opts.activeIndex;
      btn.setAttribute('aria-selected', String(sel));
      btn.tabIndex = sel ? 0 : -1;
      btn.disabled = Boolean(opts.disabled);
${htmlTabStyleApply}
      btn.textContent = String(label);
      btn.addEventListener('click', () => selectIndex(idx, false));
      btn.addEventListener('keydown', (e) => {
        if (e.key === 'ArrowRight') { e.preventDefault(); selectIndex(idx + 1, true); }
        else if (e.key === 'ArrowLeft') { e.preventDefault(); selectIndex(idx - 1, true); }
        else if (e.key === 'Home') { e.preventDefault(); selectIndex(0, true); }
        else if (e.key === 'End') { e.preventDefault(); selectIndex(list.length - 1, true); }
      });
      root.appendChild(btn);
      buttons.push(btn);
    });
    requestAnimationFrame(updateIndicator);
  };

  container.appendChild(root);
  render();
  const onResize = () => updateIndicator();
  window.addEventListener('resize', onResize);

  return {
    update(next = {}) { Object.assign(opts, next); render(); },
    renderAt(_t = 0, overrides = {}) { Object.assign(opts, overrides); render(); },
    resume() {},
    destroy() { window.removeEventListener('resize', onResize); root.remove(); },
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
  const mountHooks = mountMeasuredNodes(root, {}, {
    initialChecked: { ${JSON.stringify(primarySwitchHtml.id)}: Boolean(opts.checked) },
    onCheckedChange: (id, next) => {
      opts.checked = next;
      if (typeof opts.onChange === 'function') opts.onChange(next);
    },
  });
  const render = () => {
    root.style.setProperty('--${cssPrefix}-accent', String(opts.accentColor));
    root.style.setProperty('--${cssPrefix}-surface', String(opts.surfaceColor));
    root.style.setProperty('--${cssPrefix}-text', String(opts.textColor));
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
      const defaultItems = extractDefaultAccordionItems();
      const findAccContainer = (trigger) => {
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
      const accTriggerStyles = measuredAccordionTriggers.map((n) => ({
        width: '100%',
        boxSizing: 'border-box',
        appearance: 'none',
        margin: 0,
        cursor: 'pointer',
        ...n.styles,
        display: n.styles.display || 'flex',
        alignItems: n.styles.alignItems || 'center',
        justifyContent: n.styles.justifyContent || 'space-between',
      }));
      const accItemStyles = measuredAccordionTriggers.map((n) => {
        const container = findAccContainer(n);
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
      const accPanelStyles = defaultItems.map((item, idx) => {
        const trig = measuredAccordionTriggers[idx];
        const match = measuredNodes.find(
          (n) =>
            n.text &&
            n.text.length > 2 &&
            n.text !== item.title &&
            (n.text === item.content || (n.rect.y >= (trig?.rect.y ?? 0) && item.content && item.content.includes(n.text))),
        );
        return match ? match.styles : null;
      });
      const accOpenIdx = (() => {
        if (typeof primaryControl?.activeIndex === 'number' && primaryControl.activeIndex >= 0) {
          return Math.min(defaultItems.length - 1, primaryControl.activeIndex);
        }
        const activeTriggerIdx = measuredAccordionTriggers.findIndex((n) => n.ariaExpanded === true);
        return activeTriggerIdx >= 0 ? activeTriggerIdx : 0;
      })();
      return `// Standalone ESM component generated by unmake-ui v3.0 (${componentName})
const DEFAULT_ITEMS = ${JSON.stringify(defaultItems)};
const ITEM_STYLES = ${JSON.stringify(accItemStyles)};
const TRIGGER_STYLES = ${JSON.stringify(accTriggerStyles)};
const PANEL_STYLES = ${JSON.stringify(accPanelStyles)};

export function mount${componentName}(container, options = {}) {
  const opts = {
    items: DEFAULT_ITEMS,
    openIndex: ${accOpenIdx},
    accentColor: ${JSON.stringify(safeAccentColor)},
    surfaceColor: ${JSON.stringify(safeSurfaceBg)},
    textColor: ${JSON.stringify(safeTextColor)},
    disabled: false,
    onChange: null,
    ...options,
  };
  let openIndex = opts.openIndex !== undefined ? opts.openIndex : ${accOpenIdx};
  const baseId = '${cssPrefix}-' + Math.random().toString(36).slice(2, 8);
  const root = document.createElement('div');
  root.setAttribute('data-uui-target', '');
  root.className = '${cssPrefix}';

  const normalizeItems = () => {
    const list = Array.isArray(opts.items) && opts.items.length > 0 ? opts.items : DEFAULT_ITEMS;
    return list.map((item) => (typeof item === 'string' ? { title: item, content: '' } : item));
  };

  const render = () => {
    root.style.setProperty('--${cssPrefix}-accent', String(opts.accentColor));
    root.style.setProperty('--${cssPrefix}-surface', String(opts.surfaceColor));
    root.style.setProperty('--${cssPrefix}-text', String(opts.textColor));
    root.textContent = '';
    const list = normalizeItems();
    if (openIndex !== null && openIndex !== undefined) {
      openIndex = Math.max(0, Math.min(list.length - 1, Number(openIndex)));
    }
    list.forEach((item, idx) => {
      const isOpen = openIndex === idx;
      const itemEl = document.createElement('div');
      itemEl.className = '${cssPrefix}__item';
      if (ITEM_STYLES[idx]) Object.assign(itemEl.style, ITEM_STYLES[idx]);
      const panelId = baseId + '-panel-' + idx;
      const trig = document.createElement('button');
      trig.type = 'button';
      trig.className = '${cssPrefix}__trigger';
      trig.setAttribute('aria-expanded', String(isOpen));
      trig.setAttribute('aria-controls', panelId);
      trig.disabled = Boolean(opts.disabled);
      if (TRIGGER_STYLES[idx]) Object.assign(trig.style, TRIGGER_STYLES[idx]);
      const titleSpan = document.createElement('span');
      titleSpan.textContent = String(item.title || '');
      const chev = document.createElement('span');
      chev.setAttribute('aria-hidden', 'true');
      chev.className = '${cssPrefix}__chevron';
      chev.textContent = '▾';
      trig.append(titleSpan, chev);
      trig.addEventListener('click', () => {
        if (opts.disabled) return;
        openIndex = openIndex === idx ? null : idx;
        render();
        if (typeof opts.onChange === 'function') opts.onChange(openIndex);
      });
      itemEl.appendChild(trig);
      if (isOpen) {
        const panel = document.createElement('div');
        panel.id = panelId;
        panel.setAttribute('role', 'region');
        panel.className = '${cssPrefix}__panel';
        if (PANEL_STYLES[idx]) Object.assign(panel.style, PANEL_STYLES[idx]);
        panel.textContent = String(item.content || '');
        itemEl.appendChild(panel);
      }
      root.appendChild(itemEl);
    });
  };

  container.appendChild(root);
  render();
  return {
    update(next = {}) {
      Object.assign(opts, next);
      if (next.openIndex !== undefined) openIndex = next.openIndex;
      render();
    },
    renderAt(_t = 0, overrides = {}) {
      Object.assign(opts, overrides);
      if (overrides.openIndex !== undefined) openIndex = overrides.openIndex;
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
      const sliderDefault = percentText ? Number.parseFloat(percentText) : 50;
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
    min: 0,
    max: 100,
    step: 1,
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
    if (measuredNodePlan.nodes.length > 0) {
      const measuredScript = buildHtmlMeasuredNodesScript(measuredNodePlan.nodes);
      return `// Standalone ESM component generated by unmake-ui v3.0 (${componentName})
${measuredScript}

export function mount${componentName}(container, options = {}) {
  const opts = {
    title: ${JSON.stringify(slots.title || componentName)},
    subtitle: ${JSON.stringify(slots.subtitle || '')},
    accentColor: ${JSON.stringify(safeAccentColor)},
    surfaceColor: ${JSON.stringify(safeSurfaceBg)},
    textColor: ${JSON.stringify(safeTextColor)},
    interactive: true,
    disabled: false,
    onClick: null,
    ...options,
  };
  const root = document.createElement('${htmlRootTagExpr}');
  ${isButtonRootHtml ? "root.type = 'button';" : ''}
  root.setAttribute('data-uui-target', '');
  ${structure.role ? `root.setAttribute('role', ${JSON.stringify(structure.role)});` : ''}
  ${structure.ariaLabel ? `root.setAttribute('aria-label', ${JSON.stringify(structure.ariaLabel)});` : ''}
  root.className = '${cssPrefix}${isButtonRootHtml ? '' : ` ${cssPrefix}--interactive`}';
  const handleRootClick = () => {
    if (opts.interactive && !opts.disabled && typeof opts.onClick === 'function') opts.onClick();
  };
  root.addEventListener('click', handleRootClick);
  const hooks = mountMeasuredNodes(root, {});
  const render = () => {
    root.style.setProperty('--${cssPrefix}-accent', String(opts.accentColor));
    root.style.setProperty('--${cssPrefix}-surface', String(opts.surfaceColor));
    root.style.setProperty('--${cssPrefix}-text', String(opts.textColor));
    root.className = opts.interactive ? '${cssPrefix}${isButtonRootHtml ? '' : ` ${cssPrefix}--interactive`}' : '${cssPrefix}';
  };
  container.appendChild(root);
  render();

  return {
    update(next = {}) { Object.assign(opts, next); render(); },
    renderAt(t = 0, overrides = {}) { Object.assign(opts, overrides); hooks.applyTime(t); render(); },
    resume() { hooks.applyTime(undefined); },
    destroy() { root.remove(); },
  };
}
export default mount${componentName};
`;
    }
    return `// Standalone ESM component generated by unmake-ui v3.0 (${componentName})
export function mount${componentName}(container, options = {}) {
  const opts = {
    title: ${JSON.stringify(slots.title || componentName)},
    subtitle: ${JSON.stringify(slots.subtitle || '')},
    accentColor: ${JSON.stringify(safeAccentColor)},
    surfaceColor: ${JSON.stringify(safeSurfaceBg)},
    textColor: ${JSON.stringify(safeTextColor)},
    interactive: true,
    disabled: false,
    onClick: null,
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

  const render = () => {
    root.style.setProperty('--${cssPrefix}-accent', String(opts.accentColor));
    root.style.setProperty('--${cssPrefix}-surface', String(opts.surfaceColor));
    root.style.setProperty('--${cssPrefix}-text', String(opts.textColor));
    root.className = opts.interactive ? '${cssPrefix}${isButtonRootHtml ? '' : ` ${cssPrefix}--interactive`}' : '${cssPrefix}';
    root.disabled = Boolean(opts.disabled);
    if (${isButtonRootHtml ? 'true' : 'false'}) {
      root.textContent = String(opts.title || '');
    } else if (titleEl && subEl) {
      titleEl.textContent = String(opts.title || '');
      subEl.textContent = String(opts.subtitle || '');
      subEl.style.display = opts.subtitle ? '' : 'none';
    }
  };
  root.addEventListener('click', () => {
    if (opts.interactive && !opts.disabled && typeof opts.onClick === 'function') opts.onClick();
  });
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
  const p = evalSpring(tSec, stiffness, damping, DEFAULT_MASS);
  return {
    x: tr.startX + (tr.endX - tr.startX) * p,
    y: tr.startY + (tr.endY - tr.startY) * p,
    w: tr.width,
    h: tr.height,
    opacity: 1,
    scale: 1,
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

  const els = TRAJECTORIES.map((tr, idx) => {
    const el = document.createElement('div');
    el.className = '${cssPrefix}__item';
    el.style.borderRadius = tr.borderRadius + 'px';
    el.style.background = idx === 0 ? opts.accentColor : tr.color;
    ${isVideoMotionStage ? '' : 'if (idx === 0 && tr.label) el.textContent = tr.label;'}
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
    if (els[0]) els[0].style.background = opts.accentColor;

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
  emittedFiles.push('preview.html');

  const readme = buildReadme(values.target, emittedFiles);
  await writeFile(join(outDir, 'README.md'), readme, 'utf8');
  emittedFiles.push('README.md');
  packageFiles.push('README.md');
  void deliveredDisplayName;
}

// Optional --package flag: create component.zip inside outDir with zero shell injection
if (values.package) {
  const zipName = 'component.zip';
  const existingFiles = packageFiles.filter((rel) => existsSync(join(outDir, rel)));
  try {
    execFileSync('zip', ['-q', '-r', zipName, ...existingFiles], { cwd: outDir });
  } catch {
    const pyScript = `
import os, sys, zipfile
out_dir, zip_name = sys.argv[1], sys.argv[2]
files = sys.argv[3:]
with zipfile.ZipFile(os.path.join(out_dir, zip_name), 'w', zipfile.ZIP_DEFLATED) as zf:
    for rel in files:
        zf.write(os.path.join(out_dir, rel), rel)
`;
    execFileSync('python3', ['-c', pyScript, outDir, zipName, ...existingFiles]);
  }
  emittedFiles.push(zipName);
}

console.log(
  `Compiled ${componentName} (${ir.strategy.primary} / ${ir.archetype} -> path:${strategyPath}) for ${values.target} in ${outDir}/`,
);
console.log(`- Files: ${emittedFiles.join(', ')}`);
console.log(`- Preview ready: preview.html (workbench) and preview.html?bare=1 (clean stage) with window.renderAt(t, params)`);
