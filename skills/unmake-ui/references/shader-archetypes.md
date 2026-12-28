# Shader Archetypes, IR v3 & Uniform Schema Manifest

`unmake-ui` v3.0 uses a universal Component IR (`.uui/component.ir.json`, `version: "3.0"`) that routes each component to its true rendering strategy rather than forcing every UI element into a WebGL shader.

## 1. IR v3 `strategy` & `provenance`

Every v3 IR record includes two top-level governance fields so both `emit.mjs` and the coding agent know what was actually measured versus inferred:

- **`strategy`**:
  - `primary`: `'dom-css' | 'dom-motion' | 'svg-filter' | 'canvas-2d' | 'webgl-shader' | 'hybrid' | 'custom'`
  - `renderMode`: `'dom' | 'svg-displacement' | 'canvas2d' | 'webgl2' | 'hybrid'`
  - `confidence`: `0..1` score from extraction heuristics
  - `rationale`: human-readable explanation of why this strategy was selected
  - `requiresAgentRefinement`: `true` when layout, edge states, or custom shaders need hand-finishing
  - `limitations`: explicit list of gaps (e.g., unseen states in a video, multi-pass shader caveats)
- **`provenance`**: Field-level tags (`'measured' | 'inferred' | 'default' | 'autotuned'`) so you preserve exact measured values (such as captured shader constants, layout dimensions, or palette colors) and never confuse defaults with measurements.

## 2. Archetype Routing (Non-Shader vs Shader)

### Non-Shader & Hybrid Archetypes (Skip Stock Shader Autotuner)
- `interactive-dom`: Semantic HTML/React controls (tabs, toggles, buttons, accordions, sliders, cards) with measured `structure.nodes`, `structure.controls`, `structure.states`, and ARIA keyboard support.
- `css-backdrop`: Glassmorphic or frosted DOM panels using CSS `backdrop-filter` + borders/shadows (no WebGL canvas).
- `kinetic-dom`: Video or CSS/WAAPI motion components driven by analytical springs, cubic-beziers, or multi-object `kinematics.trajectories`.
- `svg-glass`: Live DOM refraction via scoped `<svg><filter><feImage><feDisplacementMap>` normal maps with unique per-instance IDs.
- `custom`: Hybrid or bespoke components; use [universal-reconstruction.md](universal-reconstruction.md).

### The 5 Built-In WebGL2 Shader Archetypes

| Archetype | Use When | Key Tunable IR Fields (`optics` / `geometry`) |
|---|---|---|
| `liquid-glass` | Curved SDF glass lens, squircle bevel refraction, RGB chromatic dispersion, metaball droplets | `refraction`, `dispersion`, `bevelWidth`, `bevelExponent`, `radius`, `squircleN`, `fresnelPower`, `rimIntensity`, `tint`, `metaball` |
| `liquid-metal` | Chrome, mercury, brushed metal, holographic liquid foil with dark studio horizon bands and fluid FBM ripples | `metalness`, `iridescence`, `rippleScale`, `speed`, `darkHorizon`, `keyAngle`, `keySharpness`, `contrast`, `radius`, `squircleN`, `bevelWidth`, `tint` |
| `fluid-sim` | Interactive dye advection, curl-noise fluid ribbons, pointer velocity splats | `speed`, `curl`, `viscosity`, `rippleScale`, `bloom`, `palette` (measured only) |
| `aurora-mesh` | Volumetric mesh gradients, glowing aurora cards, noisy ambient shader backdrops | `speed`, `bloom`, `grain`, `palette`, `radius`, `squircleN` |
| `holo-card-3d` | Perspective-tilting holographic trading/hero cards with diffraction sheen and micro-glitter | `tiltDegrees`, `iridescence`, `glitter`, `rimIntensity`, `palette` |

## 3. Captured Site Shaders (`captured-shader`) & Constant Preservation

When `capture-url.mjs` extracts a target-scoped WebGL shader from a live site:
1. Run `node "$SCRIPTS/inspect.mjs" graph` and `node "$SCRIPTS/inspect.mjs" shaders` to review the target-scoped Render-Pass DAG, Uniform Causality Table (`clock`, `pointer_reactive`, `hover_reactive`, `const`), and de-bloated `.clean.glsl` source.
2. `passes[0]` records `kind: "captured-glsl"`, `fragmentFile` (validated inside the IR directory for path-containment safety), and `measuredUniforms` containing the captured constant values.
3. **Skip stock-archetype `autotune.mjs`:** stock autotuning only optimizes built-in archetype uniforms and automatically skips `captured-glsl` passes so measured site constants are never overwritten. If a captured shader still has explicit unknown floats, expose them via `window.renderAt(t, params)` and tune only those keys with `node "$SCRIPTS/autotune.mjs" --serve ./output --tune key:lo:hi,...`.
4. If `isMultiPassUnsupported: true` is flagged on a pass (e.g., complex ping-pong FBO pipelines), inspect `inspect.mjs graph` and implement the multi-pass FBO chain manually in `Component.tsx` or document the single-pass simplification honestly.

## 4. Uniform Schema Manifest & Accurate Target Matrix

`lib/shader-kernels.mjs` pairs every built-in GLSL ES 3.00 fragment shader with a deterministic **Uniform Schema Manifest** (`{ name, glslType, metalType, skslType, wgslType, floatCount, floatOffset, kind }`). `emit.mjs` reads this manifest so 100% of declared non-sampler uniforms are bound consistently across every shader target—no missing bindings or misaligned float indices.

| Support Tier | Targets | Verification & Runtime Status |
|---|---|---|
| **Production-Ready & Verified** | `react` (`.tsx` + `.css`), `html` (`.js` + `.css`) | Preview mounts the exact delivered code (`esbuild` bundle or direct ESM); verified in Chromium via `verify.mjs` + strict `tsc` check for React. |
| **Experimental / Source-Generated (Web)** | `framer`, `vue`, `svelte` | Manifest-bound shader or strategy-appropriate DOM/SVG/motion code generated cleanly; test in host framework runtime. |
| **Experimental / Source-Generated (Native)** | `swiftui` (`.metal` + `View.swift`), `rn-skia` (SkSL `.tsx` + Reanimated clock), `flutter` (`shaders/*.frag` + manifest `setFloat` `.dart`) | Deterministically transpiled from the Uniform Schema Manifest (or emitted as native UI scaffolds for non-shader IRs); not compiled or runtime-verified on Apple/Android/Flutter devices by `verify.mjs`. |
