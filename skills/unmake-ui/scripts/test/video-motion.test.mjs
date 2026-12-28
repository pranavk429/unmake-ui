#!/usr/bin/env node
// Comprehensive video/motion forensics tests for analyze-video.py (v3.0).
// Generates synthetic clips (Python/Pillow/FFmpeg) in a temp dir and verifies:
// native-resolution + ROI-cropped reference frames, coordinate consistency, VFR/GIF timing,
// rotational/spinner detection, scale/opacity keyframes, multi-object tracking, optical params,
// and real emit.mjs + verify.mjs E2E with zero sizeMismatch.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const TEST_DIR = dirname(fileURLToPath(import.meta.url));
const SCRIPTS_DIR = dirname(TEST_DIR);
const FIXTURES_DIR = join(TEST_DIR, 'fixtures');
const ANALYZE = join(SCRIPTS_DIR, 'analyze-video.py');
const EMIT = join(SCRIPTS_DIR, 'emit.mjs');
const VERIFY = join(SCRIPTS_DIR, 'verify.mjs');

function runProcess(cmd, args, cwd, { timeoutMs = 180000, allowFailure = false } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (c) => { stdout += c; });
    child.stderr.on('data', (c) => { stderr += c; });
    const timer = setTimeout(() => {
      child.kill('SIGTERM');
      reject(new Error(`${cmd} ${args.join(' ')} timed out\nSTDOUT:\n${stdout}\nSTDERR:\n${stderr}`));
    }, timeoutMs);
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code !== 0 && !allowFailure) {
        reject(new Error(`${cmd} ${args.join(' ')} exited ${code}\nSTDOUT:\n${stdout}\nSTDERR:\n${stderr}`));
      } else {
        resolve({ code, stdout, stderr });
      }
    });
  });
}

const runPy = (script, args, cwd, opts) => runProcess('python3', [script, ...args], cwd, opts);
const runNode = (script, args, cwd, opts) => runProcess(process.execPath, [script, ...args], cwd, opts);
const readJson = async (p) => JSON.parse(await readFile(p, 'utf8'));

