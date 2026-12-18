#!/usr/bin/env python3
"""Generates synthetic animated GIF/MP4 clips for unmake-ui E2E testing."""
from __future__ import annotations

import math
import subprocess
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw
from scipy import ndimage


def write_mp4(frames: list[np.ndarray], out_path: Path, fps: int = 30) -> None:
    h, w, _ = frames[0].shape
    cmd = [
        "ffmpeg",
        "-v",
        "error",
        "-y",
        "-f",
        "rawvideo",
        "-pix_fmt",
        "rgb24",
        "-s",
        f"{w}x{h}",
        "-r",
        str(fps),
        "-i",
        "-",
        "-c:v",
        "libx264",
        "-pix_fmt",
        "yuv420p",
        "-crf",
        "14",
        str(out_path),
    ]
    proc = subprocess.Popen(cmd, stdin=subprocess.PIPE)
    assert proc.stdin is not None
    for f in frames:
        proc.stdin.write(f.astype(np.uint8).tobytes())
    proc.stdin.close()
    if proc.wait() != 0:
        raise RuntimeError(f"ffmpeg failed writing {out_path}")


def make_spring_gif(out_path: Path) -> None:
    """Pill moving along an exact underdamped spring (omega=14, zeta=0.25)."""
    w, h = 240, 120
    fps = 30
    omega = 14.0
    zeta = 0.25
    wd = omega * math.sqrt(1.0 - zeta * zeta)
    start_x, target_x = 42.0, 186.0
    pil_frames = []
    for i in range(32):
        t = i / fps
        decay = math.exp(-omega * zeta * t) * (math.cos(wd * t) + (omega * zeta / wd) * math.sin(wd * t))
        cx = target_x + (start_x - target_x) * decay
        im = Image.new("RGB", (w, h), (15, 20, 32))
        draw = ImageDraw.Draw(im)
        draw.rounded_rectangle([cx - 22, 42, cx + 22, 78], radius=14, fill=(56, 189, 248))
        pil_frames.append(im)
    pil_frames[0].save(
        out_path,
        save_all=True,
        append_images=pil_frames[1:],
        duration=int(round(1000 / fps)),
        loop=0,
    )


def make_glass_lens_mp4(out_path: Path) -> None:
    """Frame 0: high-contrast non-periodic textured background. Frames 1..11: radial lens refraction + RGB dispersion + Fresnel rim."""
    w, h = 240, 240
    yy, xx = np.indices((h, w), dtype=float)
    # Seeded multi-scale non-periodic texture (smooth random blobs + crisp geometric marks)
    # so backward patch NCC matching has unambiguous peaks everywhere.
    rng = np.random.default_rng(42)
    low = ndimage.gaussian_filter(rng.uniform(0, 255, (h, w)), sigma=9.0)
    mid = ndimage.gaussian_filter(rng.uniform(0, 255, (h, w)), sigma=3.0)
    fine = ndimage.gaussian_filter(rng.uniform(0, 255, (h, w)), sigma=1.1)
    tex = 0.45 * low + 0.35 * mid + 0.20 * fine
    tex = (tex - tex.min()) / max(1e-6, tex.max() - tex.min()) * 210.0 + 20.0
    bg = np.stack([np.clip(tex, 15, 240), np.clip(tex * 0.94 + 10, 15, 240), np.clip(tex * 0.88 + 20, 15, 240)], axis=-1)

    cx, cy = (w - 1) / 2.0, (h - 1) / 2.0
    dx = xx - cx
    dy = yy - cy
    r2 = (dx**2 + dy**2) / ((min(w, h) / 2.0) ** 2)

    frames = [bg.astype(np.uint8)]
    for k in range(1, 12):
        strength = 0.16 * (k / 11.0)
        # Backward sampling warp: uv = xy + radial * r2 * (xy - center)
        # Plus RGB chromatic dispersion offsets for R and B channels.
        def sample_channel(ch: np.ndarray, rad_k: float, disp_x: float) -> np.ndarray:
            sx = xx + rad_k * r2 * dx + disp_x
            sy = yy + rad_k * r2 * dy
            return ndimage.map_coordinates(ch, [sy, sx], order=1, mode="nearest")

        disp = 2.6 * (k / 11.0)
        r_out = sample_channel(bg[..., 0], strength, disp)
        g_out = sample_channel(bg[..., 1], strength, 0.0)
        b_out = sample_channel(bg[..., 2], strength, -disp)
        # Add bright Fresnel specular rim at r ~ 0.86.
        r_norm = np.sqrt(r2)
        rim = np.exp(-((r_norm - 0.86) / 0.035) ** 2) * 115.0 * (k / 11.0)
        frame = np.stack([r_out + rim, g_out + rim, b_out + rim], axis=-1)
        frames.append(np.clip(frame, 0, 255).astype(np.uint8))

    write_mp4(frames, out_path, fps=24)


def make_metal_ripples_mp4(out_path: Path) -> None:
    """High-contrast studio chrome traveling wave (pitch=24px, hz=1.5 Hz)."""
    w, h = 224, 160
    fps = 30
    pitch = 24.0
    fx = 1.0 / pitch
    hz = 1.5
    yy, xx = np.indices((h, w), dtype=float)
    frames = []
    for i in range(28):
        t = i / fps
        phase = 2.0 * math.pi * (fx * (xx + 0.5) - hz * t)
        wave = np.cos(phase)
        # High-contrast chrome bands: deep dark band + bright specular stripe.
        luma = np.clip(120.0 + 130.0 * np.tanh(wave * 2.2), 6, 252)
        frame = np.stack([luma * 0.96, luma * 0.98, luma], axis=-1)
        frames.append(frame.astype(np.uint8))
    write_mp4(frames, out_path, fps=fps)


def main() -> int:
    out_dir = Path(sys.argv[1])
    out_dir.mkdir(parents=True, exist_ok=True)
    make_spring_gif(out_dir / "spring-motion.gif")
    make_glass_lens_mp4(out_dir / "glass-lens.mp4")
    make_metal_ripples_mp4(out_dir / "metal-ripples.mp4")
    print("generated synthetic clips")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
