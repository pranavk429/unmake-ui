// Component Blueprint, Optical Material, CSS @keyframes/@property & SVG Filter Extraction Utilities
// for unmake-ui v3.0 (by Pranav / @pranavk429).

function parseChannelValue(raw, maxVal = 255) {
  const s = String(raw || '').trim().toLowerCase();
  if (!s || s === 'none') return 0;
  if (s.endsWith('%')) {
    const pct = Number(s.slice(0, -1));
    if (!Number.isFinite(pct)) return null;
    return Math.round(Math.min(maxVal, Math.max(0, (pct / 100) * maxVal)));
  }
  const num = Number(s);
  if (!Number.isFinite(num)) return null;
  if (maxVal === 1) return Math.min(1, Math.max(0, num));
  return Math.round(Math.min(maxVal, Math.max(0, num)));
}

function parseAlphaValue(raw) {
  if (raw === undefined || raw === null || raw === '') return 1;
  const s = String(raw).trim().toLowerCase();
  if (s === 'none') return 0;
  if (s.endsWith('%')) {
    const pct = Number(s.slice(0, -1));
    return Number.isFinite(pct) ? Math.min(1, Math.max(0, pct / 100)) : null;
  }
  const num = Number(s);
  return Number.isFinite(num) ? Math.min(1, Math.max(0, num)) : null;
}

function formatRgbOrHex(r, g, b, a = 1) {
  if (a === 0 || a < 0.001) return null;
  const cr = Math.min(255, Math.max(0, Math.round(r)));
  const cg = Math.min(255, Math.max(0, Math.round(g)));
  const cb = Math.min(255, Math.max(0, Math.round(b)));
  if (a < 0.995) {
    return `rgba(${cr}, ${cg}, ${cb}, ${Number(a.toFixed(2))})`;
  }
  return `#${[cr, cg, cb].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
}

/**
 * Converts CSS colors (hex #rgb/#rgba/#rrggbb/#rrggbbaa, legacy rgb()/rgba(),
 * CSS Color 4 space-separated rgb(r g b / a), and color(srgb r g b / a)) to
 * lowercase #rrggbb or rgba(r, g, b, a). Returns null for transparent colors.
 * Safely passes through non-sRGB CSS Color 4 strings (oklch, oklab, lab, lch,
 * color(display-p3 ...), hsl) without throwing.
 */
export function rgbToHex(color) {
  if (!color || typeof color !== 'string') return null;
  const trimmed = color.trim();
  if (!trimmed) return null;
  const lower = trimmed.toLowerCase();
  if (lower === 'transparent' || lower === 'none') return null;

  // Hex formats: #rgb, #rgba, #rrggbb, #rrggbbaa
  const hexMatch = /^#([0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(trimmed);
  if (hexMatch) {
    const h = hexMatch[1].toLowerCase();
    if (h.length === 3) {
      return `#${h[0]}${h[0]}${h[1]}${h[1]}${h[2]}${h[2]}`;
    }
    if (h.length === 4) {
      const r = parseInt(h[0] + h[0], 16);
      const g = parseInt(h[1] + h[1], 16);
      const b = parseInt(h[2] + h[2], 16);
      const a = parseInt(h[3] + h[3], 16) / 255;
      return formatRgbOrHex(r, g, b, a);
    }
    if (h.length === 6) {
      return `#${h}`;
    }
    if (h.length === 8) {
      const r = parseInt(h.slice(0, 2), 16);
      const g = parseInt(h.slice(2, 4), 16);
      const b = parseInt(h.slice(4, 6), 16);
      const a = parseInt(h.slice(6, 8), 16) / 255;
      return formatRgbOrHex(r, g, b, a);
    }
  }

  // Legacy comma-separated rgb(r, g, b) / rgba(r, g, b, a)
  const commaMatch =
    /^rgba?\(\s*([+-]?[\d.]+%?|none)\s*,\s*([+-]?[\d.]+%?|none)\s*,\s*([+-]?[\d.]+%?|none)(?:\s*,\s*([+-]?[\d.]+%?|none))?\s*\)$/i.exec(
      trimmed,
    );
  if (commaMatch) {
    const r = parseChannelValue(commaMatch[1], 255);
    const g = parseChannelValue(commaMatch[2], 255);
    const b = parseChannelValue(commaMatch[3], 255);
    const a = parseAlphaValue(commaMatch[4]);
    if (r === null || g === null || b === null || a === null) return trimmed;
    return formatRgbOrHex(r, g, b, a);
  }

  // CSS Color 4 space-separated rgb(r g b) / rgb(r g b / a) / rgba(r g b / a)
  const spaceMatch =
    /^rgba?\(\s*([+-]?[\d.]+%?|none)\s+([+-]?[\d.]+%?|none)\s+([+-]?[\d.]+%?|none)(?:\s*\/\s*([+-]?[\d.]+%?|none))?\s*\)$/i.exec(
      trimmed,
    );
  if (spaceMatch) {
    const r = parseChannelValue(spaceMatch[1], 255);
    const g = parseChannelValue(spaceMatch[2], 255);
    const b = parseChannelValue(spaceMatch[3], 255);
    const a = parseAlphaValue(spaceMatch[4]);
    if (r === null || g === null || b === null || a === null) return trimmed;
    return formatRgbOrHex(r, g, b, a);
  }

  // CSS Color 4 color(srgb r g b [/ a])
  const srgbMatch =
    /^color\(\s*srgb\s+([+-]?[\d.]+%?|none)\s+([+-]?[\d.]+%?|none)\s+([+-]?[\d.]+%?|none)(?:\s*\/\s*([+-]?[\d.]+%?|none))?\s*\)$/i.exec(
      trimmed,
    );
  if (srgbMatch) {
    const r = parseChannelValue(srgbMatch[1], 1);
    const g = parseChannelValue(srgbMatch[2], 1);
    const b = parseChannelValue(srgbMatch[3], 1);
    const a = parseAlphaValue(srgbMatch[4]);
    if (r === null || g === null || b === null || a === null) return trimmed;
    return formatRgbOrHex(r * 255, g * 255, b * 255, a);
  }

  // Other CSS Color 4 functions: oklch(...), oklab(...), lab(...), lch(...), hsl(...), color(...)
  // Detect explicit zero alpha ("/ 0" or "/ 0%") as transparent; otherwise return safely as-is.
  if (/^(?:oklch|oklab|lab|lch|hsla?|hwb|color)\(/i.test(trimmed)) {
    const slashAlpha = /\/\s*([+-]?[\d.]+%?|none)\s*\)$/i.exec(trimmed);
    if (slashAlpha) {
      const a = parseAlphaValue(slashAlpha[1]);
      if (a === 0) return null;
    }
    return trimmed;
  }

  return trimmed;
}

