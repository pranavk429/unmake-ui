# Motion, Springs, Trajectories & Interactive Kinematics (v3.0)

Use measured motion data (`inspect.mjs curves` and `inspect.mjs motion`) instead of arbitrary CSS `ease-in-out`.

## 1. Multi-Object Trajectories, Phase Segmentation & Loop Detection

`analyze-video.py` uses streaming float32 decoding, adaptive foreground segmentation, connected-component detection, and Hungarian matching (`scipy.optimize.linear_sum_assignment`) to track one or more moving UI objects cleanly across frames:

- **Per-phase segmentation**: Splits each clip into `idle`, `active`, and `settling` phases so pre-roll or post-roll stillness never biases curve fits.
- **Per-channel BIC-ranked fitting**: Fits candidate curves (`underdamped`, `critical`, `overdamped`, `cubic_bezier`, `oscillation`, `exponential`, `linear`, `quadratic`) independently across `cx`, `cy`, `bbox_w`, `bbox_h`, and `luma`, weighting by motion amplitude.
- **Loop detection (`kinematics.loop`)**: Detects cyclical / repeating animations so the emitted component loops cleanly instead of playing once and freezing.
- **Native-resolution reference frames & crops (`--roi`, `--analysis-max-dim`)**: Reference frames saved for verification always use the exact native media resolution—or, when `--roi x,y,w,h` is passed in native display pixels, the exact ROI crop (`w x h`) with ROI-local coordinates. Internal analysis buffers may be downscaled to `--analysis-max-dim` (default 960) for bounded RAM, but every measured geometry, trajectory, and optical value is mapped back to native/ROI coordinates so emitted `geometry` and reference frames agree with zero `sizeMismatch` on large (e.g. 1920×1080), cropped, and portrait (e.g. 720×1280) recordings. Display rotation metadata is honored.
- **VFR & short-GIF timing**: Non-uniform timestamps in variable-frame-rate MP4/MOV/WebM recordings are preserved from real frame pts (not assumed constant FPS), and 1–3 frame GIFs are handled without crashing.
- **General rotational / spinner detection**: A polar angular-profile + circular cross-correlation detector finds rotation even for arcs, rotating spokes, or an orbiting head inside a static ring (not just global translating blobs), emits `rotationalMotion` metadata plus `rotationDeg` keyframes and `spinner-arc` shape, and marks the loop so emitted spinners rotate continuously with `renderAt(t)`.
- **Multi-object `kinematics.trajectories` & sampled keyframe spline fallback**: Each tracked object records `{ id, label, color, shape, width, height, borderRadius, startX, startY, endX, endY, keyframes: [{ t, x, y, w, h, opacity, scale, rotationDeg }], fit }`. When a single analytical spring or cubic-bezier cannot accurately explain complex, multi-phase, or curved 2D paths (low `R^2` or high `rmsePx`), interpolate directly through the measured `keyframes` spline (linear or Catmull-Rom between adjacent timestamps `t`) rather than forcing a bad spring fit.

## 2. Converting Fitted Curves to Code

### Underdamped & Critical Springs
From fitted angular frequency `omega` (rad/s) and damping ratio `zeta` (`0 < zeta < 1` for underdamped, `zeta = 1` for critical):
- **React / Framer Motion / Reanimated (`mass = 1`)**:
  - `stiffness = omega * omega`
  - `damping = 2 * zeta * omega`
- **SwiftUI `.spring(response:dampingFraction:)`**:
  - `response = (2 * pi) / omega`
  - `dampingFraction = zeta`
- **Flutter `SpringDescription`**:
  - `SpringDescription(mass: 1.0, stiffness: omega * omega, damping: 2 * zeta * omega)`

### Cubic-Bezier Easing
- Direct mapping from `cubic_bezier` params `(x1, y1, x2, y2)` and `duration_s`:
  - CSS: `transition: transform <duration_ms>ms cubic-bezier(x1, y1, x2, y2);`
  - Framer Motion: `transition={{ duration: duration_s, ease: [x1, y1, x2, y2] }}`
  - SwiftUI: `.timingCurve(x1, y1, x2, y2, duration: duration_s)`

