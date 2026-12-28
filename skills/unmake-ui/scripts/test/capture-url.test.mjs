import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import test from 'node:test';
import { shutdownDaemon } from '../lib/browser.mjs';

const execFileAsync = promisify(execFile);
const SCRIPTS_DIR = resolve(fileURLToPath(new URL('..', import.meta.url)));
const CAPTURE_SCRIPT = join(SCRIPTS_DIR, 'capture-url.mjs');

const TEST_PAGE_HTML = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>v4 Forensics Fixture</title>
<style>
  :root { --accent: #38bdf8; }
  body { margin: 0; background: #090d16; color: #f8fafc; font-family: system-ui, sans-serif; }
  nav { display: flex; gap: 16px; padding: 16px 32px; background: #111827; border-bottom: 1px solid #1f2937; }
  main { padding: 48px 32px; display: flex; gap: 32px; align-items: center; }
  #cta-btn {
    padding: 14px 28px;
    border-radius: 999px;
    border: 1px solid rgba(56, 189, 248, 0.4);
    background: #1e293b;
    color: #f8fafc;
    font-size: 16px;
    font-weight: 600;
    cursor: pointer;
    transition: background-color 180ms ease, transform 180ms ease;
  }
  #cta-btn:hover {
    background: #38bdf8;
    color: #090d16;
    transform: translateY(-3px) scale(1.04);
  }
  #cta-btn:active {
    background: #0284c7;
    transform: translateY(1px) scale(0.97);
  }
  footer {
    margin-top: 40px;
    position: relative;
    height: 280px;
    overflow: hidden;
    border-top: 1px solid rgba(255,255,255,0.12);
  }
  footer canvas {
    width: 100%;
    height: 100%;
    display: block;
  }
  .footer-label {
    position: absolute;
    inset: 0;
    display: grid;
    place-items: center;
    pointer-events: none;
    font-size: 28px;
    font-weight: 700;
  }
