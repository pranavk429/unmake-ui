# Shader Archetypes & Component IR Reference (v2.0)

`unmake-ui` v2.0 compiles a unified `.uui/component.ir.json` into zero-boilerplate component code across 6 built-in optical/shader archetypes (plus `custom-shader` for captured site GLSL/WGSL).

## 1. The 6 Built-In Archetypes

| Archetype | Use When | Key Tunable IR Fields (`optics` / `geometry`) |
|---|---|---|
| `liquid-glass` | Curved glass lens, squircle bevel refraction, RGB chromatic dispersion, metaball droplets, or SVG `feDisplacementMap` DOM refraction | `refraction`, `dispersion`, `bevelWidth`, `bevelExponent`, `radius`, `squircleN`, `fresnelPower`, `rimIntensity`, `svgDisplacementScale`, `renderMode` (`webgl2` \| `svg-displacement`) |
| `liquid-metal` | Chrome, mercury, brushed metal, holographic liquid foil with dark studio horizon bands and fluid FBM ripples | `metalness`, `iridescence`, `rippleScale`, `speed`, `darkHorizon`, `keyAngle`, `keySharpness`, `contrast`, `tint` |
| `fluid-sim` | Interactive dye advection, curl-noise fluid ribbons, pointer velocity splats (Stripe/Lusion/Raycast style) | `speed`, `curl`, `viscosity`, `rippleScale`, `bloom`, `palette[4]` |
| `aurora-mesh` | Volumetric mesh gradients, glowing aurora cards, noisy ambient shader backdrops | `speed`, `bloom`, `grain`, `palette[4]`, `radius`, `squircleN` |
| `holo-card-3d` | Perspective-tilting holographic trading/hero cards with diffraction sheen and micro-glitter | `tiltDegrees`, `iridescence`, `glitter`, `rimIntensity`, `palette[4]` |
| `kinetic-dom` | Spring-driven DOM/CSS widgets, magnetic pills, FLIP tabs, gooey thresholds, 3D hover cards | `stiffness`, `damping`, `bezier`, `durationS`, `tiltDegrees`, `magnetStrength`, `domSlots` |

## 2. Custom Captured Shaders (`custom-shader`)

When `capture-url.mjs` captures a bespoke site shader:
1. Run `node "$SCRIPTS/inspect.mjs" graph` to see the live Render-Pass DAG and Uniform Causality Table (`clock`, `pointer_reactive`, `hover_reactive`, `const`).
2. Read the de-bloated `.clean.glsl` file (`inspect.mjs shaders`) instead of raw Three.js/Webpack output.
3. Point `passes[0].kind = "captured-glsl"` and `passes[0].fragmentFile = "url/shaders/shader-02.clean.frag.glsl"` in `.uui/component.ir.json`, then run `emit.mjs`.

## 3. Single-Source Transpilation Matrix

`emit.mjs` compiles `.uui/component.ir.json` cleanly without hand-writing WebGL boilerplate:
- **Web (Chromium pixel-verified)**: `react` (`.tsx`), `html` (`.mjs`), `framer` (`.tsx` + `addPropertyControls`), `vue` (`.vue`), `svelte` (`.svelte`)
- **Mobile (shader math transpiled from verified WebGL preview)**: `swiftui` (`.metal` + `View.swift`), `rn-skia` (SkSL `.tsx`), `flutter` (`shaders/*.frag` + `.dart`)
- Every target also emits a standalone `preview.html` pre-wired with `[data-uui-target]`, `window.renderAt(t, params)`, `ResizeObserver`, DPR clamp `<= 2`, and `prefers-reduced-motion`.
