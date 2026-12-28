# Universal Component Reconstruction Playbook

Use this guide when a captured component does not fit neatly into a single stock archetype (e.g., a custom segmented dock with glowing indicator, a multi-part animated card, a hybrid DOM + Canvas widget, or a complex recording).

## 1. Decompose Into 5 Independent Layers

Inspect `.uui/` slices (`inspect.mjs ir`, `structure`, `style`, `layers`, `motion`, `shaders`) and break the component into five layers before writing code:

1. **Visual Structure**: Root container, child hierarchy, text labels, icons (inline SVG or clean vector shapes), borders, shadows, and z-index stacking.
2. **Layout & Geometry**: Exact dimensions (`width × height`), aspect ratio, `display` (`flex` / `grid` / `relative`), padding, gaps, corner radius or squircle exponent (`squircleN`), and stage bounds (especially for video clips where an element moves across a stage).
3. **Interactive States & Accessibility**: Measured `hover`, `focus-visible`, `active`, and `selected`/`checked` deltas (`structure.states`), ARIA roles (`tablist`/`tab`, `switch`, `button`, `slider`), and keyboard navigation (`ArrowLeft`/`ArrowRight`, `Home`/`End`, `Enter`/`Space`).
4. **Motion & Trajectories**: Single-element spring/cubic-bezier curves (`kinematics`), multi-object trajectories (`kinematics.trajectories`), CSS `@keyframes`/WAAPI timelines (`kinematics.cssAnimations`), pointer/scroll reactivity, and a clean static state under `prefers-reduced-motion: reduce`.
5. **Optical / Canvas / SVG Effects**: CSS `backdrop-filter`, SVG `<filter>` chains (`feDisplacementMap`, gooey `feGaussianBlur` + `feColorMatrix`), Canvas 2D drawing, or WebGL2 fragment shaders.

## 2. Choose the Right Rendering Layer

Always pick the simplest rendering mechanism that reproduces the real behavior without losing accessibility or crisp typography:

| Component Trait | Preferred Mechanism | Why |
|---|---|---|
| Text, buttons, tabs, menus, toggles, forms, cards | **Semantic DOM + CSS** | Native text rendering, screen-reader semantics, focus rings, and zero GPU overhead. |
| Sliding pills, spring cards, morphing layout states | **DOM + CSS/JS Motion** (or FLIP / trajectory keyframes) | Keeps DOM interactive while matching measured spring/bezier or sampled trajectories. |
| Curved refraction over live HTML behind the box | **SVG `<filter>` (`feDisplacementMap`) + DOM** | Real optical refraction over live DOM; scope filter IDs with `useId()` so multiple instances never collide. |
| 2D procedural plots, particles, trails, or waveform graphics | **Canvas 2D** | Predictable crisp 2D drawing at clamped DPR (`<= 2`) without shader compilation complexity. |
| Volumetric lighting, SDF bevels, metaballs, chrome/foil, fluid/aurora | **WebGL2 Shader** | Pixel-accurate analytical normals, dispersion, and studio reflection bands. |
| Interactive labels/controls sitting over a refractive or metallic surface | **Hybrid (WebGL2/Canvas backdrop + Semantic DOM overlay)** | Combines accurate optical material with real selectable text, buttons, and keyboard focus. |

## 3. Handle Video & Recording Uncertainty Honestly

Unlike a live DOM capture, a video or GIF only shows what happened during the recording. Respect the IR v3 `provenance` map (`measured` | `inferred` | `default` | `autotuned`) and separate facts from assumptions:

- **Measured**: Frame dimensions, stage size, palette hex values, tracked bounding-box trajectories, fitted spring/bezier parameters, FFT ripple pitch, and optical warp ratios. Keep these exact.
- **Inferred**: Semantic control type (e.g., whether a sliding pill is a `tablist` or `switch`), corner radius from blurred edges, or implied border color. Verify visually against `.uui/video/contact-sheet.png` or extracted frames.
- **Substituted**: Unseen fonts (use clean system/web-safe stacks, never external font hotlinks), unseen interactive states (hover/focus/disabled states that never occurred in the clip), and occluded backgrounds. Document every substitution explicitly in your final handoff.

### Video Stage Framing Tip
If the reference recording shows an element traveling across a larger canvas (e.g., a pill springing from left to right), keep the component's stage container at the measured `stageWidth × stageHeight` during verification so `verify.mjs` compares aligned regions without `sizeMismatch`. Expose a prop (or wrapper) so users can drop the moving control directly into their own layout afterward.

## 4. Customizing `Component.tsx` Without Breaking Verification

Because `preview.html` mounts your actual delivered `Component.tsx` (rebuilt automatically via local `esbuild` on `verify.mjs --serve`), you can freely refactor the emitted code while keeping verification working:

1. Preserve the `[data-uui-target]` attribute on the root rendered element so `verify.mjs` crops the exact target cleanly.
2. Keep `window.renderAt(t, params)` wired (handled automatically by `preview-entry.tsx` if you accept an optional `time` or `progress` prop, or expose a deterministic render hook for custom Canvas/WebGL loops).
3. Respect `prefers-reduced-motion: reduce`: freeze continuous clocks and disable looping CSS/RAF motion so the verifier's ~350ms stability check passes with zero frame drift.
4. Keep all assets self-contained (zero external image/font/CDN URLs) and keep TypeScript strict-clean (`tsc --noEmit`).

## 5. Clean Project Integration Recipes

Use `node "$SCRIPTS/detect-project.mjs"` first, then adapt the component cleanly to the detected stack:

- **Next.js App Router (`nextjs-app`)**: Add `'use client';` at line 1 of `Component.tsx` when using React hooks, `useEffect`, pointer handlers, or WebGL/Canvas. Place files in `src/components/<Name>/` (or `components/<Name>/`) and import `./Component.css` or map tokens into existing CSS modules/Tailwind utilities.
- **Next.js Pages Router (`nextjs-pages`) / Vite React (`vite-react`) / Remix**: Drop `Component.tsx` + `Component.css` into the detected components folder. Guard `window`/`matchMedia` access inside `useEffect` if SSR is enabled.
- **Astro (`astro`)**: Mount the React component inside an `.astro` page with `client:visible` or `client:load`, or use the `--target html` ESM module inside a scoped `<script>` tag.
- **Tailwind CSS v3 vs v4**: Keep the scoped `Component.css` file for complex optical rules, keyframes, or custom properties (`--uui-*`), and accept a `className` prop so callers can override spacing/layout with Tailwind utilities cleanly in both v3 and v4 without leaking global resets.
- **Plain HTML / Vanilla JS**: Emit with `--target html`, copy `Component.js` and `Component.css`, and call `mount<Name>(container, options)`. Call `instance.destroy()` when removing the node to release listeners and GPU contexts.
