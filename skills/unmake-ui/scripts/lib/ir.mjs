// Unified Component IR v2.0 Schema, Validation, Builders & Compact Formatter
// for unmake-ui v2.0 (by Pranav / @pranavk429).
import { round, slugify } from './common.mjs';
import { parsePx, rgbToHex } from './style-utils.mjs';

export const IR_ARCHETYPES = [
  'liquid-glass',
  'liquid-metal',
  'fluid-sim',
  'aurora-mesh',
  'holo-card-3d',
  'kinetic-dom',
  'custom-shader',
];

const clamp = (v, lo, hi, fallback) => {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(hi, Math.max(lo, n));
};

function pascalCase(raw, fallback = 'UnmadeComponent') {
  const cleaned = String(raw || '')
    .replace(/[^A-Za-z0-9]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => w[0].toUpperCase() + w.slice(1))
    .join('');
  if (!cleaned) return fallback;
  return /^[0-9]/.test(cleaned) ? `U${cleaned}` : cleaned;
}

export function hexToRgbNorm(hex, fallback = [0.92, 0.96, 1.0]) {
  const m = /^#([0-9a-f]{6})$/i.exec(String(hex || '').trim());
  if (!m) return fallback;
  const n = parseInt(m[1], 16);
  return [
    round(((n >> 16) & 255) / 255, 3),
    round(((n >> 8) & 255) / 255, 3),
    round((n & 255) / 255, 3),
  ];
}

export function rgbNormToHex(rgb, fallback = '#ebf5ff') {
  if (!Array.isArray(rgb) || rgb.length < 3) return fallback;
  const toByte = (v) => Math.max(0, Math.min(255, Math.round(Number(v) * 255)));
  return `#${[toByte(rgb[0]), toByte(rgb[1]), toByte(rgb[2])]
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')}`;
}

export function defaultPropsForArchetype(archetype) {
  switch (archetype) {
    case 'liquid-glass':
      return ['refraction', 'dispersion', 'bevel', 'radius', 'tint', 'interactive', 'children'];
    case 'liquid-metal':
      return ['metalness', 'iridescence', 'speed', 'rippleScale', 'tint', 'interactive', 'children'];
    case 'fluid-sim':
      return ['speed', 'viscosity', 'curl', 'palette', 'interactive', 'children'];
    case 'aurora-mesh':
      return ['speed', 'bloom', 'grain', 'palette', 'interactive', 'children'];
    case 'holo-card-3d':
      return ['tiltDegrees', 'iridescence', 'glitter', 'radius', 'interactive', 'children'];
    case 'kinetic-dom':
      return ['stiffness', 'damping', 'tiltDegrees', 'magnetStrength', 'reducedMotion', 'children'];
    default:
      return ['speed', 'tint', 'interactive', 'children'];
  }
}