const GEN_PY = `
import math, os, subprocess, sys
from pathlib import Path
import numpy as np
from PIL import Image, ImageDraw

out = Path(sys.argv[1])
out.mkdir(parents=True, exist_ok=True)

def encode(frames, w, h, fps, path, preset='veryfast'):
    cmd = ['ffmpeg','-v','error','-y','-f','rawvideo','-pix_fmt','rgb24','-s',f'{w}x{h}',
           '-r',str(fps),'-i','-','-c:v','libx264','-preset',preset,'-crf','16',
           '-pix_fmt','yuv420p',str(path)]
    proc = subprocess.Popen(cmd, stdin=subprocess.PIPE)
    for arr in frames:
        proc.stdin.write(np.ascontiguousarray(arr, dtype=np.uint8).tobytes())
    proc.stdin.close()
    if proc.wait() != 0:
        raise RuntimeError('ffmpeg failed for ' + str(path))

# 1. 240x120 spring pill GIF (underdamped omega=14, zeta=0.25)
w, h, fps, n = 240, 120, 30, 32
omega, zeta = 14.0, 0.25
wd = omega * math.sqrt(1 - zeta * zeta)
start_x, target_x = 80.0, 160.0
frames = []
for i in range(n):
    t = i / fps
    decay = math.exp(-omega * zeta * t) * (math.cos(wd * t) + (omega * zeta / wd) * math.sin(wd * t))
    cx = target_x + (start_x - target_x) * decay
    im = Image.new('RGB', (w, h), (15, 20, 32))
    d = ImageDraw.Draw(im)
    d.rounded_rectangle([cx - 22, 42, cx + 22, 78], radius=14, fill=(56, 189, 248))
    frames.append(im)
frames[0].save(out/'spring.gif', save_all=True, append_images=frames[1:], duration=33, loop=0)

# 2. 1200x600 moving pill MP4 (downscaled during analysis)
w, h, fps, n = 1200, 600, 30, 24
def frames_large():
    for i in range(n):
        u = i / (n - 1)
        im = Image.new('RGB', (w, h), (15, 20, 32))
        d = ImageDraw.Draw(im)
        cx = 150 + 900 * u
        d.rounded_rectangle([cx - 55, 270, cx + 55, 330], radius=26, fill=(56, 189, 248))
        yield np.asarray(im)
encode(frames_large(), w, h, fps, out/'large.mp4')

# 3. 1920x1080 MP4 with moving widget inside ROI 400,200,420,240
w, h, fps, n = 1920, 1080, 30, 20
def frames_hd():
    for i in range(n):
        u = i / (n - 1)
        im = Image.new('RGB', (w, h), (15, 20, 32))
        d = ImageDraw.Draw(im)
        cx = 480 + 260 * u
        cy = 340
        d.rounded_rectangle([cx - 60, cy - 40, cx + 60, cy + 40], radius=24, fill=(99, 102, 241))
        yield np.asarray(im)
encode(frames_hd(), w, h, fps, out/'hd.mp4')

# 4. 720x1280 portrait mobile MP4
w, h, fps, n = 720, 1280, 30, 18
def frames_portrait():
    for i in range(n):
        u = i / (n - 1)
        im = Image.new('RGB', (w, h), (12, 18, 30))
        d = ImageDraw.Draw(im)
        cx = 180 + 360 * u
        cy = 600 + 100 * u
        d.rounded_rectangle([cx - 50, cy - 30, cx + 50, cy + 30], radius=22, fill=(52, 211, 153))
        yield np.asarray(im)
encode(frames_portrait(), w, h, fps, out/'portrait.mp4')

# 5. 240x120 MP4 for ROI crop 10,20,222,80
w, h, fps, n = 240, 120, 30, 20
def frames_crop():
    for i in range(n):
        u = i / (n - 1)
        im = Image.new('RGB', (w, h), (15, 20, 32))
        d = ImageDraw.Draw(im)
        cx = 50 + 140 * u
        cy = 60
        d.rounded_rectangle([cx - 22, cy - 16, cx + 22, cy + 16], radius=14, fill=(56, 189, 248))
        yield np.asarray(im)
encode(frames_crop(), w, h, fps, out/'crop_src.mp4')

# 6. VFR MP4 via concat demuxer with non-uniform frame durations
vdir = out / 'vfr_imgs'
vdir.mkdir(exist_ok=True)
durations = [0.04, 0.10, 0.16, 0.06, 0.14, 0.08, 0.12, 0.05, 0.15, 0.09]
lines = []
for i, dur in enumerate(durations):
    im = Image.new('RGB', (320, 180), (15, 20, 32))
    d = ImageDraw.Draw(im)
    x = 30 + i * 24
    d.rectangle([x, 70, x + 40, 110], fill=(56, 189, 248))
    p = vdir / f'f{i:02d}.png'
    im.save(p)
    lines.append("file '" + str(p.resolve()) + "'")
    lines.append(f'duration {dur}')
lst = out / 'vfr_list.txt'
lst.write_text('\\n'.join(lines) + '\\n')
subprocess.run(['ffmpeg','-v','error','-y','-f','concat','-safe','0','-i',str(lst),
                '-fps_mode','vfr','-c:v','libx264','-pix_fmt','yuv420p',str(out/'vfr.mp4')], check=True)

# 7. Multi-object 3 colored pills MP4
w, h, fps, n = 320, 180, 30, 36
def frames_multi():
    specs = [
        (48, 0.00, (56, 189, 248)),
        (96, 0.14, (168, 85, 247)),
        (144, 0.28, (52, 211, 153)),
    ]
    for i in range(n):
        t = i / fps
        im = Image.new('RGB', (w, h), (11, 16, 32))
        d = ImageDraw.Draw(im)
        for y, delay, color in specs:
            u = max(0.0, min(1.0, (t - delay) / 0.55))
            eas = 1.0 - (1.0 - u) ** 3
            cx = 50 + 210 * eas
            d.rounded_rectangle([cx - 28, y - 14, cx + 28, y + 14], radius=14, fill=color)
        yield np.asarray(im)
encode(frames_multi(), w, h, fps, out/'multi.mp4')

# 8. Spinner GIFs (CW and CCW) with static track ring + orbiting head dot
w, h, fps, n = 160, 160, 30, 24
cx, cy, orbit_r = 80.0, 80.0, 44.0
for sign, name in ((1, 'spinner.gif'), (-1, 'spinner_ccw.gif')):
    pf = []
    for i in range(n):
        angle = sign * 2.0 * math.pi * (i / n)
        im = Image.new('RGB', (w, h), (15, 23, 42))
        d = ImageDraw.Draw(im)
        d.ellipse([cx - orbit_r - 5, cy - orbit_r - 5, cx + orbit_r + 5, cy + orbit_r + 5],
                  outline=(38, 52, 74), width=4)
        px = cx + orbit_r * math.cos(angle)
        py = cy + orbit_r * math.sin(angle)
        d.ellipse([px - 11, py - 11, px + 11, py + 11], fill=(56, 189, 248))
        pf.append(im)
    pf[0].save(out/name, save_all=True, append_images=pf[1:], duration=40, loop=0)

# 9. Scaling + opacity-fading pill GIF (30 frames)
w, h, n = 200, 160, 30
bg, fg = (15, 23, 42), (56, 189, 248)
frames = []
for i in range(n):
    u = i / (n - 1)
    size = 24.0 + 40.0 * u
    alpha = 0.35 + 0.65 * u
    color = tuple(int(round(bg[c] + (fg[c] - bg[c]) * alpha)) for c in range(3))
    im = Image.new('RGB', (w, h), bg)
    d = ImageDraw.Draw(im)
    s = size / 2.0
    d.rounded_rectangle([100 - s, 80 - s * 0.8, 100 + s, 80 + s * 0.8],
                        radius=max(2, int(round(size * 0.28))), fill=color)
    frames.append(im)
frames[0].save(out/'scale_fade.gif', save_all=True, append_images=frames[1:], duration=33, loop=0)

# 10. Tiny short GIFs (1/2/3 frames)
for n in (1, 2, 3):
    frames = []
    for i in range(n):
        im = Image.new('RGB', (80, 60), (15, 20, 32))
        d = ImageDraw.Draw(im)
        d.ellipse([10 + i * 12, 20, 26 + i * 12, 36], fill=(56, 189, 248))
        frames.append(im)
    frames[0].save(out/f'tiny{n}.gif', save_all=True, append_images=frames[1:],
                   duration=[60, 120, 200][:n], loop=0)

print('generated test clips')
`;