## 3. Interruptible Spring Integrator (Zero External Dependencies)

For vanilla JS/TS, Canvas, or WebGL uniforms, use a semi-implicit Euler spring with velocity preservation on retargeting so clicking or hovering mid-flight never snaps:

```ts
export interface SpringState {
  value: number;
  velocity: number;
  target: number;
}

export function stepSpring(
  state: SpringState,
  dt: number,
  stiffness = 260,
  damping = 22,
  mass = 1,
): SpringState {
  const clampedDt = Math.min(dt, 1 / 30);
  const force = -stiffness * (state.value - state.target) - damping * state.velocity;
  const accel = force / mass;
  const velocity = state.velocity + accel * clampedDt;
  const value = state.value + velocity * clampedDt;
  return { value, velocity, target: state.target };
}
```

## 4. Pointer-Driven Kinematics

- **3D Tilt**: Map pointer offset `(nx, ny)` in `[-0.5, 0.5]` to `rotateX(-ny * maxTiltDeg)` and `rotateY(nx * maxTiltDeg)` with `perspective(900px)` and specular glare position `--mx`/`--my`. Smooth with a spring (`stiffness: 240, damping: 24`).
- **Magnetic Pull**: Translate interactive pill/button by `(dx * strength, dy * strength)` (typically `strength = 0.25..0.4`) while hovered, snapping back with an underdamped spring (`stiffness: 320, damping: 20`) on `pointerleave`.
- **Pointer-Velocity Ripples**: Compute instantaneous velocity `(dx / dt, dy / dt)`, clamp magnitude, and feed exponentially damped `(vx, vy)` into shader uniform `uPointerVel` so motion decays organically after the pointer stops.

## 5. Layout & Gooey Transitions

- **FLIP (First, Last, Invert, Play)**: Measure `getBoundingClientRect()` before state toggle, apply final state, invert via `transform: translate(dx, dy) scale(sx, sy)`, then animate transform to identity on the next frame (or use Framer Motion `layoutId` / SwiftUI `matchedGeometryEffect`).
- **Gooey SVG Threshold**: Wrap moving pills in a uniquely scoped `<filter>` (`React.useId()`) with `<feGaussianBlur stdDeviation="10" result="blur" />` followed by `<feColorMatrix mode="matrix" values="1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 22 -9" result="goo" />` and `<feComposite in="SourceGraphic" in2="goo" operator="atop" />`. Keep crisp text on a sibling layer above the blurred alpha mask.
- **Scroll-Scrubbed Motion**: Normalize scroll progress `p = clamp((scrollY - startY) / (endY - startY), 0, 1)` and drive transforms/uniforms directly from `p` (never fire one-shot CSS keyframes when the reference is scrubbed).

## 6. Real `prefers-reduced-motion: reduce` Pause Behavior

Checking `window.matchMedia('(prefers-reduced-motion: reduce)')` is not enough on its own—v3 `verify.mjs` actively captures multiple frames over ~350ms in a reduced-motion browser context and fails the build if pixels or bounding boxes keep drifting:

- **JS / RAF / WebGL**: Stop advancing `uTime` / `progress` (render a clean static resting frame at `t = 0` or settled end state) and cancel or skip `requestAnimationFrame` loops when reduced motion is active, while still reacting cleanly to explicit `window.renderAt(t)` verification seeks.
- **CSS animations**: Include `@media (prefers-reduced-motion: reduce)` rules setting `animation: none !important; transition-duration: 0.01ms !important;` on animated elements.
- **Native targets**: Gate clocks with `@Environment(\.accessibilityReduceMotion)` in SwiftUI (`TimelineView(.animation(paused: reduceMotion))`), `useReducedMotion()` in React Native Reanimated, and `MediaQuery.disableAnimationsOf(context)` in Flutter.
- **Keyboard accessibility**: Keep all interactive controls operable via `Tab`, `Enter`, `Space`, and `ArrowLeft`/`ArrowRight`/`Home`/`End` for tabs and segmented controls.