</style>
</head>
<body>
  <nav aria-label="Primary">
    <a href="#features">Features</a>
    <a href="#pricing">Pricing</a>
  </nav>
  <main>
    <section id="hero-card" style="padding:24px;border-radius:16px;background:#111827;width:360px;">
      <h1>Liquid UI Engine</h1>
      <button id="cta-btn" type="button">Launch Studio</button>
    </section>
  </main>
  <footer id="shader-footer">
    <canvas id="metal-canvas" width="600" height="280"></canvas>
    <div class="footer-label">Liquid Metal Footer</div>
  </footer>
  <script>
    const canvas = document.getElementById('metal-canvas');
    const gl = canvas.getContext('webgl2');
    if (gl) {
      const vs = \`#version 300 es
        in vec2 aPos;
        out vec2 vUv;
        void main() {
          vUv = aPos * 0.5 + 0.5;
          gl_Position = vec4(aPos, 0.0, 1.0);
        }\`;
      const fs = \`#version 300 es
        precision highp float;
        in vec2 vUv;
        uniform float uTime;
        uniform vec2 uMouse;
        uniform vec2 uResolution;
        uniform vec3 uTint;
        out vec4 fragColor;
        void main() {
          float w = 0.5 + 0.5 * sin(vUv.x * 10.0 + uTime * 2.5 + uMouse.x * 4.0);
          vec3 col = mix(vec3(0.08, 0.1, 0.16), uTint, w);
          fragColor = vec4(col, 1.0);
        }\`;
      const compile = (type, src) => {
        const s = gl.createShader(type);
        gl.shaderSource(s, src);
        gl.compileShader(s);
        return s;
      };
      const prog = gl.createProgram();
      gl.attachShader(prog, compile(gl.VERTEX_SHADER, vs));
      gl.attachShader(prog, compile(gl.FRAGMENT_SHADER, fs));
      gl.linkProgram(prog);
      const buf = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1,-1, 1,-1, -1,1, 1,1]), gl.STATIC_DRAW);
      const locPos = gl.getAttribLocation(prog, 'aPos');
      gl.enableVertexAttribArray(locPos);
      gl.vertexAttribPointer(locPos, 2, gl.FLOAT, false, 0, 0);

      let mouse = [0.5, 0.5];
      canvas.addEventListener('pointermove', (e) => {
        const r = canvas.getBoundingClientRect();
        mouse = [(e.clientX - r.left) / Math.max(1, r.width), (e.clientY - r.top) / Math.max(1, r.height)];
      });
      const uTime = gl.getUniformLocation(prog, 'uTime');
      const uMouse = gl.getUniformLocation(prog, 'uMouse');
      const uRes = gl.getUniformLocation(prog, 'uResolution');
      const uTint = gl.getUniformLocation(prog, 'uTint');
      const t0 = performance.now();
      function frame(now) {
        gl.viewport(0, 0, canvas.width, canvas.height);
        gl.useProgram(prog);
        gl.uniform1f(uTime, (now - t0) * 0.001);
        gl.uniform2f(uMouse, mouse[0], mouse[1]);
        gl.uniform2f(uRes, canvas.width, canvas.height);
        gl.uniform3f(uTint, 0.22, 0.74, 0.97);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        requestAnimationFrame(frame);
      }
      requestAnimationFrame(frame);
    }
  </script>
</body>
</html>`;

async function startFixtureServer() {
  const srv = createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(TEST_PAGE_HTML);
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const { port } = srv.address();
  return {
    url: `http://127.0.0.1:${port}/`,
    close: () => new Promise((r) => srv.close(r)),
  };
}

test('capture-url v4 supports Scout Set-of-Mark, --hint Auto-Lock with WebGL uniform causality, 0ms pseudo-state diff, and SSRF guard', async () => {
  const fixture = await startFixtureServer();
  const tmp = await mkdtemp(join(tmpdir(), 'uui-cap-'));
  try {
    // 1. SSRF protection blocks localhost without --allow-local
    await assert.rejects(
      execFileAsync(process.execPath, [CAPTURE_SCRIPT, fixture.url, '--out', join(tmp, 'ssrf')]),
      /Blocked private\/local host/,
    );

    // 2. Bare URL triggers Scout Set-of-Mark mode
    const scoutDir = join(tmp, 'scout');
    const scoutOut = await execFileAsync(process.execPath, [
      CAPTURE_SCRIPT,
      fixture.url,
      '--allow-local',
      '--out',
      scoutDir,
    ]);
    assert.match(scoutOut.stdout, /NEEDS_TARGET/i);
    assert.equal(existsSync(join(scoutDir, 'scout.png')), true);
    const scoutJson = JSON.parse(await readFile(join(scoutDir, 'scout.json'), 'utf8'));
    assert.equal(scoutJson.status, 'NEEDS_TARGET');
    assert.ok(scoutJson.candidates.length >= 2, 'should find multiple semantic candidates');

    // 3. --hint "liquid metal shader footer" Auto-Locks onto footer & captures WebGL shader + uniform causality
    const footerDir = join(tmp, 'footer');
    const t0 = performance.now();
    await execFileAsync(process.execPath, [
      CAPTURE_SCRIPT,
      fixture.url,
      '--allow-local',
      '--hint',
      'liquid metal shader footer',
      '--out',
      footerDir,
    ]);
    const footerMs = performance.now() - t0;
    assert.equal(existsSync(join(footerDir, 'component.png')), true);
    assert.equal(existsSync(join(footerDir, 'context.png')), true);
    const footerForensics = JSON.parse(await readFile(join(footerDir, 'forensics.json'), 'utf8'));
    assert.equal(footerForensics.version, '4.0');
    assert.equal(footerForensics.target.tag, 'footer');
    assert.ok(footerForensics.gpu.passes.length >= 1, 'should capture WebGL draw pass');
    assert.equal(footerForensics.gpu.uniformCausality.uTime.role, 'time');
    assert.equal(footerForensics.gpu.uniformCausality.uMouse.role, 'pointer');
    assert.equal(footerForensics.gpu.uniformCausality.uTint.role, 'constant');
    assert.ok(footerMs < 10000, `capture should be fast (<10s), took ${footerMs.toFixed(0)}ms`);

    // 4. --selector "#cta-btn" extracts 0ms CSS.forcePseudoState :hover and :active diffs
    const btnDir = join(tmp, 'btn');
    await execFileAsync(process.execPath, [
      CAPTURE_SCRIPT,
      fixture.url,
      '--allow-local',
      '--selector',
      '#cta-btn',
      '--out',
      btnDir,
    ]);
    const btnForensics = JSON.parse(await readFile(join(btnDir, 'forensics.json'), 'utf8'));
    assert.ok(btnForensics.pseudoStates.hover.backgroundColor, 'should detect :hover backgroundColor change');
    assert.ok(btnForensics.pseudoStates.hover.transform, 'should detect :hover transform change');
    assert.ok(btnForensics.pseudoStates.active.backgroundColor, 'should detect :active backgroundColor change');
    assert.equal(existsSync(join(btnDir, 'states', 'hover.png')), true);
  } finally {
    await fixture.close();
    await rm(tmp, { recursive: true, force: true });
    await shutdownDaemon();
  }
});
