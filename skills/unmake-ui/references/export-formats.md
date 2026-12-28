# Export Formats, Support Matrix & Plug-and-Play Contract

Every emitted component is self-contained, scopes its styles cleanly, avoids external CDN/font/image hotlinks, and exposes visibly effective customization props matching the component's IR v3 strategy.

## 1. Honest Support & Verification Matrix

Be transparent with users about what was actually compiled and runtime-verified versus source-generated:

| Tier | Targets | What Is Verified in v3.0 | Deliverable Notes |
|---|---|---|---|
| **Production-Verified** | `react`, `html` | Strict TypeScript compilation (`tsc --noEmit --strict` for `react`), local ESM/esbuild bundling, live Chromium mount of the **exact delivered component**, preview-consistency check, ARIA/keyboard controls, reference-compared behaviors, reduced-motion stability, zero console/network/external errors, and pixel/region diff via `verify.mjs`. | `preview.html` runs the real delivered `Component.tsx` (bundled locally via `esbuild`) or `./Component.js` directly—never a separate mock renderer. Verified for tested examples, not a guarantee for every component. |
| **Experimental — source-generated only (not runtime-verified)** | `framer`, `vue`, `svelte` | Source-generated across DOM, motion, SVG, and WebGL strategies with Uniform Schema Manifest parity; accompanied by a Chromium `preview.html` harness for visual inspection of the underlying IR/shader, but **not executed inside Framer canvas, Vue Vite, or SvelteKit runtimes** by default. | Treat as clean starting code; test inside the host framework build before shipping. |
| **Experimental — source-generated only (not runtime-verified)** | `swiftui`, `rn-skia`, `flutter` | Transpiled deterministically from the single-source Uniform Schema Manifest (`lib/shader-kernels.mjs`) for shader strategies, or emitted as native view scaffolds (tabs/cards/controls) for non-shader strategies. Marked with `// EXPERIMENTAL:` headers. **Not compiled or runtime-verified in Xcode, Android Studio, or Flutter.** | Verify the web preview in Chromium first, then compile and visually verify on a real simulator/device. |

## 2. Single-Source Preview Workbench & Packaging

- **React (`--target react`)**: Emits `<Name>.tsx`, `<Name>.css`, `Example.tsx`, `preview-entry.tsx`, `preview.bundle.js`, `preview.bundle.css`, `preview.html`, and `README.md`. Under the skill's local preview server (`verify.mjs --serve ./output`, or `static-server.mjs`, including after extracting `component.zip`), `preview-entry.tsx` is present and `esbuild` automatically rebuilds the bundle recursively whenever `<Name>.tsx`, `<Name>.css`, or imported local helpers change (zero external CDN requests). A **plain static file server** (`python3 -m http.server`, GitHub Pages, etc.) does not rebuild: it serves the prebuilt `preview.bundle.js` / `preview.bundle.css` until you run the skill's preview/verify server or rebuild manually.
- **HTML (`--target html`)**: Emits `<Name>.js` (ESM), `<Name>.css`, `preview.html`, and `README.md`. `preview.html` imports `./<Name>.js` and `./<Name>.css` directly, so edits apply on reload with any static server.
- **Live workbench (`preview.html`)**: Desktop/Mobile viewport switch, animation playback + timeline scrubber, Customize sidebar with Reset, side-by-side and split slider Compare, and a Code tab with source + **Usage** tabs. The Code tab reads current files (React/HTML) and the copyable Usage snippet reflects the current Customize settings; untouched controls inherit component source defaults rather than stale embedded values. Clicking **Copy Usage** / **Download Customized** exports the current settings. Zero external CDN calls.
- **Clean stage isolation (`?bare=1`)**: Opening `preview.html?bare=1` hides the workbench controls and renders only the bare component stage with `[data-uui-target]` for exact pixel verification.
- **Optional zip bundle (`--package`)**: Pass `--package` to `emit.mjs` to produce `component.zip` inside `--out`:
  - **React**: `<Name>.tsx`, `<Name>.css`, `Example.tsx`, `preview-entry.tsx`, `preview.bundle.js`, `preview.bundle.css`, `preview.html`, `README.md`.
  - **HTML**: `<Name>.js`, `<Name>.css`, `preview.html`, `README.md`.
  - **Experimental targets**: emitted source file(s), preview JS/CSS + `preview.html`, and `README.md`.
  - **Fresh atomic archive**: Each export builds a temporary archive, validates its exact file list, and atomically renames it over `component.zip`. Exports never merge into an old ZIP, so stale files from a previous component/target cannot leak into a new download; unrelated user files in `--out` are left untouched and temp files are cleaned up.

## 3. Standard Customization Props

