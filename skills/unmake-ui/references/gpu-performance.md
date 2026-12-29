# 60fps Retina-Sharp GPU & Canvas Guardrails

Every WebGL2, WebGPU, or Canvas2D component crafted by `unmake-ui v4.1` MUST follow these rules so output stays **Retina-sharp and locked at 60fps** without bilinear blur or fan spin:

## 1. Integer-Snapped, Warmup-Gated Retina DPR
Never use fractional DPR (`0.75`, `1.25`, `1.5`, `1.75`) — fractional canvas backing scales force bilinear resampling across every pixel and make UI/text/edges visibly soft.

- **2D Canvas / UI / ASCII / Vector Canvases:** ALWAYS lock to exact integer native DPR:
  ```ts
  const dpr = Math.min(Math.round(window.devicePixelRatio || 1), 2);
  ```
- **Heavy 3D / Raymarched WebGL Shaders:** Start at integer native `Math.min(Math.round(window.devicePixelRatio || 1), 2)`, **ignore the first 30 warmup frames** (shader compile hiccup), and only step cleanly `2 -> 1` if **30 consecutive frames** stay above `20ms`:

```ts
let dpr = Math.min(Math.round(window.devicePixelRatio || 1), 2);
let frameCount = 0;
let slowStreak = 0;

function adaptDpr(frameMs: number, canvas: HTMLCanvasElement, cssW: number, cssH: number) {
  frameCount++;
  if (frameCount > 30 && dpr > 1) {
    slowStreak = frameMs > 20 ? slowStreak + 1 : 0;
    if (slowStreak >= 30) {
      dpr = 1; // clean integer step 2 -> 1 (never fractional!)
      slowStreak = 0;
    }
  }
  const targetW = Math.max(1, Math.round(cssW * dpr));
  const targetH = Math.max(1, Math.round(cssH * dpr));
  if (canvas.width !== targetW || canvas.height !== targetH) {
    canvas.width = targetW;
    canvas.height = targetH;
  }
}
```

## 2. Hybrid Crisp Layer Law
- **Split optics from typography:** Optical shaders (glass refraction, liquid metal, glow, fluid) live on the GPU `<canvas>`, while crisp text, icons, ticks, and `1px` borders MUST live in crisp DOM/SVG overlays above `<canvas>`.
- **1-pixel SDF anti-aliasing:** Every shader SDF edge MUST use `fwidth(d)` (e.g. `float aa = max(fwidth(d), 1e-4); float mask = smoothstep(aa, -aa, d);`) instead of fixed blur widths.
- **Zero fractional wrapper scaling:** Ban `transform: scale(0.5)` wrapper hacks and fractional CSS `transform: scale(...)` on crisp UI layers.

## 3. Pause When Offscreen or Backgrounded
Combine `IntersectionObserver` + `document.visibilitychange` so idle/scrolled-away shaders consume `0%` GPU:

```ts
let inView = true;
const io = new IntersectionObserver(([entry]) => {
  inView = Boolean(entry?.isIntersecting);
  if (inView && !document.hidden) scheduleTick();
}, { threshold: 0.01 });
io.observe(canvas);
```

## 4. Zero React Re-Renders Inside `requestAnimationFrame`
Keep all 60fps state (pointer velocity, spring position, elapsed time, uniform refs) in `useRef`, WebGL uniforms, or direct `element.style.setProperty('--x', ...)` calls. **Never** call `setState` on every animation frame.

## 5. Compile Shaders Once & Update Uniforms From Refs
Store live customizable props (`speed`, `intensity`, `accentColor`, `metalness`) in a synced `propsRef.current = { ... }`. The WebGL setup `useEffect` runs **once** on mount (empty dependency array `[]`) and reads `propsRef.current` inside the render loop — live Studio Tweaks update at 60fps with zero shader recompilation or flicker.

## 6. Respect `prefers-reduced-motion: reduce`
Check `window.matchMedia('(prefers-reduced-motion: reduce)').matches` (and listen for changes). When reduced motion is active, render one crisp static frame and stop the continuous `requestAnimationFrame` loop.
