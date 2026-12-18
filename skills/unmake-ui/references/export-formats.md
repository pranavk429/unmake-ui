# Export Formats & Plug-and-Play Contract

Every generated component must be self-contained, leak zero global CSS, avoid external image/font hotlinks, and expose ergonomic customization props matching the material/interaction class.

## Verification Scope by Platform

- **Web targets** (React + TypeScript + Tailwind, HTML/CSS/JS, Framer Code Component, Vue, Svelte): **pixel- and interaction-verified live in Chromium** via `verify.mjs` (`window.renderAt(t, params)` + hover/press/sweep/drag/reduced-motion audit).
- **Mobile targets** (SwiftUI + `.metal`, React Native + Skia/Reanimated, Flutter `FragmentProgram`): **translated directly from the verified shader math, optical uniforms, and spring parameters**. First verify the optical/physics model in a local WebGL preview with `verify.mjs`, then emit clean native code and state explicitly in the final report that on-device simulator verification was not run in Chromium.

## Standard Plug-and-Play Props / Knobs

Expose sensible defaults derived from the measured reference:
- **Liquid Glass**: `refraction`, `dispersion`, `bevel`, `radius`, `tint`, `interactive`, `children`
- **Liquid Metal / Chrome / Foil**: `metalness`, `iridescence`, `speed`, `rippleScale`, `tint`, `interactive`, `children`
- **Interactive UI / Kinematics**: `stiffness`, `damping`, `tiltDegrees` / `magnetStrength`, `activeIndex` / `onChange`, `reducedMotion`, `className`

## Target Templates

### 1. React + TypeScript + Tailwind (Default)
- Single `.tsx` module with exported `interface <Name>Props`, named + default export, strict TypeScript (`no any`).
- Scope WebGL lifecycle cleanly in `useEffect` (resize observer, `devicePixelRatio` clamped to `<= 2`, `gl.deleteProgram` / `cancelAnimationFrame` cleanup).
- Inline SVG filters use `React.useId()` so multiple instances on one page never collide on `#filter-id`.

### 2. Plain HTML / CSS / JS (ESM)
- Export a custom element or factory (`export function mount<Name>(el, options)`) returning `{ update(nextOptions), renderAt(t, params), destroy() }`.
- Scope CSS inside Shadow DOM or a unique `[data-uui-<name>]` prefix.

### 3. Framer Code Component (`addPropertyControls`)
- Export a React component plus `addPropertyControls(Component, { ... })` from `"framer"`:
  ```tsx
  import { addPropertyControls, ControlType } from "framer";

  addPropertyControls(LiquidGlassCard, {
    refraction: { type: ControlType.Number, title: "Refraction", defaultValue: 0.045, min: 0, max: 0.15, step: 0.005 },
    dispersion: { type: ControlType.Number, title: "Dispersion", defaultValue: 0.18, min: 0, max: 0.5, step: 0.01 },
    tint: { type: ControlType.Color, title: "Tint", defaultValue: "#ebf5ff" },
    speed: { type: ControlType.Number, title: "Speed", defaultValue: 1, min: 0, max: 3, step: 0.1 },
  });
  ```
- Avoid browser-only globals at module top-level so Framer SSR / canvas preview renders cleanly.

### 4. Vue 3 (`<script setup lang="ts">`)
- Single-file component `.vue` with `withDefaults(defineProps<Props>(), { ... })`, `<style scoped>`, `onMounted` / `onBeforeUnmount` cleanup, and unique filter IDs via a module counter.

### 5. Svelte 5 (`$props()`)
- Single `.svelte` file using `let { refraction = 0.045, dispersion = 0.18, tint = '#ebf5ff', children }: Props = $props();`, `$effect` for WebGL/RAF teardown, and component-scoped `<style>`.

### 6. SwiftUI + `.metal` Shader
- Output two paired files: `<Name>.metal` (`[[ stitchable ]] half4 ...` using `#include <SwiftUI/SwiftUI_Metal.h>`) and `<Name>View.swift` using `.layerEffect(ShaderLibrary.<fn>(...), maxSampleOffset: CGSize(width: 48, height: 48))` or `.colorEffect(...)` + `TimelineView(.animation)` (paused when `accessibilityReduceMotion` is true) + `.spring(response:dampingFraction:)`.

### 7. React Native + Skia (`@shopify/react-native-skia`) + Reanimated
- Compile SkSL once via `Skia.RuntimeEffect.Make(SHADER_SOURCE)`.
- Drive uniforms (`iTime`, `uPointer`, `uPointerVel`, `uRefraction`, `uDispersion`) from Reanimated `useSharedValue` + `useDerivedValue` (`withSpring(target, { stiffness, damping, mass: 1 })`) inside `<Canvas><Fill><Shader source={effect} uniforms={uniforms} /></Fill></Canvas>`.

### 8. Flutter `FragmentProgram`
- Output `shaders/<name>.frag` (`#include <flutter/runtime_effect.glsl>`, `out vec4 fragColor;`) plus `<name>.dart` loading `FragmentProgram.fromAsset('shaders/<name>.frag')`, painting inside a `CustomPainter` with `paint.shader = shader`, and driving motion with `AnimationController` + `SpringSimulation(SpringDescription(mass: 1, stiffness: ..., damping: ...))`.
