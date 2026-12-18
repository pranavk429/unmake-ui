#!/usr/bin/env node
// Runtime prerequisite check for unmake-ui (by Pranav / @pranavk429).
// Verifies both the Live URL pipeline (Node >=20, Playwright, sharp, pixelmatch, Chromium)
// and the Video/GIF pipeline (Python 3, numpy, scipy, Pillow, ffmpeg, ffprobe).
import { execFileSync } from 'node:child_process';
import { parseArgs } from 'node:util';
import { launchBrowser } from './lib/browser.mjs';

const { values } = parseArgs({
  options: {
    'url-only': { type: 'boolean', default: false },
    help: { type: 'boolean', short: 'h', default: false },
  },
});

if (values.help) {
  console.log(`Usage: node doctor.mjs [--url-only]

Checks runtime prerequisites for unmake-ui:
  - URL pipeline:   Node.js >= 20, playwright-core, sharp, pixelmatch, local Chromium
  - Video pipeline: Python 3.9+, numpy, scipy, pillow, ffmpeg, ffprobe
`);
  process.exit(0);
}

const major = Number(process.versions.node.split('.')[0]);
console.log('unmake-ui doctor — by Pranav (@pranavk429)');
console.log('\n[URL & Verification Pipeline]');
console.log(`- Node.js: ${process.versions.node} ${major >= 20 ? '(ok)' : '(requires >=20)'}`);
if (major < 20) process.exit(1);

for (const pkg of ['playwright-core', 'sharp', 'pixelmatch']) {
  try {
    await import(pkg);
    console.log(`- ${pkg}: ok`);
  } catch (error) {
    console.error(`- ${pkg}: MISSING (${error.message})`);
    process.exit(1);
  }
}

const browser = await launchBrowser();
const version = browser.version();
const source = browser.__unmakeSource || 'unknown';
await browser.close();
console.log(`- Chromium: ${version} via ${source} (ok)`);

if (!values['url-only']) {
  console.log('\n[Video/GIF Analysis Pipeline]');
  let videoOk = true;

  const checkBin = (bin, args) => {
    try {
      const out = execFileSync(bin, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
      return out.trim().split('\n')[0];
    } catch {
      return null;
    }
  };

  const pyVer = checkBin('python3', ['--version']);
  if (pyVer) {
    console.log(`- ${pyVer}: ok`);
  } else {
    console.error('- python3: MISSING');
    videoOk = false;
  }

  if (pyVer) {
    try {
      const pkgs = execFileSync(
        'python3',
        ['-c', 'import numpy, scipy, PIL; print(f"numpy {numpy.__version__}, scipy {scipy.__version__}, pillow {PIL.__version__}")'],
        { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
      ).trim();
      console.log(`- Python packages: ${pkgs} (ok)`);
    } catch {
      console.error('- Python packages: MISSING (run: pip install -r skills/unmake-ui/scripts/requirements.txt)');
      videoOk = false;
    }
  }

  for (const bin of ['ffmpeg', 'ffprobe']) {
    const line = checkBin(bin, ['-version']);
    if (line) {
      console.log(`- ${bin}: ${line} (ok)`);
    } else {
      console.error(`- ${bin}: MISSING (install FFmpeg)`);
      videoOk = false;
    }
  }

  if (!videoOk) {
    console.error('\nURL pipeline is ready, but Video/GIF pipeline has missing prerequisites.');
    process.exit(1);
  }
}

console.log('\nAll checks passed.');