export function createDefaultIr(partial = {}) {
  const archetype = IR_ARCHETYPES.includes(partial.archetype) ? partial.archetype : 'liquid-glass';
  const width = Math.round(clamp(partial.geometry?.width, 32, 2400, 320));
  const height = Math.round(clamp(partial.geometry?.height, 32, 2400, 200));
  const minDim = Math.min(width, height);
  const radius = round(clamp(partial.geometry?.radius, 0, minDim / 2, Math.min(28, minDim * 0.18)), 1);

  return {
    version: '2.0',
    name: pascalCase(partial.name, archetype === 'liquid-metal' ? 'LiquidMetalSurface' : archetype === 'liquid-glass' ? 'LiquidGlassCard' : 'UnmadeComponent'),
    source: {
      kind: partial.source?.kind === 'video' ? 'video' : 'url',
      ref: String(partial.source?.ref || ''),
      selector: partial.source?.selector || null,
    },
    archetype,
    geometry: {
      width,
      height,
      radius,
      squircleN: round(clamp(partial.geometry?.squircleN, 2.0, 8.0, 2.0), 2),
      bevelWidth: round(clamp(partial.geometry?.bevelWidth, 2, minDim * 0.45, Math.min(22, minDim * 0.14)), 1),
      aspect: round(width / Math.max(1, height), 3),
      metaball: Boolean(partial.geometry?.metaball),
    },
    optics: {
      refraction: round(clamp(partial.optics?.refraction, 0.0, 0.25, 0.045), 4),
      dispersion: round(clamp(partial.optics?.dispersion, 0.0, 0.6, 0.18), 4),
      bevelExponent: round(clamp(partial.optics?.bevelExponent, 0.5, 4.0, 1.6), 3),
      fresnelPower: round(clamp(partial.optics?.fresnelPower, 1.0, 6.0, 3.0), 3),
      rimIntensity: round(clamp(partial.optics?.rimIntensity, 0.0, 1.5, 0.45), 3),
      tint: Array.isArray(partial.optics?.tint) && partial.optics.tint.length >= 3
        ? partial.optics.tint.slice(0, 3).map((v) => round(clamp(v, 0, 1, 0.95), 3))
        : [0.92, 0.96, 1.0],
      metalness: round(clamp(partial.optics?.metalness, 0.0, 1.5, 1.0), 3),
      iridescence: round(clamp(partial.optics?.iridescence, 0.0, 1.2, 0.0), 3),
      rippleScale: round(clamp(partial.optics?.rippleScale, 0.5, 24.0, 4.5), 3),
      speed: round(clamp(partial.optics?.speed, 0.0, 6.0, 1.0), 3),
      darkHorizon: round(clamp(partial.optics?.darkHorizon, 0.0, 1.0, 0.82), 3),
      keyAngle: round(clamp(partial.optics?.keyAngle, -3.14, 3.14, 0.72), 3),
      keySharpness: round(clamp(partial.optics?.keySharpness, 1.0, 24.0, 7.5), 3),
      contrast: round(clamp(partial.optics?.contrast, 0.3, 2.5, 1.0), 3),
      bloom: round(clamp(partial.optics?.bloom, 0.0, 1.5, 0.22), 3),
      grain: round(clamp(partial.optics?.grain, 0.0, 0.2, 0.03), 3),
      glitter: round(clamp(partial.optics?.glitter, 0.0, 1.5, 0.35), 3),
      curl: round(clamp(partial.optics?.curl, 0.1, 4.0, 1.35), 3),
      viscosity: round(clamp(partial.optics?.viscosity, 0.1, 10.0, 3.5), 3),
      palette: Array.isArray(partial.optics?.palette) && partial.optics.palette.length >= 2
        ? partial.optics.palette.slice(0, 4)
        : ['#0b1020', '#38bdf8', '#a855f7', '#f472b6'],
      svgDisplacementScale: round(clamp(partial.optics?.svgDisplacementScale, 0, 120, 28), 1),
      renderMode: partial.optics?.renderMode || (archetype === 'liquid-glass' ? 'webgl2' : archetype === 'kinetic-dom' ? 'dom' : 'webgl2'),
    },
    kinematics: {
      motionType: partial.kinematics?.motionType || 'underdamped',
      stiffness: round(clamp(partial.kinematics?.stiffness, 20, 1800, 260), 2),
      damping: round(clamp(partial.kinematics?.damping, 1, 200, 22), 2),
      mass: round(clamp(partial.kinematics?.mass, 0.1, 10, 1.0), 2),
      bezier: Array.isArray(partial.kinematics?.bezier) && partial.kinematics.bezier.length === 4
        ? partial.kinematics.bezier.map((v) => round(clamp(v, -2, 3, 0.25), 3))
        : [0.22, 1.0, 0.36, 1.0],
      durationS: round(clamp(partial.kinematics?.durationS, 0.05, 10.0, 0.45), 3),
      flowHz: round(clamp(partial.kinematics?.flowHz, -20, 20, 0.0), 3),
      pointerReactive: partial.kinematics?.pointerReactive !== undefined ? Boolean(partial.kinematics.pointerReactive) : true,
      draggable: Boolean(partial.kinematics?.draggable),
      tiltDegrees: round(clamp(partial.kinematics?.tiltDegrees, 0, 35, 8), 1),
      magnetStrength: round(clamp(partial.kinematics?.magnetStrength, 0, 1, 0.25), 2),
      phases: Array.isArray(partial.kinematics?.phases) ? partial.kinematics.phases.slice(0, 6) : [],
    },
    passes: Array.isArray(partial.passes) && partial.passes.length > 0
      ? partial.passes
      : [
          {
            id: 'main',
            kind: archetype === 'kinetic-dom' ? 'dom-css' : 'archetype',
            fragmentFile: null,
            vertexFile: null,
            inputs: [],
            output: 'screen',
          },
        ],
    uniforms: partial.uniforms && typeof partial.uniforms === 'object' ? partial.uniforms : {
      uTime: { binding: 'clock', rate: 1.0 },
      uPointer: { binding: 'pointer_spring', stiffness: 240, damping: 22 },
    },
    domSlots: {
      title: String(partial.domSlots?.title || ''),
      subtitle: String(partial.domSlots?.subtitle || ''),
      background: String(partial.domSlots?.background || '#0b1020'),
      surfaceBg: String(partial.domSlots?.surfaceBg || 'rgba(255,255,255,0.08)'),
      textColor: String(partial.domSlots?.textColor || '#f8fafc'),
      fontFamily: String(partial.domSlots?.fontFamily || 'Inter, system-ui, -apple-system, sans-serif'),
      border: partial.domSlots?.border || '1px solid rgba(255,255,255,0.16)',
      boxShadow: partial.domSlots?.boxShadow || '0 18px 50px rgba(0,0,0,0.35)',
      elements: Array.isArray(partial.domSlots?.elements) ? partial.domSlots.elements.slice(0, 12) : [],
    },
    props: Array.isArray(partial.props) && partial.props.length > 0 ? partial.props : defaultPropsForArchetype(archetype),
    autotune: {
      ran: Boolean(partial.autotune?.ran),
      lossBefore: partial.autotune?.lossBefore ?? null,
      lossAfter: partial.autotune?.lossAfter ?? null,
      evals: Number(partial.autotune?.evals || 0),
      elapsedMs: Number(partial.autotune?.elapsedMs || 0),
    },
  };
}