const workDir = await mkdtemp(join(tmpdir(), 'unmake-ui-video-motion-'));
const clipsDir = join(workDir, 'clips');
let passed = 0;
const failures = [];
const test = async (name, fn) => {
  process.stdout.write(`  [test] ${name} ... `);
  try {
    await fn();
    passed += 1;
    console.log('ok');
  } catch (err) {
    failures.push({ name, error: err });
    console.log(`FAIL\n    ${String(err.message || err).split('\n').join('\n    ')}`);
  }
};

async function analyze(clip, name, extraArgs = []) {
  const outDir = join(workDir, 'out', name);
  const irPath = join(outDir, 'component.ir.json');
  await runPy(ANALYZE, [clip, '--out', outDir, '--ir', irPath, ...extraArgs], workDir);
  return {
    outDir,
    irPath,
    scene: await readJson(join(outDir, 'scene.json')),
    ir: await readJson(irPath),
    curves: existsSync(join(outDir, 'curves.json')) ? await readJson(join(outDir, 'curves.json')) : null,
    motion: existsSync(join(outDir, 'motion.json')) ? await readJson(join(outDir, 'motion.json')) : null,
    layers: existsSync(join(outDir, 'layers.json')) ? await readJson(join(outDir, 'layers.json')) : null,
    material: existsSync(join(outDir, 'material.json')) ? await readJson(join(outDir, 'material.json')) : null,
  };
}

async function assertReferenceFrames(scene, outDir, expectedW, expectedH) {
  const saved = scene.frames.filter((f) => typeof f.file === 'string' && f.file.length > 0);
  assert.ok(saved.length > 0, 'scene.json must list saved reference frame files');
  for (const f of saved) {
    const full = join(outDir, f.file);
    assert.ok(existsSync(full), `missing reference frame ${f.file}`);
    const meta = await sharp(full).metadata();
    assert.equal(meta.width, expectedW, `${f.file} width ${meta.width} != ${expectedW}`);
    assert.equal(meta.height, expectedH, `${f.file} height ${meta.height} != ${expectedH}`);
  }
  assert.ok(existsSync(join(outDir, 'overview.png')), 'overview.png must be generated');
}

function parseHex(hex) {
  const h = String(hex || '').replace('#', '');
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}
function colorDist(a, b) {
  const ca = parseHex(a);
  const cb = Array.isArray(b) ? b : parseHex(b);
  return Math.hypot(ca[0] - cb[0], ca[1] - cb[1], ca[2] - cb[2]);
}

