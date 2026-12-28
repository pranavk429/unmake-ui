// Universal Component IR v3.0 Schema, Validation, Builders & Compact Formatter
// for unmake-ui v3.0 (by Pranav / @pranavk429).
import { round, slugify } from './common.mjs';
import { parsePx, rgbToHex } from './style-utils.mjs';

export const IR_ARCHETYPES = [
  'interactive-dom',
  'kinetic-dom',
  'css-backdrop',
  'svg-glass',
  'liquid-glass',
  'liquid-metal',
  'fluid-sim',
  'aurora-mesh',
  'holo-card-3d',
  'captured-shader',
  'custom-shader',
  'custom',
];

export const IR_STRATEGIES = [
  'dom-css',
  'dom-motion',
  'svg-filter',
  'canvas-2d',
  'webgl-shader',
  'hybrid',
  'custom',
];

export const IR_RENDER_MODES = ['dom', 'svg-displacement', 'canvas2d', 'webgl2', 'hybrid'];

const VALID_PROVENANCE = new Set(['measured', 'inferred', 'default', 'autotuned']);
const VALID_PASS_KINDS = new Set([
  'dom-css',
  'dom-motion',
  'svg-displacement',
  'archetype',
  'captured-glsl',
  'canvas2d',
]);

const DOM_ARCHETYPES = new Set(['interactive-dom', 'kinetic-dom', 'css-backdrop']);
const SHADER_ARCHETYPES = new Set([
  'liquid-glass',
  'liquid-metal',
  'fluid-sim',
  'aurora-mesh',
  'holo-card-3d',
  'captured-shader',
  'custom-shader',
]);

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

function defaultStrategyForArchetype(archetype, renderModeHint) {
  switch (archetype) {
    case 'interactive-dom':
      return {
        primary: 'dom-css',
        renderMode: 'dom',
        confidence: 0.85,
        rationale: 'Semantic DOM structure with CSS styling and interactive states.',
      };
    case 'css-backdrop':
      return {
        primary: 'dom-css',
        renderMode: 'dom',
        confidence: 0.85,
        rationale: 'CSS backdrop-filter translucent surface rendered in native DOM.',
      };
    case 'kinetic-dom':
      return {
        primary: 'dom-motion',
        renderMode: 'dom',
        confidence: 0.82,
        rationale: 'DOM elements animated via measured CSS/WAAPI or trajectory kinematics.',
      };
    case 'svg-glass':
      return {
        primary: 'svg-filter',
        renderMode: 'svg-displacement',
        confidence: 0.86,
        rationale: 'SVG <filter> displacement optics applied to DOM surface.',
      };
    case 'captured-shader':
    case 'custom-shader':
      return {
        primary: 'webgl-shader',
        renderMode: renderModeHint && IR_RENDER_MODES.includes(renderModeHint) ? renderModeHint : 'webgl2',
        confidence: 0.88,
        rationale: 'Target-scoped captured GLSL shader program.',
      };
    case 'liquid-glass':
    case 'liquid-metal':
    case 'fluid-sim':
    case 'aurora-mesh':
    case 'holo-card-3d':
      return {
        primary: renderModeHint === 'svg-displacement' ? 'svg-filter' : renderModeHint === 'dom' ? 'dom-css' : 'webgl-shader',
        renderMode: renderModeHint && IR_RENDER_MODES.includes(renderModeHint) ? renderModeHint : 'webgl2',
        confidence: 0.8,
        rationale: `Procedural ${archetype} optical surface.`,
      };
    default:
      return {
        primary: 'custom',
        renderMode: renderModeHint && IR_RENDER_MODES.includes(renderModeHint) ? renderModeHint : 'dom',
        confidence: 0.65,
        rationale: 'Custom component reconstruction.',
      };
  }
}

function defaultPassKindForStrategy(strategyPrimary, renderMode, archetype) {
  if (renderMode === 'svg-displacement' || strategyPrimary === 'svg-filter') return 'svg-displacement';
  if (renderMode === 'canvas2d' || strategyPrimary === 'canvas-2d') return 'canvas2d';
  if (strategyPrimary === 'dom-motion' || archetype === 'kinetic-dom') return 'dom-motion';
  if (strategyPrimary === 'dom-css' || renderMode === 'dom') return 'dom-css';
  if (archetype === 'captured-shader' || archetype === 'custom-shader') return 'captured-glsl';
  return 'archetype';
}