export function validateIr(ir) {
  const errors = [];
  if (!ir || typeof ir !== 'object') return { valid: false, errors: ['IR must be an object'] };
  if (ir.version !== '2.0') errors.push(`unsupported version "${ir.version}"`);
  if (!IR_ARCHETYPES.includes(ir.archetype)) errors.push(`invalid archetype "${ir.archetype}"`);
  if (!ir.geometry || !Number.isFinite(ir.geometry.width) || ir.geometry.width < 16) errors.push('invalid geometry.width');
  if (!ir.geometry || !Number.isFinite(ir.geometry.height) || ir.geometry.height < 16) errors.push('invalid geometry.height');
  if (!ir.optics || typeof ir.optics !== 'object') errors.push('missing optics');
  if (!ir.kinematics || typeof ir.kinematics !== 'object') errors.push('missing kinematics');
  if (!Array.isArray(ir.passes) || ir.passes.length === 0) errors.push('passes must be a non-empty array');
  return { valid: errors.length === 0, errors };
}

function mapMaterialHintToArchetype(hint, forensics = {}) {
  const h = String(hint || '').toLowerCase();
  if (h.startsWith('liquid-glass') || h === 'frosted-glass') return 'liquid-glass';
  if (h.startsWith('liquid-metal')) return 'liquid-metal';
  if (h.includes('fluid')) return 'fluid-sim';
  if (h.includes('aurora') || h.includes('mesh')) return 'aurora-mesh';
  if (h.includes('holo') || h.includes('3d')) return 'holo-card-3d';
  if (h === 'shader-surface') {
    const allClean = (forensics.shaders || []).map((s) => JSON.stringify(s.features || {})).join(' ');
    if (/"hasFluid":true/.test(allClean)) return 'fluid-sim';
    if (/"hasAurora":true/.test(allClean)) return 'aurora-mesh';
    if (/"hasRefraction":true/.test(allClean)) return 'liquid-glass';
    if (/"hasIridescence":true/.test(allClean)) return 'liquid-metal';
    return forensics.shaders?.length ? 'custom-shader' : 'aurora-mesh';
  }
  return 'kinetic-dom';
}

