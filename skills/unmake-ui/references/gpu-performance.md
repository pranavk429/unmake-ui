# 60fps GPU & Canvas Performance Guardrails

Every WebGL2, WebGPU, or Canvas2D component crafted by `unmake-ui v4` MUST follow these four rules so shaders stay locked at 60fps without fan spin or stutter:

## 1. Adaptive DPR Resolution Scaling
Never lock a heavy fragment shader to full Retina `devicePixelRatio` (`2.0` or `3.0` = `4x–9x` fill rate). Start at `Math.min(window.devicePixelRatio || 1, 1.75)` and monitor a 20-frame rolling average:

```ts
let dpr = Math.min(window.devicePixelRatio || 1, 1.75);
const MIN_DPR = 0.75;
const MAX_DPR = Math.min(window.devicePixelRatio || 1, 2);
let avgFrameMs = 16.67;

function adaptDpr(frameMs: number, canvas: HTMLCanvasElement, cssW: number, cssH: number) {
  avgFrameMs = avgFrameMs * 0.85 + frameMs * 0.15;
  if (avgFrameMs > 18.5 && dpr > MIN_DPR) {
    dpr = Math.max(MIN_DPR, Number((dpr - 0.15).toFixed(2)));
  } else if (avgFrameMs < 11.0 && dpr < MAX_DPR) {
    dpr = Math.min(MAX_DPR, Number((dpr + 0.05).toFixed(2)));
  }
  const targetW = Math.max(1, Math.round(cssW * dpr));
  const targetH = Math.max(1, Math.round(cssH * dpr));
  if (canvas.width !== targetW || canvas.height !== targetH) {
    canvas.width = targetW;
    canvas.height = targetH;
  }
}
```

## 2. Pause When Offscreen or Backgrounded
Combine `IntersectionObserver` + `document.visibilitychange` so idle/scrolled-away shaders consume `0%` GPU:

```ts
let inView = true;
const io = new IntersectionObserver(([entry]) => {
  inView = Boolean(entry?.isIntersecting);
  if (inView && !document.hidden) scheduleTick();
}, { threshold: 0.01 });
io.observe(canvas);
```

## 3. Zero React Re-Renders Inside `requestAnimationFrame`
Keep all 60fps state (pointer velocity, spring position, elapsed time, uniform refs) in `useRef`, WebGL uniforms, or direct `element.style.setProperty('--x', ...)` calls. **Never** call `setState` on every animation frame.

## 4. Compile Shaders Once & Update Uniforms From Refs
Store live customizable props (`speed`, `intensity`, `accentColor`, `metalness`) in a synced `propsRef.current = { ... }`. The WebGL setup `useEffect` runs **once** on mount (empty dependency array `[]`) and reads `propsRef.current` inside the render loop — live Studio Tweaks update at 60fps with zero shader recompilation or flicker.

## 5. Respect `prefers-reduced-motion: reduce`
Check `window.matchMedia('(prefers-reduced-motion: reduce)').matches` (and listen for changes). When reduced motion is active, render one crisp static frame and stop the continuous `requestAnimationFrame` loop.