export function normalizeFontFamily(family) {
  if (!family) return '';
  return family.split(',')[0].replace(/['"]/g, '').trim();
}

export function parsePx(value) {
  if (typeof value === 'number') return value;
  const match = /^(-?[\d.]+)px$/.exec(String(value || '').trim());
  return match ? Number(match[1]) : null;
}

/**
 * Self-contained browser helper for page.evaluate().
 * Resolves the priority-tiered visible fallback root when no explicit selector is provided,
 * and scrolls it into view before bounding box measurement and screenshots.
 */
export function browserResolveAndScrollRoot() {
  const SKIP_TAGS = new Set(['script', 'style', 'link', 'meta', 'noscript', 'template', 'head']);
  const TIERS = [
    '[data-uui-target]',
    '[data-component]',
    'main > *',
    '#app > *',
    'body > section',
    'body > div',
  ];

  const isVisibleRoot = (el, allowNegativeZ = false) => {
    if (!(el instanceof Element)) return false;
    if (SKIP_TAGS.has(el.tagName.toLowerCase())) return false;
    if (el.getAttribute('aria-hidden') === 'true') return false;
    const st = getComputedStyle(el);
    if (st.display === 'none' || st.visibility === 'hidden' || Number(st.opacity) < 0.02) return false;
    if (!allowNegativeZ && st.zIndex !== 'auto' && Number(st.zIndex) < 0) return false;
    const r = el.getBoundingClientRect();
    return r.width >= 24 && r.height >= 24;
  };

  let root = null;
  for (const tier of TIERS) {
    let matches = [];
    try {
      matches = [...document.querySelectorAll(tier)];
    } catch {
      continue;
    }
    root = matches.find((el) => isVisibleRoot(el, false)) || matches.find((el) => isVisibleRoot(el, true));
    if (root) break;
  }
  if (!root) root = document.body;

  if (!root || root === document.body) {
    return { scrolled: false, tag: root?.tagName?.toLowerCase() || 'body' };
  }

  const r = root.getBoundingClientRect();
  const outOfView =
    r.bottom < 0 ||
    r.top > window.innerHeight ||
    r.right < 0 ||
    r.left > window.innerWidth ||
    r.top < 0 ||
    r.bottom > window.innerHeight;

  if (outOfView) {
    try {
      root.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
      return { scrolled: true, tag: root.tagName.toLowerCase() };
    } catch {
      return { scrolled: false, tag: root.tagName.toLowerCase() };
    }
  }
  return { scrolled: false, tag: root.tagName.toLowerCase() };
}

/**
 * Browser-side extractor serialized via page.evaluate().
 * Captures target component geometry, computed styles, pseudo-elements, semantic DOM tree,
 * interactive controls, recursive CSS @layer/@media/@supports @keyframes/@property/variables,
 * fonts, and strictly target-scoped SVG <filter> chains.
 */
export function browserExtractComponentBlueprint({
  selector = null,
  maxElements = 80,
  strictSelector = false,
} = {}) {
  const round1 = (v) => Math.round(v * 10) / 10;
  const SKIP_TAGS = new Set(['script', 'style', 'link', 'meta', 'noscript', 'template', 'head']);
  const SVG_CHILD_TAGS = new Set([
    'path', 'circle', 'rect', 'line', 'polyline', 'polygon', 'ellipse',
    'g', 'defs', 'use', 'symbol', 'clippath', 'mask', 'lineargradient',
    'radialgradient', 'stop', 'filter', 'feimage', 'fedisplacementmap',
    'feturbulence', 'fegaussianblur', 'fecolormatrix', 'fecomposite',
    'feblend', 'feoffset', 'femerge', 'femergenode', 'feflood', 'fespecularlighting',
    'fediffuselighting', 'fepointlight', 'fedistantlight', 'title', 'desc',
  ]);

  const cssEscape = (val) => {
    const str = String(val || '');
    if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') {
      return CSS.escape(str);
    }
    return str.replace(/([^\w-])/g, '\\$1').replace(/^(\d)/, '\\3$1 ');
  };

  const isUniqueSelector = (sel) => {
    if (!sel) return false;
    try {
      return document.querySelectorAll(sel).length === 1;
    } catch {
      return false;
    }
  };

  const isVisible = (el) => {
    if (!(el instanceof Element)) return false;
    if (SKIP_TAGS.has(el.tagName.toLowerCase())) return false;
    const st = getComputedStyle(el);
    if (st.display === 'none' || st.visibility === 'hidden' || Number(st.opacity) < 0.02) return false;
    const r = el.getBoundingClientRect();
    return r.width >= 2 && r.height >= 2;
  };

  const isVisibleRoot = (el, allowNegativeZ = false) => {
    if (!(el instanceof Element)) return false;
    if (SKIP_TAGS.has(el.tagName.toLowerCase())) return false;
    if (el.getAttribute('aria-hidden') === 'true') return false;
    const st = getComputedStyle(el);
    if (st.display === 'none' || st.visibility === 'hidden' || Number(st.opacity) < 0.02) return false;
    if (!allowNegativeZ && st.zIndex !== 'auto' && Number(st.zIndex) < 0) return false;
    const r = el.getBoundingClientRect();
    return r.width >= 24 && r.height >= 24;
  };

  const selectorOf = (el) => {
    if (!(el instanceof Element)) return '';
    if (el === document.body) return 'body';
    if (el === document.documentElement) return 'html';

    if (el.id) {
      const idSel = `#${cssEscape(el.id)}`;
      if (isUniqueSelector(idSel)) return idSel;
    }

    const parts = [];
    for (let node = el; node && node.nodeType === 1; node = node.parentElement) {
      if (node === document.body) {
        parts.unshift('body');
        break;
      }
      if (node === document.documentElement) {
        parts.unshift('html');
        break;
      }
      if (node.id) {
        const idSel = `#${cssEscape(node.id)}`;
        const candidate = [idSel, ...parts].join(' > ');
        if (isUniqueSelector(candidate)) return candidate;
      }

      const tag = node.tagName.toLowerCase();
      const rawClasses =
        typeof node.className === 'string'
          ? node.className.trim().split(/\s+/).filter(Boolean)
          : [];
      const safeClasses = rawClasses
        .filter((c) => !/^(?:hover|focus|focus-visible|focus-within|active|visited|disabled|group-hover|peer-hover|css-|sc-):?/i.test(c) || !c.includes(':'))
        .filter((c) => !/^(?:css-|sc-)/.test(c))
        .slice(0, 2);
      const clsStr = safeClasses.map((c) => `.${cssEscape(c)}`).join('');

      const parent = node.parentElement;
      const twins = parent ? [...parent.children].filter((c) => c.tagName === node.tagName) : [];
      const nth = twins.length > 1 ? `:nth-of-type(${twins.indexOf(node) + 1})` : '';

      // Try tag + classes first; if not unique enough or has twins, include :nth-of-type().
      const withCls = `${tag}${clsStr}`;
      if (clsStr && isUniqueSelector([withCls, ...parts].join(' > '))) {
        return [withCls, ...parts].join(' > ');
      }

      const seg = `${tag}${clsStr}${nth}`;
      parts.unshift(seg);

      const full = parts.join(' > ');
      if (isUniqueSelector(full)) return full;
    }

    return parts.join(' > ');
  };

  const extractBorderSides = (s) => {
    const sideStr = (w, st, c) => (w && w !== '0px' && st && st !== 'none' ? `${w} ${st} ${c}` : undefined);
    const top = sideStr(s.borderTopWidth, s.borderTopStyle, s.borderTopColor);
    const right = sideStr(s.borderRightWidth, s.borderRightStyle, s.borderRightColor);
    const bottom = sideStr(s.borderBottomWidth, s.borderBottomStyle, s.borderBottomColor);
    const left = sideStr(s.borderLeftWidth, s.borderLeftStyle, s.borderLeftColor);
    if (!top && !right && !bottom && !left) return {};
    if (top === right && right === bottom && bottom === left) {
      return { border: top };
    }
    return {
      border: top || bottom || left || right,
      ...(top ? { borderTop: top } : {}),
      ...(right ? { borderRight: right } : {}),
      ...(bottom ? { borderBottom: bottom } : {}),
      ...(left ? { borderLeft: left } : {}),
    };
  };

  const pickStyles = (el) => {
    const s = getComputedStyle(el);
    const keep = (val, skip) => (val && val !== skip ? val : undefined);
    const borders = extractBorderSides(s);
    const bgImg = s.backgroundImage && s.backgroundImage !== 'none' ? s.backgroundImage.slice(0, 1200) : undefined;
    return {
      display: s.display,
      position: keep(s.position, 'static'),
      flexDirection: s.display.includes('flex') ? s.flexDirection : undefined,
      justifyContent: s.display.includes('flex') || s.display.includes('grid') ? keep(s.justifyContent, 'normal') : undefined,
      alignItems: s.display.includes('flex') || s.display.includes('grid') ? keep(s.alignItems, 'normal') : undefined,
      gridTemplateColumns: s.display.includes('grid') ? keep(s.gridTemplateColumns, 'none') : undefined,
      gap: keep(s.gap, 'normal'),
      padding: keep(s.padding, '0px'),
      margin: keep(s.margin, '0px'),
      borderRadius: keep(s.borderRadius, '0px'),
      color: s.color,
      backgroundColor: keep(s.backgroundColor, 'rgba(0, 0, 0, 0)'),
      backgroundImage: bgImg,
      ...borders,
      boxShadow: keep(s.boxShadow, 'none'),
      filter: keep(s.filter, 'none'),
      backdropFilter: keep(s.backdropFilter || s.webkitBackdropFilter, 'none'),
      mixBlendMode: keep(s.mixBlendMode, 'normal'),
      clipPath: keep(s.clipPath, 'none'),
      transform: keep(s.transform, 'none'),
      transformStyle: keep(s.transformStyle, 'flat'),
      perspective: keep(s.perspective, 'none'),
      opacity: s.opacity !== '1' ? s.opacity : undefined,
      overflow: keep(s.overflow, 'visible'),
      cursor: keep(s.cursor, 'auto'),
      zIndex: keep(s.zIndex, 'auto'),
      fontFamily: s.fontFamily,
      fontSize: s.fontSize,
      fontWeight: s.fontWeight,
      lineHeight: s.lineHeight,
      letterSpacing: keep(s.letterSpacing, 'normal'),
      textAlign: keep(s.textAlign, 'start'),
      textTransform: keep(s.textTransform, 'none'),
      textDecoration: s.textDecorationLine && s.textDecorationLine !== 'none' ? s.textDecorationLine : undefined,
      transition: s.transitionDuration && s.transitionDuration !== '0s' ? `${s.transitionProperty} ${s.transitionDuration} ${s.transitionTimingFunction}` : undefined,
      animation: s.animationName && s.animationName !== 'none' ? `${s.animationName} ${s.animationDuration} ${s.animationTimingFunction}` : undefined,
      animationDirection: s.animationDirection && s.animationDirection !== 'normal' ? s.animationDirection : undefined,
      animationDelay: s.animationDelay && s.animationDelay !== '0s' ? s.animationDelay : undefined,
    };
  };

  const pickPseudoStyles = (el, pseudo) => {
    let s;
    try {
      s = getComputedStyle(el, pseudo);
    } catch {
      return null;
    }
    if (!s || !s.content || s.content === 'none' || s.content === 'normal') return null;
    if (s.display === 'none') return null;
    const keep = (val, skip) => (val && val !== skip ? val : undefined);
    const borders = extractBorderSides(s);
    const out = {
      content: s.content,
      display: keep(s.display, 'inline'),
      position: keep(s.position, 'static'),
      top: keep(s.top, 'auto'),
      right: keep(s.right, 'auto'),
      bottom: keep(s.bottom, 'auto'),
      left: keep(s.left, 'auto'),
      width: keep(s.width, 'auto'),
      height: keep(s.height, 'auto'),
      padding: keep(s.padding, '0px'),
      color: s.color,
      backgroundColor: keep(s.backgroundColor, 'rgba(0, 0, 0, 0)'),
      backgroundImage: s.backgroundImage && s.backgroundImage !== 'none' ? s.backgroundImage.slice(0, 1200) : undefined,
      ...borders,
      borderRadius: keep(s.borderRadius, '0px'),
      boxShadow: keep(s.boxShadow, 'none'),
      filter: keep(s.filter, 'none'),
      backdropFilter: keep(s.backdropFilter || s.webkitBackdropFilter, 'none'),
      mixBlendMode: keep(s.mixBlendMode, 'normal'),
      clipPath: keep(s.clipPath, 'none'),
      transform: keep(s.transform, 'none'),
      opacity: s.opacity !== '1' ? s.opacity : undefined,
      zIndex: keep(s.zIndex, 'auto'),
      pointerEvents: keep(s.pointerEvents, 'auto'),
      animation: s.animationName && s.animationName !== 'none' ? `${s.animationName} ${s.animationDuration} ${s.animationTimingFunction}` : undefined,
      animationDirection: s.animationDirection && s.animationDirection !== 'normal' ? s.animationDirection : undefined,
      animationDelay: s.animationDelay && s.animationDelay !== '0s' ? s.animationDelay : undefined,
    };
    const cleaned = {};
    for (const [k, v] of Object.entries(out)) {
      if (v !== undefined) cleaned[k] = v;
    }
    return Object.keys(cleaned).length > 0 ? cleaned : null;
  };

  const safeSvgMarkup = (el, maxLen = 4000) => {
    if (!el || el.tagName.toLowerCase() !== 'svg') return null;
    const raw = (el.outerHTML || '').trim();
    if (!raw) return null;
    if (raw.length <= maxLen) return raw;
    const compact = raw.replace(/<!--[\s\S]*?-->/g, '').replace(/>\s+</g, '><').trim();
    if (compact.length <= maxLen) return compact;
    // Never cut XML mid-tag! Return null if the inline SVG exceeds maxLen.
    return null;
  };

  // Priority-tiered visible fallback root selection (NEVER a single comma-separated querySelector).
  let root = null;
  if (selector) {
    try {
      root = document.querySelector(selector);
    } catch {
      root = null;
    }
    if (!root && strictSelector) {
      return { notFound: true, selectorRequested: selector };
    }
  }
  if (!root) {
    const TIERS = [
      '[data-uui-target]',
      '[data-component]',
      'main > *',
      '#app > *',
      'body > section',
      'body > div',
    ];
    for (const tier of TIERS) {
      let matches = [];
      try {
        matches = [...document.querySelectorAll(tier)];
      } catch {
        continue;
      }
      root = matches.find((el) => isVisibleRoot(el, false)) || matches.find((el) => isVisibleRoot(el, true));
      if (root) break;
    }
    if (!root) root = document.body;
  }

  const rootRect = root.getBoundingClientRect();
  const rootComputed = getComputedStyle(root);

  const rectOf = (el) => {
    const r = el.getBoundingClientRect();
    return {
      x: round1(r.left - rootRect.left),
      y: round1(r.top - rootRect.top),
      pageX: round1(r.left + window.scrollX),
      pageY: round1(r.top + window.scrollY),
      width: round1(r.width),
      height: round1(r.height),
    };
  };

  const directTextOf = (el) => {
    const directText = [...el.childNodes]
      .filter((n) => n.nodeType === 3)
      .map((n) => n.textContent.trim())
      .filter(Boolean)
      .join(' ')
      .trim();
    if (directText) return directText.slice(0, 160);
    if (el.children.length === 0) {
      return (el.innerText || el.textContent || '').trim().slice(0, 160);
    }
    return '';
  };

  const compactTextOf = (el, maxLen = 600) => {
    if (!(el instanceof Element)) return '';
    return String(el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, maxLen);
  };

  const parseBoolAttr = (el, attr) => {
    if (!el.hasAttribute(attr)) return null;
    const v = String(el.getAttribute(attr) || '').trim().toLowerCase();
    if (v === 'true') return true;
    if (v === 'false') return false;
    return null;
  };

  const isInsideInlineSvg = (el) => {
    let p = el.parentElement;
    while (p && p !== root) {
      if (p.tagName.toLowerCase() === 'svg') return true;
      p = p.parentElement;
    }
    return false;
  };

  // Flat visible elements list (skip internal SVG drawing primitives).
  const allSubtree = [root, ...root.querySelectorAll('*')];
  const visibleCandidates = allSubtree
    .filter((el) => {
      if (!isVisible(el)) return false;
      const tag = el.tagName.toLowerCase();
      if (tag !== 'svg' && SVG_CHILD_TAGS.has(tag) && isInsideInlineSvg(el)) return false;
      return true;
    })
    .slice(0, maxElements);

  const semanticFieldsOf = (el) => {
    const tag = el.tagName.toLowerCase();
    const inputType = tag === 'input' ? (el.getAttribute('type') || 'text') : null;
    const ariaChecked = parseBoolAttr(el, 'aria-checked');
    const checked =
      ariaChecked !== null
        ? ariaChecked
        : tag === 'input' && (inputType === 'checkbox' || inputType === 'radio')
          ? Boolean(el.checked)
          : null;
    const rawValue =
      tag === 'input' || tag === 'select' || tag === 'textarea'
        ? String(el.value ?? '')
        : tag === 'output'
          ? String(el.value ?? el.textContent ?? '').trim()
          : el.getAttribute('value');
    return {
      domId: el.id || null,
      inputType,
      ariaChecked: checked,
      checked: checked !== null ? checked : undefined,
      inputName: el.getAttribute('name') || null,
      inputValue: rawValue !== null && rawValue !== undefined ? String(rawValue) : null,
      placeholder: el.getAttribute('placeholder') || null,
      disabled: Boolean(
        el.disabled || el.hasAttribute('disabled') || el.getAttribute('aria-disabled') === 'true',
      ),
      required: Boolean(
        el.required || el.hasAttribute('required') || el.getAttribute('aria-required') === 'true',
      ),
      min: el.getAttribute('min') ?? null,
      max: el.getAttribute('max') ?? null,
      step: el.getAttribute('step') ?? null,
      pattern: el.getAttribute('pattern') ?? null,
      ...(tag === 'select'
        ? {
            options: [...el.querySelectorAll('option')].slice(0, 100).map((opt) => ({
              value: String(opt.value ?? opt.getAttribute('value') ?? opt.textContent ?? '').slice(0, 400),
              text: String(opt.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 160),
              selected: Boolean(opt.selected),
              disabled: Boolean(opt.disabled || opt.hasAttribute('disabled')),
            })),
          }
        : {}),
      ...(tag === 'label' ? { htmlFor: el.getAttribute('for') || el.htmlFor || null } : {}),
      ...(tag === 'button' || (tag === 'input' && ['submit', 'reset', 'button'].includes(inputType || ''))
        ? { buttonType: el.getAttribute('type') || (tag === 'button' ? 'submit' : null) }
        : {}),
    };
  };

  const elements = [];
  const elementEls = [];
  const elToNodeId = new Map();

  const makeElementRecord = (el, idx, { hidden = false, controlledById = null } = {}) => {
    const tag = el.tagName.toLowerCase();
    const text = hidden ? compactTextOf(el, 600) : directTextOf(el);
    return {
      id: el.id || `node-${idx}`,
      index: idx,
      tag,
      role: el.getAttribute('role') || null,
      selector: selectorOf(el),
      domId: el.id || null,
      rect: rectOf(el),
      text: text || undefined,
      ...(hidden ? { fullText: compactTextOf(el, 1200) || undefined, hidden: true } : { hidden: false }),
      ariaSelected: parseBoolAttr(el, 'aria-selected'),
      ariaPressed: parseBoolAttr(el, 'aria-pressed'),
      ariaExpanded: parseBoolAttr(el, 'aria-expanded'),
      ariaLabel: el.getAttribute('aria-label') || null,
      href: tag === 'a' ? el.getAttribute('href') : null,
      ...semanticFieldsOf(el),
      ...(controlledById ? { controlledById } : {}),
      styles: pickStyles(el),
      pseudoBefore: pickPseudoStyles(el, '::before'),
      pseudoAfter: pickPseudoStyles(el, '::after'),
      svgMarkup: tag === 'svg' ? safeSvgMarkup(el, 4000) : null,
    };
  };

  visibleCandidates.forEach((el, idx) => {
    const rec = makeElementRecord(el, idx, { hidden: false });
    elements.push(rec);
    elementEls.push(el);
    elToNodeId.set(el, rec.id);
  });

  // Adds an element (even hidden/display:none controlled panels or menu items) to the blueprint.
  const ensureElementRecord = (el, { controlledById = null, forceHidden = false } = {}) => {
    if (!(el instanceof Element)) return null;
    if (elToNodeId.has(el)) {
      const existingId = elToNodeId.get(el);
      const rec = elements.find((r) => r.id === existingId);
      if (rec) {
        if (controlledById && !rec.controlledById) rec.controlledById = controlledById;
        if (forceHidden) {
          rec.hidden = true;
          rec.fullText = rec.fullText || compactTextOf(el, 1200) || undefined;
          if (!rec.text) rec.text = compactTextOf(el, 600) || undefined;
        }
      }
      return existingId;
    }
    const hidden = forceHidden || !isVisible(el);
    const idx = elements.length;
    const rec = makeElementRecord(el, idx, { hidden, controlledById });
    elements.push(rec);
    elementEls.push(el);
    elToNodeId.set(el, rec.id);
    return rec.id;
  };

  const getAssociatedLabel = (el) => {
    if (!(el instanceof Element)) return null;
    const labels = [];
    try {
      if (el.labels && el.labels.length) labels.push(...el.labels);
    } catch {}
    const closest = el.closest('label');
    if (closest && !labels.includes(closest)) labels.push(closest);
    if (el.id) {
      for (const l of root.querySelectorAll('label[for]')) {
        if (l.getAttribute('for') === el.id && !labels.includes(l)) labels.push(l);
      }
      try {
        const docLabel = document.querySelector(`label[for="${cssEscape(el.id)}"]`);
        if (docLabel && !labels.includes(docLabel)) labels.push(docLabel);
      } catch {}
    }
    return labels[0] || null;
  };

  const labelTextOf = (label, fallback = '') => {
    if (!(label instanceof Element)) return fallback;
    const t = String(label.textContent || '').replace(/\s+/g, ' ').trim();
    if (t) return t.slice(0, 80);
    const aria = (label.getAttribute('aria-label') || '').trim();
    return aria ? aria.slice(0, 80) : fallback;
  };

  // Bounded semantic DOM tree (max 40 nodes, depth <= 5).
  let treeNodeCount = 0;
  const MAX_TREE_NODES = 40;
  const MAX_TREE_DEPTH = 5;

  const buildNodeTree = (el, depth) => {
    if (treeNodeCount >= MAX_TREE_NODES || depth > MAX_TREE_DEPTH) return null;
    if (el !== root && !isVisible(el)) return null;
    const tag = el.tagName.toLowerCase();
    if (SKIP_TAGS.has(tag)) return null;

    const myId = el.id || `node-${treeNodeCount}`;
    treeNodeCount += 1;

    const r = el.getBoundingClientRect();
    const node = {
      id: myId,
      tag,
      role: el.getAttribute('role') || null,
      text: directTextOf(el),
      ariaSelected: parseBoolAttr(el, 'aria-selected'),
      ariaPressed: parseBoolAttr(el, 'aria-pressed'),
      ariaExpanded: parseBoolAttr(el, 'aria-expanded'),
      ariaLabel: el.getAttribute('aria-label') || null,
      href: tag === 'a' ? el.getAttribute('href') : null,
      ...semanticFieldsOf(el),
      rect: {
        x: round1(r.left - rootRect.left),
        y: round1(r.top - rootRect.top),
        w: round1(r.width),
        h: round1(r.height),
      },
      styles: pickStyles(el),
      pseudoBefore: pickPseudoStyles(el, '::before'),
      pseudoAfter: pickPseudoStyles(el, '::after'),
      svgMarkup: tag === 'svg' ? safeSvgMarkup(el, 4000) : null,
      children: [],
    };

    if (tag !== 'svg' && depth < MAX_TREE_DEPTH) {
      for (const child of [...el.children]) {
        if (treeNodeCount >= MAX_TREE_NODES) break;
        const childNode = buildNodeTree(child, depth + 1);
        if (childNode) node.children.push(childNode);
      }
    }
    return node;
  };

  const rootTreeNode = buildNodeTree(root, 0);
  const nodes = rootTreeNode ? [rootTreeNode] : [];

  // Detect interactive controls inside root subtree.
  const controls = [];
  const claimedControlEls = new Set();
  const labelOf = (el, fallback) => {
    const aria = (el.getAttribute('aria-label') || '').trim();
    if (aria) return aria.slice(0, 60);
    const txt = (el.innerText || el.textContent || '').trim().replace(/\s+/g, ' ');
    if (txt) return txt.slice(0, 60);
    const placeholder = (el.getAttribute('placeholder') || '').trim();
    if (placeholder) return placeholder.slice(0, 60);
    return fallback;
  };
  const isControlActive = (el) => {
    if (el.getAttribute('aria-selected') === 'true') return true;
    if (el.getAttribute('aria-pressed') === 'true') return true;
    if (el.getAttribute('aria-checked') === 'true') return true;
    if (el.getAttribute('aria-expanded') === 'true') return true;
    const ds = (el.getAttribute('data-state') || '').toLowerCase();
    if (ds === 'active' || ds === 'on' || ds === 'open' || ds === 'checked') return true;
    if (el.getAttribute('data-active') === 'true') return true;
    if (el.classList && (el.classList.contains('active') || el.classList.contains('is-active') || el.classList.contains('selected'))) {
      return true;
    }
    return false;
  };
  const hasExplicitSelectionState = (el) => {
    if (
      el.hasAttribute('aria-pressed') ||
      el.hasAttribute('aria-selected') ||
      el.hasAttribute('aria-checked')
    ) {
      return true;
    }
    const ds = (el.getAttribute('data-state') || '').toLowerCase();
    if (ds === 'active' || ds === 'on' || ds === 'checked' || ds === 'open') return true;
    if (el.getAttribute('data-active') === 'true') return true;
    if (
      el.classList &&
      (el.classList.contains('active') ||
        el.classList.contains('is-active') ||
        el.classList.contains('selected'))
    ) {
      return true;
    }
    return false;
  };
  const isDisabledEl = (el) =>
    Boolean(el.disabled || el.hasAttribute('disabled') || el.getAttribute('aria-disabled') === 'true');

  const findControlledPanel = (trigger) => {
    const controlsId = trigger.getAttribute('aria-controls');
    if (controlsId) {
      let byId = null;
      try {
        byId = document.getElementById(controlsId);
      } catch {}
      if (!byId) {
        try {
          byId = root.querySelector(`#${cssEscape(controlsId)}`);
        } catch {}
      }
      if (byId) return byId;
    }
    if (trigger.tagName.toLowerCase() === 'summary') {
      const details = trigger.parentElement;
      if (details && details.tagName.toLowerCase() === 'details') {
        const kids = [...details.children].filter(
          (c) => c !== trigger && c.tagName.toLowerCase() !== 'summary',
        );
        return kids[0] || details;
      }
    }
    let sib = trigger.nextElementSibling;
    while (sib) {
      const sibTag = sib.tagName.toLowerCase();
      if (sibTag !== 'script' && sibTag !== 'style') {
        if (!sib.matches('button, summary, [aria-expanded]')) return sib;
      }
      sib = sib.nextElementSibling;
    }
    const parent = trigger.parentElement;
    if (parent && parent !== root) {
      const candidates = parent.querySelectorAll(
        '[role="region"], .panel, [class*="panel"], [class*="content"], [class*="body"]',
      );
      for (const c of candidates) {
        if (c === trigger || c.contains(trigger)) continue;
        return c;
      }
    }
    return null;
  };

  // 1. Tabs ([role="tab"])
  const tabEls = [...root.querySelectorAll('[role="tab"]')].filter(isVisible);
  if (tabEls.length >= 2) {
    const tablist = root.getAttribute('role') === 'tablist' ? root : root.querySelector('[role="tablist"]');
    const orient = tablist?.getAttribute('aria-orientation');
    const activeIdx = Math.max(0, tabEls.findIndex(isControlActive));
    tabEls.forEach((e) => claimedControlEls.add(e));
    controls.push({
      kind: 'tabs',
      labels: tabEls.map((e, i) => labelOf(e, `Tab ${i + 1}`)).slice(0, 16),
      activeIndex: activeIdx,
      keyboardPattern: orient === 'vertical' ? 'arrow-vertical' : 'arrow-horizontal',
    });
  }

  // 2. Dropdowns ([aria-haspopup="menu"|"listbox"] / [role="menu"] / [role="listbox"])
  //    MUST be detected before accordions so a menu trigger with aria-expanded is never lumped into an accordion.
  const dropdownTriggers = [];
  const seenDropdownTriggers = new Set();
  const addDropdownTrigger = (t) => {
    if (!(t instanceof Element)) return;
    if (!root.contains(t) || seenDropdownTriggers.has(t) || claimedControlEls.has(t)) return;
    seenDropdownTriggers.add(t);
    dropdownTriggers.push(t);
  };
  for (const t of root.querySelectorAll('[aria-haspopup="menu"], [aria-haspopup="listbox"], [aria-haspopup="true"]')) {
    if (isVisible(t)) addDropdownTrigger(t);
  }
  const menuEls = [...root.querySelectorAll('[role="menu"], [role="listbox"]')];
  for (const t of root.querySelectorAll('[aria-controls]')) {
    if (!isVisible(t) || claimedControlEls.has(t)) continue;
    const cid = t.getAttribute('aria-controls');
    if (!cid) continue;
    let target = null;
    try {
      target = document.getElementById(cid);
    } catch {}
    if (!target) continue;
    if (target.matches('[role="menu"], [role="listbox"]')) addDropdownTrigger(t);
  }
  for (const m of menuEls) {
    if (dropdownTriggers.length > 0) continue;
    let cand = null;
    if (m.previousElementSibling && m.previousElementSibling.matches('button, [role="button"], [aria-expanded]')) {
      cand = m.previousElementSibling;
    }
    if (!cand && m.parentElement) {
      cand = m.parentElement.querySelector('button, [role="button"], [aria-expanded]');
    }
    if (cand && isVisible(cand)) addDropdownTrigger(cand);
  }
  for (const trigger of dropdownTriggers.slice(0, 4)) {
    if (claimedControlEls.has(trigger) || !isVisible(trigger)) continue;
    let menu = null;
    const cid = trigger.getAttribute('aria-controls');
    if (cid) {
      try {
        menu = document.getElementById(cid);
      } catch {}
    }
    if (!menu && trigger.nextElementSibling && trigger.nextElementSibling.matches('[role="menu"], [role="listbox"]')) {
      menu = trigger.nextElementSibling;
    }
    if (!menu && trigger.parentElement) {
      menu = trigger.parentElement.querySelector('[role="menu"], [role="listbox"]');
    }
    if (!menu && trigger.getAttribute('aria-haspopup')) {
      menu = root.querySelector('[role="menu"], [role="listbox"]');
    }
    const expanded =
      trigger.getAttribute('aria-expanded') === 'true' || (menu ? isVisible(menu) : false);
    const triggerId = elToNodeId.get(trigger) || ensureElementRecord(trigger) || null;
    let menuId = null;
    let itemEls = [];
    if (menu) {
      menuId = elToNodeId.get(menu) || ensureElementRecord(menu, { controlledById: triggerId });
      itemEls = [
        ...menu.querySelectorAll(
          '[role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"], [role="option"], button, a[href]',
        ),
      ].filter(
        (el, i, arr) => arr.indexOf(el) === i && !el.querySelector('[role="menuitem"], [role="option"]'),
      );
      if (itemEls.length === 0) {
        itemEls = [...menu.querySelectorAll('button, a[href], li, [tabindex]')].filter(
          (el, i, arr) => arr.indexOf(el) === i,
        );
      }
    }
    const items = itemEls.slice(0, 24).map((item) => {
      const itemId = elToNodeId.get(item) || ensureElementRecord(item, { controlledById: triggerId });
      const itemLabel = (
        item.getAttribute('aria-label') ||
        item.textContent ||
        ''
      )
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 80);
      return {
        id: itemId,
        label: itemLabel,
        role:
          item.getAttribute('role') ||
          (item.tagName.toLowerCase() === 'a' ? 'menuitem' : null),
        ...(item.hasAttribute('aria-selected')
          ? { selected: item.getAttribute('aria-selected') === 'true' }
          : {}),
        ...(isDisabledEl(item) ? { disabled: true } : {}),
      };
    });
    itemEls.forEach((e) => claimedControlEls.add(e));
    claimedControlEls.add(trigger);
    controls.push({
      kind: 'dropdown',
      labels: [labelOf(trigger, 'Menu')],
      activeIndex: 0,
      triggerId,
      menuId,
      triggerLabel: labelOf(trigger, 'Menu'),
      expanded,
      items,
      keyboardPattern: 'arrow-vertical',
    });
  }

  // 3. Accordion (summary or [aria-expanded]) — extract hidden panel answers too!
  const accEls = [...root.querySelectorAll('summary, [aria-expanded]')].filter(
    (e) => !claimedControlEls.has(e) && isVisible(e),
  );
  if (accEls.length > 0) {
    accEls.forEach((e) => claimedControlEls.add(e));
    const items = accEls.slice(0, 12).map((e, i) => {
      const triggerId = elToNodeId.get(e) || ensureElementRecord(e) || null;
      const label = labelOf(e, `Section ${i + 1}`);
      const expanded =
        e.getAttribute('aria-expanded') === 'true' ||
        (e.tagName === 'SUMMARY' &&
          e.parentElement?.tagName.toLowerCase() === 'details' &&
          e.parentElement.hasAttribute('open'));
      const panel = findControlledPanel(e);
      let panelId = null;
      let content = '';
      if (panel) {
        const panelHidden =
          !expanded &&
          (e.tagName === 'SUMMARY' || !isVisible(panel) || Boolean(panel.closest('details:not([open])')));
        panelId =
          elToNodeId.get(panel) ||
          ensureElementRecord(panel, { controlledById: triggerId, forceHidden: panelHidden });
        if (panelHidden) {
          const rec = elements.find((r) => r.id === panelId);
          if (rec) {
            rec.hidden = true;
            rec.fullText = rec.fullText || compactTextOf(panel, 1200) || undefined;
          }
        }
        if (e.tagName === 'SUMMARY' && panel.tagName.toLowerCase() === 'details') {
          const full = compactTextOf(panel);
          const title = compactTextOf(e);
          content = title && full.startsWith(title) ? full.slice(title.length).trim() : full;
        } else {
          content = compactTextOf(panel);
        }
        if (panelId) {
          const rec = elements.find((r) => r.id === panelId);
          if (rec) {
            if (!rec.controlledById) rec.controlledById = triggerId;
            rec.panelId = rec.panelId || panelId;
          }
        }
      }
      return {
        id: triggerId,
        triggerId,
        panelId,
        label,
        title: label,
        expanded,
        content,
      };
    });
    const activeIdx = Math.max(0, items.findIndex((it) => it.expanded));
    controls.push({
      kind: 'accordion',
      labels: items.map((it) => it.label),
      activeIndex: activeIdx,
      items,
      keyboardPattern: 'space-enter',
    });
  }

  // 4. Radiogroups ([role="radiogroup"], [role="radio"], input[type="radio"]) — BEFORE segmented/buttons!
  // Group independently by input[name] and nearest [role="radiogroup"] / <fieldset> ancestor so
  // two separate radio groups in one component never merge into a single group.
  const radioEls = [...root.querySelectorAll('[role="radio"], input[type="radio"]')].filter(
    (e) =>
      !claimedControlEls.has(e) &&
      (isVisible(e) ||
        (e.labels && [...e.labels].some(isVisible)) ||
        (e.closest('label') ? isVisible(e.closest('label')) : false)),
  );
  if (radioEls.length >= 1) {
    const radioAncestorKeys = new Map();
    const radioBuckets = new Map();
    const radioBucketKeyOf = (el) => {
      const name = (el.getAttribute('name') || '').trim();
      const anc = el.closest('[role="radiogroup"], fieldset');
      let ancKey = '';
      if (anc && root.contains(anc)) {
        if (!radioAncestorKeys.has(anc)) radioAncestorKeys.set(anc, `anc${radioAncestorKeys.size}`);
        ancKey = radioAncestorKeys.get(anc);
      } else if (root.getAttribute('role') === 'radiogroup') {
        ancKey = 'root';
      }
      return `${name ? `name:${name}` : ''}|${ancKey}`;
    };
    for (const el of radioEls) {
      const key = radioBucketKeyOf(el);
      if (!radioBuckets.has(key)) {
        const anc = el.closest('[role="radiogroup"], fieldset');
        radioBuckets.set(key, {
          key,
          root: anc && root.contains(anc) ? anc : root.getAttribute('role') === 'radiogroup' ? root : null,
          els: [],
        });
      }
      radioBuckets.get(key).els.push(el);
    }
    let radioGroupIdx = 0;
    for (const bucket of radioBuckets.values()) {
      const groupId = `radio-group-${radioGroupIdx}`;
      radioGroupIdx += 1;
      const groupEls = bucket.els;
      const radioGroupRoot = bucket.root;
      const items = groupEls.slice(0, 16).map((el, i) => {
        const isInput = el.tagName.toLowerCase() === 'input';
        const labelEl = getAssociatedLabel(el);
        const nodeId = elToNodeId.get(el) || ensureElementRecord(el) || null;
        const labelNodeId = labelEl
          ? elToNodeId.get(labelEl) || ensureElementRecord(labelEl, { controlledById: nodeId })
          : null;
        const label = labelEl
          ? labelTextOf(labelEl, el.getAttribute('aria-label') || `Option ${i + 1}`)
          : isInput
            ? el.getAttribute('aria-label') || `Option ${i + 1}`
            : labelOf(el, `Option ${i + 1}`);
        const checked = isInput
          ? Boolean(el.checked)
          : el.getAttribute('aria-checked') === 'true' || isControlActive(el);
        return {
          id: nodeId,
          label,
          checked,
          disabled: isDisabledEl(el),
          inputBased: isInput,
          labelNodeId,
          radioGroup: groupId,
          ...(el.getAttribute('name') ? { name: el.getAttribute('name') } : {}),
          ...(el.getAttribute('value') ? { value: el.getAttribute('value') } : {}),
        };
      });
      groupEls.forEach((e) => {
        claimedControlEls.add(e);
        const recId = elToNodeId.get(e);
        if (recId) {
          const rec = elements.find((r) => r.id === recId);
          if (rec) rec.radioGroup = groupId;
        }
      });
      const activeIdx = Math.max(0, items.findIndex((it) => it.checked));
      const orientAttr = radioGroupRoot?.getAttribute('aria-orientation');
      let keyboardPattern =
        orientAttr === 'horizontal'
          ? 'arrow-horizontal'
          : orientAttr === 'vertical'
            ? 'arrow-vertical'
            : 'arrow-vertical';
      if (!orientAttr && groupEls.length >= 2) {
        const r0 = groupEls[0].getBoundingClientRect();
        const r1 = groupEls[1].getBoundingClientRect();
        const dx = Math.abs(r1.left + r1.width / 2 - (r0.left + r0.width / 2));
        const dy = Math.abs(r1.top + r1.height / 2 - (r0.top + r0.height / 2));
        keyboardPattern = dx > dy ? 'arrow-horizontal' : 'arrow-vertical';
      }
      controls.push({
        kind: 'radiogroup',
        labels: items.map((it) => it.label),
        activeIndex: activeIdx,
        items,
        value: items[activeIdx]?.label || null,
        keyboardPattern,
        radioGroup: groupId,
      });
    }
  }

  // 5. Checkboxes: multi-checkbox groups (or checkboxes inside a fieldset/form) are NEVER collapsed into a single toggle.
  const checkboxEls = [...root.querySelectorAll('input[type="checkbox"], [role="checkbox"]')].filter(
    (e) =>
      !claimedControlEls.has(e) &&
      (isVisible(e) ||
        (e.labels && [...e.labels].some(isVisible)) ||
        (e.closest('label') ? isVisible(e.closest('label')) : false)),
  );
  if (checkboxEls.length > 0) {
    const underFormOrFieldset = checkboxEls.some((el) => el.closest('fieldset, form'));
    const asGroup = checkboxEls.length >= 2 || underFormOrFieldset;
    if (asGroup) {
      const items = checkboxEls.slice(0, 24).map((el, i) => {
        const isInput = el.tagName.toLowerCase() === 'input';
        const labelEl = getAssociatedLabel(el);
        const nodeId = elToNodeId.get(el) || ensureElementRecord(el) || null;
        const labelNodeId = labelEl
          ? elToNodeId.get(labelEl) || ensureElementRecord(labelEl, { controlledById: nodeId })
          : null;
        const label = labelEl
          ? labelTextOf(labelEl, el.getAttribute('aria-label') || `Option ${i + 1}`)
          : el.getAttribute('aria-label') || labelOf(el, `Option ${i + 1}`);
        const checked = isInput
          ? Boolean(el.checked)
          : el.getAttribute('aria-checked') === 'true' || isControlActive(el);
        return {
          id: nodeId,
          label,
          checked,
          disabled: isDisabledEl(el),
          labelNodeId,
          inputBased: isInput,
          ...(el.getAttribute('name') ? { name: el.getAttribute('name') } : {}),
          ...(el.getAttribute('value') ? { value: el.getAttribute('value') } : {}),
        };
      });
      checkboxEls.forEach((e) => claimedControlEls.add(e));
      const activeIdx = items.findIndex((it) => it.checked);
      controls.push({
        kind: 'checkbox-group',
        labels: items.map((it) => it.label),
        activeIndex: Math.max(0, activeIdx),
        items,
        keyboardPattern: 'space-enter',
      });
    } else if (checkboxEls.length === 1) {
      // Single custom role="checkbox" keeps checkbox semantics (never forced into role="switch").
      const cb = checkboxEls[0];
      const isInput = cb.tagName.toLowerCase() === 'input';
      const roleAttr = (cb.getAttribute('role') || '').toLowerCase();
      if (!isInput && roleAttr === 'checkbox') {
        const labelEl = getAssociatedLabel(cb);
        const nodeId = elToNodeId.get(cb) || ensureElementRecord(cb) || null;
        const labelNodeId = labelEl
          ? elToNodeId.get(labelEl) || ensureElementRecord(labelEl, { controlledById: nodeId })
          : null;
        const label = labelEl
          ? labelTextOf(labelEl, cb.getAttribute('aria-label') || 'Checkbox')
          : cb.getAttribute('aria-label') || labelOf(cb, 'Checkbox');
        const checked = cb.getAttribute('aria-checked') === 'true' || isControlActive(cb);
        claimedControlEls.add(cb);
        controls.push({
          kind: 'checkbox',
          labels: [label],
          activeIndex: 0,
          checked,
          ...(nodeId ? { nodeId } : {}),
          ...(labelNodeId ? { labelNodeId } : {}),
          keyboardPattern: 'space-enter',
        });
      }
    }
  }

  // 6. Toggle ([role="switch"] or single checkbox / [role="checkbox"])
  const toggleEls = [
    ...(root.getAttribute('role') === 'switch' ? [root] : []),
    ...root.querySelectorAll('[role="switch"], [role="checkbox"], input[type="checkbox"]'),
  ].filter((e) => !claimedControlEls.has(e) && isVisible(e));
  for (const sw of toggleEls.slice(0, 4)) {
    claimedControlEls.add(sw);
    const isInput = sw.tagName.toLowerCase() === 'input';
    const labelEl = getAssociatedLabel(sw);
    const nodeId = elToNodeId.get(sw) || ensureElementRecord(sw) || null;
    const labelNodeId = labelEl
      ? elToNodeId.get(labelEl) || ensureElementRecord(labelEl, { controlledById: nodeId })
      : null;
    const checked =
      sw.getAttribute('aria-checked') === 'true' ||
      (isInput && Boolean(sw.checked)) ||
      isControlActive(sw);
    controls.push({
      kind: 'toggle',
      labels: [
        labelEl
          ? labelTextOf(labelEl, sw.getAttribute('aria-label') || 'Toggle')
          : labelOf(sw, 'Toggle'),
      ],
      activeIndex: 0,
      checked,
      ...(nodeId ? { nodeId } : {}),
      ...(labelNodeId ? { labelNodeId } : {}),
      keyboardPattern: 'space-enter',
    });
  }

  // 7. Slider ([role="slider"] or input[type="range"])
  const sliderEls = [
    ...(root.getAttribute('role') === 'slider' ? [root] : []),
    ...root.querySelectorAll('[role="slider"], input[type="range"]'),
  ].filter((e) => !claimedControlEls.has(e) && isVisible(e));
  for (const sl of sliderEls.slice(0, 4)) {
    claimedControlEls.add(sl);
    const isInput = sl.tagName.toLowerCase() === 'input';
    const labelEl = getAssociatedLabel(sl);
    controls.push({
      kind: 'slider',
      labels: [
        labelEl
          ? labelTextOf(labelEl, sl.getAttribute('aria-label') || 'Slider')
          : labelOf(sl, 'Slider'),
      ],
      activeIndex: 0,
      ...(isInput
        ? {
            value: Number(sl.value),
            min: sl.getAttribute('min') !== null ? Number(sl.getAttribute('min')) : null,
            max: sl.getAttribute('max') !== null ? Number(sl.getAttribute('max')) : null,
            step: sl.getAttribute('step') !== null ? Number(sl.getAttribute('step')) : null,
          }
        : {}),
      keyboardPattern:
        sl.getAttribute('aria-orientation') === 'vertical' ? 'arrow-vertical' : 'arrow-horizontal',
    });
  }

  // 8. Stepper / quantity counter (output or numeric display + decrement/increment buttons)
  const DEC_LABEL_RE = /^(?:[-−–—]\s*\d*\s*%?|decrease|decrement|minus|subtract|remove|lower)$/i;
  const INC_LABEL_RE = /^(?:\+\s*\d*\s*%?|increase|increment|plus|add|raise)$/i;
  const buttonTexts = (b) => ({
    aria: (b.getAttribute('aria-label') || '').trim(),
    txt: (b.innerText || b.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 40),
  });
  const unclaimedButtons = [...root.querySelectorAll('button, [role="button"]')].filter(
    (e) => !claimedControlEls.has(e) && isVisible(e),
  );
  const decButtons = unclaimedButtons.filter((b) => {
    const { aria, txt } = buttonTexts(b);
    return DEC_LABEL_RE.test(aria) || DEC_LABEL_RE.test(txt);
  });
  const incButtons = unclaimedButtons.filter((b) => {
    const { aria, txt } = buttonTexts(b);
    return INC_LABEL_RE.test(aria) || INC_LABEL_RE.test(txt);
  });
  const findNumericDisplay = (container) => {
    if (!container) return null;
    const outputs = [...container.querySelectorAll('output')].filter((o) => !o.closest('button'));
    if (outputs.length) return outputs[0];
    const candidateEls = [
      ...container.querySelectorAll(
        'span, strong, b, em, div, p, code, kbd, [data-value], [aria-live], svg text',
      ),
    ].filter((el) => !el.closest('button') && !el.closest('output'));
    for (const el of candidateEls) {
      if (el.children.length > 0) continue;
      if (!isVisible(el) && el.tagName.toLowerCase() !== 'text') continue;
      const t = compactTextOf(el, 40);
      if (/^-?\d+(?:\.\d+)?\s*(?:%|[a-zA-Z]{1,4})?$/.test(t)) return el;
    }
    return null;
  };
  const usedStepperBtns = new Set();
  const stepperGroups = [];
  for (const dec of decButtons) {
    if (usedStepperBtns.has(dec)) continue;
    let container = dec.parentElement;
    let inc = incButtons.find(
      (b) => b !== dec && b.parentElement === container && !usedStepperBtns.has(b),
    );
    let display = findNumericDisplay(container);
    let climb = 0;
    while ((!inc || !display) && container && container !== root && climb < 2) {
      container = container.parentElement;
      climb += 1;
      if (!inc) {
        inc = incButtons.find(
          (b) => b !== dec && container.contains(b) && !usedStepperBtns.has(b),
        );
      }
      if (!display) display = findNumericDisplay(container);
    }
    if (!inc) {
      inc = incButtons.find(
        (b) => b !== dec && container && container.contains(b) && !usedStepperBtns.has(b),
      );
    }
    if (!inc || !display) continue;
    if (container && container.contains(dec) && container.contains(inc)) {
      usedStepperBtns.add(dec);
      usedStepperBtns.add(inc);
      stepperGroups.push({ container, dec, inc, display });
    }
  }
  for (const { container, dec, inc, display } of stepperGroups.slice(0, 4)) {
    if (claimedControlEls.has(dec) || claimedControlEls.has(inc)) continue;
    const displayTag = display.tagName.toLowerCase();
    const displayText =
      displayTag === 'output'
        ? String(display.value ?? display.textContent ?? '').trim()
        : compactTextOf(display, 40);
    const numMatch = /(-?\d+(?:\.\d+)?)\s*([%a-zA-Z$€£]*)/.exec(displayText);
    const value = numMatch ? Number(numMatch[1]) : null;
    const unit = numMatch && numMatch[2] ? numMatch[2].trim() : '';
    const decInfo = buttonTexts(dec);
    const incInfo = buttonTexts(inc);
    const decText = compactTextOf(dec, 40);
    const incText = compactTextOf(inc, 40);
    const parseStepNum = (s) => {
      const m = /(\d+(?:\.\d+)?)/.exec(String(s || ''));
      return m ? Number(m[1]) : null;
    };
    let step = 1;
    const sInc = parseStepNum(incInfo.aria) ?? parseStepNum(incText);
    if (sInc !== null && sInc > 0 && (incText.includes('%') || incInfo.aria.includes('%') || unit === '%')) {
      step = sInc;
    } else if (sInc !== null && sInc > 0 && sInc !== 1) {
      step = sInc;
    }
    const parseOptNum = (raw) =>
      raw !== null && raw !== undefined && raw !== '' && Number.isFinite(Number(raw))
        ? Number(raw)
        : null;
    const minAttr =
      display.getAttribute('min') ?? display.getAttribute('data-min') ?? container.getAttribute('data-min');
    const maxAttr =
      display.getAttribute('max') ?? display.getAttribute('data-max') ?? container.getAttribute('data-max');
    const containerId = elToNodeId.get(container) || ensureElementRecord(container) || null;
    const decId = elToNodeId.get(dec) || ensureElementRecord(dec) || null;
    const incId = elToNodeId.get(inc) || ensureElementRecord(inc) || null;
    const outId = elToNodeId.get(display) || ensureElementRecord(display) || null;
    claimedControlEls.add(dec);
    claimedControlEls.add(inc);
    if (display !== container) claimedControlEls.add(display);
    controls.push({
      kind: 'stepper',
      labels: [(container.getAttribute('aria-label') || labelOf(container, 'Stepper')).slice(0, 60)],
      activeIndex: 0,
      value: value !== null ? value : null,
      min: parseOptNum(minAttr),
      max: parseOptNum(maxAttr),
      step,
      unit,
      decrementLabel: decInfo.aria || decText || 'Decrease',
      incrementLabel: incInfo.aria || incText || 'Increase',
      decrementText: decText,
      incrementText: incText,
      decrementNodeId: decId,
      incrementNodeId: incId,
      outputNodeId: outId,
      containerNodeId: containerId,
      containerSelector: selectorOf(container),
      decrementSelector: selectorOf(dec),
      incrementSelector: selectorOf(inc),
      outputSelector: selectorOf(display),
      keyboardPattern: 'space-enter',
    });
  }

  // 9. Form containers with fields + submit button (never misclassify submit as tabs!)
  const formEl =
    root.tagName.toLowerCase() === 'form'
      ? root
      : root.querySelector('form');
  if (formEl && !claimedControlEls.has(formEl) && isVisible(formEl)) {
    const fieldEls = [
      ...formEl.querySelectorAll(
        'input:not([type="hidden"]):not([type="submit"]):not([type="button"]):not([type="reset"]), select, textarea',
      ),
    ];
    if (fieldEls.length > 0) {
      const formNodeId = elToNodeId.get(formEl) || ensureElementRecord(formEl) || null;
      const fields = fieldEls.slice(0, 16).map((el, i) => {
        const tag = el.tagName.toLowerCase();
        const inputType = tag === 'input' ? el.getAttribute('type') || 'text' : tag;
        const labelEl = getAssociatedLabel(el);
        const nodeId = elToNodeId.get(el) || ensureElementRecord(el) || null;
        const labelNodeId = labelEl
          ? elToNodeId.get(labelEl) || ensureElementRecord(labelEl, { controlledById: nodeId })
          : null;
        return {
          id: nodeId,
          nodeId,
          tag,
          inputType,
          domId: el.id || null,
          name: el.getAttribute('name') || null,
          label: labelEl
            ? labelTextOf(
                labelEl,
                el.getAttribute('aria-label') || el.getAttribute('placeholder') || `Field ${i + 1}`,
              )
            : el.getAttribute('aria-label') ||
              el.getAttribute('placeholder') ||
              labelOf(el, `Field ${i + 1}`),
          labelNodeId,
          placeholder: el.getAttribute('placeholder') || null,
          value: String(el.value ?? ''),
          required: Boolean(
            el.required || el.hasAttribute('required') || el.getAttribute('aria-required') === 'true',
          ),
          disabled: isDisabledEl(el),
          min: el.getAttribute('min') ?? null,
          max: el.getAttribute('max') ?? null,
          step: el.getAttribute('step') ?? null,
          pattern: el.getAttribute('pattern') ?? null,
          ...(inputType === 'checkbox' || inputType === 'radio'
            ? { checked: Boolean(el.checked) }
            : {}),
        };
      });
      const submitEl = formEl.querySelector(
        'button[type="submit"], input[type="submit"], button:not([type])',
      );
      const submitNodeId = submitEl
        ? elToNodeId.get(submitEl) || ensureElementRecord(submitEl) || null
        : null;
      const submitLabel = submitEl ? labelOf(submitEl, 'Submit') : null;
      fieldEls.forEach((el) => claimedControlEls.add(el));
      if (submitEl) claimedControlEls.add(submitEl);
      controls.push({
        kind: 'form',
        labels: fields.map((f) => f.label),
        activeIndex: 0,
        formId: formEl.id || null,
        formNodeId,
        method: (formEl.getAttribute('method') || 'get').toLowerCase(),
        action: formEl.getAttribute('action') || null,
        fields,
        submitLabel,
        submitNodeId,
        submitType: submitEl ? submitEl.getAttribute('type') || 'submit' : null,
        keyboardPattern: 'none',
      });
    }
  }

  // 10. Segmented / button-group / standalone buttons
  const btnEls = [
    ...(root.tagName === 'BUTTON' || root.getAttribute('role') === 'button' ? [root] : []),
    ...root.querySelectorAll('button, [role="button"]'),
  ].filter((e) => !claimedControlEls.has(e) && isVisible(e));
  if (btnEls.length >= 2) {
    const hasSelection = btnEls.some(hasExplicitSelectionState);
    const activeIdx = btnEls.findIndex(isControlActive);
    btnEls.forEach((e) => claimedControlEls.add(e));
    controls.push({
      // Unrelated buttons without explicit selection/toggle state are a button-group, NEVER segmented/tabs!
      kind: hasSelection ? 'segmented' : 'button-group',
      labels: btnEls.map((e, i) => labelOf(e, `Button ${i + 1}`)).slice(0, 16),
      activeIndex: Math.max(0, activeIdx),
      keyboardPattern: hasSelection ? 'arrow-horizontal' : 'space-enter',
    });
  } else if (btnEls.length === 1) {
    const b = btnEls[0];
    claimedControlEls.add(b);
    const hasPressedAttr = b.hasAttribute('aria-pressed');
    controls.push({
      kind: hasPressedAttr ? 'toggle' : 'button',
      labels: [labelOf(b, 'Button')],
      activeIndex: 0,
      ...(hasPressedAttr ? { checked: b.getAttribute('aria-pressed') === 'true' } : {}),
      keyboardPattern: 'space-enter',
    });
  }

  // 11. Remaining text/select inputs
  const inputEls = [
    ...root.querySelectorAll(
      'input:not([type="checkbox"]):not([type="radio"]):not([type="range"]):not([type="hidden"]):not([type="submit"]), textarea, select',
    ),
  ].filter((e) => !claimedControlEls.has(e) && isVisible(e));
  if (inputEls.length > 0) {
    inputEls.forEach((e) => claimedControlEls.add(e));
    const items = inputEls.slice(0, 8).map((e, i) => {
      const tag = e.tagName.toLowerCase();
      const inputType = tag === 'input' ? e.getAttribute('type') || 'text' : tag;
      const labelEl = getAssociatedLabel(e);
      const nodeId = elToNodeId.get(e) || ensureElementRecord(e) || null;
      const labelNodeId = labelEl
        ? elToNodeId.get(labelEl) || ensureElementRecord(labelEl, { controlledById: nodeId })
        : null;
      return {
        id: nodeId,
        nodeId,
        inputType,
        label: labelEl
          ? labelTextOf(labelEl, e.getAttribute('aria-label') || e.getAttribute('placeholder') || `Input ${i + 1}`)
          : labelOf(e, e.getAttribute('type') || `Input ${i + 1}`),
        labelNodeId,
        domId: e.id || null,
        name: e.getAttribute('name') || null,
        placeholder: e.getAttribute('placeholder') || null,
        value: String(e.value ?? ''),
        required: Boolean(
          e.required || e.hasAttribute('required') || e.getAttribute('aria-required') === 'true',
        ),
        disabled: isDisabledEl(e),
        min: e.getAttribute('min') ?? null,
        max: e.getAttribute('max') ?? null,
        step: e.getAttribute('step') ?? null,
        pattern: e.getAttribute('pattern') ?? null,
      };
    });
    controls.push({
      kind: 'input',
      labels: items.map((it) => it.label),
      activeIndex: 0,
      items,
      keyboardPattern: 'none',
    });
  }

  // 12. Links (if present and controls still light)
  const linkEls = [
    ...(root.tagName === 'A' && root.hasAttribute('href') ? [root] : []),
    ...root.querySelectorAll('a[href]'),
  ].filter((e) => !claimedControlEls.has(e) && isVisible(e));
  if (linkEls.length > 0 && controls.length < 4) {
    controls.push({
      kind: 'link',
      labels: linkEls.map((e, i) => labelOf(e, `Link ${i + 1}`)).slice(0, 12),
      activeIndex: 0,
      keyboardPattern: 'space-enter',
    });
  }

  // 13. Custom interactive element fallback
  if (
    controls.length === 0 &&
    (root.hasAttribute('data-interactive') ||
      root.hasAttribute('tabindex') ||
      rootComputed.cursor === 'pointer' ||
      rootComputed.cursor === 'grab')
  ) {
    controls.push({
      kind: 'custom',
      labels: [labelOf(root, 'Interactive')],
      activeIndex: 0,
      keyboardPattern: 'none',
    });
  }

  // Resolve <label for> and wrapping <label> associations across all extracted elements.
  for (let i = 0; i < elements.length; i += 1) {
    const rec = elements[i];
    const el = elementEls[i];
    if (!el) continue;
    if (rec.tag === 'label') {
      const htmlFor = el.getAttribute('for') || el.htmlFor || null;
      rec.htmlFor = htmlFor || null;
      let target = null;
      if (htmlFor) {
        try {
          target = document.getElementById(htmlFor);
        } catch {}
        if (!target) {
          try {
            target = root.querySelector(`#${cssEscape(htmlFor)}`);
          } catch {}
        }
      }
      if (!target) target = el.querySelector('input:not([type="hidden"]), select, textarea');
      if (target && !elToNodeId.has(target)) ensureElementRecord(target);
      rec.forNodeId = target ? elToNodeId.get(target) || target.id || null : null;
    }
    if (rec.tag === 'input' || rec.tag === 'select' || rec.tag === 'textarea') {
      const labelEl = getAssociatedLabel(el);
      if (labelEl) {
        rec.labelNodeId = elToNodeId.get(labelEl) || labelEl.id || null;
        rec.labelText = labelTextOf(labelEl, '');
      }
    }
  }

  // Recursive CSS rule walk: traverse CSSGroupingRule (@layer, @media, @supports, @container, etc.)
  // to collect @keyframes (with full stops/declarations), @property, and CSS custom properties.
  const declaredVars = new Map();
  const referencedVarNames = new Set();
  const keyframesMap = new Map();
  const cssProperties = [];
  const seenProperties = new Set();

  const referencedAnimNames = new Set();
  for (const el of elements) {
    for (const anim of [el.styles?.animation, el.pseudoBefore?.animation, el.pseudoAfter?.animation]) {
      const name = String(anim || '').trim().split(/\s+/)[0];
      if (name && name !== 'none') referencedAnimNames.add(name);
    }
  }

  const collectVarRefs = (str) => {
    if (!str || !str.includes('var(')) return;
    for (const m of String(str).matchAll(/var\(\s*(--[\w-]+)/g)) {
      referencedVarNames.add(m[1]);
    }
  };

  const walkRules = (ruleList, depth = 0) => {
    if (!ruleList || depth > 8) return;
    for (const rule of [...ruleList]) {
      if (!rule) continue;

      // @keyframes
      if (rule.type === CSSRule.KEYFRAMES_RULE) {
        if (!keyframesMap.has(rule.name)) {
          const stops = [...rule.cssRules].slice(0, 16).map((kf) => {
            const declarations = {};
            for (const prop of [...kf.style]) {
              declarations[prop] = kf.style.getPropertyValue(prop).trim();
            }
            return {
              keyText: kf.keyText,
              cssText: kf.style.cssText.slice(0, 600),
              declarations,
            };
          });
          keyframesMap.set(rule.name, { name: rule.name, stops });
        }
        continue;
      }

      // @property
      if (
        (typeof CSSPropertyRule !== 'undefined' && rule instanceof CSSPropertyRule) ||
        rule.constructor?.name === 'CSSPropertyRule'
      ) {
        if (rule.name && !seenProperties.has(rule.name) && cssProperties.length < 32) {
          seenProperties.add(rule.name);
          cssProperties.push({
            name: rule.name,
            syntax: rule.syntax,
            initialValue: rule.initialValue,
            inherits: Boolean(rule.inherits),
          });
        }
        continue;
      }

      // Style rules (including nested CSSStyleRules which also have .cssRules in modern Chromium):
      // collect --* definitions & var(--*) references BEFORE recursing into nested cssRules.
      if (rule.style) {
        for (const prop of [...rule.style]) {
          const val = rule.style.getPropertyValue(prop).trim();
          if (prop.startsWith('--')) {
            if (declaredVars.size < 120) declaredVars.set(prop, val);
          }
          collectVarRefs(val);
        }
      }

      // CSSGroupingRule (@layer, @media, @supports, @container, @scope) or nested CSSStyleRule
      if (
        rule.type !== CSSRule.KEYFRAMES_RULE &&
        rule.cssRules &&
        rule.cssRules.length > 0
      ) {
        try {
          walkRules(rule.cssRules, depth + 1);
        } catch {}
      }
    }
  };

  for (const sheet of [...document.styleSheets]) {
    let rules;
    try {
      rules = sheet.cssRules;
    } catch {
      continue;
    }
    walkRules(rules, 0);
  }

  // Inline CSS variables on root and descendants.
  for (const el of visibleCandidates.slice(0, 24)) {
    const inlineStyle = el.getAttribute('style') || '';
    if (!inlineStyle) continue;
    for (const m of inlineStyle.matchAll(/(--[\w-]+)\s*:\s*([^;]+)/g)) {
      declaredVars.set(m[1], m[2].trim());
    }
    collectVarRefs(inlineStyle);
  }

  // Resolve component-referenced and declared CSS variables via getComputedStyle(root).
  const cssVariables = {};
  const allVarNames = [...new Set([...referencedVarNames, ...declaredVars.keys()])];
  for (const varName of allVarNames) {
    if (Object.keys(cssVariables).length >= 80) break;
    const resolved = rootComputed.getPropertyValue(varName).trim();
    if (resolved) {
      cssVariables[varName] = resolved;
    } else if (declaredVars.has(varName)) {
      cssVariables[varName] = declaredVars.get(varName);
    }
  }

  // Scope @keyframes to animations actually referenced by elements or pseudo-elements in the target subtree.
  const cssKeyframes = [...keyframesMap.values()]
    .filter((kf) => referencedAnimNames.has(kf.name))
    .slice(0, 24);

  // Scope SVG <filter> extraction strictly to <filter> elements referenced via url(#id)
  // inside the target root subtree (including ::before and ::after pseudo-elements).
  const referencedFilterIds = new Set();
  const extractUrlIds = (val) => {
    if (!val || typeof val !== 'string' || !val.includes('url(')) return;
    for (const m of val.matchAll(/url\(\s*['"]?#([^'")\s]+)['"]?\s*\)/gi)) {
      referencedFilterIds.add(m[1]);
    }
  };
  for (const el of allSubtree) {
    if (!(el instanceof Element)) continue;
    extractUrlIds(el.getAttribute('filter'));
    const st = getComputedStyle(el);
    extractUrlIds(st.filter);
    extractUrlIds(st.backdropFilter || st.webkitBackdropFilter);
    for (const pseudo of ['::before', '::after']) {
      try {
        const ps = getComputedStyle(el, pseudo);
        if (ps && ps.content && ps.content !== 'none' && ps.content !== 'normal') {
          extractUrlIds(ps.filter);
          extractUrlIds(ps.backdropFilter || ps.webkitBackdropFilter);
        }
      } catch {}
    }
  }

  const serializeFilterSafely = (filterEl) => {
    const raw = filterEl.outerHTML || '';
    if (raw.length <= 64000) return raw;
    // Never slice XML mid-tag! Clone and strip only oversized inline data-URI attributes cleanly.
    const clone = filterEl.cloneNode(true);
    for (const node of [clone, ...clone.querySelectorAll('*')]) {
      for (const attr of [...node.attributes]) {
        if (attr.value.length > 8192) {
          node.setAttribute(attr.name, `[truncated-data-uri:${attr.value.length}chars]`);
        }
      }
    }
    return clone.outerHTML;
  };

  const allDocFilters = [...document.querySelectorAll('filter')];
  const scopedFilterEls = allDocFilters.filter((f) => f.id && referencedFilterIds.has(f.id));
  const svgFilters = scopedFilterEls.map((f) => {
    const primitives = [...f.children].map((child) => {
      const attrs = {};
      for (const a of [...child.attributes]) {
        attrs[a.name] = a.value.length > 160 ? `${a.value.slice(0, 140)}...(${a.value.length} chars)` : a.value;
      }
      return { tag: child.tagName, attrs };
    });
    const dispPrim = primitives.find((p) => p.tag.toLowerCase() === 'fedisplacementmap');
    const dispScale = dispPrim ? Number(dispPrim.attrs?.scale) : null;
    const outerHTML = serializeFilterSafely(f);
    return {
      id: f.id || null,
      x: f.getAttribute('x'),
      y: f.getAttribute('y'),
      width: f.getAttribute('width'),
      height: f.getAttribute('height'),
      colorInterpolationFilters: f.getAttribute('color-interpolation-filters'),
      displacementScale: Number.isFinite(dispScale) ? dispScale : null,
      hasFeImage: primitives.some((p) => p.tag.toLowerCase() === 'feimage'),
      primitives,
      outerHTML,
      markup: outerHTML,
    };
  });

  // Loaded fonts.
  const fonts = [];
  const seenFonts = new Set();
  for (const ff of document.fonts || []) {
    if (ff.status !== 'loaded') continue;
    const key = `${ff.family}|${ff.weight}|${ff.style}`;
    if (!seenFonts.has(key)) {
      seenFonts.add(key);
      fonts.push({ family: ff.family.replace(/['"]/g, ''), weight: ff.weight, style: ff.style });
    }
  }

  const rootLayout = {
    display: rootComputed.display,
    flexDirection: rootComputed.flexDirection,
    alignItems: rootComputed.alignItems,
    justifyContent: rootComputed.justifyContent,
    gap: rootComputed.gap,
    padding: rootComputed.padding,
    gridTemplateColumns: rootComputed.gridTemplateColumns,
    position: rootComputed.position,
  };

  const bodyStyle = document.body ? getComputedStyle(document.body) : null;
  const htmlStyle = document.documentElement ? getComputedStyle(document.documentElement) : null;
  const bodyBgImg = bodyStyle?.backgroundImage;
  const htmlBgImg = htmlStyle?.backgroundImage;
  const pageBackgroundImage =
    bodyBgImg && bodyBgImg !== 'none'
      ? bodyBgImg
      : htmlBgImg && htmlBgImg !== 'none'
        ? htmlBgImg
        : 'none';

  return {
    title: document.title,
    selectorUsed: selector || selectorOf(root),
    viewport: { width: window.innerWidth, height: window.innerHeight },
    pageBackground: bodyStyle?.backgroundColor || htmlStyle?.backgroundColor || 'rgba(0, 0, 0, 0)',
    pageBackgroundImage,
    root: {
      tag: root.tagName.toLowerCase(),
      rootTag: root.tagName.toLowerCase(),
      role: root.getAttribute('role') || null,
      ariaLabel: root.getAttribute('aria-label') || null,
      selector: selectorOf(root),
      rect: {
        x: round1(rootRect.left + window.scrollX),
        y: round1(rootRect.top + window.scrollY),
        viewportX: round1(rootRect.left),
        viewportY: round1(rootRect.top),
        width: round1(rootRect.width),
        height: round1(rootRect.height),
      },
      layout: rootLayout,
      styles: pickStyles(root),
      pseudoBefore: pickPseudoStyles(root, '::before'),
      pseudoAfter: pickPseudoStyles(root, '::after'),
    },
    elements,
    nodes,
    controls,
    states: {},
    cssVariables,
    cssKeyframes,
    cssProperties,
    fonts,
    svgFilters,
    targetSvgFilters: svgFilters,
    pageSvgFilterCount: allDocFilters.length,
  };
}

export function extractComponentTokens(blueprint) {
  const bgs = new Map();
  const texts = new Map();
  const radii = new Map();
  const shadows = new Map();
  const filters = new Set();
  const backdropFilters = new Set();
  const typography = [];
  const seenType = new Set();

  const bump = (map, val) => {
    if (!val || val === 'none' || val === '0px') return;
    map.set(val, (map.get(val) || 0) + 1);
  };

  for (const el of blueprint.elements || []) {
    const st = el.styles || {};
    bump(bgs, rgbToHex(st.backgroundColor));
    bump(texts, rgbToHex(st.color));
    bump(radii, st.borderRadius);
    bump(shadows, st.boxShadow);
    if (st.filter) filters.add(st.filter);
    if (st.backdropFilter) backdropFilters.add(st.backdropFilter);
    for (const ps of [el.pseudoBefore, el.pseudoAfter]) {
      if (!ps) continue;
      if (ps.filter) filters.add(ps.filter);
      if (ps.backdropFilter) backdropFilters.add(ps.backdropFilter);
    }
    if (el.text && st.fontSize) {
      const fam = normalizeFontFamily(st.fontFamily);
      const key = `${fam}|${st.fontSize}|${st.fontWeight}|${st.lineHeight}`;
      if (!seenType.has(key)) {
        seenType.add(key);
        typography.push({
          tag: el.tag,
          fontFamily: fam,
          fontSize: st.fontSize,
          fontWeight: st.fontWeight,
          lineHeight: st.lineHeight,
          letterSpacing: st.letterSpacing || '0',
          sample: el.text.slice(0, 40),
        });
      }
    }
  }

  const top = (m, n = 10) =>
    [...m.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, n)
      .map(([value, count]) => ({ value, count }));

  const rawPageBgImg =
    typeof blueprint.pageBackgroundImage === 'string' && blueprint.pageBackgroundImage.trim()
      ? blueprint.pageBackgroundImage.trim()
      : null;
  const pageBackgroundImage =
    rawPageBgImg && rawPageBgImg.toLowerCase() !== 'none' ? rawPageBgImg : undefined;

  return {
    pageBackground: rgbToHex(blueprint.pageBackground) || blueprint.pageBackground,
    ...(pageBackgroundImage ? { pageBackgroundImage } : {}),
    rootSize: { width: blueprint.root?.rect?.width, height: blueprint.root?.rect?.height },
    backgrounds: top(bgs),
    textColors: top(texts),
    radii: top(radii, 6),
    shadows: top(shadows, 6),
    filters: [...filters],
    backdropFilters: [...backdropFilters],
    typography: typography.slice(0, 12),
    fontsLoaded: blueprint.fonts || [],
    cssVariables: blueprint.cssVariables || {},
    cssKeyframes: blueprint.cssKeyframes || [],
    cssProperties: blueprint.cssProperties || [],
  };
}

/**
 * Classifies optical/material mechanism strictly from target-scoped live URL DOM + shader + SVG filter evidence.
 * Unrelated page background canvases or unrelated page SVG filters never contaminate the component classification.
 */
export function classifyUrlMaterial({ blueprint, forensics, probe }) {
  const hasTargetScopedGpu = Boolean(
    forensics &&
      ('targetShaders' in forensics ||
        'targetContexts' in forensics ||
        'targetShaderSources' in forensics ||
        'targetWebgpuShaders' in forensics),
  );

  const scopedShaders = hasTargetScopedGpu
    ? forensics?.targetShaders || []
    : forensics?.shaders || [];
  const scopedContexts = hasTargetScopedGpu
    ? forensics?.targetContexts || []
    : forensics?.webglContexts || [];
  const scopedWebgpuShaders = hasTargetScopedGpu
    ? forensics?.targetWebgpuShaders || []
    : forensics?.webgpuShaders || [];
  const scopedShaderSources = hasTargetScopedGpu
    ? forensics?.targetShaderSources || []
    : forensics?.shaderSources || [];
  const scopedRenderGraph = hasTargetScopedGpu
    ? forensics?.targetRenderGraph || { passes: [] }
    : forensics?.renderGraph || { passes: [] };
  const scopedUniformCount = hasTargetScopedGpu
    ? Object.keys(forensics?.targetUniformSamples || {}).length ||
      Object.keys(forensics?.uniformCausality || {}).length
    : forensics?.uniforms?.length || 0;

  const allShadersText = scopedShaderSources.join('\n').toLowerCase();
  const svgFilters = Array.isArray(blueprint?.targetSvgFilters)
    ? blueprint.targetSvgFilters
    : blueprint?.svgFilters || [];

  const getPrimTag = (p) => String(typeof p === 'string' ? p : p?.tag || '').toLowerCase();
  const hasDisplacement = svgFilters.some((f) =>
    (f.primitives || []).some((p) => getPrimTag(p) === 'fedisplacementmap'),
  );
  const displacementScales = svgFilters
    .flatMap((f) => f.primitives || [])
    .filter((p) => typeof p === 'object' && getPrimTag(p) === 'fedisplacementmap')
    .map((p) => Number(p.attrs?.scale))
    .filter((n) => Number.isFinite(n));

  const hasTurbulence = svgFilters.some((f) =>
    (f.primitives || []).some((p) => getPrimTag(p) === 'feturbulence'),
  );
  const hasColorMatrix = svgFilters.some((f) =>
    (f.primitives || []).some((p) => getPrimTag(p) === 'fecolormatrix'),
  );

  const elements = blueprint?.elements || [];
  const styleSets = elements.flatMap((e) => [e.styles, e.pseudoBefore, e.pseudoAfter].filter(Boolean));
  const hasBackdropFilter = styleSets.some((st) => Boolean(st.backdropFilter && st.backdropFilter !== 'none'));
  const hasUrlFilter = styleSets.some(
    (st) => /url\(#/i.test(st.filter || '') || /url\(#/i.test(st.backdropFilter || ''),
  );
  const has3dPreserve = styleSets.some(
    (st) => st.transformStyle === 'preserve-3d' || Boolean(st.perspective && st.perspective !== 'none'),
  );

  const shaderGlassScore =
    (/refract|ior|dispersion|chromatic|snell/.test(allShadersText) ? 2 : 0) +
    (/fresnel/.test(allShadersText) ? 1 : 0) +
    (/smin|sdround|sdf|squircle/.test(allShadersText) ? 1 : 0);

  const shaderMetalScore =
    (/metal|chrome|silver|iridesc|thin.?film|studio.?band|reflect/.test(allShadersText) ? 2 : 0) +
    (/fbm|domain|warp|ripple|height|normal/.test(allShadersText) ? 2 : 0) +
    (/smoothstep|stripe|band|env/.test(allShadersText) ? 1 : 0);

  const shaderFluidScore = /advect|vortic|curl|divergence|pressure|navier|splat/.test(allShadersText) ? 3 : 0;

  const shaderAuroraScore = /aurora|mesh.?grad|nebula|volumetric|metaball/.test(allShadersText) ? 2 : 0;

  const hasTargetWebGL =
    scopedShaders.length > 0 || scopedContexts.length > 0 || scopedWebgpuShaders.length > 0;
  const hasGlassSignals =
    hasDisplacement ||
    hasUrlFilter ||
    (hasTargetWebGL && hasBackdropFilter && shaderGlassScore > 0) ||
    (hasTargetWebGL && shaderGlassScore >= 2);
  const hasMetalSignals = hasTargetWebGL && shaderMetalScore >= 3;

  let materialHint = 'interactive-dom';
  if (hasGlassSignals && (!hasMetalSignals || hasDisplacement)) {
    materialHint = 'liquid-glass';
  } else if (hasMetalSignals) {
    materialHint = /iridesc|thin.?film|rainbow|holo/.test(allShadersText)
      ? 'liquid-metal-iridescent'
      : 'liquid-metal';
  } else if (hasTargetWebGL && shaderFluidScore >= 3) {
    materialHint = 'fluid-sim';
  } else if (hasTargetWebGL && shaderAuroraScore >= 2) {
    materialHint = 'aurora-mesh';
  } else if (hasTargetWebGL) {
    materialHint = 'shader-surface';
  } else if (hasBackdropFilter) {
    materialHint = 'frosted-glass';
  } else if (has3dPreserve && (probe?.pointerSweep?.some((p) => p.transformVaries) || false)) {
    materialHint = 'holo-card-3d';
  }

  return {
    materialHint,
    hasWebGL: hasTargetWebGL,
    hasTargetWebGL,
    hasWebGPU: scopedWebgpuShaders.length > 0,
    shaderCount: scopedShaders.length,
    uniformCount: scopedUniformCount,
    renderPassCount: scopedRenderGraph?.passes?.length || 0,
    hasBackdropFilter,
    hasSvgDisplacement: hasDisplacement,
    displacementScales,
    hasSvgTurbulence: hasTurbulence,
    hasSvgColorMatrix: hasColorMatrix,
    hasUrlSvgFilterRef: hasUrlFilter,
    pointerReactive: (probe?.pointerSweep?.filter((p) => p.changed)?.length || 0) > 0,
    draggable: Boolean(probe?.drag?.moved),
    hoverChanged: (probe?.hover?.filter((h) => h.changed)?.length || 0) > 0,
    recommendedReferences: [
      ...(materialHint === 'liquid-glass' || hasDisplacement ? ['references/liquid-glass.md'] : []),
      ...(materialHint.startsWith('liquid-metal') ? ['references/liquid-metal.md'] : []),
      ...(materialHint === 'fluid-sim' || materialHint === 'aurora-mesh' || materialHint === 'holo-card-3d'
        ? ['references/shader-archetypes.md']
        : []),
      'references/motion-and-physics.md',
      'references/export-formats.md',
      'references/verification.md',
    ],
  };
}
