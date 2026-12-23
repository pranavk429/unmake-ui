#!/usr/bin/env node
// Unit tests for unmake-ui v2.0 core compiler modules:
// glsl-debloat.mjs, ir.mjs, shader-kernels.mjs, and emit.mjs.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';

const TEST_DIR = dirname(fileURLToPath(import.meta.url));
const SCRIPTS_DIR = dirname(TEST_DIR);

const { debloatGlsl } = await import(join(SCRIPTS_DIR, 'lib/glsl-debloat.mjs'));
const { createDefaultIr, validateIr, formatIrSummary, buildIrFromUrl } = await import(join(SCRIPTS_DIR, 'lib/ir.mjs'));
const { ARCHETYPES, buildArchetypeFragmentShader, transpileShader } = await import(join(SCRIPTS_DIR, 'lib/shader-kernels.mjs'));

let passed = 0;
async function test(name, fn) {
  process.stdout.write(`  [v2-unit] ${name} ... `);
  await fn();
  passed += 1;
  console.log('ok');
}

function runNode(script, args, cwd) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [join(SCRIPTS_DIR, script), ...args], { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    child.stdout.on('data', (c) => { out += c; });
    child.stderr.on('data', (c) => { err += c; });
    child.on('close', (code) => {
      if (code !== 0) reject(new Error(`exit ${code}\n${out}\n${err}`));
      else resolve(out);
    });
  });
}

console.log('unmake-ui v2.0 Core Unit Tests\n');

await test('glsl-debloat strips dead Three.js #ifdef blocks and extracts metadata', () => {
  const bloated = `#version 300 es
precision highp float;
#define PI 3.14159265
#ifdef USE_SHADOWMAP
  uniform sampler2D directionalShadowMap[4];
  float calcShadow() { return 0.5; }
#endif
#ifdef USE_FOG
  uniform vec3 fogColor;
#endif
uniform float uTime;
uniform vec2 uResolution;
uniform sampler2D uBackground;
float sdRoundBox(vec2 p, vec2 b, float r) {
  vec2 q = abs(p) - b + r;
  return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
}
void main() {
  float d = sdRoundBox(vec2(0.0), vec2(0.5), 0.1);
  vec3 c = vec3(refract(vec3(0.0,0.0,-1.0), vec3(0.0,0.0,1.0), 0.7));
  fragColor = vec4(c, 1.0);
}
`;
  const res = debloatGlsl(bloated);
  assert.ok(!res.cleanSource.includes('USE_SHADOWMAP'), 'must strip inactive USE_SHADOWMAP block');
  assert.ok(!res.cleanSource.includes('USE_FOG'), 'must strip inactive USE_FOG block');
  assert.ok(res.cleanSource.includes('sdRoundBox'), 'must preserve active user math');
  assert.ok(res.uniforms.includes('uTime') && res.uniforms.includes('uResolution'));
  assert.ok(res.samplers.includes('uBackground'));
  assert.equal(res.features.hasSdf, true);
  assert.equal(res.features.hasRefraction, true);
  assert.ok(res.lineCountClean < res.lineCountRaw);
});

await test('ir.mjs creates, validates, and formats compact <=60-line IR', () => {
  const ir = createDefaultIr({
    name: 'LiquidDock',
    archetype: 'liquid-glass',
    geometry: { width: 360, height: 92, radius: 36, squircleN: 4.2, bevelWidth: 20 },
    optics: { refraction: 0.055, dispersion: 0.22 },
  });
  const check = validateIr(ir);
  assert.equal(check.valid, true, `expected valid IR, got errors: ${check.errors.join(', ')}`);
  assert.equal(ir.geometry.squircleN, 4.2);

  const summary = formatIrSummary(ir);
  const lines = summary.trim().split('\n');
  assert.ok(lines.length > 5 && lines.length <= 60, `IR summary must be <=60 lines, got ${lines.length}`);
  assert.match(summary, /liquid-glass/);

  const built = buildIrFromUrl({
    blueprint: { root: { tag: 'div', selector: '#card', rect: { width: 320, height: 200 }, styles: { borderRadius: '28px' } }, elements: [] },
    tokens: { pageBackground: '#0b1020', backgrounds: [{ value: '#111827', count: 1 }], textColors: [{ value: '#f8fafc', count: 1 }], typography: [] },
    forensics: { url: 'http://example.com', shaders: [], uniforms: ['uTime', 'uMouse'], uniformSamples: {}, uniformCausality: { uTime: { binding: 'clock', rate: 1 } } },
    probe: { hover: [], pointerSweep: [{ changed: true }], drag: { moved: false } },
    material: { materialHint: 'liquid-metal', hasWebGL: true, hasSvgDisplacement: false, pointerReactive: true, draggable: false },
  });
  assert.equal(built.archetype, 'liquid-metal');
  assert.equal(built.uniforms.uTime.binding, 'clock');
});

