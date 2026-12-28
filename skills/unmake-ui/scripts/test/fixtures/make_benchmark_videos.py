#!/usr/bin/env python3
"""Generates all synthetic animated GIF/MP4 clips for unmake-ui v3.0 benchmarks & tests.

Produces:
  - spring-motion.gif       (underdamped spring pill)
  - bezier-slide.mp4        (cubic-bezier ease-out card slide)
  - staggered-pills.mp4     (multi-object staggered pills)
  - looping-spinner.gif     (continuous looping circular ring spinner)
  - glass-lens.mp4          (radial lens refraction + RGB dispersion + Fresnel rim)
  - metal-ripples.mp4       (traveling studio chrome ripples, 24px pitch, 1.5Hz)
"""
from __future__ import annotations

import math
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw

from make_synthetic_clip import (
    make_glass_lens_mp4,
    make_metal_ripples_mp4,
    make_spring_gif,
    write_mp4,
)


def cubic_bezier_sample(u: float, x1: float, y1: float, x2: float, y2: float) -> float:
    """Evaluates y(t) where x(t) = u for cubic-bezier(x1, y1, x2, y2) via Newton/bisection."""
    if u <= 0.0:
        return 0.0
    if u >= 1.0:
        return 1.0
    lo, hi = 0.0, 1.0
    t = u
    for _ in range(18):
        mt = 1.0 - t
        x = 3 * mt * mt * t * x1 + 3 * mt * t * t * x2 + t * t * t
        if abs(x - u) < 1e-6:
            break
        if x < u:
            lo = t
        else:
            hi = t
        t = 0.5 * (lo + hi)
    mt = 1.0 - t
    return 3 * mt * mt * t * y1 + 3 * mt * t * t * y2 + t * t * t


def make_bezier_slide_mp4(out_path: Path) -> None:
    """Card sliding cleanly along cubic-bezier(0.22, 1.0, 0.36, 1.0) over 0.7s."""
    w, h = 280, 140
    fps = 30
    n_frames = 28
    start_x, end_x = 58.0, 212.0
    frames: list[np.ndarray] = []
    for i in range(n_frames):
        u = min(1.0, i / 21.0)
        eased = cubic_bezier_sample(u, 0.22, 1.0, 0.36, 1.0)
        cx = start_x + (end_x - start_x) * eased
        im = Image.new("RGB", (w, h), (15, 23, 42))
        draw = ImageDraw.Draw(im)
        draw.rounded_rectangle([cx - 38, 36, cx + 38, 104], radius=14, fill=(99, 102, 241))
        frames.append(np.asarray(im, dtype=np.uint8))
    write_mp4(frames, out_path, fps=fps)


def make_staggered_pills_mp4(out_path: Path) -> None:
    """Three color-coded pills moving horizontally with 120ms stagger."""
    w, h = 280, 168
    fps = 30
    n_frames = 36
    specs = [
        {"y": 36, "delay": 0.0, "color": (56, 189, 248)},
        {"y": 84, "delay": 0.14, "color": (168, 85, 247)},
        {"y": 132, "delay": 0.28, "color": (52, 211, 153)},
    ]
    frames: list[np.ndarray] = []
    for i in range(n_frames):
        t = i / fps
        im = Image.new("RGB", (w, h), (11, 16, 32))
        draw = ImageDraw.Draw(im)
        for sp in specs:
            u = max(0.0, min(1.0, (t - sp["delay"]) / 0.55))
            eased = cubic_bezier_sample(u, 0.16, 1.0, 0.3, 1.0)
            cx = 52.0 + (222.0 - 52.0) * eased
            y = sp["y"]
            draw.rounded_rectangle([cx - 28, y - 14, cx + 28, y + 14], radius=14, fill=sp["color"])
        frames.append(np.asarray(im, dtype=np.uint8))
    write_mp4(frames, out_path, fps=fps)


def make_looping_spinner_gif(out_path: Path) -> None:
    """Continuous looping circular dot-orbit spinner (1 full revolution per 0.8s)."""
    w, h = 160, 160
    fps = 30
    n_frames = 24
    cx, cy = w / 2.0, h / 2.0
    orbit_r = 44.0
    pil_frames = []
    for i in range(n_frames):
        angle = 2.0 * math.pi * (i / n_frames)
        im = Image.new("RGB", (w, h), (15, 23, 42))
        draw = ImageDraw.Draw(im)
        # Subtle static track ring
        draw.ellipse([cx - orbit_r - 5, cy - orbit_r - 5, cx + orbit_r + 5, cy + orbit_r + 5], outline=(38, 52, 74), width=4)
        # Bright orbiting head dot
        dx = cx + orbit_r * math.cos(angle)
        dy = cy + orbit_r * math.sin(angle)
        draw.ellipse([dx - 11, dy - 11, dx + 11, dy + 11], fill=(56, 189, 248))
        pil_frames.append(im)
    pil_frames[0].save(
        out_path,
        save_all=True,
        append_images=pil_frames[1:],
        duration=int(round(1000 / fps)),
        loop=0,
    )


def main() -> int:
    out_dir = Path(sys.argv[1])
    out_dir.mkdir(parents=True, exist_ok=True)
    make_spring_gif(out_dir / "spring-motion.gif")
    make_bezier_slide_mp4(out_dir / "bezier-slide.mp4")
    make_staggered_pills_mp4(out_dir / "staggered-pills.mp4")
    make_looping_spinner_gif(out_dir / "looping-spinner.gif")
    make_glass_lens_mp4(out_dir / "glass-lens.mp4")
    make_metal_ripples_mp4(out_dir / "metal-ripples.mp4")
    print("generated 6 benchmark clips")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