Defaults come directly from measured IR values rather than hardcoded guesses, and customized values are visibly wired into the delivered output (including `accentColor`, `surfaceColor`, `textColor`, and `items`):
- **Interactive DOM (`interactive-dom`, `css-backdrop`)**: `items` / `labels`, `activeIndex` / `defaultActiveIndex`, `checked` / `defaultChecked`, `value` / `defaultValue`, `min`/`max`/`step`, `onChange`, `title`, `subtitle`, `accentColor`, `surfaceColor`, `textColor`, `className`
- **Motion / Trajectories (`kinetic-dom`)**: `stiffness`, `damping`, `duration`, `loop`, `playing`, `reducedMotion`, `accentColor`, `textColor`, `className`
- **SVG Glass (`svg-glass`)**: `displacementScale`, `radius`, `bevelWidth`, `title`, `subtitle`, `children`, `className`
- **WebGL Shaders (`liquid-glass`, `liquid-metal`, `fluid-sim`, `aurora-mesh`, `holo-card-3d`, `captured-shader`)**: strategy-appropriate optical knobs (`refraction`, `dispersion`, `bevelWidth`, `radius`, `tint`, `metalness`, `iridescence`, `speed`, `rippleScale`, `interactive`, `className`, `children`)

## 4. Target Details

### Production-Verified Targets

#### 1. React + TypeScript + CSS (`react`, Default)
- Strict TypeScript (`no any`) with exported `interface <Name>Props`, named export, and default export.
- Dedicated code paths for **Interactive DOM**, **Kinetic/Trajectory DOM**, **SVG Glass** (using `React.useId()` so multiple instances on one page never collide on `#filter-id`), and **WebGL2 / Captured Shaders** (`ResizeObserver`, DPR clamped `<= 2`, `cancelAnimationFrame` + `gl.deleteProgram` teardown, `prefers-reduced-motion` pause).
- Multiple simultaneous instances keep independent state and unique DOM IDs; minimal runtime dependencies (React only).

#### 2. Plain HTML / CSS / ESM JS (`html`)
- Exports `mount<Name>(container, options)` returning `{ update(nextOptions), renderAt(t, params), destroy() }`.
- Styles are scoped with a unique `.uui-<kebab-name>` prefix so page typography and CSS custom properties compose cleanly without leaking global resets.
- Dedicated DOM, Motion, SVG Glass (unique per-instance filter IDs), and WebGL2 implementations—never falls back to a shader canvas for ordinary controls. Multiple mounts have independent state/IDs and `destroy()` removes DOM/listeners cleanly.

### Experimental Targets — Source-Generated Only (Not Runtime-Verified)

#### 3. Framer Code Component (`framer`)
- Emits React TypeScript component plus `addPropertyControls(Component, { ... })` from `"framer"` mapped from the IR's prop schema.
- Avoids browser-only globals at module top level so SSR/canvas import stays safe. Not executed inside Framer Studio by the pipeline.

#### 4. Vue 3 (`vue`) & 5. Svelte 5 (`svelte`)
- Emits single-file `.vue` (`<script setup lang="ts">` + `<style scoped>`) or `.svelte` (`$props()` + `$effect` + scoped `<style>`) following the IR's actual strategy (DOM, motion, SVG glass, or WebGL2) with teardown hooks and unique per-instance filter IDs. Not compiled or runtime-verified in a Vue/Svelte host by the pipeline.

#### 6. SwiftUI + `.metal` (`swiftui`)
- **Shader strategies**: Transpiles the kernel via the Uniform Schema Manifest into `<Name>.metal` (`[[ stitchable ]] half4 ...`) and `<Name>View.swift` passing every non-sampler uniform in manifest order (`.float`, `.float2`, `.float3`, `.float4`) inside `TimelineView(.animation(paused: reduceMotion))`.
- **Non-shader strategies**: Emits a clean SwiftUI view scaffold (e.g., interactive tab buttons or `.ultraThinMaterial` card) without emitting an unused `.metal` file. Not compiled/verified in Xcode.

#### 7. React Native + Skia + Reanimated (`rn-skia`)
- **Shader strategies**: Transpiles to SkSL (`Skia.RuntimeEffect.Make(...)`), binds every non-sampler manifest uniform via `useDerivedValue`, and drives a real Reanimated clock (`useSharedValue` + `withRepeat(withTiming(...))`) paused when `useReducedMotion()` is true.
- **Non-shader strategies**: Emits React Native `View`/`Pressable`/`Text` scaffold with `accessibilityRole` and `accessibilityState`. Not compiled/verified on mobile devices.

#### 8. Flutter `FragmentProgram` (`flutter`)
- **Shader strategies**: Transpiles to Flutter GLSL 460 (`shaders/<kebab>.frag`) and emits `<kebab>.dart` calling `shader.setFloat(idx, ...)` for every scalar and vector component using the exact `floatOffset` layout from the Uniform Schema Manifest, driven by `AnimationController` and paused when `MediaQuery.disableAnimationsOf(context)` is true.
- **Non-shader strategies**: Emits a Flutter `StatefulWidget` / `StatelessWidget` scaffold (e.g., animated tabs or rounded container) without an unused `.frag` asset. Not compiled/verified with the Flutter SDK.
