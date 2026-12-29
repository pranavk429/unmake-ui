import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import test from 'node:test';
import sharp from 'sharp';

const execFileAsync = promisify(execFile);
const SCRIPTS_DIR = resolve(fileURLToPath(new URL('..', import.meta.url)));
const ANALYZE_SCRIPT = join(SCRIPTS_DIR, 'analyze-video.py');

async function generateSyntheticPillVideo(outMp4, { width = 320, height = 200 } = {}) {
  // Generate a 1.5s 30fps synthetic video of a cyan pill springing from left to right and settling
  const pyGen = `
import math, subprocess, sys
import numpy as np

out_path = sys.argv[1]
w, h, fps, n_frames = int(sys.argv[2]), int(sys.argv[3]), 30, 45
proc = subprocess.Popen(
    ['ffmpeg', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', f'{w}x{h}', '-r', str(fps),
     '-i', '-', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-loglevel', 'error', out_path],
    stdin=subprocess.PIPE
)
yy, xx = np.mgrid[0:h, 0:w]
r_out = max(20.0, min(w, h) * 0.14)
r_in = max(16.0, r_out - 4.0)
for i in range(n_frames):
    t = i / fps
    # Rest 0..0.25s, damped spring 0.25..1.1s, settled 1.1..1.5s
    if t < 0.25:
        p = 0.0
    else:
        dt = t - 0.25
        p = 1.0 - math.exp(-6.5 * dt) * (math.cos(14.0 * dt) + 0.46 * math.sin(14.0 * dt))
    cx = w * 0.25 + w * 0.50 * p
    cy = h * 0.50
    frame = np.zeros((h, w, 3), dtype=np.uint8)
    frame[:, :] = (12, 16, 28)
    d2 = (xx - cx) ** 2 + (yy - cy) ** 2
    mask = d2 <= (r_out ** 2)
    rim = (d2 <= (r_out ** 2)) & (d2 >= (r_in ** 2))
    frame[mask] = (56, 189, 248)
    frame[rim] = (224, 242, 254)
    proc.stdin.write(frame.tobytes())
proc.stdin.close()
proc.wait()
assert proc.returncode == 0
`;
  await execFileAsync('python3', ['-c', pyGen, outMp4, String(width), String(height)]);
}

test('analyze-video v4 segments semantic beats, renders annotated strip + 2x detail crops, and fits motion curve fast', async () => {
  const tmp = await mkdtemp(join(tmpdir(), 'uui-vid-'));
  try {
    const mp4 = join(tmp, 'pill.mp4');
    const outDir = join(tmp, 'out');
    await generateSyntheticPillVideo(mp4);

    const t0 = performance.now();
    await execFileAsync('python3', [ANALYZE_SCRIPT, mp4, '--out', outDir]);
    const elapsedMs = performance.now() - t0;

    assert.ok(elapsedMs < 8000, `video analysis should be fast (<8s), took ${elapsedMs.toFixed(0)}ms`);
    assert.equal(existsSync(join(outDir, 'contact-sheet.png')), true);
    assert.equal(existsSync(join(outDir, 'detail-crops.png')), true);
    assert.equal(existsSync(join(outDir, 'forensics.json')), true);

    const data = JSON.parse(await readFile(join(outDir, 'forensics.json'), 'utf8'));
    assert.equal(data.version, '4.0');
    assert.equal(data.source.width, 320);
    assert.equal(data.source.height, 200);
    assert.ok(data.beats.length >= 4 && data.beats.length <= 8, `expected 4..8 semantic beats, got ${data.beats.length}`);
    for (const beat of data.beats) {
      assert.equal(existsSync(join(outDir, beat.file)), true, `missing native beat frame ${beat.file}`);
    }
    assert.ok(data.motion.bestFit, 'should report best motion fit');
    assert.ok(['spring', 'cubic-bezier', 'linear', 'periodic'].includes(data.motion.bestFit.model));
    assert.ok(data.motion.bestFit.r2 > 0.75, `expected strong curve fit R^2 > 0.75, got ${data.motion.bestFit.r2}`);
    assert.ok(data.colors.backgroundHex.startsWith('#'));
    assert.ok(Array.isArray(data.colors.palette) && data.colors.palette.length >= 1);

    // 1:1 lossless native detail crops on 320x200: crop_s = max(96, min(240, 200 // 2)) = 100
    // 3 tiles side-by-side: width = 3*(100+10)+10 = 340, height = 100+24+20 = 144 (no 2x upscaling!)
    const detailMeta = await sharp(join(outDir, 'detail-crops.png')).metadata();
    assert.equal(detailMeta.width, 340, `expected 1:1 native detail-crops width 340, got ${detailMeta.width}`);
    assert.equal(detailMeta.height, 144, `expected 1:1 native detail-crops height 144, got ${detailMeta.height}`);
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});

test('analyze-video produces high-res 640px contact-sheet tiles and 1:1 lossless detail crops on HD clips', async () => {
  const tmp = await mkdtemp(join(tmpdir(), 'uui-vid-hd-'));
  try {
    const mp4 = join(tmp, 'pill-hd.mp4');
    const outDir = join(tmp, 'out');
    await generateSyntheticPillVideo(mp4, { width: 800, height: 480 });

    await execFileAsync('python3', [ANALYZE_SCRIPT, mp4, '--out', outDir]);

    // tile_max = 640 -> 800x480 scales to 640x384 tiles; 4 columns -> 4*(640+10)+10 = 2610px wide (> 2000px)
    const sheetMeta = await sharp(join(outDir, 'contact-sheet.png')).metadata();
    assert.ok(sheetMeta.width >= 2000, `expected high-res contact-sheet width >= 2000 (tile_max=640), got ${sheetMeta.width}`);

    // 1:1 native detail crops on 800x480: crop_s = max(96, min(240, 480 // 2)) = 240
    // 3 tiles side-by-side: width = 3*(240+10)+10 = 760, height = 240+24+20 = 284
    const detailMeta = await sharp(join(outDir, 'detail-crops.png')).metadata();
    assert.equal(detailMeta.width, 760, `expected 1:1 lossless detail-crops width 760, got ${detailMeta.width}`);
    assert.equal(detailMeta.height, 284, `expected 1:1 lossless detail-crops height 284, got ${detailMeta.height}`);
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});