export function buildIrFromUrl({ blueprint, tokens, forensics, probe, material }) {
  const archetype = mapMaterialHintToArchetype(material?.materialHint, forensics);
  const rootRect = blueprint?.root?.rect || { width: 320, height: 200 };
  const rootStyles = blueprint?.root?.styles || {};
  const parsedRadius = parsePx(String(rootStyles.borderRadius || '').split(' ')[0]);
  const rootName = slugify(blueprint?.root?.selector || blueprint?.title || archetype, 28);

  const primaryText = (blueprint?.elements || []).find((e) => e.text && e.text.length >= 2);
  const secondaryText = (blueprint?.elements || []).find((e) => e.text && e.text !== primaryText?.text && e.text.length >= 2);

  const bgPalette = [
    tokens?.pageBackground,
    ...(tokens?.backgrounds || []).map((b) => b.value),
    ...(tokens?.textColors || []).map((c) => c.value),
  ]
    .map((c) => rgbToHex(c))
    .filter((c) => c && /^#[0-9a-f]{6}$/i.test(c));

  const uniquePalette = [...new Set(bgPalette)].slice(0, 4);
  while (uniquePalette.length < 4) {
    uniquePalette.push(['#0b1020', '#38bdf8', '#a855f7', '#f472b6'][uniquePalette.length]);
  }

  const samples = forensics?.uniformSamples || {};
  const iridescenceVal =
    typeof samples.uIridescence === 'number'
      ? samples.uIridescence
      : material?.materialHint === 'liquid-metal-iridescent'
        ? 0.5
        : 0.0;

  const passes = [];
  if (forensics?.renderGraph?.passes?.length) {
    for (const p of forensics.renderGraph.passes.slice(0, 6)) {
      passes.push({
        id: `pass-${p.index}`,
        kind: p.fragmentFile ? 'captured-glsl' : 'archetype',
        fragmentFile: p.fragmentFile || null,
        vertexFile: p.vertexFile || null,
        inputs: p.textures || [],
        output: p.target || 'screen',
      });
    }
  } else if (material?.hasSvgDisplacement) {
    passes.push({ id: 'svg-refract', kind: 'svg-displacement', fragmentFile: null, vertexFile: null, inputs: [], output: 'screen' });
  } else if (forensics?.shaders?.some((s) => s.kind === 'fragment')) {
    const frag = forensics.shaders.find((s) => s.kind === 'fragment');
    const vert = forensics.shaders.find((s) => s.kind === 'vertex');
    passes.push({
      id: 'main',
      kind: archetype === 'custom-shader' ? 'captured-glsl' : 'archetype',
      fragmentFile: frag?.cleanFile || frag?.file || null,
      vertexFile: vert?.cleanFile || vert?.file || null,
      inputs: [],
      output: 'screen',
    });
  } else {
    passes.push({
      id: 'main',
      kind: archetype === 'kinetic-dom' ? 'dom-css' : 'archetype',
      fragmentFile: null,
      vertexFile: null,
      inputs: [],
      output: 'screen',
    });
  }

  const uniforms = {};
  const causality = forensics?.uniformCausality || {};
  for (const [k, info] of Object.entries(causality)) {
    uniforms[k] = info;
  }
  if (Object.keys(uniforms).length === 0) {
    uniforms.uTime = { binding: 'clock', rate: 1.0 };
    if (material?.pointerReactive) uniforms.uPointer = { binding: 'pointer_spring', stiffness: 240, damping: 22 };
  }

  return createDefaultIr({
    name: rootName,
    source: { kind: 'url', ref: forensics?.url || '', selector: forensics?.selector || blueprint?.root?.selector || null },
    archetype,
    geometry: {
      width: rootRect.width || 320,
      height: rootRect.height || 200,
      radius: parsedRadius ?? Math.min(28, Math.min(rootRect.width || 320, rootRect.height || 200) * 0.16),
      squircleN: 2.0,
      bevelWidth: Math.min(24, Math.min(rootRect.width || 320, rootRect.height || 200) * 0.14),
    },
    optics: {
      renderMode: material?.hasSvgDisplacement && !material?.hasWebGL ? 'svg-displacement' : archetype === 'kinetic-dom' ? 'dom' : 'webgl2',
      refraction: typeof samples.uRefraction === 'number' ? samples.uRefraction : 0.045,
      dispersion: typeof samples.uDispersion === 'number' ? samples.uDispersion : 0.18,
      iridescence: iridescenceVal,
      speed: typeof samples.uSpeed === 'number' ? samples.uSpeed : 1.0,
      rippleScale: typeof samples.uRippleScale === 'number' ? samples.uRippleScale : 4.5,
      svgDisplacementScale: material?.displacementScales?.[0] ?? 28,
      palette: uniquePalette,
    },
    kinematics: {
      pointerReactive: Boolean(material?.pointerReactive),
      draggable: Boolean(material?.draggable),
      tiltDegrees: probe?.pointerSweep?.some((p) => p.transformVaries) ? 10 : 6,
    },
    passes,
    uniforms,
    domSlots: {
      title: primaryText?.text?.slice(0, 60) || '',
      subtitle: secondaryText?.text?.slice(0, 90) || '',
      background: tokens?.pageBackground || '#0b1020',
      surfaceBg: tokens?.backgrounds?.[0]?.value || 'rgba(255,255,255,0.08)',
      textColor: tokens?.textColors?.[0]?.value || '#f8fafc',
      fontFamily: tokens?.typography?.[0]?.fontFamily || 'Inter, system-ui, sans-serif',
      border: rootStyles.border || '1px solid rgba(255,255,255,0.16)',
      boxShadow: rootStyles.boxShadow || '0 18px 50px rgba(0,0,0,0.35)',
      elements: (blueprint?.elements || []).slice(0, 10).map((e) => ({
        tag: e.tag,
        text: e.text || '',
        rect: { x: e.rect.x, y: e.rect.y, w: e.rect.width, h: e.rect.height },
      })),
    },
  });
}

export function formatIrSummary(ir) {
  const g = ir.geometry || {};
  const o = ir.optics || {};
  const k = ir.kinematics || {};
  const lines = [
    `# Component IR v${ir.version} — ${ir.name} (${ir.archetype})`,
    `Source: ${ir.source?.kind || 'unknown'} | ${ir.source?.ref || 'n/a'}${ir.source?.selector ? ` (${ir.source.selector})` : ''}`,
    `Geometry: ${g.width}x${g.height}px | radius=${g.radius}px | squircleN=${g.squircleN} | bevel=${g.bevelWidth}px | metaball=${Boolean(g.metaball)}`,
    `RenderMode: ${o.renderMode || 'webgl2'} | Passes: ${(ir.passes || []).map((p) => `${p.id}[${p.kind}]->${p.output}`).join(' -> ')}`,
    `Optics:`,
    `  refraction=${o.refraction} dispersion=${o.dispersion} bevelExp=${o.bevelExponent} fresnel=${o.fresnelPower} rim=${o.rimIntensity}`,
    `  metalness=${o.metalness} iridescence=${o.iridescence} rippleScale=${o.rippleScale} speed=${o.speed} darkHorizon=${o.darkHorizon}`,
    `  keyAngle=${o.keyAngle} keySharpness=${o.keySharpness} contrast=${o.contrast} bloom=${o.bloom} svgScale=${o.svgDisplacementScale}`,
    `  tint=${rgbNormToHex(o.tint)} | palette=${(o.palette || []).join(', ')}`,
    `Kinematics:`,
    `  type=${k.motionType} stiffness=${k.stiffness} damping=${k.damping} bezier=${JSON.stringify(k.bezier)} dur=${k.durationS}s flowHz=${k.flowHz}`,
    `  pointerReactive=${k.pointerReactive} draggable=${k.draggable} tiltDeg=${k.tiltDegrees} phases=${(k.phases || []).length}`,
  ];
  const uEntries = Object.entries(ir.uniforms || {});
  if (uEntries.length) {
    lines.push(`Uniforms (${uEntries.length}):`);
    for (const [name, u] of uEntries.slice(0, 10)) {
      lines.push(`  - ${name}: ${u.binding}${u.rate !== undefined ? ` rate=${u.rate}` : ''}${u.value !== undefined ? ` val=${JSON.stringify(u.value)}` : ''}`);
    }
  }
  if (ir.domSlots?.title || ir.domSlots?.subtitle) {
    lines.push(`DOM Slots: title="${ir.domSlots.title}" | subtitle="${ir.domSlots.subtitle}" | bg=${ir.domSlots.background}`);
  }
  if (ir.autotune?.ran) {
    lines.push(`Autotune: loss ${ir.autotune.lossBefore} -> ${ir.autotune.lossAfter} (${ir.autotune.evals} evals in ${ir.autotune.elapsedMs}ms)`);
  } else {
    lines.push(`Autotune: not run yet (run: node autotune.mjs)`);
  }
  lines.push(`Props: ${(ir.props || []).join(', ')}`);
  return lines.slice(0, 58).join('\n');
}
