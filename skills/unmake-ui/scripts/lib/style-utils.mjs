// Component Blueprint, Optical Material, CSS @keyframes/@property & SVG Filter Extraction Utilities
// for unmake-ui v2.0 (by Pranav / @pranavk429).

export function rgbToHex(color) {
  if (!color || color === 'transparent' || color === 'rgba(0, 0, 0, 0)') return null;
  const match = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)(?:\s*,\s*([\d.]+))?\s*\)$/.exec(color.trim());
  if (!match) return color.trim();
  const r = Number(match[1]);
  const g = Number(match[2]);
  const b = Number(match[3]);
  const a = match[4] === undefined ? 1 : Number(match[4]);
  if (a === 0) return null;
  const hex = `#${[r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
  return a < 0.995 ? `rgba(${r}, ${g}, ${b}, ${Number(a.toFixed(2))})` : hex;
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
 * Browser-side extractor serialized via page.evaluate().
 * Captures target component geometry, computed styles, optical filters,
 * child tree, CSS variables, @keyframes, @property rules, fonts, and full SVG <filter> chains.
 */
export function browserExtractComponentBlueprint({ selector = null, maxElements = 80 } = {}) {
  const round1 = (v) => Math.round(v * 10) / 10;

  const isVisible = (el) => {
    if (!(el instanceof Element)) return false;
    const st = getComputedStyle(el);
    if (st.display === 'none' || st.visibility === 'hidden' || Number(st.opacity) < 0.02) return false;
    const r = el.getBoundingClientRect();
    return r.width >= 2 && r.height >= 2;
  };

  const selectorOf = (el) => {
    if (!(el instanceof Element)) return '';
    const parts = [];
    for (let node = el; node && node.nodeType === 1 && parts.length < 4; node = node.parentElement) {
      if (node.id && /^[A-Za-z][\w-]*$/.test(node.id)) {
        parts.unshift(`#${node.id}`);
        break;
      }
      const tag = node.tagName.toLowerCase();
      const cls =
        typeof node.className === 'string'
          ? node.className
              .trim()
              .split(/\s+/)
              .filter((c) => c && !/^(hover:|focus:|md:|lg:|sm:|xl:|css-|sc-)/.test(c))
              .slice(0, 2)
              .map((c) => `.${c.replace(/[^A-Za-z0-9_-]/g, '')}`)
              .join('')
          : '';
      const parent = node.parentElement;
      if (!parent) {
        parts.unshift(tag + cls);
        break;
      }
      const twins = [...parent.children].filter((c) => c.tagName === node.tagName);
      const nth = twins.length > 1 ? `:nth-of-type(${twins.indexOf(node) + 1})` : '';
      parts.unshift(`${tag}${cls || nth}`);
    }
    return parts.join(' > ');
  };

  const pickStyles = (el) => {
    const s = getComputedStyle(el);
    const keep = (val, skip) => (val && val !== skip ? val : undefined);
    return {
      display: s.display,
      position: keep(s.position, 'static'),
      flexDirection: s.display.includes('flex') ? s.flexDirection : undefined,
      justifyContent: s.display.includes('flex') || s.display.includes('grid') ? keep(s.justifyContent, 'normal') : undefined,
      alignItems: s.display.includes('flex') || s.display.includes('grid') ? keep(s.alignItems, 'normal') : undefined,
      gridTemplateColumns: s.display.includes('grid') ? keep(s.gridTemplateColumns, 'none') : undefined,
      gap: keep(s.gap, 'normal'),
      padding: keep(s.padding, '0px'),
      borderRadius: keep(s.borderRadius, '0px'),
      color: s.color,
      backgroundColor: keep(s.backgroundColor, 'rgba(0, 0, 0, 0)'),
      backgroundImage: s.backgroundImage && s.backgroundImage !== 'none' ? s.backgroundImage.slice(0, 240) : undefined,
      border: s.borderTopWidth && s.borderTopWidth !== '0px' ? `${s.borderTopWidth} ${s.borderTopStyle} ${s.borderTopColor}` : undefined,
      boxShadow: keep(s.boxShadow, 'none'),
      filter: keep(s.filter, 'none'),
      backdropFilter: keep(s.backdropFilter || s.webkitBackdropFilter, 'none'),
      mixBlendMode: keep(s.mixBlendMode, 'normal'),
      clipPath: keep(s.clipPath, 'none'),
      transform: keep(s.transform, 'none'),
      transformStyle: keep(s.transformStyle, 'flat'),
      perspective: keep(s.perspective, 'none'),
      opacity: s.opacity !== '1' ? s.opacity : undefined,
      fontFamily: s.fontFamily,
      fontSize: s.fontSize,
      fontWeight: s.fontWeight,
      lineHeight: s.lineHeight,
      letterSpacing: keep(s.letterSpacing, 'normal'),
      transition: s.transitionDuration && s.transitionDuration !== '0s' ? `${s.transitionProperty} ${s.transitionDuration} ${s.transitionTimingFunction}` : undefined,
      animation: s.animationName && s.animationName !== 'none' ? `${s.animationName} ${s.animationDuration} ${s.animationTimingFunction}` : undefined,
    };
  };

  let root = selector ? document.querySelector(selector) : null;
  if (!root) {
    root =
      document.querySelector('[data-uui-target], [data-component], main > *, #app > *, body > section, body > div') ||
      document.body;
  }

  const rootRect = root.getBoundingClientRect();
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

  const candidates = [root, ...root.querySelectorAll('*')].filter(isVisible).slice(0, maxElements);
  const elements = candidates.map((el, idx) => {
    const directText = [...el.childNodes]
      .filter((n) => n.nodeType === 3)
      .map((n) => n.textContent.trim())
      .join(' ')
      .trim();
    const text = directText || (el.children.length === 0 ? (el.innerText || el.textContent || '').trim() : '');
    return {
      index: idx,
      tag: el.tagName.toLowerCase(),
      role: el.getAttribute('role') || undefined,
      selector: selectorOf(el),
      rect: rectOf(el),
      text: text ? text.slice(0, 120) : undefined,
      styles: pickStyles(el),
    };
  });

  // Extract CSS variables, @keyframes, and @property rules from accessible stylesheets.
  const cssVariables = {};
  const cssKeyframes = [];
  const cssProperties = [];
  const referencedAnimNames = new Set(
    elements
      .map((e) => (e.styles?.animation || '').split(/\s+/)[0])
      .filter((n) => n && n !== 'none'),
  );

  for (const sheet of [...document.styleSheets]) {
    let rules;
    try {
      rules = sheet.cssRules;
    } catch {
      continue;
    }
    for (const rule of [...rules]) {
      if (rule.type === CSSRule.KEYFRAMES_RULE) {
        if (cssKeyframes.length < 16 && (referencedAnimNames.size === 0 || referencedAnimNames.has(rule.name))) {
          cssKeyframes.push({
            name: rule.name,
            stops: [...rule.cssRules].slice(0, 8).map((kf) => ({
              keyText: kf.keyText,
              cssText: kf.style.cssText.slice(0, 240),
            })),
          });
        }
        continue;
      }
      if (typeof CSSPropertyRule !== 'undefined' && rule instanceof CSSPropertyRule) {
        if (cssProperties.length < 20) {
          cssProperties.push({
            name: rule.name,
            syntax: rule.syntax,
            initialValue: rule.initialValue,
            inherits: rule.inherits,
          });
        }
        continue;
      }
      if (!rule.style) continue;
      for (const prop of [...rule.style]) {
        if (prop.startsWith('--') && Object.keys(cssVariables).length < 60) {
          cssVariables[prop] = rule.style.getPropertyValue(prop).trim();
        }
      }
    }
  }
  const inlineStyle = root.getAttribute('style') || '';
  for (const m of inlineStyle.matchAll(/(--[\w-]+)\s*:\s*([^;]+)/g)) {
    cssVariables[m[1]] = m[2].trim();
  }

  // Extract all SVG <filter> chains in the document.
  const svgFilters = [...document.querySelectorAll('filter')].map((f) => {
    const primitives = [...f.children].map((child) => {
      const attrs = {};
      for (const a of [...child.attributes]) {
        attrs[a.name] = a.value.length > 160 ? `${a.value.slice(0, 140)}...(${a.value.length} chars)` : a.value;
      }
      return { tag: child.tagName, attrs };
    });
    return {
      id: f.id || null,
      x: f.getAttribute('x'),
      y: f.getAttribute('y'),
      width: f.getAttribute('width'),
      height: f.getAttribute('height'),
      colorInterpolationFilters: f.getAttribute('color-interpolation-filters'),
      primitives,
      outerHTML: f.outerHTML.slice(0, 12000),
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

  return {
    title: document.title,
    selectorUsed: selector || selectorOf(root),
    viewport: { width: window.innerWidth, height: window.innerHeight },
    pageBackground: getComputedStyle(document.body).backgroundColor,
    root: {
      tag: root.tagName.toLowerCase(),
      selector: selectorOf(root),
      rect: {
        x: round1(rootRect.left + window.scrollX),
        y: round1(rootRect.top + window.scrollY),
        viewportX: round1(rootRect.left),
        viewportY: round1(rootRect.top),
        width: round1(rootRect.width),
        height: round1(rootRect.height),
      },
      styles: pickStyles(root),
    },
    elements,
    cssVariables,
    cssKeyframes,
    cssProperties,
    fonts,
    svgFilters,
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

  return {
    pageBackground: rgbToHex(blueprint.pageBackground) || blueprint.pageBackground,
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

/** Classifies optical/material mechanism from live URL DOM + shader + SVG filter evidence. */
export function classifyUrlMaterial({ blueprint, forensics, probe }) {
  const allShadersText = (forensics?.shaderSources || []).join('\n').toLowerCase();
  const svgFilters = blueprint?.svgFilters || [];
  const hasDisplacement = svgFilters.some((f) =>
    f.primitives.some((p) => p.tag.toLowerCase() === 'fedisplacementmap'),
  );
  const displacementScales = svgFilters
    .flatMap((f) => f.primitives)
    .filter((p) => p.tag.toLowerCase() === 'fedisplacementmap')
    .map((p) => Number(p.attrs?.scale))
    .filter((n) => Number.isFinite(n));

  const hasTurbulence = svgFilters.some((f) =>
    f.primitives.some((p) => p.tag.toLowerCase() === 'feturbulence'),
  );
  const hasColorMatrix = svgFilters.some((f) =>
    f.primitives.some((p) => p.tag.toLowerCase() === 'fecolormatrix'),
  );

  const elements = blueprint?.elements || [];
  const hasBackdropFilter = elements.some((e) => Boolean(e.styles?.backdropFilter));
  const hasUrlFilter = elements.some((e) => /url\(#/i.test(e.styles?.filter || '') || /url\(#/i.test(e.styles?.backdropFilter || ''));
  const has3dPreserve = elements.some((e) => e.styles?.transformStyle === 'preserve-3d' || Boolean(e.styles?.perspective));

  const shaderGlassScore =
    (/refract|ior|dispersion|chromatic|snell/.test(allShadersText) ? 2 : 0) +
    (/fresnel/.test(allShadersText) ? 1 : 0) +
    (/smin|sdround|sdf|squircle/.test(allShadersText) ? 1 : 0);

  const shaderMetalScore =
    (/metal|chrome|silver|iridesc|thin.?film|studio.?band|reflect/.test(allShadersText) ? 2 : 0) +
    (/fbm|domain|warp|ripple|height|normal/.test(allShadersText) ? 2 : 0) +
    (/smoothstep|stripe|band|env/.test(allShadersText) ? 1 : 0);

  const shaderFluidScore =
    (/advect|vortic|curl|divergence|pressure|navier|splat/.test(allShadersText) ? 3 : 0);

  const shaderAuroraScore =
    (/aurora|mesh.?grad|nebula|volumetric|metaball/.test(allShadersText) ? 2 : 0);

  const hasWebGL =
    (forensics?.shaders?.length || 0) > 0 ||
    (forensics?.webglContexts?.length || 0) > 0 ||
    (forensics?.webgpuShaders?.length || 0) > 0;
  const hasGlassSignals = hasDisplacement || hasUrlFilter || (hasBackdropFilter && shaderGlassScore > 0) || shaderGlassScore >= 2;
  const hasMetalSignals = hasWebGL && shaderMetalScore >= 3;

  let materialHint = 'interactive-ui';
  if (hasGlassSignals && (!hasMetalSignals || hasDisplacement)) {
    materialHint = 'liquid-glass';
  } else if (hasMetalSignals) {
    materialHint = /iridesc|thin.?film|rainbow|holo/.test(allShadersText) ? 'liquid-metal-iridescent' : 'liquid-metal';
  } else if (hasWebGL && shaderFluidScore >= 3) {
    materialHint = 'fluid-sim';
  } else if (hasWebGL && shaderAuroraScore >= 2) {
    materialHint = 'aurora-mesh';
  } else if (hasWebGL) {
    materialHint = 'shader-surface';
  } else if (hasBackdropFilter) {
    materialHint = 'frosted-glass';
  } else if (has3dPreserve && (probe?.pointerSweep?.some((p) => p.transformVaries) || false)) {
    materialHint = 'holo-card-3d';
  }

  return {
    materialHint,
    hasWebGL,
    hasWebGPU: (forensics?.webgpuShaders?.length || 0) > 0,
    shaderCount: forensics?.shaders?.length || 0,
    uniformCount: forensics?.uniforms?.length || 0,
    renderPassCount: forensics?.renderGraph?.passes?.length || 0,
    hasBackdropFilter,
    hasSvgDisplacement: hasDisplacement,
    displacementScales,
    hasSvgTurbulence: hasTurbulence,
    hasSvgColorMatrix: hasColorMatrix,
    hasUrlSvgFilterRef: hasUrlFilter,
    pointerReactive: (probe?.pointerSweep?.filter((p) => p.changed)?.length || 0) > 0,
    draggable: (probe?.drag?.moved || false),
    hoverChanged: (probe?.hover?.filter((h) => h.changed)?.length || 0) > 0,
    recommendedReferences: [
      ...(materialHint === 'liquid-glass' || hasDisplacement ? ['references/liquid-glass.md'] : []),
      ...(materialHint.startsWith('liquid-metal') ? ['references/liquid-metal.md'] : []),
      ...(materialHint === 'fluid-sim' || materialHint === 'aurora-mesh' || materialHint === 'holo-card-3d' ? ['references/shader-archetypes.md'] : []),
      'references/motion-and-physics.md',
      'references/export-formats.md',
      'references/verification.md',
    ],
  };
}