await test('shader-kernels.mjs builds all 6 archetypes and transpiles to WGSL/Metal/SkSL/Flutter', () => {
  assert.ok(ARCHETYPES.includes('liquid-glass'));
  assert.ok(ARCHETYPES.includes('liquid-metal'));
  assert.ok(ARCHETYPES.includes('fluid-sim'));
  assert.ok(ARCHETYPES.includes('aurora-mesh'));
  assert.ok(ARCHETYPES.includes('holo-card-3d'));
  assert.ok(ARCHETYPES.includes('kinetic-dom'));

  const ir = createDefaultIr({ archetype: 'liquid-metal', optics: { iridescence: 0.55 } });
  for (const arch of ['liquid-glass', 'liquid-metal', 'fluid-sim', 'aurora-mesh', 'holo-card-3d']) {
    const glsl = buildArchetypeFragmentShader(arch, ir);
    assert.match(glsl, /#version 300 es/);
    assert.match(glsl, /void main\(\)/);
  }

  const metalGlsl = buildArchetypeFragmentShader('liquid-metal', ir);
  const msl = transpileShader(metalGlsl, 'metal', { fnName: 'liquidMetalEffect' });
  assert.match(msl, /#include <metal_stdlib>/);
  assert.match(msl, /\[\[ stitchable \]\] half4 liquidMetalEffect/);
  assert.ok(!msl.includes('vec3('), 'MSL must convert vec3 to float3');

  const sksl = transpileShader(metalGlsl, 'sksl');
  assert.match(sksl, /half4 main\(float2 fragCoord\)/);
  assert.ok(!sksl.includes('#version 300 es'));

  const flutter = transpileShader(metalGlsl, 'flutter');
  assert.match(flutter, /#include <flutter\/runtime_effect\.glsl>/);
  assert.match(flutter, /FlutterFragCoord\(\)/);

  const wgsl = transpileShader(metalGlsl, 'wgsl');
  assert.match(wgsl, /@fragment/);
  assert.match(wgsl, /vec4<f32>/);
});

await test('emit.mjs compiles IR to all 8 target formats plus deterministic preview.html', async () => {
  const workDir = await mkdtemp(join(tmpdir(), 'uui-emit-test-'));
  try {
    const ir = createDefaultIr({ name: 'ChromePill', archetype: 'liquid-metal', optics: { iridescence: 0.45 } });
    const irPath = join(workDir, 'component.ir.json');
    await import('node:fs/promises').then((fs) => fs.writeFile(irPath, JSON.stringify(ir, null, 2)));

    const targets = ['react', 'html', 'framer', 'vue', 'svelte', 'swiftui', 'rn-skia', 'flutter'];
    for (const target of targets) {
      const outDir = join(workDir, `out-${target}`);
      await runNode('emit.mjs', ['--ir', irPath, '--target', target, '--out', outDir], workDir);
      assert.ok(existsSync(join(outDir, 'preview.html')), `${target} must emit preview.html`);
      const preview = await readFile(join(outDir, 'preview.html'), 'utf8');
      assert.match(preview, /window\.renderAt\s*=/, `${target} preview must expose window.renderAt`);
      assert.match(preview, /data-uui-target/, `${target} preview must expose data-uui-target`);
    }
    const reactSrc = await readFile(join(workDir, 'out-react/ChromePill.tsx'), 'utf8');
    assert.match(reactSrc, /export interface ChromePillProps/);
    const framerSrc = await readFile(join(workDir, 'out-framer/ChromePill.tsx'), 'utf8');
    assert.match(framerSrc, /addPropertyControls/);
    const swiftSrc = await readFile(join(workDir, 'out-swiftui/ChromePill.metal'), 'utf8');
    assert.match(swiftSrc, /\[\[ stitchable \]\]/);
    const flutterFrag = await readFile(join(workDir, 'out-flutter/shaders/chrome-pill.frag'), 'utf8');
    assert.match(flutterFrag, /flutter\/runtime_effect\.glsl/);
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
});

console.log(`\nAll ${passed} v2.0 unit tests passed!`);