try {
  console.log('unmake-ui video/motion reconstruction tests\n');
  const genPath = join(workDir, 'generate_clips.py');
  await writeFile(genPath, GEN_PY, 'utf8');
  await runPy(genPath, [clipsDir], workDir);
  await runPy(join(FIXTURES_DIR, 'make_synthetic_clip.py'), [clipsDir], workDir);

  // 1. Small 240x120 spring GIF
  await test('1. small GIF (240x120 spring pill): exact 240x120 frames + underdamped spring', async () => {
    const res = await analyze(join(clipsDir, 'spring.gif'), 'spring');
    assert.equal(res.scene.width, 240);
    assert.equal(res.scene.height, 120);
    assert.equal(res.scene.output_width, 240);
    assert.equal(res.scene.output_height, 120);
    assert.equal(res.scene.native_width, 240);
    assert.equal(res.scene.native_height, 120);
    assert.deepEqual(res.scene.roi, [0, 0, 240, 120]);
    assert.equal(res.ir.geometry.width, 240);
    assert.equal(res.ir.geometry.height, 120);
    assert.equal(res.ir.geometry.stageWidth, 240);
    assert.equal(res.ir.geometry.stageHeight, 120);
    await assertReferenceFrames(res.scene, res.outDir, 240, 120);
    assert.ok(res.curves.fits.cx, 'cx curve must be fitted');
    const top = res.curves.fits.cx.models[0];
    assert.equal(top.name, 'underdamped', `expected underdamped spring, got ${top.name}`);
    assert.ok(top.spring_derived.stiffness > 100 && top.spring_derived.stiffness < 320, `stiffness ${top.spring_derived.stiffness}`);
    assert.ok(top.spring_derived.damping > 1 && top.spring_derived.damping < 20, `damping ${top.spring_derived.damping}`);
    assert.ok(res.ir.kinematics.trajectories.length >= 1);
  });

  // 2. Large 1200x600 MP4
  await test('2. large 1200x600 MP4: analysis downscaled but reference frames + IR geometry exact 1200x600', async () => {
    const res = await analyze(join(clipsDir, 'large.mp4'), 'large');
    assert.ok(res.scene.analysis_width <= 960 && res.scene.analysis_height <= 960, 'analysis must be downscaled <=960');
    assert.equal(res.scene.analysis_width, 960);
    assert.equal(res.scene.analysis_height, 480);
    assert.ok(res.scene.analysis_scale < 1, 'analysis_scale must record downscale');
    assert.equal(res.scene.width, 1200);
    assert.equal(res.scene.height, 600);
    assert.equal(res.scene.native_width, 1200);
    assert.equal(res.scene.native_height, 600);
    assert.equal(res.scene.output_width, 1200);
    assert.equal(res.scene.output_height, 600);
    assert.equal(res.ir.geometry.width, 1200);
    assert.equal(res.ir.geometry.height, 600);
    assert.equal(res.ir.geometry.stageWidth, 1200);
    assert.equal(res.ir.geometry.stageHeight, 600);
    await assertReferenceFrames(res.scene, res.outDir, 1200, 600);
    const tr = res.ir.kinematics.trajectories[0];
    assert.ok(tr.width > 90 && tr.width < 180, `scaled pill width ${tr.width} should be ~110`);
    assert.ok(tr.startX >= 0 && tr.startX + tr.width <= 1200 + 1);
  });

  // 3. 1080p with moving UI widget
  await test('3. 1920x1080 MP4: exact 1920x1080 reference frames + IR geometry without OOM', async () => {
    const res = await analyze(join(clipsDir, 'hd.mp4'), 'hd');
    assert.equal(res.scene.analysis_width, 960);
    assert.equal(res.scene.analysis_height, 540);
    assert.equal(res.scene.width, 1920);
    assert.equal(res.scene.height, 1080);
    assert.equal(res.scene.output_width, 1920);
    assert.equal(res.scene.output_height, 1080);
    assert.equal(res.ir.geometry.width, 1920);
    assert.equal(res.ir.geometry.height, 1080);
    assert.equal(res.ir.geometry.stageWidth, 1920);
    assert.equal(res.ir.geometry.stageHeight, 1080);
    await assertReferenceFrames(res.scene, res.outDir, 1920, 1080);
    const tr = res.ir.kinematics.trajectories[0];
    assert.ok(tr, 'moving widget must be tracked');
    for (const kf of tr.keyframes) {
      assert.ok(kf.x >= -0.5 && kf.x + kf.w <= 1920 + 1, `x out of bounds: ${kf.x}+${kf.w}`);
      assert.ok(kf.y >= -0.5 && kf.y + kf.h <= 1080 + 1, `y out of bounds: ${kf.y}+${kf.h}`);
    }
  });

  // 4. Portrait mobile 720x1280
  await test('4. portrait 720x1280 mobile recording: aspect + reference frames + IR geometry preserved', async () => {
    const res = await analyze(join(clipsDir, 'portrait.mp4'), 'portrait');
    assert.equal(res.scene.analysis_width, 540);
    assert.equal(res.scene.analysis_height, 960);
    assert.equal(res.scene.width, 720);
    assert.equal(res.scene.height, 1280);
    assert.equal(res.scene.output_width, 720);
    assert.equal(res.scene.output_height, 1280);
    assert.equal(res.ir.geometry.width, 720);
    assert.equal(res.ir.geometry.height, 1280);
    assert.equal(res.ir.geometry.stageWidth, 720);
    assert.equal(res.ir.geometry.stageHeight, 1280);
    assert.ok(Math.abs(res.ir.geometry.aspect - 720 / 1280) < 0.01);
    await assertReferenceFrames(res.scene, res.outDir, 720, 1280);
    const tr = res.ir.kinematics.trajectories[0];
    assert.ok(tr, 'portrait widget must be tracked');
    assert.ok(tr.width > 80 && tr.width < 150, `portrait widget width ${tr.width}`);
    for (const kf of tr.keyframes) {
      assert.ok(kf.x >= -0.5 && kf.x + kf.w <= 720 + 1);
      assert.ok(kf.y >= -0.5 && kf.y + kf.h <= 1280 + 1);
    }
  });

  // 5. Cropped 222x80 from 240x120
  await test('5. ROI crop (--roi 10,20,222,80 on 240x120): exact 222x80 frames + ROI-local coordinates', async () => {
    const res = await analyze(join(clipsDir, 'crop_src.mp4'), 'roi', ['--roi', '10,20,222,80']);
    assert.equal(res.scene.width, 222);
    assert.equal(res.scene.height, 80);
    assert.equal(res.scene.output_width, 222);
    assert.equal(res.scene.output_height, 80);
    assert.equal(res.scene.native_width, 240);
    assert.equal(res.scene.native_height, 120);
    assert.deepEqual(res.scene.roi, [10, 20, 222, 80]);
    assert.equal(res.ir.geometry.width, 222);
    assert.equal(res.ir.geometry.height, 80);
    assert.equal(res.ir.geometry.stageWidth, 222);
    assert.equal(res.ir.geometry.stageHeight, 80);
    await assertReferenceFrames(res.scene, res.outDir, 222, 80);

    const tr = res.ir.kinematics.trajectories[0];
    assert.ok(tr, 'ROI pill must be tracked');
    assert.ok(tr.startX >= 0 && tr.startX + tr.width <= 222 + 0.6, `startX ${tr.startX} w ${tr.width}`);
    assert.ok(tr.startY >= 0 && tr.startY + tr.height <= 80 + 0.6, `startY ${tr.startY} h ${tr.height}`);
    for (const kf of tr.keyframes) {
      assert.ok(kf.x >= -0.01 && kf.x <= 222, `kf.x ${kf.x}`);
      assert.ok(kf.y >= -0.01 && kf.y <= 80, `kf.y ${kf.y}`);
      assert.ok(kf.x + kf.w <= 222 + 0.6, `kf.x+w ${kf.x + kf.w}`);
      assert.ok(kf.y + kf.h <= 80 + 0.6, `kf.y+h ${kf.y + kf.h}`);
    }
    // layers/motion objects are ROI-local; tracks.json records both ROI-local and native coords
    const obj = res.layers.objects[0];
    assert.ok(obj.cx >= 0 && obj.cx <= 222, `layers object cx ${obj.cx} must be ROI-local`);
    assert.ok(obj.cy >= 0 && obj.cy <= 80, `layers object cy ${obj.cy} must be ROI-local`);
    const tracksReport = await readJson(join(res.outDir, 'tracks.json'));
    assert.equal(tracksReport.width, 222);
    assert.equal(tracksReport.height, 80);
    assert.deepEqual(tracksReport.roi, [10, 20, 222, 80]);
    const row0 = tracksReport.tracks[0];
    assert.ok(Math.abs((row0.native_cx - row0.cx) - 10) < 0.05, 'native_cx = cx + rx');
    assert.ok(Math.abs((row0.native_cy - row0.cy) - 20) < 0.05, 'native_cy = cy + ry');
    assert.ok(Math.abs((row0.native_bbox_x - row0.bbox_x) - 10) < 0.05, 'native bbox x = local + rx');
    assert.equal(res.motion.width, 222);
    assert.equal(res.motion.coordinate_space, 'roi-local');
  });

  // 6. Cropped high-resolution 420x240 from 1920x1080
  await test('6. ROI crop on 1920x1080 (--roi 400,200,420,240): exact 420x240 frames + geometry', async () => {
    const res = await analyze(join(clipsDir, 'hd.mp4'), 'hd_roi', ['--roi', '400,200,420,240']);
    assert.equal(res.scene.native_width, 1920);
    assert.equal(res.scene.native_height, 1080);
    assert.equal(res.scene.analysis_width, 960);
    assert.equal(res.scene.analysis_height, 540);
    assert.equal(res.scene.width, 420);
    assert.equal(res.scene.height, 240);
    assert.equal(res.scene.output_width, 420);
    assert.equal(res.scene.output_height, 240);
    assert.deepEqual(res.scene.roi, [400, 200, 420, 240]);
    assert.equal(res.ir.geometry.width, 420);
    assert.equal(res.ir.geometry.height, 240);
    assert.equal(res.ir.geometry.stageWidth, 420);
    assert.equal(res.ir.geometry.stageHeight, 240);
    await assertReferenceFrames(res.scene, res.outDir, 420, 240);
    const tr = res.ir.kinematics.trajectories[0];
    assert.ok(tr, 'widget inside high-res ROI must be tracked');
    assert.ok(tr.startX >= 0 && tr.startX < 420);
    assert.ok(tr.startY >= 0 && tr.startY < 240);
    for (const kf of tr.keyframes) {
      assert.ok(kf.x >= -0.01 && kf.x + kf.w <= 420 + 0.6, `kf x bounds ${kf.x}+${kf.w}`);
      assert.ok(kf.y >= -0.01 && kf.y + kf.h <= 240 + 0.6, `kf y bounds ${kf.y}+${kf.h}`);
    }
  });

  // 7. VFR timing + short GIFs
  await test('7. VFR MP4 preserves non-uniform pts timestamps; 1/2/3-frame GIFs do not crash', async () => {
    const res = await analyze(join(clipsDir, 'vfr.mp4'), 'vfr');
    assert.equal(res.scene.frames.length, 10);
    const pts = res.scene.frames.map((f) => f.pts);
    const diffs = pts.slice(1).map((v, i) => Math.round((v - pts[i]) * 1000));
    const distinct = new Set(diffs);
    assert.ok(distinct.size >= 3, `expected non-uniform VFR timestamps, got ${JSON.stringify(diffs)}`);
    assert.ok(Math.max(...diffs) - Math.min(...diffs) >= 40, `VFR deltas too uniform: ${JSON.stringify(diffs)}`);
    assert.deepEqual(
      res.curves.frame_times.map((v) => Math.round(v * 1000)),
      res.scene.frames.map((f) => Math.round(f.t * 1000)),
    );
    assert.ok(res.curves.fits.cx && Array.isArray(res.curves.fits.cx.timestamps), 'curves.json must preserve sample timestamps');
    assert.equal(res.curves.fits.cx.timestamps.length, 10);
    const fitDiffs = res.curves.fits.cx.timestamps.slice(1).map((v, i) => Math.round((v - res.curves.fits.cx.timestamps[i]) * 1000));
    assert.ok(new Set(fitDiffs).size >= 3, `curves.json timestamps must stay non-uniform: ${JSON.stringify(fitDiffs)}`);

    for (const n of [1, 2, 3]) {
      const tiny = await analyze(join(clipsDir, `tiny${n}.gif`), `tiny${n}`);
      assert.equal(tiny.scene.frames.length, n);
      assert.equal(tiny.scene.output_width, 80);
      assert.equal(tiny.scene.output_height, 60);
      await assertReferenceFrames(tiny.scene, tiny.outDir, 80, 60);
    }
    const tiny3 = await analyze(join(clipsDir, 'tiny3.gif'), 'tiny3b');
    assert.deepEqual(tiny3.scene.frames.map((f) => Math.round(f.duration_ms)), [60, 120, 200]);
    assert.deepEqual(tiny3.scene.frames.map((f) => Math.round(f.t * 1000)), [0, 60, 180]);
  });

  // 8. Multi-object tracking
  await test('8. multiple moving objects: multiple trajectories with distinct colors/positions', async () => {
    const res = await analyze(join(clipsDir, 'multi.mp4'), 'multi');
    const trajs = res.ir.kinematics.trajectories;
    assert.ok(trajs.length >= 3, `expected >=3 trajectories, got ${trajs.length}`);
    const expected = [[56, 189, 248], [168, 85, 247], [52, 211, 153]];
    const matchedColors = new Set();
    for (const tr of trajs) {
      const bestIdx = expected.findIndex((c) => colorDist(tr.color, c) < 90);
      if (bestIdx >= 0) matchedColors.add(bestIdx);
      assert.ok(tr.width > 30 && tr.width < 90, `pill width ${tr.width}`);
      assert.ok(tr.height > 18 && tr.height < 45, `pill height ${tr.height}`);
      assert.ok(Math.abs(tr.endX - tr.startX) > 60, 'each pill must move horizontally');
      assert.ok(tr.startX >= 0 && tr.endX + tr.width <= 320 + 1);
      assert.ok(tr.startY >= 0 && tr.startY + tr.height <= 180 + 1);
    }
    assert.equal(matchedColors.size, 3, `expected 3 distinct colors, matched ${matchedColors.size}`);
    const ys = trajs.slice(0, 3).map((t) => t.startY).sort((a, b) => a - b);
    assert.ok(ys[1] - ys[0] > 25 && ys[2] - ys[1] > 25, 'trajectories must have distinct Y positions');
  });

  // 9. Rotating spinner GIF
  await test('9. rotating spinner GIF: rotational motion metadata + rotationDeg keyframes + loop', async () => {
    for (const [file, expectedDir] of [['spinner.gif', 1], ['spinner_ccw.gif', -1]]) {
      const res = await analyze(join(clipsDir, file), file.replace('.gif', ''));
      const tr = res.ir.kinematics.trajectories[0];
      assert.ok(tr, 'spinner trajectory missing');
      assert.equal(tr.shape, 'spinner-arc');
      assert.ok(tr.rotationalMotion, 'rotationalMotion metadata missing');
      const rm = tr.rotationalMotion;
      assert.equal(rm.is_rotational, true);
      assert.equal(rm.shape, 'spinner-arc');
      assert.equal(rm.direction, expectedDir, `direction for ${file}`);
      assert.ok(rm.angular_vel_deg_s > 250 && rm.angular_vel_deg_s < 600, `angular vel ${rm.angular_vel_deg_s}`);
      assert.ok(rm.cycle_duration_s > 0.55 && rm.cycle_duration_s < 1.1, `cycle ${rm.cycle_duration_s}`);
      assert.ok(rm.outer_radius > 48 && rm.outer_radius < 62, `outer radius ${rm.outer_radius}`);
      assert.ok(rm.inner_radius > 26 && rm.inner_radius < 40, `inner radius ${rm.inner_radius}`);
      assert.ok(rm.stroke_width > 16 && rm.stroke_width < 28, `stroke width ${rm.stroke_width}`);
      assert.ok(rm.arc_sweep_deg > 8 && rm.arc_sweep_deg < 70, `arc sweep ${rm.arc_sweep_deg}`);
      assert.ok(rm.start_angle_deg >= 0 && rm.start_angle_deg <= 360);
      assert.ok(colorDist(rm.ring_color, [56, 189, 248]) < 35, `ring color ${rm.ring_color}`);
      assert.ok(rm.track_color && colorDist(rm.track_color, [38, 52, 74]) < 35, `track color ${rm.track_color}`);
      assert.equal(rm.loop, true);
      assert.equal(res.ir.kinematics.loop, true);
      assert.ok(tr.keyframes.every((k) => typeof k.rotationDeg === 'number'));
      const rotSpan = Math.abs(tr.keyframes[tr.keyframes.length - 1].rotationDeg - tr.keyframes[0].rotationDeg);
      assert.ok(rotSpan > 250, `expected substantial rotation, got ${rotSpan}`);
      assert.ok(rm.total_rotation_deg * expectedDir > 0);
    }
  });

  // 10. Scale + opacity keyframes
  await test('10. scaling + fading clip: scale and opacity variation captured in trajectory keyframes', async () => {
    const res = await analyze(join(clipsDir, 'scale_fade.gif'), 'scale_fade');
    const tr = res.ir.kinematics.trajectories[0];
    assert.ok(tr, 'scale/fade pill must be tracked');
    const kfs = tr.keyframes;
    assert.ok(kfs.length >= 10);
    const first = kfs[0];
    const last = kfs[kfs.length - 1];
    assert.ok(first.scale < 0.85, `first scale ${first.scale} should be < 0.85`);
    assert.ok(last.scale > 1.15, `last scale ${last.scale} should be > 1.15`);
    assert.ok(last.w > first.w * 1.8, `width should grow: ${first.w} -> ${last.w}`);
    assert.ok(first.opacity < 0.55, `first opacity ${first.opacity} should be < 0.55`);
    assert.ok(last.opacity > 0.82, `last opacity ${last.opacity} should be > 0.82`);
    let scaleInc = 0;
    let opacityInc = 0;
    for (let i = 1; i < kfs.length; i += 1) {
      if (kfs[i].scale >= kfs[i - 1].scale - 0.02) scaleInc += 1;
      if (kfs[i].opacity >= kfs[i - 1].opacity - 0.03) opacityInc += 1;
    }
    assert.ok(scaleInc / (kfs.length - 1) > 0.85, 'scale must increase monotonically');
    assert.ok(opacityInc / (kfs.length - 1) > 0.85, 'opacity must increase monotonically');
  });

  // 11. E2E emit + verify on 1200x600 and 222x80 cropped + wrong-size negative gate
  await test('11. emit + verify E2E on 1200x600 and 222x80 ROI: zero sizeMismatch; wrong-size build fails', async () => {
    for (const [name, srcName, expW, expH] of [
      ['large', 'large', 1200, 600],
      ['roi', 'roi', 222, 80],
    ]) {
      const outDir = join(workDir, 'out', name);
      const emitOut = join(workDir, 'emit', name);
      const verifyOut = join(workDir, 'verify', name);
      await runNode(EMIT, ['--ir', join(outDir, 'component.ir.json'), '--target', 'react', '--name', `Video${name}`, '--out', emitOut], workDir);
      await runNode(VERIFY, ['--serve', emitOut, '--ref-video', outDir, '--out', verifyOut, '--no-fail-exit'], workDir, { allowFailure: true });
      const rep = await readJson(join(verifyOut, 'report.json'));
      assert.equal(rep.sizeMismatchCount, 0, `${name}: expected zero sizeMismatch, got ${rep.sizeMismatchCount}`);
      assert.ok(rep.frames.length >= 2, `${name}: expected compared frames`);
      for (const f of rep.frames) {
        assert.equal(f.sizeMismatch, false, `${name}: frame ${f.index} sizeMismatch`);
        if (f.refSize && f.buildSize) {
          assert.equal(f.refSize.width, expW, `${name}: ref width ${f.refSize.width}`);
          assert.equal(f.refSize.height, expH, `${name}: ref height ${f.refSize.height}`);
          assert.equal(f.buildSize.width, expW, `${name}: build width ${f.buildSize.width}`);
          assert.equal(f.buildSize.height, expH, `${name}: build height ${f.buildSize.height}`);
        }
      }
      assert.ok(['READY', 'READY WITH SUBSTITUTIONS'].includes(rep.verdict), `${name}: verdict ${rep.verdict}`);
    }

    // Intentionally wrong-size build must still fail with sizeMismatch (negative gate).
    const wrongDir = join(workDir, 'wrong-size-build');
    await mkdir(wrongDir, { recursive: true });
    await writeFile(
      join(wrongDir, 'preview.html'),
      `<!doctype html><html><body style="margin:0;background:#0b1020;display:grid;place-items:center;min-height:100vh">
        <div data-uui-target style="width:120px;height:40px;background:#38bdf8"></div>
        <script>window.renderAt = () => {};</script>
      </body></html>`,
    );
    const wrongVerify = join(workDir, 'verify', 'wrong');
    const wrongRes = await runNode(
      VERIFY,
      ['--serve', wrongDir, '--ref-video', join(workDir, 'out', 'roi'), '--out', wrongVerify],
      workDir,
      { allowFailure: true },
    );
    assert.notEqual(wrongRes.code, 0, 'wrong-size build must exit non-zero');
    const wrongRep = await readJson(join(wrongVerify, 'report.json'));
    assert.equal(wrongRep.verdict, 'NOT READY');
    assert.ok(wrongRep.sizeMismatchCount >= 1, 'wrong-size build must trigger sizeMismatch');
    assert.equal(wrongRep.frames[0].sizeMismatch, true);
  });

  // Extra: measurable optical parameter estimation (glass lens + metal ripples)
  await test('12. optical parameter estimation: measured lens refraction/rim/bevel + ripple pitch/flow', async () => {
    const glass = await analyze(join(clipsDir, 'glass-lens.mp4'), 'glass', ['--warp-frames', '0,11']);
    const warp = await readJson(join(glass.outDir, 'warp.json'));
    assert.ok(warp.best && warp.best.params.radial > 0.12 && warp.best.params.radial < 0.20, `radial ${warp.best?.params?.radial}`);
    assert.ok(warp.after_mae < warp.before_mae * 0.85, `warp MAE ${warp.before_mae} -> ${warp.after_mae}`);
    assert.equal(glass.material.material_hint, 'liquid-glass');
    assert.ok(glass.material.glass.lens_warp_detected === true);
    assert.ok(glass.material.glass.rim_width_px > 1 && glass.material.glass.rim_width_px < 20);
    assert.ok(glass.ir.geometry.bevelWidth >= 4 && glass.ir.geometry.bevelWidth <= 20);
    assert.ok(glass.ir.optics.refraction > 0.06 && glass.ir.optics.refraction < 0.16, `refraction ${glass.ir.optics.refraction}`);
    assert.ok(glass.ir.optics.dispersion > 0.03 && glass.ir.optics.dispersion < 0.2, `dispersion ${glass.ir.optics.dispersion}`);
    assert.equal(glass.ir.provenance['optics.bevelWidth'], 'measured');

    const metal = await analyze(join(clipsDir, 'metal-ripples.mp4'), 'metal');
    assert.equal(metal.material.material_hint, 'liquid-metal');
    assert.ok(Math.abs(metal.material.metal.flow_speed_hz - 1.5) < 0.25, `flow ${metal.material.metal.flow_speed_hz}`);
    assert.equal(metal.material.metal.flow_speed_source, 'phase_carrier');
    assert.ok(Math.abs(metal.material.metal.dominant_fft_peaks[0].pitch_px - 24) < 2.5);
    assert.ok(metal.ir.optics.rippleScale > 5.5 && metal.ir.optics.rippleScale < 7.5, `rippleScale ${metal.ir.optics.rippleScale}`);
    assert.ok(metal.ir.optics.speed > 2.2 && metal.ir.optics.speed < 3.2, `speed ${metal.ir.optics.speed}`);
    assert.ok(metal.ir.optics.darkHorizon >= 0.4 && metal.ir.optics.darkHorizon <= 0.95);
    assert.equal(metal.ir.optics.palette.length, 4);
  });

  if (failures.length > 0) {
    console.error(`\n${failures.length} test(s) failed (${passed} passed):`);
    for (const f of failures) console.error(`  x ${f.name}`);
    process.exitCode = 1;
  } else {
    console.log(`\nAll ${passed} video/motion reconstruction tests passed!`);
  }
} finally {
  await rm(workDir, { recursive: true, force: true });
}
