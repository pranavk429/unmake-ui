# Motion, Springs & Interactive Kinematics Reference

Use measured motion data (`inspect.mjs curves` and `inspect.mjs motion`) instead of arbitrary CSS `ease-in-out`.

## 1. Converting Fitted Curves to Code

`analyze-video.py` ranks candidate curves by BIC (`underdamped`, `critical`, `overdamped`, `cubic_bezier`, `oscillation`, `exponential`, `linear`, `quadratic`).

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

## 2. Interruptible Spring Integrator (Zero External Dependencies)

For vanilla JS/TS, Canvas, or WebGL uniforms, always use a semi-implicit Euler spring with velocity preservation on retargeting (so clicking/hovering mid-flight never snaps):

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

## 3. Pointer-Driven Kinematics

- **3D Tilt**: Map pointer offset `(nx, ny)` in `[-0.5, 0.5]` to `rotateX(-ny * maxTiltDeg)` and `rotateY(nx * maxTiltDeg)` with `perspective(900px)` and specular glare position `--mx`/`--my`. Smooth with a spring (`stiffness: 240, damping: 24`).
- **Magnetic Pull**: Translate interactive pill/button by `(dx * strength, dy * strength)` (typically `strength = 0.25..0.4`) while hovered, snapping back with an underdamped spring (`stiffness: 320, damping: 20`) on `pointerleave`.
- **Pointer-Velocity Ripples**: Compute instantaneous velocity `(dx / dt, dy / dt)`, clamp magnitude, and feed exponentially damped `(vx, vy)` into shader uniform `uPointerVel` so motion decays organically after the pointer stops.

## 4. Layout & Gooey Transitions

- **FLIP (First, Last, Invert, Play)**: Measure `getBoundingClientRect()` before state toggle, apply final state, invert via `transform: translate(dx, dy) scale(sx, sy)`, then animate transform to identity on the next frame (or use Framer Motion `layoutId` / SwiftUI `matchedGeometryEffect`).
- **Gooey SVG Threshold**: Wrap moving pills in `<filter>` with `<feGaussianBlur stdDeviation="10" result="blur" />` followed by `<feColorMatrix mode="matrix" values="1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 22 -9" result="goo" />` and `<feComposite in="SourceGraphic" in2="goo" operator="atop" />`. Keep crisp text on a sibling layer above the blurred alpha mask.
- **Scroll-Scrubbed Motion**: Normalize scroll progress `p = clamp((scrollY - startY) / (endY - startY), 0, 1)` and drive transforms/uniforms directly from `p` (never fire one-shot CSS keyframes when the reference is scrubbed).

## 5. Reduced Motion & Accessibility

- Always query `window.matchMedia('(prefers-reduced-motion: reduce)')` (or `@Environment(\.accessibilityReduceMotion)` in SwiftUI / `MediaQuery.disableAnimationsOf(context)` in Flutter).
- Under reduced motion: freeze ambient fluid drift (`uSpeed = 0` or static resting frame), replace large spring travel with a subtle opacity/highlight fade (`<= 150ms`), and keep all interactive controls keyboard-operable (`Tab`, `Enter`, `Space`, arrow keys for tabs/docks).