export function defaultPropsForArchetype(archetype, context = {}) {
  const controls = Array.isArray(context.controls) ? context.controls : [];
  const primaryControl = controls[0];

  switch (archetype) {
    case 'interactive-dom': {
      if (primaryControl?.kind === 'tabs' || primaryControl?.kind === 'segmented') {
        return [
          {
            name: 'items',
            type: 'string[]',
            defaultValue: primaryControl.labels?.length ? primaryControl.labels : ['Tab 1', 'Tab 2', 'Tab 3'],
            description: 'Ordered labels for interactive tab/segmented items.',
          },
          {
            name: 'activeIndex',
            type: 'number',
            defaultValue: primaryControl.activeIndex ?? 0,
            min: 0,
            max: Math.max(0, (primaryControl.labels?.length || 3) - 1),
            step: 1,
            description: 'Currently active tab index.',
          },
          {
            name: 'onChange',
            type: 'callback',
            defaultValue: null,
            description: 'Invoked when the selected tab index changes.',
          },
          {
            name: 'disabled',
            type: 'boolean',
            defaultValue: false,
            description: 'Disables interactive pointer and keyboard input.',
          },
        ];
      }
      if (primaryControl?.kind === 'checkbox-group') {
        const items = Array.isArray(primaryControl.items) ? primaryControl.items : [];
        return [
          {
            name: 'items',
            type: 'string[]',
            defaultValue: items.length ? items.map((it) => it.label) : primaryControl.labels || ['Option 1', 'Option 2'],
            description: 'Ordered labels for the checkbox group items.',
          },
          {
            name: 'checked',
            type: 'boolean[]',
            defaultValue: items.length ? items.map((it) => Boolean(it.checked)) : [false],
            description: 'Initial checked state per checkbox item.',
          },
          {
            name: 'onChange',
            type: 'callback',
            defaultValue: null,
            description: 'Invoked with the updated checked array when an item is toggled.',
          },
          {
            name: 'disabled',
            type: 'boolean',
            defaultValue: false,
            description: 'Disables all checkbox inputs.',
          },
        ];
      }
      if (primaryControl?.kind === 'radiogroup') {
        const items = Array.isArray(primaryControl.items) ? primaryControl.items : [];
        return [
          {
            name: 'items',
            type: 'string[]',
            defaultValue: items.length ? items.map((it) => it.label) : primaryControl.labels || ['Option 1', 'Option 2'],
            description: 'Ordered labels for the radio group options.',
          },
          {
            name: 'value',
            type: 'number',
            defaultValue: primaryControl.activeIndex ?? 0,
            min: 0,
            max: Math.max(0, Math.max(1, items.length || primaryControl.labels?.length || 2) - 1),
            step: 1,
            description: 'Currently selected radio option index.',
          },
          {
            name: 'onChange',
            type: 'callback',
            defaultValue: null,
            description: 'Invoked with the selected radio index.',
          },
          {
            name: 'disabled',
            type: 'boolean',
            defaultValue: false,
            description: 'Disables the radio group.',
          },
        ];
      }
      if (primaryControl?.kind === 'stepper') {
        return [
          {
            name: 'value',
            type: 'number',
            defaultValue: Number.isFinite(Number(primaryControl.value)) ? Number(primaryControl.value) : 0,
            min: primaryControl.min ?? 0,
            max: primaryControl.max ?? 100,
            step: primaryControl.step ?? 1,
            description: `Current numeric stepper value${primaryControl.unit ? ` (${primaryControl.unit})` : ''}.`,
          },
          {
            name: 'onChange',
            type: 'callback',
            defaultValue: null,
            description: 'Invoked with the updated numeric value.',
          },
          {
            name: 'disabled',
            type: 'boolean',
            defaultValue: false,
            description: 'Disables both increment and decrement buttons.',
          },
        ];
      }
      if (primaryControl?.kind === 'accordion') {
        const items = Array.isArray(primaryControl.items) ? primaryControl.items : [];
        return [
          {
            name: 'items',
            type: '{ title: string; content: string }[]',
            defaultValue: items.length
              ? items.map((it) => ({ title: it.title || it.label || '', content: it.content || '' }))
              : [],
            description: 'Accordion section titles and answer content.',
          },
          {
            name: 'expanded',
            type: 'number[]',
            defaultValue: items.length
              ? items.map((it, i) => (it.expanded ? i : -1)).filter((i) => i >= 0)
              : [0],
            description: 'Initially expanded section indices. Showing hidden answers is essential.',
          },
          {
            name: 'allowMultiple',
            type: 'boolean',
            defaultValue: primaryControl.allowMultiple !== false,
            description: 'Whether multiple sections may stay open at once.',
          },
          {
            name: 'onToggle',
            type: 'callback',
            defaultValue: null,
            description: 'Invoked with the toggled section index.',
          },
        ];
      }
      if (primaryControl?.kind === 'dropdown') {
        const items = Array.isArray(primaryControl.items) ? primaryControl.items : [];
        return [
          {
            name: 'items',
            type: 'string[]',
            defaultValue: items.length ? items.map((it) => it.label) : [],
            description: 'Ordered menu item labels.',
          },
          {
            name: 'open',
            type: 'boolean',
            defaultValue: Boolean(primaryControl.expanded),
            description: 'Whether the dropdown menu is initially open.',
          },
          {
            name: 'selectedIndex',
            type: 'number',
            defaultValue: -1,
            min: -1,
            max: Math.max(0, items.length - 1),
            step: 1,
            description: 'Currently selected menu item index (-1 = none).',
          },
          {
            name: 'onSelect',
            type: 'callback',
            defaultValue: null,
            description: 'Invoked with the selected menu item index.',
          },
        ];
      }
      if (primaryControl?.kind === 'form') {
        const fields = Array.isArray(primaryControl.fields) ? primaryControl.fields : [];
        return [
          {
            name: 'fields',
            type: '{ name: string; label: string; type: string; placeholder?: string; required?: boolean }[]',
            defaultValue: fields.map((f) => ({
              name: f.name || f.domId || f.label || 'field',
              label: f.label || '',
              type: f.inputType || 'text',
              placeholder: f.placeholder || '',
              required: Boolean(f.required),
            })),
            description: 'Form field definitions extracted from labels and inputs.',
          },
          {
            name: 'submitLabel',
            type: 'string',
            defaultValue: primaryControl.submitLabel || 'Submit',
            description: 'Label of the form submit button.',
          },
          {
            name: 'onSubmit',
            type: 'callback',
            defaultValue: null,
            description: 'Invoked with the form values on submit.',
          },
        ];
      }
      if (primaryControl?.kind === 'button-group') {
        return [
          {
            name: 'items',
            type: 'string[]',
            defaultValue: primaryControl.labels?.length ? primaryControl.labels : [],
            description: 'Ordered button labels.',
          },
          {
            name: 'onClick',
            type: 'callback',
            defaultValue: null,
            description: 'Invoked with the clicked button index.',
          },
          {
            name: 'disabled',
            type: 'boolean',
            defaultValue: false,
            description: 'Disables all buttons in the group.',
          },
        ];
      }
      if (primaryControl?.kind === 'input') {
        const items = Array.isArray(primaryControl.items) ? primaryControl.items : [];
        const first = items[0] || {};
        return [
          {
            name: 'label',
            type: 'string',
            defaultValue: first.label || primaryControl.labels?.[0] || 'Input',
            description: 'Accessible label for the form field.',
          },
          {
            name: 'type',
            type: 'string',
            defaultValue: first.inputType || 'text',
            description: 'HTML input type (text, search, email, number, etc.).',
          },
          {
            name: 'placeholder',
            type: 'string',
            defaultValue: first.placeholder || '',
            description: 'Placeholder text.',
          },
          {
            name: 'value',
            type: 'string',
            defaultValue: first.value || '',
            description: 'Initial input value.',
          },
          {
            name: 'onChange',
            type: 'callback',
            defaultValue: null,
            description: 'Invoked when the input value changes.',
          },
        ];
      }
      if (primaryControl?.kind === 'toggle') {
        return [
          {
            name: 'checked',
            type: 'boolean',
            defaultValue: Boolean(primaryControl.checked),
            description: 'Controlled toggle state.',
          },
          {
            name: 'onChange',
            type: 'callback',
            defaultValue: null,
            description: 'Invoked when toggle state changes.',
          },
          {
            name: 'label',
            type: 'string',
            defaultValue: primaryControl.labels?.[0] || context.title || 'Toggle',
            description: 'Accessible label for the toggle control.',
          },
          {
            name: 'disabled',
            type: 'boolean',
            defaultValue: false,
            description: 'Disables toggle interaction.',
          },
        ];
      }
      if (primaryControl?.kind === 'slider') {
        return [
          {
            name: 'value',
            type: 'number',
            defaultValue: 50,
            min: 0,
            max: 100,
            step: 1,
            description: 'Current slider value.',
          },
          {
            name: 'onChange',
            type: 'callback',
            defaultValue: null,
            description: 'Invoked when slider value changes.',
          },
          {
            name: 'disabled',
            type: 'boolean',
            defaultValue: false,
            description: 'Disables slider interaction.',
          },
        ];
      }
      return [
        {
          name: 'title',
          type: 'string',
          defaultValue: context.title || '',
          description: 'Primary heading or label text.',
        },
        {
          name: 'subtitle',
          type: 'string',
          defaultValue: context.subtitle || '',
          description: 'Secondary supporting copy.',
        },
        {
          name: 'interactive',
          type: 'boolean',
          defaultValue: true,
          description: 'Enables hover, focus, and active states.',
        },
        {
          name: 'onAction',
          type: 'callback',
          defaultValue: null,
          description: 'Callback fired on primary control activation.',
        },
      ];
    }
    case 'css-backdrop':
      return [
        { name: 'title', type: 'string', defaultValue: context.title || '', description: 'Surface heading text.' },
        { name: 'radius', type: 'number', defaultValue: context.radius ?? 20, min: 0, max: 120, step: 1, description: 'Corner radius in px.' },
        { name: 'interactive', type: 'boolean', defaultValue: true, description: 'Enables hover and focus states.' },
      ];
    case 'svg-glass':
      return [
        { name: 'displacementScale', type: 'number', defaultValue: context.svgDisplacementScale ?? 28, min: 0, max: 120, step: 1, description: 'SVG feDisplacementMap distortion scale.' },
        { name: 'radius', type: 'number', defaultValue: context.radius ?? 24, min: 0, max: 120, step: 1, description: 'Corner radius in px.' },
        { name: 'interactive', type: 'boolean', defaultValue: true, description: 'Enables pointer/hover interaction.' },
      ];
    case 'liquid-glass':
      return [
        { name: 'refraction', type: 'number', defaultValue: 0.045, min: 0, max: 0.25, step: 0.005, description: 'Optical refraction index offset.' },
        { name: 'dispersion', type: 'number', defaultValue: 0.18, min: 0, max: 0.6, step: 0.01, description: 'Chromatic RGB dispersion intensity.' },
        { name: 'bevel', type: 'number', defaultValue: 22, min: 2, max: 64, step: 1, description: 'Edge bevel width in px.' },
        { name: 'radius', type: 'number', defaultValue: 28, min: 0, max: 120, step: 1, description: 'Corner radius in px.' },
        { name: 'tint', type: 'color', defaultValue: '#ebf5ff', description: 'Glass surface tint color.' },
        { name: 'interactive', type: 'boolean', defaultValue: true, description: 'Enables pointer-reactive specular highlight.' },
      ];
    case 'liquid-metal':
      return [
        { name: 'metalness', type: 'number', defaultValue: 1.0, min: 0, max: 1.5, step: 0.05, description: 'Metallic reflectance weight.' },
        { name: 'iridescence', type: 'number', defaultValue: 0.0, min: 0, max: 1.2, step: 0.05, description: 'Thin-film spectral iridescence.' },
        { name: 'speed', type: 'number', defaultValue: 1.0, min: 0, max: 4, step: 0.1, description: 'Animation speed multiplier.' },
        { name: 'rippleScale', type: 'number', defaultValue: 4.5, min: 0.5, max: 16, step: 0.25, description: 'Surface domain-warp ripple frequency.' },
        { name: 'tint', type: 'color', defaultValue: '#e2e8f0', description: 'Metallic base tint.' },
        { name: 'interactive', type: 'boolean', defaultValue: true, description: 'Enables pointer displacement.' },
      ];
    case 'fluid-sim':
      return [
        { name: 'speed', type: 'number', defaultValue: 1.0, min: 0, max: 4, step: 0.1, description: 'Advection speed multiplier.' },
        { name: 'viscosity', type: 'number', defaultValue: 3.5, min: 0.1, max: 10, step: 0.1, description: 'Fluid viscosity damping.' },
        { name: 'curl', type: 'number', defaultValue: 1.35, min: 0.1, max: 4, step: 0.05, description: 'Vorticity curl strength.' },
        { name: 'interactive', type: 'boolean', defaultValue: true, description: 'Enables pointer splat forces.' },
      ];
    case 'aurora-mesh':
      return [
        { name: 'speed', type: 'number', defaultValue: 1.0, min: 0, max: 4, step: 0.1, description: 'Mesh flow speed.' },
        { name: 'bloom', type: 'number', defaultValue: 0.22, min: 0, max: 1.5, step: 0.05, description: 'Bloom glow intensity.' },
        { name: 'grain', type: 'number', defaultValue: 0.03, min: 0, max: 0.2, step: 0.01, description: 'Film grain intensity.' },
        { name: 'interactive', type: 'boolean', defaultValue: true, description: 'Enables pointer parallax.' },
      ];
    case 'holo-card-3d':
      return [
        { name: 'tiltDegrees', type: 'number', defaultValue: 10, min: 0, max: 35, step: 1, description: 'Maximum 3D tilt angle in degrees.' },
        { name: 'iridescence', type: 'number', defaultValue: 0.65, min: 0, max: 1.2, step: 0.05, description: 'Holographic foil intensity.' },
        { name: 'glitter', type: 'number', defaultValue: 0.35, min: 0, max: 1.5, step: 0.05, description: 'Micro-glitter sparkle strength.' },
        { name: 'radius', type: 'number', defaultValue: 20, min: 0, max: 80, step: 1, description: 'Card corner radius in px.' },
        { name: 'interactive', type: 'boolean', defaultValue: true, description: 'Enables pointer 3D tilt.' },
      ];
    case 'kinetic-dom':
      return [
        { name: 'stiffness', type: 'number', defaultValue: 260, min: 20, max: 1800, step: 10, description: 'Spring stiffness coefficient.' },
        { name: 'damping', type: 'number', defaultValue: 22, min: 1, max: 200, step: 1, description: 'Spring damping coefficient.' },
        { name: 'durationS', type: 'number', defaultValue: 0.45, min: 0.05, max: 10, step: 0.05, description: 'Transition/cycle duration in seconds.' },
        { name: 'loop', type: 'boolean', defaultValue: false, description: 'Loops the motion choreography continuously.' },
        { name: 'reducedMotion', type: 'boolean', defaultValue: false, description: 'Forces reduced-motion static state.' },
      ];
    case 'captured-shader':
    case 'custom-shader':
    default:
      return [
        { name: 'speed', type: 'number', defaultValue: 1.0, min: 0, max: 4, step: 0.1, description: 'Time uniform rate multiplier.' },
        { name: 'interactive', type: 'boolean', defaultValue: true, description: 'Enables pointer reactivity.' },
      ];
  }
}

function sanitizeProvenance(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const [key, val] of Object.entries(raw)) {
    if (VALID_PROVENANCE.has(val)) out[key] = val;
  }
  return out;
}

function sanitizeCssBackgroundImage(raw) {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed || trimmed.toLowerCase() === 'none') return '';
  if (/url\s*\(\s*['"]?\s*(?:javascript|vbscript)\s*:/i.test(trimmed)) return '';
  if (/(?:^|[\s,(])(?:javascript|vbscript)\s*:/i.test(trimmed)) return '';
  return trimmed;
}

function sanitizeCssBackdropFilter(raw) {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed || trimmed.toLowerCase() === 'none') return '';
  if (/url\s*\(\s*['"]?\s*(?:javascript|vbscript)\s*:/i.test(trimmed)) return '';
  return trimmed;
}

function defaultPaletteForArchetype(archetype) {
  if (DOM_ARCHETYPES.has(archetype) || archetype === 'svg-glass') return [];
  if (archetype === 'aurora-mesh' || archetype === 'fluid-sim') {
    return ['#0b1020', '#38bdf8', '#a855f7', '#f472b6'];
  }
  if (archetype === 'liquid-metal') return ['#0f172a', '#cbd5e1'];
  return ['#0b1020', '#e2e8f0'];
}

export function createDefaultIr(partial = {}) {
  const archetype = IR_ARCHETYPES.includes(partial.archetype) ? partial.archetype : 'liquid-glass';
  const width = Math.round(clamp(partial.geometry?.width, 16, 4096, 320));
  const height = Math.round(clamp(partial.geometry?.height, 16, 4096, 200));
  const minDim = Math.min(width, height);
  const radius = round(clamp(partial.geometry?.radius, 0, minDim / 2, Math.min(28, minDim * 0.18)), 1);
  const borderRadiusCss = String(partial.geometry?.borderRadiusCss || `${radius}px`);

  const stratDefaults = defaultStrategyForArchetype(
    archetype,
    partial.strategy?.renderMode || partial.optics?.renderMode,
  );
  const strategyPrimary = IR_STRATEGIES.includes(partial.strategy?.primary)
    ? partial.strategy.primary
    : stratDefaults.primary;
  const strategyRenderMode = IR_RENDER_MODES.includes(partial.strategy?.renderMode)
    ? partial.strategy.renderMode
    : IR_RENDER_MODES.includes(partial.optics?.renderMode)
      ? partial.optics.renderMode
      : stratDefaults.renderMode;

  const sourceKind =
    partial.source?.kind === 'video' || partial.source?.kind === 'custom'
      ? partial.source.kind
      : 'url';

  // Preserve explicitly supplied palette (even 1-2 monochrome colors or []) without neon padding.
  const palette = Array.isArray(partial.optics?.palette)
    ? partial.optics.palette.filter((c) => typeof c === 'string' && c.trim()).slice(0, 6)
    : defaultPaletteForArchetype(archetype);

  const defaultPassKind = defaultPassKindForStrategy(strategyPrimary, strategyRenderMode, archetype);

  const structure = {
    rootTag: String(partial.structure?.rootTag || 'div'),
    role: partial.structure?.role || null,
    ariaLabel: partial.structure?.ariaLabel || null,
    layout: {
      display: String(partial.structure?.layout?.display || 'flex'),
      flexDirection: String(partial.structure?.layout?.flexDirection || 'column'),
      alignItems: String(partial.structure?.layout?.alignItems || 'stretch'),
      justifyContent: String(partial.structure?.layout?.justifyContent || 'flex-start'),
      gap: String(partial.structure?.layout?.gap || '0px'),
      padding: String(partial.structure?.layout?.padding || '0px'),
      gridTemplateColumns: String(partial.structure?.layout?.gridTemplateColumns || 'none'),
      position: String(partial.structure?.layout?.position || 'relative'),
    },
    controls: Array.isArray(partial.structure?.controls) ? partial.structure.controls.slice(0, 24) : [],
    nodes: Array.isArray(partial.structure?.nodes) ? partial.structure.nodes.slice(0, 80) : [],
    states:
      partial.structure?.states && typeof partial.structure.states === 'object'
        ? { ...partial.structure.states }
        : {},
    svgFilters: Array.isArray(partial.structure?.svgFilters)
      ? partial.structure.svgFilters.slice(0, 12)
      : [],
    rootPseudoBefore:
      partial.structure?.rootPseudoBefore &&
      typeof partial.structure.rootPseudoBefore === 'object' &&
      !Array.isArray(partial.structure.rootPseudoBefore)
        ? { ...partial.structure.rootPseudoBefore }
        : null,
    rootPseudoAfter:
      partial.structure?.rootPseudoAfter &&
      typeof partial.structure.rootPseudoAfter === 'object' &&
      !Array.isArray(partial.structure.rootPseudoAfter)
        ? { ...partial.structure.rootPseudoAfter }
        : null,
  };

  const domSlots = {
    title: String(partial.domSlots?.title || ''),
    subtitle: String(partial.domSlots?.subtitle || ''),
    background: String(partial.domSlots?.background || '#0b1020'),
    backgroundImage: sanitizeCssBackgroundImage(partial.domSlots?.backgroundImage),
    surfaceBg: String(partial.domSlots?.surfaceBg || 'rgba(255,255,255,0.08)'),
    surfaceBackgroundImage: sanitizeCssBackgroundImage(partial.domSlots?.surfaceBackgroundImage),
    backdropFilter: sanitizeCssBackdropFilter(partial.domSlots?.backdropFilter),
    textColor: String(partial.domSlots?.textColor || '#f8fafc'),
    mutedTextColor: String(partial.domSlots?.mutedTextColor || 'rgba(248,250,252,0.72)'),
    accentColor: String(partial.domSlots?.accentColor || ''),
    fontFamily: String(partial.domSlots?.fontFamily || 'Inter, system-ui, -apple-system, sans-serif'),
    fontSize: String(partial.domSlots?.fontSize || '14px'),
    fontWeight: String(partial.domSlots?.fontWeight || '500'),
    border: partial.domSlots?.border !== undefined ? String(partial.domSlots.border) : '1px solid rgba(255,255,255,0.16)',
    boxShadow: partial.domSlots?.boxShadow !== undefined ? String(partial.domSlots.boxShadow) : '0 18px 50px rgba(0,0,0,0.35)',
    elements: Array.isArray(partial.domSlots?.elements) ? partial.domSlots.elements.slice(0, 16) : [],
  };

  const defaultName =
    archetype === 'liquid-metal'
      ? 'LiquidMetalSurface'
      : archetype === 'liquid-glass'
        ? 'LiquidGlassCard'
        : archetype === 'svg-glass'
          ? 'SvgGlassSurface'
          : archetype === 'css-backdrop'
            ? 'GlassBackdropCard'
            : archetype === 'interactive-dom'
              ? 'InteractiveComponent'
              : archetype === 'kinetic-dom'
                ? 'KineticComponent'
                : 'UnmadeComponent';

  const baseProvenance = {
    geometry: 'default',
    optics: 'default',
    kinematics: 'default',
    palette: palette.length ? 'default' : 'default',
  };

  const geometryObj = {
    width,
    height,
    radius,
    borderRadiusCss,
    squircleN: round(clamp(partial.geometry?.squircleN, 2.0, 8.0, 2.0), 2),
    bevelWidth: round(clamp(partial.geometry?.bevelWidth, 2, Math.max(2, minDim * 0.45), Math.min(22, minDim * 0.14)), 1),
    aspect: round(width / Math.max(1, height), 3),
    metaball: Boolean(partial.geometry?.metaball),
  };
  if (Number.isFinite(Number(partial.geometry?.stageWidth))) {
    geometryObj.stageWidth = Math.round(clamp(partial.geometry.stageWidth, 16, 4096, width));
  }
  if (Number.isFinite(Number(partial.geometry?.stageHeight))) {
    geometryObj.stageHeight = Math.round(clamp(partial.geometry.stageHeight, 16, 4096, height));
  }

  const sourceObj = {
    kind: sourceKind,
    ref: String(partial.source?.ref || ''),
    selector: partial.source?.selector || null,
  };
  if (partial.source?.fps !== undefined) sourceObj.fps = partial.source.fps;
  if (partial.source?.frameCount !== undefined) sourceObj.frameCount = partial.source.frameCount;
  if (partial.source?.durationSec !== undefined) sourceObj.durationSec = partial.source.durationSec;

  const passes =
    Array.isArray(partial.passes) && partial.passes.length > 0
      ? partial.passes.map((p, idx) => ({
          id: String(p?.id || `pass-${idx}`),
          kind: VALID_PASS_KINDS.has(p?.kind) ? p.kind : defaultPassKind,
          fragmentFile: p?.fragmentFile || null,
          vertexFile: p?.vertexFile || null,
          inputs: Array.isArray(p?.inputs) ? p.inputs : [],
          output: String(p?.output || 'screen'),
          ...(p?.measuredUniforms && typeof p.measuredUniforms === 'object'
            ? { measuredUniforms: p.measuredUniforms }
            : {}),
          ...(p?.isMultiPassUnsupported ? { isMultiPassUnsupported: true } : {}),
        }))
      : [
          {
            id: 'main',
            kind: defaultPassKind,
            fragmentFile: null,
            vertexFile: null,
            inputs: [],
            output: 'screen',
          },
        ];

  const svgDisplacementScale = round(clamp(partial.optics?.svgDisplacementScale, 0, 120, 28), 1);

  return {
    version: '3.0',
    name: pascalCase(partial.name, defaultName),
    source: sourceObj,
    strategy: {
      primary: strategyPrimary,
      renderMode: strategyRenderMode,
      confidence: round(clamp(partial.strategy?.confidence, 0, 1, stratDefaults.confidence), 2),
      rationale: String(partial.strategy?.rationale || stratDefaults.rationale),
      requiresAgentRefinement: Boolean(partial.strategy?.requiresAgentRefinement),
      limitations: Array.isArray(partial.strategy?.limitations)
        ? partial.strategy.limitations.map(String).slice(0, 12)
        : [],
    },
    archetype,
    provenance: {
      ...baseProvenance,
      ...sanitizeProvenance(partial.provenance),
    },
    geometry: geometryObj,
    structure,
    optics: {
      renderMode: strategyRenderMode,
      refraction: round(clamp(partial.optics?.refraction, 0.0, 0.25, 0.045), 4),
      dispersion: round(clamp(partial.optics?.dispersion, 0.0, 0.6, 0.18), 4),
      bevelExponent: round(clamp(partial.optics?.bevelExponent, 0.5, 4.0, 1.6), 3),
      fresnelPower: round(clamp(partial.optics?.fresnelPower, 1.0, 6.0, 3.0), 3),
      rimIntensity: round(clamp(partial.optics?.rimIntensity, 0.0, 1.5, 0.45), 3),
      tint:
        Array.isArray(partial.optics?.tint) && partial.optics.tint.length >= 3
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
      palette,
      svgDisplacementScale,
    },
    kinematics: {
      motionType: String(partial.kinematics?.motionType || (DOM_ARCHETYPES.has(archetype) ? 'static' : 'underdamped')),
      stiffness: round(clamp(partial.kinematics?.stiffness, 20, 1800, 260), 2),
      damping: round(clamp(partial.kinematics?.damping, 1, 200, 22), 2),
      mass: round(clamp(partial.kinematics?.mass, 0.1, 10, 1.0), 2),
      zeta: partial.kinematics?.zeta != null && Number.isFinite(Number(partial.kinematics.zeta))
        ? round(Number(partial.kinematics.zeta), 4)
        : null,
      omega: partial.kinematics?.omega != null && Number.isFinite(Number(partial.kinematics.omega))
        ? round(Number(partial.kinematics.omega), 4)
        : null,
      bezier:
        Array.isArray(partial.kinematics?.bezier) && partial.kinematics.bezier.length === 4
          ? partial.kinematics.bezier.map((v) => round(clamp(v, -2, 3, 0.25), 3))
          : [0.22, 1.0, 0.36, 1.0],
      durationS: round(clamp(partial.kinematics?.durationS, 0.05, 30.0, 0.45), 3),
      r2: partial.kinematics?.r2 != null && Number.isFinite(Number(partial.kinematics.r2))
        ? round(clamp(partial.kinematics.r2, -10, 1, 0), 4)
        : null,
      rmsePx: partial.kinematics?.rmsePx != null && Number.isFinite(Number(partial.kinematics.rmsePx))
        ? round(Math.max(0, Number(partial.kinematics.rmsePx)), 3)
        : null,
      flowHz: round(clamp(partial.kinematics?.flowHz, -20, 20, 0.0), 3),
      pointerReactive:
        partial.kinematics?.pointerReactive !== undefined
          ? Boolean(partial.kinematics.pointerReactive)
          : SHADER_ARCHETYPES.has(archetype),
      pointerEffect: ['tilt', 'magnetic', 'none'].includes(partial.kinematics?.pointerEffect)
        ? partial.kinematics.pointerEffect
        : 'none',
      draggable: Boolean(partial.kinematics?.draggable),
      tiltDegrees: round(clamp(partial.kinematics?.tiltDegrees, 0, 35, archetype === 'holo-card-3d' ? 12 : 6), 1),
      tiltDirX: round(clamp(partial.kinematics?.tiltDirX, -1, 1, 0), 2),
      tiltDirY: round(clamp(partial.kinematics?.tiltDirY, -1, 1, 0), 2),
      magnetRangePx: {
        x: round(Math.max(0, Number(partial.kinematics?.magnetRangePx?.x) || 0), 2),
        y: round(Math.max(0, Number(partial.kinematics?.magnetRangePx?.y) || 0), 2),
      },
      magnetDirX: round(clamp(partial.kinematics?.magnetDirX, -1, 1, 0), 2),
      magnetDirY: round(clamp(partial.kinematics?.magnetDirY, -1, 1, 0), 2),
      magnetStrength: round(clamp(partial.kinematics?.magnetStrength, 0, 1, 0.25), 2),
      loop: Boolean(partial.kinematics?.loop),
      phases: Array.isArray(partial.kinematics?.phases) ? partial.kinematics.phases.slice(0, 12) : [],
      trajectories: Array.isArray(partial.kinematics?.trajectories)
        ? partial.kinematics.trajectories.slice(0, 24)
        : [],
      cssAnimations: Array.isArray(partial.kinematics?.cssAnimations)
        ? partial.kinematics.cssAnimations.slice(0, 24)
        : [],
    },
    passes,
    uniforms:
      partial.uniforms && typeof partial.uniforms === 'object'
        ? partial.uniforms
        : SHADER_ARCHETYPES.has(archetype)
          ? {
              uTime: { binding: 'clock', rate: 1.0 },
              uPointer: { binding: 'pointer_spring', stiffness: 240, damping: 22 },
            }
          : {},
    domSlots,
    props:
      Array.isArray(partial.props) && partial.props.length > 0
        ? partial.props
        : defaultPropsForArchetype(archetype, {
            controls: structure.controls,
            title: domSlots.title,
            subtitle: domSlots.subtitle,
            radius,
            svgDisplacementScale,
          }),
    autotune: {
      ran: Boolean(partial.autotune?.ran),
      keptResult: Boolean(partial.autotune?.keptResult),
      ...(partial.autotune?.reason !== undefined ? { reason: String(partial.autotune.reason) } : {}),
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

  if (ir.version !== '3.0') {
    errors.push(`unsupported version "${ir.version}" (expected "3.0")`);
  }

  if (!ir.source || typeof ir.source !== 'object') {
    errors.push('missing source');
  } else if (!['url', 'video', 'custom'].includes(ir.source.kind)) {
    errors.push(`invalid source.kind "${ir.source.kind}"`);
  }

  if (!ir.strategy || typeof ir.strategy !== 'object') {
    errors.push('missing strategy');
  } else {
    if (!IR_STRATEGIES.includes(ir.strategy.primary)) {
      errors.push(`invalid strategy.primary "${ir.strategy.primary}"`);
    }
    if (!IR_RENDER_MODES.includes(ir.strategy.renderMode)) {
      errors.push(`invalid strategy.renderMode "${ir.strategy.renderMode}"`);
    }
    if (!Number.isFinite(ir.strategy.confidence) || ir.strategy.confidence < 0 || ir.strategy.confidence > 1) {
      errors.push('strategy.confidence must be between 0 and 1');
    }
  }

  if (!IR_ARCHETYPES.includes(ir.archetype)) {
    errors.push(`invalid archetype "${ir.archetype}"`);
  }

  if (!ir.geometry || typeof ir.geometry !== 'object') {
    errors.push('missing geometry');
  } else {
    if (!Number.isFinite(ir.geometry.width) || ir.geometry.width < 16 || ir.geometry.width > 8192) {
      errors.push('invalid geometry.width');
    }
    if (!Number.isFinite(ir.geometry.height) || ir.geometry.height < 16 || ir.geometry.height > 8192) {
      errors.push('invalid geometry.height');
    }
    if (!Number.isFinite(ir.geometry.radius) || ir.geometry.radius < 0) {
      errors.push('invalid geometry.radius');
    }
  }

  if (!ir.optics || typeof ir.optics !== 'object') {
    errors.push('missing optics');
  } else {
    if (ir.optics.refraction !== undefined && (!Number.isFinite(ir.optics.refraction) || ir.optics.refraction < 0 || ir.optics.refraction > 1)) {
      errors.push('invalid optics.refraction');
    }
    if (ir.optics.speed !== undefined && (!Number.isFinite(ir.optics.speed) || ir.optics.speed < 0 || ir.optics.speed > 20)) {
      errors.push('invalid optics.speed');
    }
  }

  if (!ir.kinematics || typeof ir.kinematics !== 'object') {
    errors.push('missing kinematics');
  } else {
    if (!Number.isFinite(ir.kinematics.durationS) || ir.kinematics.durationS <= 0 || ir.kinematics.durationS > 120) {
      errors.push('invalid kinematics.durationS');
    }
    if (!Number.isFinite(ir.kinematics.stiffness) || ir.kinematics.stiffness < 0) {
      errors.push('invalid kinematics.stiffness');
    }
    if (!Number.isFinite(ir.kinematics.damping) || ir.kinematics.damping < 0) {
      errors.push('invalid kinematics.damping');
    }
  }

  if (!Array.isArray(ir.passes) || ir.passes.length === 0) {
    errors.push('passes must be a non-empty array');
  } else {
    ir.passes.forEach((p, idx) => {
      if (!p || typeof p !== 'object') {
        errors.push(`passes[${idx}] must be an object`);
        return;
      }
      if (!p.id || typeof p.id !== 'string') errors.push(`passes[${idx}].id must be a non-empty string`);
      if (!VALID_PASS_KINDS.has(p.kind)) errors.push(`passes[${idx}].kind "${p.kind}" is invalid`);
      if (!p.output || typeof p.output !== 'string') errors.push(`passes[${idx}].output must be a string`);
    });
  }

  if (ir.structure && typeof ir.structure === 'object') {
    for (const pseudoKey of ['rootPseudoBefore', 'rootPseudoAfter']) {
      const ps = ir.structure[pseudoKey];
      if (ps !== undefined && ps !== null && (typeof ps !== 'object' || Array.isArray(ps))) {
        errors.push(`structure.${pseudoKey} must be an object or null`);
      }
    }
  }

  if (ir.domSlots && typeof ir.domSlots === 'object') {
    for (const cssKey of ['backgroundImage', 'surfaceBackgroundImage', 'backdropFilter']) {
      const v = ir.domSlots[cssKey];
      if (v !== undefined && typeof v !== 'string') {
        errors.push(`domSlots.${cssKey} must be a string`);
      }
    }
  }

  return { valid: errors.length === 0, errors };
}

function parseBorderRadiusPx(rawBorderRadius, width, height) {
  const token = String(rawBorderRadius || '').trim().split(/\s+/)[0];
  if (!token) return null;
  const minDim = Math.min(width, height);
  if (token.endsWith('%')) {
    const pct = parseFloat(token.slice(0, -1));
    if (!Number.isFinite(pct) || pct < 0) return null;
    return round(Math.min(minDim / 2, (pct / 100) * minDim), 1);
  }
  const px = parsePx(token);
  if (px !== null && Number.isFinite(px) && px >= 0) {
    return round(Math.min(minDim / 2, px), 1);
  }
  return null;
}

function parseCssDurationS(raw) {
  const s = String(raw || '').trim();
  const ms = /^([\d.]+)ms$/i.exec(s);
  if (ms) return Number(ms[1]) / 1000;
  const sec = /^([\d.]+)s$/i.exec(s);
  if (sec) return Number(sec[1]);
  return null;
}

function parseCssEasing(raw) {
  const s = String(raw || '').trim().toLowerCase();
  const cb = /cubic-bezier\(\s*(-?[\d.]+)\s*,\s*(-?[\d.]+)\s*,\s*(-?[\d.]+)\s*,\s*(-?[\d.]+)\s*\)/.exec(s);
  if (cb) return [Number(cb[1]), Number(cb[2]), Number(cb[3]), Number(cb[4])];
  if (s === 'linear') return [0, 0, 1, 1];
  if (s === 'ease-in') return [0.42, 0, 1, 1];
  if (s === 'ease-out') return [0, 0, 0.58, 1];
  if (s === 'ease-in-out') return [0.42, 0, 0.58, 1];
  if (s === 'ease') return [0.25, 0.1, 0.25, 1];
  return null;
}

function extractCssAnimationsAndTransitions(blueprint, tokens, probe) {
  const cssAnimations = [];
  const seenAnim = new Set();
  let measuredDurationS = null;
  let measuredBezier = null;
  let hasInfiniteLoop = false;

  // 1. WAAPI animations captured by probe or blueprint
  const waapi = [...(probe?.waapiAnimations || []), ...(blueprint?.waapiAnimations || [])];
  for (const a of waapi) {
    const name = String(a?.name || a?.animationName || a?.id || 'waapi-anim');
    const durationMs = Number(a?.durationMs ?? a?.duration ?? 0);
    const easing = String(a?.easing || 'ease');
    const iterations = a?.iterations ?? 1;
    if (iterations === Infinity || iterations === 'infinite') hasInfiniteLoop = true;
    const key = `${name}|${durationMs}|${easing}`;
    if (!seenAnim.has(key)) {
      seenAnim.add(key);
      cssAnimations.push({
        name,
        durationMs: Number.isFinite(durationMs) ? durationMs : 0,
        easing,
        iterations: iterations === Infinity ? 'infinite' : iterations,
        pseudoElement: a?.pseudoElement || null,
        keyframes: Array.isArray(a?.keyframes) ? a.keyframes.slice(0, 12) : undefined,
      });
    }
    if (measuredDurationS === null && durationMs > 0) measuredDurationS = durationMs / 1000;
    if (!measuredBezier) measuredBezier = parseCssEasing(easing);
  }

  // 2. CSS @keyframes matched with element styles.animation
  const kfByName = new Map();
  for (const kf of [...(tokens?.cssKeyframes || []), ...(blueprint?.cssKeyframes || [])]) {
    if (kf?.name) kfByName.set(kf.name, kf.stops || kf.keyframes || []);
  }

  const styledNodes = [blueprint?.root, ...(blueprint?.elements || [])].filter(Boolean);
  for (const el of styledNodes) {
    const animStr = el?.styles?.animation;
    if (animStr && animStr !== 'none') {
      const tokensArr = animStr.trim().split(/\s+/);
      const name = tokensArr[0] || 'css-anim';
      const durS = tokensArr.map(parseCssDurationS).find((v) => v !== null) ?? 0;
      const easing =
        /cubic-bezier\([^)]*\)/i.exec(animStr)?.[0] ||
        tokensArr.find((t) => /ease|linear|steps/i.test(t)) ||
        'ease';
      const isInf = /\binfinite\b/i.test(animStr);
      if (isInf) hasInfiniteLoop = true;
      const key = `${name}|${Math.round(durS * 1000)}|${easing}`;
      if (!seenAnim.has(key)) {
        seenAnim.add(key);
        const stops = kfByName.get(name);
        cssAnimations.push({
          name,
          durationMs: Math.round(durS * 1000),
          easing,
          iterations: isInf ? 'infinite' : 1,
          pseudoElement: null,
          ...(stops?.length ? { keyframes: stops } : {}),
        });
      }
      if (measuredDurationS === null && durS > 0) measuredDurationS = durS;
      if (!measuredBezier) measuredBezier = parseCssEasing(easing);
    }

    const transStr = el?.styles?.transition;
    if (transStr && transStr !== 'none') {
      // Split transitions on top-level commas (outside cubic-bezier(...) parentheses).
      const firstTrans = transStr.replace(/cubic-bezier\([^)]*\)/gi, (m) => m.replace(/,/g, ';')).split(',')[0];
      const parts = firstTrans.trim().split(/\s+/);
      const durS = parts.map(parseCssDurationS).find((v) => v !== null);
      if (measuredDurationS === null && durS !== null && durS > 0) measuredDurationS = durS;
      if (!measuredBezier) {
        const bez = parseCssEasing(transStr);
        if (bez) measuredBezier = bez;
      }
    }
  }

  // 3. Any standalone @keyframes not yet added
  for (const [name, stops] of kfByName.entries()) {
    if (!cssAnimations.some((a) => a.name === name)) {
      cssAnimations.push({
        name,
        durationMs: 1000,
        easing: 'ease',
        iterations: 'infinite',
        pseudoElement: null,
        keyframes: stops,
      });
    }
  }

  return {
    cssAnimations: cssAnimations.slice(0, 24),
    measuredDurationS,
    measuredBezier,
    hasInfiniteLoop,
  };
}

function inferControlsFromBlueprint(blueprint) {
  if (Array.isArray(blueprint?.controls) && blueprint.controls.length > 0) {
    return blueprint.controls.slice(0, 24);
  }
  const elements = blueprint?.elements || [];
  const controls = [];

  const tabs = elements.filter((e) => e.role === 'tab');
  if (tabs.length >= 2) {
    const activeIdx = Math.max(
      0,
      tabs.findIndex((t) => t.ariaSelected === true || t.ariaSelected === 'true'),
    );
    controls.push({
      kind: 'tabs',
      labels: tabs.map((t, i) => t.text || t.ariaLabel || `Tab ${i + 1}`).slice(0, 12),
      activeIndex: activeIdx,
      keyboardPattern: 'arrow-horizontal',
    });
  }

  const switches = elements.filter(
    (e) => e.role === 'switch' || (e.tag === 'input' && e.inputType === 'checkbox'),
  );
  if (switches.length > 0) {
    const sw = switches[0];
    controls.push({
      kind: 'toggle',
      labels: [sw.text || sw.ariaLabel || 'Toggle'],
      activeIndex: 0,
      checked: Boolean(sw.ariaChecked === true || sw.ariaChecked === 'true' || sw.checked),
      keyboardPattern: 'space-enter',
    });
  }

  const sliders = elements.filter(
    (e) => e.role === 'slider' || (e.tag === 'input' && e.inputType === 'range'),
  );
  if (sliders.length > 0) {
    controls.push({
      kind: 'slider',
      labels: [sliders[0].ariaLabel || 'Slider'],
      activeIndex: 0,
      keyboardPattern: 'arrow-horizontal',
    });
  }

  const accordions = elements.filter(
    (e) => e.tag === 'summary' || e.tag === 'details' || e.ariaExpanded !== undefined && e.ariaExpanded !== null,
  );
  if (accordions.length > 0 && tabs.length === 0) {
    controls.push({
      kind: 'accordion',
      labels: accordions.map((a, i) => a.text || a.ariaLabel || `Section ${i + 1}`).slice(0, 12),
      activeIndex: Math.max(0, accordions.findIndex((a) => a.ariaExpanded === true || a.ariaExpanded === 'true')),
      keyboardPattern: 'space-enter',
    });
  }

  if (controls.length === 0) {
    const buttons = elements.filter((e) => e.tag === 'button' || e.role === 'button');
    if (buttons.length >= 2) {
      const pressedIdx = buttons.findIndex((b) => b.ariaPressed === true || b.ariaPressed === 'true');
      controls.push({
        kind: pressedIdx >= 0 ? 'segmented' : 'button',
        labels: buttons.map((b, i) => b.text || b.ariaLabel || `Button ${i + 1}`).slice(0, 12),
        activeIndex: Math.max(0, pressedIdx),
        keyboardPattern: pressedIdx >= 0 ? 'arrow-horizontal' : 'space-enter',
      });
    } else if (buttons.length === 1) {
      controls.push({
        kind: 'button',
        labels: [buttons[0].text || buttons[0].ariaLabel || 'Action'],
        activeIndex: 0,
        keyboardPattern: 'space-enter',
      });
    }
  }

  return controls;
}

function getTargetScopedSvgFilters(blueprint, material) {
  if (Array.isArray(blueprint?.targetSvgFilters)) {
    return blueprint.targetSvgFilters;
  }
  const allFilters = blueprint?.svgFilters || [];
  if (allFilters.length === 0) return [];

  // Scope to filter IDs referenced by target elements' filter or backdropFilter CSS.
  const referencedIds = new Set();
  for (const el of blueprint?.elements || []) {
    for (const prop of [el?.styles?.filter, el?.styles?.backdropFilter]) {
      if (!prop) continue;
      for (const m of String(prop).matchAll(/url\(\s*['"]?#([^'")\s]+)['"]?\s*\)/gi)) {
        referencedIds.add(m[1]);
      }
    }
  }

  if (referencedIds.size > 0) {
    return allFilters.filter((f) => f.id && referencedIds.has(f.id));
  }
  if (material?.hasSvgDisplacement) {
    return allFilters.filter((f) =>
      (f.primitives || []).some((p) => String(p.tag || p).toLowerCase() === 'fedisplacementmap'),
    );
  }
  return [];
}

const PRIMARY_INTERACTIVE_CONTROL_KINDS = new Set([
  'tabs',
  'segmented',
  'radiogroup',
  'checkbox-group',
  'toggle',
  'slider',
  'stepper',
  'accordion',
  'dropdown',
  'form',
]);

function mapMaterialHintToArchetype(
  hint,
  targetShaders = [],
  material = {},
  hasCssMotion = false,
  hasInteractiveControls = false,
) {
  const h = String(hint || '').toLowerCase();
  const hasTargetWebGL = targetShaders.length > 0 || Boolean(material?.hasTargetWebGL);

  if (h === 'svg-glass' || (material?.hasSvgDisplacement && !hasTargetWebGL)) return 'svg-glass';
  if (h === 'css-backdrop' || (h === 'frosted-glass' && !hasTargetWebGL && !material?.hasSvgDisplacement)) {
    return 'css-backdrop';
  }
  if (h.startsWith('liquid-glass')) {
    return hasTargetWebGL ? 'liquid-glass' : material?.hasSvgDisplacement ? 'svg-glass' : 'css-backdrop';
  }
  if (h.startsWith('liquid-metal')) return 'liquid-metal';
  if (h.includes('fluid')) return 'fluid-sim';
  if (h.includes('aurora') || h.includes('mesh')) return 'aurora-mesh';
  if (h.includes('holo') || h.includes('3d')) return 'holo-card-3d';
  if (h === 'captured-shader') return 'captured-shader';
  if (h === 'shader-surface') {
    const allFeatures = targetShaders.map((s) => JSON.stringify(s.features || {})).join(' ');
    if (/"hasFluid":true/.test(allFeatures)) return 'fluid-sim';
    if (/"hasAurora":true/.test(allFeatures)) return 'aurora-mesh';
    if (/"hasRefraction":true/.test(allFeatures)) return 'liquid-glass';
    if (/"hasIridescence":true/.test(allFeatures)) return 'liquid-metal';
    return targetShaders.length > 0 ? 'captured-shader' : 'interactive-dom';
  }
  // CSS motion alone must never downgrade an interactive control component to kinetic-dom;
  // keep interactive semantics (CSS animations still play inside interactive-dom).
  if (h === 'kinetic-dom') return hasInteractiveControls ? 'interactive-dom' : 'kinetic-dom';
  if (h === 'interactive-dom' || h === 'interactive-ui') {
    return hasCssMotion && !hasInteractiveControls ? 'kinetic-dom' : 'interactive-dom';
  }
  return hasCssMotion && !hasInteractiveControls ? 'kinetic-dom' : 'interactive-dom';
}

export function buildIrFromUrl({ blueprint, tokens, forensics, probe, material }) {
  // Prefer target-scoped GPU forensics when available; fall back to global only when target* keys are absent.
  const targetShaders = Array.isArray(forensics?.targetShaders)
    ? forensics.targetShaders
    : forensics?.shaders || [];
  const targetRenderGraph =
    forensics?.targetRenderGraph !== undefined ? forensics.targetRenderGraph : forensics?.renderGraph;

  const { cssAnimations, measuredDurationS, measuredBezier, hasInfiniteLoop } =
    extractCssAnimationsAndTransitions(blueprint, tokens, probe);
  const hasCssMotion = cssAnimations.length > 0;
  const controls = inferControlsFromBlueprint(blueprint);
  const hasPrimaryInteractiveControls = controls.some(
    (ctrl) => ctrl && PRIMARY_INTERACTIVE_CONTROL_KINDS.has(ctrl.kind),
  );

  const archetype = mapMaterialHintToArchetype(
    material?.materialHint,
    targetShaders,
    material,
    hasCssMotion,
    hasPrimaryInteractiveControls,
  );

  const rootRect = blueprint?.root?.rect || { width: 320, height: 200 };
  const width = Math.round(clamp(rootRect.width, 16, 4096, 320));
  const height = Math.round(clamp(rootRect.height, 16, 4096, 200));
  const rootStyles = blueprint?.root?.styles || {};
  const parsedRadius = parseBorderRadiusPx(rootStyles.borderRadius, width, height);
  const rootName = slugify(blueprint?.root?.selector || blueprint?.title || archetype, 28);

  const primaryText = (blueprint?.elements || []).find((e) => e.text && e.text.length >= 2);
  const secondaryText = (blueprint?.elements || []).find(
    (e) => e.text && e.text !== primaryText?.text && e.text.length >= 2,
  );

  // Measure palette strictly from extracted colors — NEVER pad monochrome/minimalist palettes with fake neon.
  const measuredColors = [
    tokens?.pageBackground,
    ...(tokens?.backgrounds || []).map((b) => b.value),
    ...(tokens?.textColors || []).map((c) => c.value),
  ]
    .map((c) => rgbToHex(c))
    .filter((c) => c && /^#[0-9a-f]{6}$/i.test(c));
  const uniquePalette = [...new Set(measuredColors)].slice(0, 6);

  const samples = forensics?.targetUniformSamples || forensics?.uniformSamples || {};
  const numSample = (key) => {
    const v = samples[key];
    return typeof v === 'number' && Number.isFinite(v) ? v : null;
  };
  const vec3Sample = (key) => {
    const v = samples[key];
    return Array.isArray(v) && v.length >= 3 && v.slice(0, 3).every((n) => Number.isFinite(Number(n)))
      ? v.slice(0, 3).map((n) => Number(n))
      : null;
  };
  const flatMeasuredUniforms = {};
  for (const [k, v] of Object.entries(samples)) {
    if (!k.includes(':') && (typeof v === 'number' || Array.isArray(v))) {
      flatMeasuredUniforms[k] = v;
    }
  }
  const iridescenceVal =
    numSample('uIridescence') !== null
      ? numSample('uIridescence')
      : material?.materialHint === 'liquid-metal-iridescent'
        ? 0.5
        : 0.0;

  const targetSvgFilters = getTargetScopedSvgFilters(blueprint, material);
  const hasTargetShader = targetShaders.some((s) => s.kind === 'fragment');

  const passes = [];
  if (targetRenderGraph?.passes?.length && SHADER_ARCHETYPES.has(archetype)) {
    const multiPass = targetRenderGraph.passes.length > 1;
    for (const p of targetRenderGraph.passes.slice(0, 6)) {
      passes.push({
        id: `pass-${p.index ?? passes.length}`,
        kind: p.fragmentFile ? 'captured-glsl' : 'archetype',
        fragmentFile: p.fragmentFile || null,
        vertexFile: p.vertexFile || null,
        inputs: p.textures || [],
        output: p.target || 'screen',
        ...(p.measuredUniforms || Object.keys(flatMeasuredUniforms).length > 0
          ? { measuredUniforms: { ...flatMeasuredUniforms, ...(p.measuredUniforms || {}) } }
          : {}),
        ...(multiPass && p.isMultiPassUnsupported ? { isMultiPassUnsupported: true } : {}),
      });
    }
  } else if (archetype === 'svg-glass' || (material?.hasSvgDisplacement && !hasTargetShader)) {
    passes.push({
      id: 'svg-refract',
      kind: 'svg-displacement',
      fragmentFile: null,
      vertexFile: null,
      inputs: [],
      output: 'screen',
    });
  } else if (hasTargetShader && SHADER_ARCHETYPES.has(archetype)) {
    const frag = targetShaders.find((s) => s.kind === 'fragment');
    const vert = targetShaders.find((s) => s.kind === 'vertex');
    passes.push({
      id: 'main',
      kind: archetype === 'captured-shader' || archetype === 'custom-shader' ? 'captured-glsl' : 'archetype',
      fragmentFile: frag?.cleanFile || frag?.file || null,
      vertexFile: vert?.cleanFile || vert?.file || null,
      inputs: [],
      output: 'screen',
    });
  } else {
    passes.push({
      id: 'main',
      kind: archetype === 'kinetic-dom' ? 'dom-motion' : DOM_ARCHETYPES.has(archetype) ? 'dom-css' : 'archetype',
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
  if (Object.keys(uniforms).length === 0 && SHADER_ARCHETYPES.has(archetype)) {
    uniforms.uTime = { binding: 'clock', rate: 1.0 };
    if (material?.pointerReactive) {
      uniforms.uPointer = { binding: 'pointer_spring', stiffness: 240, damping: 22 };
    }
  }

  const behavioral =
    probe?.behavioralEvidence && typeof probe.behavioralEvidence === 'object'
      ? probe.behavioralEvidence
      : {};
  const accordionBehavior = behavioral.accordion || probe?.accordionBehavior || null;
  for (const ctrl of controls) {
    if (!ctrl || typeof ctrl !== 'object') continue;
    if (ctrl.kind === 'accordion') {
      if (ctrl.allowMultiple === undefined && typeof accordionBehavior?.allowMultiple === 'boolean') {
        ctrl.allowMultiple = accordionBehavior.allowMultiple;
      }
      if (Array.isArray(accordionBehavior?.items) && accordionBehavior.items.length > 0) {
        const existing = Array.isArray(ctrl.items) ? ctrl.items : [];
        const merged = existing.map((it, idx) => {
          const behaviorItem =
            accordionBehavior.items.find(
              (b) => (it.id && b.id === it.id) || (it.triggerId && b.triggerId === it.triggerId),
            ) || accordionBehavior.items[idx];
          if (!behaviorItem) return it;
          return {
            ...it,
            ...(behaviorItem.content && behaviorItem.content.length > String(it.content || '').length
              ? { content: behaviorItem.content }
              : {}),
          };
        });
        ctrl.items = merged.length > 0 ? merged : accordionBehavior.items;
      }
    } else if (ctrl.kind === 'stepper' && behavioral.stepper) {
      const st = behavioral.stepper;
      if (Number.isFinite(Number(st.step)) && Number(st.step) > 0) ctrl.step = Number(st.step);
      if (st.initialValue !== null && st.initialValue !== undefined && Number.isFinite(Number(st.initialValue))) {
        ctrl.value = Number(st.initialValue);
      }
      if (st.min !== null && st.min !== undefined && Number.isFinite(Number(st.min))) ctrl.min = Number(st.min);
      if (st.max !== null && st.max !== undefined && Number.isFinite(Number(st.max))) ctrl.max = Number(st.max);
      if (st.unit) ctrl.unit = String(st.unit);
      if (st.changed !== undefined) ctrl.interactive = Boolean(st.changed);
    } else if (ctrl.kind === 'checkbox-group' && behavioral.checkboxes) {
      const cb = behavioral.checkboxes;
      // Keep blueprint's measured initial checked states authoritative; add behavioral facts only.
      if (typeof cb.labelTogglesInput === 'boolean') ctrl.labelTogglesInput = cb.labelTogglesInput;
    } else if (ctrl.kind === 'radiogroup' && behavioral.radiogroup) {
      const rg = behavioral.radiogroup;
      // Keep blueprint's measured initial activeIndex/checked states authoritative; add behavioral facts.
      if (typeof rg.selectionExclusive === 'boolean') ctrl.selectionExclusive = rg.selectionExclusive;
    } else if (ctrl.kind === 'dropdown' && behavioral.dropdown) {
      const dd = behavioral.dropdown;
      if (typeof dd.expandedBefore === 'boolean') ctrl.expanded = dd.expandedBefore;
      if (typeof dd.toggled === 'boolean') ctrl.toggled = dd.toggled;
      if (Array.isArray(dd.items) && dd.items.length > 0) {
        const existing = Array.isArray(ctrl.items) ? ctrl.items : [];
        if (existing.length === 0) {
          ctrl.items = dd.items.map((it) => ({
            id: it?.id ?? null,
            label: String(it?.label || '').trim(),
            role: it?.role ?? null,
          }));
        } else if (dd.items.length > existing.length) {
          ctrl.items = dd.items.map((it, idx) => ({
            ...(existing[idx] || {}),
            id: existing[idx]?.id ?? it?.id ?? null,
            label: it?.label || existing[idx]?.label || '',
            role: it?.role || existing[idx]?.role || null,
          }));
        }
      }
    }
  }
  const nodes = (blueprint?.elements || []).slice(0, 60).map((e, idx) => ({
    id: String(e.id || `node-${e.index ?? idx}`),
    tag: String(e.tag || 'div'),
    role: e.role || null,
    text: String(e.text || ''),
    ariaSelected: e.ariaSelected ?? null,
    ariaPressed: e.ariaPressed ?? null,
    ariaExpanded: e.ariaExpanded ?? null,
    ariaChecked: e.ariaChecked ?? (e.checked !== undefined ? e.checked : null),
    ariaLabel: e.ariaLabel ?? null,
    href: e.href ?? null,
    inputType: e.inputType ?? null,
    domId: e.domId ?? null,
    checked: e.checked !== undefined ? Boolean(e.checked) : (e.ariaChecked ?? null),
    inputName: e.inputName ?? null,
    inputValue: e.inputValue ?? null,
    options: Array.isArray(e.options)
      ? e.options.slice(0, 100).map((opt) => ({
          value: String(opt?.value ?? ''),
          text: String(opt?.text ?? ''),
          selected: Boolean(opt?.selected),
          disabled: Boolean(opt?.disabled),
        }))
      : (e.options ?? null),
    radioGroup: e.radioGroup ?? null,
    placeholder: e.placeholder ?? null,
    disabled: Boolean(e.disabled),
    required: Boolean(e.required),
    min: e.min ?? null,
    max: e.max ?? null,
    step: e.step ?? null,
    pattern: e.pattern ?? null,
    htmlFor: e.htmlFor ?? null,
    forNodeId: e.forNodeId ?? null,
    labelNodeId: e.labelNodeId ?? null,
    hidden: Boolean(e.hidden),
    controlledById: e.controlledById ?? null,
    rect: {
      x: round(e.rect?.x ?? 0, 1),
      y: round(e.rect?.y ?? 0, 1),
      w: round(e.rect?.width ?? e.rect?.w ?? 0, 1),
      h: round(e.rect?.height ?? e.rect?.h ?? 0, 1),
    },
    styles: e.styles && typeof e.styles === 'object' ? e.styles : {},
    pseudoBefore: e.pseudoBefore || null,
    pseudoAfter: e.pseudoAfter || null,
    svgMarkup: e.svgMarkup || null,
  }));

  const svgFilters = targetSvgFilters.slice(0, 12).map((f, idx) => {
    const prims = (f.primitives || []).map((p) => (typeof p === 'string' ? p : p.tag));
    const dispPrim = (f.primitives || []).find(
      (p) => typeof p === 'object' && String(p.tag || '').toLowerCase() === 'fedisplacementmap',
    );
    const dispScale = dispPrim ? Number(dispPrim.attrs?.scale) : null;
    return {
      id: String(f.id || `svg-filter-${idx}`),
      displacementScale: Number.isFinite(dispScale) ? dispScale : null,
      hasFeImage: prims.some((t) => String(t).toLowerCase() === 'feimage'),
      primitives: prims,
      markup: String(f.outerHTML || f.markup || '').slice(0, 12000),
    };
  });

  const renderMode =
    archetype === 'svg-glass'
      ? 'svg-displacement'
      : DOM_ARCHETYPES.has(archetype)
        ? 'dom'
        : archetype === 'holo-card-3d' && !hasTargetShader
          ? 'dom'
          : 'webgl2';

  const stratDefaults = defaultStrategyForArchetype(archetype, renderMode);
  const limitations = [];
  if (passes.length > 1) limitations.push(`Multi-pass WebGL pipeline (${passes.length} passes) may need manual FBO wiring.`);
  if (material?.hasWebGPU) limitations.push('Source uses WebGPU; emitted component targets WebGL2/DOM.');

  const pointerEffectEvidence =
    behavioral.pointerEffect && typeof behavioral.pointerEffect === 'object'
      ? behavioral.pointerEffect
      : probe?.pointerEffect && typeof probe.pointerEffect === 'object'
        ? probe.pointerEffect
        : null;
  const pointerEffectRaw = pointerEffectEvidence?.effect || pointerEffectEvidence?.pointerEffect;
  const pointerEffect = ['tilt', 'magnetic', 'none'].includes(pointerEffectRaw)
    ? pointerEffectRaw
    : 'none';
  const measuredTiltDegrees =
    pointerEffect === 'tilt' && Number.isFinite(Number(pointerEffectEvidence?.tiltDegrees))
      ? Math.max(0, Number(pointerEffectEvidence.tiltDegrees))
      : null;
  const magnetRangeRaw = pointerEffectEvidence?.magnetRangePx || {};
  const magnetRangePx = {
    x: Math.max(0, Number(magnetRangeRaw.x) || 0),
    y: Math.max(0, Number(magnetRangeRaw.y) || 0),
  };
  const magnetStrength =
    pointerEffect === 'magnetic'
      ? Math.max(0.05, Math.min(1, round(Math.max(magnetRangePx.x, magnetRangePx.y) / 16, 2)))
      : undefined;

  const provenance = {
    'geometry.size': rootRect.width && rootRect.height ? 'measured' : 'default',
    'geometry.radius': parsedRadius !== null ? 'measured' : 'default',
    'structure.nodes': nodes.length > 0 ? 'measured' : 'default',
    'structure.controls': controls.length > 0 ? 'measured' : 'default',
    'optics.palette': uniquePalette.length > 0 ? 'measured' : 'default',
    'optics.tint': vec3Sample('uTint') ? 'measured' : 'default',
    'optics.refraction': numSample('uRefraction') !== null ? 'measured' : 'default',
    'optics.dispersion': numSample('uDispersion') !== null ? 'measured' : 'default',
    'optics.metalness': numSample('uMetalness') !== null ? 'measured' : 'default',
    'optics.iridescence': numSample('uIridescence') !== null ? 'measured' : iridescenceVal > 0 ? 'inferred' : 'default',
    'optics.rippleScale': numSample('uRippleScale') !== null ? 'measured' : 'default',
    'optics.speed': numSample('uSpeed') !== null ? 'measured' : 'default',
    'optics.svgDisplacementScale': material?.displacementScales?.length ? 'measured' : 'default',
    'kinematics.durationS': measuredDurationS !== null ? 'measured' : 'default',
    'kinematics.bezier': measuredBezier !== null ? 'measured' : 'default',
    'kinematics.cssAnimations': cssAnimations.length > 0 ? 'measured' : 'default',
    'kinematics.pointerReactive': probe ? 'measured' : 'default',
    'kinematics.pointerEffect': pointerEffectEvidence ? 'measured' : 'default',
  };

  return createDefaultIr({
    name: rootName,
    source: {
      kind: 'url',
      ref: forensics?.url || '',
      selector: forensics?.selector || blueprint?.root?.selector || null,
    },
    strategy: {
      ...stratDefaults,
      renderMode,
      requiresAgentRefinement: limitations.length > 0 || archetype === 'custom',
      limitations,
    },
    archetype,
    provenance,
    geometry: {
      width,
      height,
      radius: parsedRadius ?? round(Math.min(28, Math.min(width, height) * 0.16), 1),
      borderRadiusCss: String(rootStyles.borderRadius || (parsedRadius !== null ? `${parsedRadius}px` : '0px')),
      squircleN: 2.0,
      bevelWidth: round(Math.min(24, Math.min(width, height) * 0.14), 1),
    },
    structure: {
      rootTag: blueprint?.root?.tag || 'div',
      role: blueprint?.root?.role || null,
      ariaLabel: blueprint?.root?.ariaLabel || null,
      layout: {
        display: rootStyles.display || 'flex',
        flexDirection: rootStyles.flexDirection || 'column',
        alignItems: rootStyles.alignItems || 'stretch',
        justifyContent: rootStyles.justifyContent || 'flex-start',
        gap: rootStyles.gap || '0px',
        padding: rootStyles.padding || '0px',
        gridTemplateColumns: rootStyles.gridTemplateColumns || 'none',
        position: rootStyles.position || 'relative',
      },
      controls,
      nodes,
      states: probe?.states || blueprint?.states || {},
      svgFilters,
      rootPseudoBefore: blueprint?.root?.pseudoBefore || null,
      rootPseudoAfter: blueprint?.root?.pseudoAfter || null,
    },
    optics: {
      renderMode,
      refraction: numSample('uRefraction') ?? 0.045,
      dispersion: numSample('uDispersion') ?? 0.18,
      bevelExponent: numSample('uBevelExp') ?? 1.6,
      fresnelPower: numSample('uFresnelPower') ?? 3.0,
      rimIntensity: numSample('uRimIntensity') ?? 0.45,
      ...(vec3Sample('uTint') ? { tint: vec3Sample('uTint') } : {}),
      metalness: numSample('uMetalness') ?? 1.0,
      iridescence: iridescenceVal,
      rippleScale: numSample('uRippleScale') ?? 4.5,
      speed: numSample('uSpeed') ?? 1.0,
      darkHorizon: numSample('uDarkHorizon') ?? 0.82,
      keyAngle: numSample('uKeyAngle') ?? 0.72,
      keySharpness: numSample('uKeySharpness') ?? 7.5,
      contrast: numSample('uContrast') ?? 1.0,
      svgDisplacementScale: material?.displacementScales?.[0] ?? svgFilters[0]?.displacementScale ?? 28,
      palette: uniquePalette,
    },
    kinematics: {
      motionType: cssAnimations.length > 0 ? 'css-keyframe' : measuredDurationS !== null ? 'css-transition' : 'static',
      bezier: measuredBezier || [0.22, 1.0, 0.36, 1.0],
      durationS: measuredDurationS ?? 0.45,
      pointerReactive: Boolean(material?.pointerReactive) || pointerEffect !== 'none',
      pointerEffect,
      draggable: Boolean(material?.draggable),
      tiltDegrees:
        measuredTiltDegrees !== null
          ? measuredTiltDegrees
          : pointerEffectEvidence
            ? 0
            : probe?.pointerSweep?.some((p) => p.transformVaries)
              ? 10
              : 6,
      tiltDirX: Number(pointerEffectEvidence?.tiltDirX) || 0,
      tiltDirY: Number(pointerEffectEvidence?.tiltDirY) || 0,
      magnetRangePx,
      magnetDirX: Number(pointerEffectEvidence?.magnetDirX) || 0,
      magnetDirY: Number(pointerEffectEvidence?.magnetDirY) || 0,
      ...(magnetStrength !== undefined ? { magnetStrength } : {}),
      loop: hasInfiniteLoop,
      cssAnimations,
    },
    passes,
    uniforms,
    domSlots: {
      title: primaryText?.text?.slice(0, 60) || '',
      subtitle: secondaryText?.text?.slice(0, 90) || '',
      background: tokens?.pageBackground || '#0b1020',
      backgroundImage: sanitizeCssBackgroundImage(tokens?.pageBackgroundImage ?? blueprint?.pageBackgroundImage),
      surfaceBg: rootStyles.backgroundColor || tokens?.backgrounds?.[0]?.value || 'rgba(255,255,255,0.08)',
      surfaceBackgroundImage: sanitizeCssBackgroundImage(rootStyles.backgroundImage),
      backdropFilter: sanitizeCssBackdropFilter(rootStyles.backdropFilter),
      textColor: rootStyles.color || tokens?.textColors?.[0]?.value || '#f8fafc',
      mutedTextColor: tokens?.textColors?.[1]?.value || 'rgba(248,250,252,0.72)',
      accentColor: tokens?.backgrounds?.[1]?.value || uniquePalette[1] || '',
      fontFamily: tokens?.typography?.[0]?.fontFamily || rootStyles.fontFamily || 'Inter, system-ui, sans-serif',
      fontSize: tokens?.typography?.[0]?.fontSize || rootStyles.fontSize || '14px',
      fontWeight: tokens?.typography?.[0]?.fontWeight || rootStyles.fontWeight || '500',
      border: rootStyles.border || 'none',
      boxShadow: rootStyles.boxShadow || 'none',
      elements: nodes.slice(0, 12).map((e) => ({
        tag: e.tag,
        text: e.text || '',
        rect: e.rect,
      })),
    },
  });
}

export function formatIrSummary(ir) {
  const g = ir.geometry || {};
  const o = ir.optics || {};
  const k = ir.kinematics || {};
  const s = ir.strategy || {};
  const st = ir.structure || {};

  const srcExtra =
    ir.source?.kind === 'video' && ir.source?.durationSec
      ? ` | ${ir.source.fps || '?'}fps ${ir.source.frameCount || '?'}f ${ir.source.durationSec}s`
      : '';

  const lines = [
    `# Component IR v${ir.version} — ${ir.name} (${ir.archetype})`,
    `Source: ${ir.source?.kind || 'unknown'} | ${ir.source?.ref || 'n/a'}${ir.source?.selector ? ` (${ir.source.selector})` : ''}${srcExtra}`,
    `Strategy: ${s.primary || 'unknown'} | renderMode=${s.renderMode || o.renderMode || 'dom'} | conf=${s.confidence ?? 'n/a'}${s.requiresAgentRefinement ? ' | needs-refinement' : ''}`,
    `  rationale: ${s.rationale || 'n/a'}`,
  ];

  // Provenance highlights
  const provEntries = Object.entries(ir.provenance || {});
  if (provEntries.length) {
    const byTag = { measured: [], autotuned: [], inferred: [], default: [] };
    for (const [key, tag] of provEntries) {
      if (byTag[tag]) byTag[tag].push(key);
    }
    const parts = [];
    if (byTag.measured.length) parts.push(`measured(${byTag.measured.length}): ${byTag.measured.slice(0, 5).join(', ')}`);
    if (byTag.autotuned.length) parts.push(`autotuned(${byTag.autotuned.length}): ${byTag.autotuned.slice(0, 4).join(', ')}`);
    if (byTag.inferred.length) parts.push(`inferred(${byTag.inferred.length}): ${byTag.inferred.slice(0, 3).join(', ')}`);
    if (parts.length) lines.push(`Provenance: ${parts.join(' | ')}`);
  }

  lines.push(
    `Geometry: ${g.width}x${g.height}px | radius=${g.radius}px (${g.borderRadiusCss || `${g.radius}px`}) | squircleN=${g.squircleN} | bevel=${g.bevelWidth}px | metaball=${Boolean(g.metaball)}`,
  );

  // Structure & controls
  const controlsDesc = (st.controls || []).map((c) => `${c.kind}(${(c.labels || []).length})`).join(', ');
  const stateKeys = Object.keys(st.states || {}).filter((key) => st.states[key] && Object.keys(st.states[key]).length > 0);
  const rootPseudos = [st.rootPseudoBefore ? '::before' : '', st.rootPseudoAfter ? '::after' : ''].filter(Boolean);
  lines.push(
    `Structure: <${st.rootTag || 'div'}>${st.role ? `[role=${st.role}]` : ''} | display=${st.layout?.display || 'flex'} | nodes=${(st.nodes || []).length} | controls=${controlsDesc || 'none'} | states=${stateKeys.join(',') || 'none'} | svgFilters=${(st.svgFilters || []).length}${rootPseudos.length ? ` | rootPseudo=${rootPseudos.join(',')}` : ''}`,
  );

  lines.push(
    `Passes: ${(ir.passes || []).map((p) => `${p.id}[${p.kind}]->${p.output}`).join(' -> ')}`,
  );

  if (SHADER_ARCHETYPES.has(ir.archetype) || s.renderMode === 'webgl2' || s.renderMode === 'svg-displacement') {
    lines.push(
      `Optics: refract=${o.refraction} disp=${o.dispersion} fresnel=${o.fresnelPower} rim=${o.rimIntensity} metal=${o.metalness} irid=${o.iridescence} speed=${o.speed} svgScale=${o.svgDisplacementScale}`,
    );
    lines.push(
      `  tint=${rgbNormToHex(o.tint)} | palette=${(o.palette || []).length ? o.palette.join(', ') : '(none)'}`,
    );
  } else {
    lines.push(
      `Palette: ${(o.palette || []).length ? o.palette.join(', ') : '(none measured)'}`,
    );
  }

  const fitInfo = k.r2 != null ? ` r2=${k.r2}` : '';
  const rmseInfo = k.rmsePx != null ? ` rmse=${k.rmsePx}px` : '';
  const springExtra = k.zeta != null ? ` zeta=${k.zeta} omega=${k.omega}` : '';
  lines.push(
    `Kinematics: type=${k.motionType} dur=${k.durationS}s bezier=${JSON.stringify(k.bezier)} stiff=${k.stiffness} damp=${k.damping}${springExtra}${fitInfo}${rmseInfo}`,
  );
  lines.push(
    `  pointer=${k.pointerReactive} drag=${k.draggable} loop=${Boolean(k.loop)} phases=${(k.phases || []).length} trajectories=${(k.trajectories || []).length} cssAnims=${(k.cssAnimations || []).length}`,
  );

  if (Array.isArray(k.trajectories) && k.trajectories.length > 0) {
    for (const tr of k.trajectories.slice(0, 4)) {
      const kfCount = (tr.keyframes || []).length;
      lines.push(
        `  traj[${tr.id}]: ${tr.label || tr.shape} ${tr.width}x${tr.height} (${tr.startX},${tr.startY})->(${tr.endX},${tr.endY}) kfs=${kfCount}${tr.fit?.model ? ` fit=${tr.fit.model}(r2=${tr.fit.r2})` : ''}`,
      );
    }
  }

  const uEntries = Object.entries(ir.uniforms || {});
  if (uEntries.length) {
    lines.push(`Uniforms (${uEntries.length}):`);
    for (const [name, u] of uEntries.slice(0, 6)) {
      lines.push(
        `  - ${name}: ${u.binding}${u.rate !== undefined ? ` rate=${u.rate}` : ''}${u.value !== undefined ? ` val=${JSON.stringify(u.value)}` : ''}`,
      );
    }
  }

  if (
    ir.domSlots?.title ||
    ir.domSlots?.subtitle ||
    ir.domSlots?.backgroundImage ||
    ir.domSlots?.surfaceBackgroundImage ||
    ir.domSlots?.backdropFilter
  ) {
    const extra = [
      ir.domSlots.backgroundImage ? 'bgImg=yes' : '',
      ir.domSlots.surfaceBackgroundImage ? 'surfaceImg=yes' : '',
      ir.domSlots.backdropFilter ? `backdrop=${ir.domSlots.backdropFilter.slice(0, 40)}` : '',
    ]
      .filter(Boolean)
      .join(' | ');
    lines.push(
      `DOM Slots: title="${ir.domSlots.title || ''}" | subtitle="${ir.domSlots.subtitle || ''}" | bg=${ir.domSlots.background}${extra ? ` | ${extra}` : ''}`,
    );
  }

  if (Array.isArray(s.limitations) && s.limitations.length > 0) {
    lines.push(`Limitations: ${s.limitations.join('; ')}`);
  }

  if (ir.autotune?.ran) {
    lines.push(
      `Autotune: kept=${Boolean(ir.autotune.keptResult)} | loss ${ir.autotune.lossBefore} -> ${ir.autotune.lossAfter} (${ir.autotune.evals} evals in ${ir.autotune.elapsedMs}ms)${ir.autotune.reason ? ` | ${ir.autotune.reason}` : ''}`,
    );
  } else {
    lines.push(`Autotune: not run`);
  }

  const propNames = (ir.props || []).map((p) => (typeof p === 'string' ? p : p?.name || 'prop'));
  lines.push(`Props: ${propNames.join(', ')}`);

  return lines.slice(0, 65).join('\n');
}
