#!/usr/bin/env node
// Comprehensive Unit Test Suite for unmake-ui v3.0 core modules:
// common.mjs, glsl-debloat.mjs, ir.mjs, shader-kernels.mjs, static-server.mjs, and emit.mjs.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const TEST_DIR = dirname(fileURLToPath(import.meta.url));
const SCRIPTS_DIR = dirname(TEST_DIR);
const SCRIPTS_NODE_MODULES = join(SCRIPTS_DIR, 'node_modules');

const {
  isPrivateHost,
  escapeHtml,
  sanitizeCssValue,
  safeJsonForScript,
  isPathContained,
  parseSize,
} = await import(join(SCRIPTS_DIR, 'lib/common.mjs'));

const { debloatGlsl } = await import(join(SCRIPTS_DIR, 'lib/glsl-debloat.mjs'));
const { createDefaultIr, validateIr, formatIrSummary, buildIrFromUrl } = await import(join(SCRIPTS_DIR, 'lib/ir.mjs'));
const {
  SHADER_ARCHETYPES,
  ARCHETYPES,
  buildArchetypeFragmentShader,
  getKernelManifest,
  transpileShader,
} = await import(join(SCRIPTS_DIR, 'lib/shader-kernels.mjs'));
const { serveDirectory } = await import(join(SCRIPTS_DIR, 'lib/static-server.mjs'));

let passed = 0;
async function test(name, fn) {
  process.stdout.write(`  [unit] ${name} ... `);
  await fn();
  passed += 1;
  console.log('ok');
}

async function runNode(script, args, cwd) {
  try {
    const { stdout, stderr } = await execFileAsync(process.execPath, [join(SCRIPTS_DIR, script), ...args], {
      cwd,
      maxBuffer: 10 * 1024 * 1024,
    });
    return { code: 0, stdout, stderr };
  } catch (err) {
    return {
      code: typeof err.code === 'number' ? err.code : 1,
      stdout: err.stdout || '',
      stderr: err.stderr || err.message || '',
    };
  }
}

async function rawHttpRequest(urlStr, method = 'GET', rawPath = null) {
  const u = new URL(urlStr);
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: u.hostname,
        port: u.port,
        path: rawPath ?? u.pathname + u.search,
        method,
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          resolve({
            status: res.statusCode,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf8'),
          });
        });
      },
    );
    req.on('error', reject);
    req.end();
  });
}

async function runStrictTypecheck(outDir, tsxFiles) {
  const tscBin = join(SCRIPTS_NODE_MODULES, '.bin', process.platform === 'win32' ? 'tsc.cmd' : 'tsc');
  assert.ok(existsSync(tscBin), `tsc binary not found at ${tscBin}`);
  const tsconfigPath = join(outDir, '.uui-unit-tsconfig.json');
  const cssDeclPath = join(outDir, '.uui-unit-css.d.ts');
  await writeFile(cssDeclPath, "declare module '*.css';\n", 'utf8');
  await writeFile(
    tsconfigPath,
    JSON.stringify(
      {
        compilerOptions: {
          target: 'ES2020',
          module: 'ESNext',
          moduleResolution: 'bundler',
          jsx: 'react-jsx',
          strict: true,
          noEmit: true,
          skipLibCheck: true,
          esModuleInterop: true,
          allowSyntheticDefaultImports: true,
          lib: ['ES2020', 'DOM', 'DOM.Iterable'],
          typeRoots: [join(SCRIPTS_NODE_MODULES, '@types')],
          baseUrl: '.',
          paths: {
            react: [join(SCRIPTS_NODE_MODULES, '@types/react/index.d.ts')],
            'react/*': [join(SCRIPTS_NODE_MODULES, '@types/react/*')],
            'react-dom': [join(SCRIPTS_NODE_MODULES, '@types/react-dom/index.d.ts')],
            'react-dom/*': [join(SCRIPTS_NODE_MODULES, '@types/react-dom/*')],
          },
        },
        files: [cssDeclPath, ...tsxFiles.map((f) => join(outDir, f))],
      },
      null,
      2,
    ),
    'utf8',
  );
  try {
    await execFileAsync(tscBin, ['--project', tsconfigPath, '--noEmit'], {
      cwd: outDir,
      maxBuffer: 10 * 1024 * 1024,
    });
  } finally {
    await rm(tsconfigPath, { force: true }).catch(() => {});
    await rm(cssDeclPath, { force: true }).catch(() => {});
  }
}

console.log('unmake-ui v3.0 Core Unit Tests\n');

// ---------------------------------------------------------------------------
// 1. common.mjs
// ---------------------------------------------------------------------------
await test('common.mjs: isPrivateHost handles IPv4, IPv6, CGNAT, and *.localhost', () => {
  // Private IPv4
  for (const h of ['127.0.0.1', '127.255.255.254', '10.0.0.1', '172.16.0.1', '172.31.255.255', '192.168.1.42', '169.254.169.254', '0.0.0.0', '224.0.0.1', '198.18.0.1']) {
    assert.equal(isPrivateHost(h), true, `expected ${h} to be private`);
  }
  // CGNAT 100.64.0.0/10
  assert.equal(isPrivateHost('100.64.0.1'), true);
  assert.equal(isPrivateHost('100.127.255.254'), true);
  assert.equal(isPrivateHost('100.63.255.255'), false);
  assert.equal(isPrivateHost('100.128.0.1'), false);

  // Private IPv6 & IPv4-mapped IPv6
  for (const h of ['::1', '[::1]', '::', 'fc00::1', 'fd12:3456::1', 'fe80::1', '[fe80::1%eth0]', '::ffff:127.0.0.1', '::ffff:7f00:1', '::ffff:10.0.0.1', 'ff02::1']) {
    assert.equal(isPrivateHost(h), true, `expected IPv6 ${h} to be private`);
  }

  // Localhost & local domains
  for (const h of ['localhost', 'localhost.', 'app.localhost', 'sub.app.localhost', 'printer.local', 'meta.internal', 'host.localdomain']) {
    assert.equal(isPrivateHost(h), true, `expected host ${h} to be private`);
  }

  // Public hosts
  for (const h of ['8.8.8.8', '1.1.1.1', '172.15.255.255', '172.32.0.1', '2606:4700:4700::1111', 'example.com', 'notlocalhost.com']) {
    assert.equal(isPrivateHost(h), false, `expected ${h} to be public`);
  }
});

await test('common.mjs: escapeHtml, sanitizeCssValue, safeJsonForScript, isPathContained, parseSize', () => {
  assert.equal(
    escapeHtml(`<img src="x" onerror='alert(1)'> &`),
    '&lt;img src=&quot;x&quot; onerror=&#39;alert(1)&#39;&gt; &amp;',
  );

  const badCss = `red; } </style><script>alert(1)</script> expression(alert(1)) @import url("javascript:alert(1)")`;
  const cleanCss = sanitizeCssValue(badCss, '#000');
  assert.ok(!cleanCss.includes('</style'), 'must strip </style>');
  assert.ok(!cleanCss.includes('expression('), 'must strip expression(');
  assert.ok(!cleanCss.toLowerCase().includes('javascript:'), 'must strip javascript:');
  assert.ok(!cleanCss.includes('@import'), 'must strip @import');
  assert.ok(!/[;{}]/.test(cleanCss), 'must strip ; { }');
  assert.equal(sanitizeCssValue('rgba(15, 23, 42, 0.85)'), 'rgba(15, 23, 42, 0.85)');

  const jsonSafe = safeJsonForScript({ html: '</script><script>window.__xss=1</script>&\u2028\u2029' });
  assert.ok(!jsonSafe.includes('</script>'), 'safeJsonForScript must escape </script>');
  assert.ok(jsonSafe.includes('\\u003c/script\\u003e'));
  assert.ok(jsonSafe.includes('\\u2028') && jsonSafe.includes('\\u2029'));
  assert.deepEqual(JSON.parse(jsonSafe), { html: '</script><script>window.__xss=1</script>&\u2028\u2029' });

  assert.equal(isPathContained('/tmp/uui-root', '/tmp/uui-root/a/b.glsl'), true);
  assert.equal(isPathContained('/tmp/uui-root', 'sub/file.glsl'), true);
  assert.equal(isPathContained('/tmp/uui-root', '/tmp/uui-root'), true);
  assert.equal(isPathContained('/tmp/uui-root', '/tmp/uui-root2/secret.txt'), false, 'sibling prefix must be rejected');
  assert.equal(isPathContained('/tmp/uui-root', '../uui-root2/secret.txt'), false);

  assert.deepEqual(parseSize('1440x900'), { width: 1440, height: 900 });
  assert.deepEqual(parseSize('12x24'), { width: 64, height: 64 }, 'parseSize must clamp min to 64');
  assert.deepEqual(parseSize('8000x5000'), { width: 4096, height: 4096 }, 'parseSize must clamp max to 4096');
});

// ---------------------------------------------------------------------------
// 2. glsl-debloat.mjs
// ---------------------------------------------------------------------------
await test('glsl-debloat.mjs: qualifiers, layout, commas, comments, #define 0/#ifdef/#elif/#undef, multi-signal', () => {
  const shader = `#version 300 es
precision highp float;
#define ZERO_FLAG 0
#define MODE 2
#define TEMP_ON 1
#ifdef USE_SHADOWMAP
  uniform sampler2D directionalShadowMap[4];
#endif
#ifdef ZERO_FLAG
  uniform highp float uKeptBecauseDefined;
#endif
#if ZERO_FLAG
  uniform float uStrippedBecauseZero;
#elif MODE == 2
  layout(location = 0) uniform mediump vec2 uResolution, uOffset;
#else
  uniform float uStrippedElse;
#endif
#undef TEMP_ON
#ifdef TEMP_ON
  uniform float uStrippedAfterUndef;
#endif
// uniform float uLineCommentFake;
/* uniform vec3 uBlockCommentFake;
   float navierStokes() { return 0.0; } */
uniform highp float uTime;
uniform float uA, uB[3];
uniform sampler2D uBackground;
// Single weak signal "velocity" and "glow" should NOT trigger hasFluid/hasAurora
uniform vec2 velocity;
uniform float glow;
float sdRoundBox(vec2 p, vec2 b, float r) {
  vec2 q = abs(p) - b + r;
  return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
}
void main() {
  fragColor = vec4(uTime + uA + uB[0] + glow + velocity.x, 0.0, 0.0, 1.0);
}
`;
  const res = debloatGlsl(shader);
  assert.ok(!res.cleanSource.includes('USE_SHADOWMAP'), 'must strip USE_SHADOWMAP');
  assert.ok(res.uniforms.includes('uKeptBecauseDefined'), '#define ZERO_FLAG 0 must satisfy #ifdef ZERO_FLAG');
  assert.ok(!res.uniforms.includes('uStrippedBecauseZero'), '#if ZERO_FLAG must be false when ZERO_FLAG is 0');
  assert.ok(res.uniforms.includes('uResolution') && res.uniforms.includes('uOffset'), 'must parse layout + precision + comma declarators inside #elif MODE == 2');
  assert.ok(!res.uniforms.includes('uStrippedElse'), '#else after matching #elif must be stripped');
  assert.ok(!res.uniforms.includes('uStrippedAfterUndef'), '#undef must deactivate subsequent #ifdef');
  assert.ok(!res.uniforms.includes('uLineCommentFake'), 'must ignore // commented uniforms');
  assert.ok(!res.uniforms.includes('uBlockCommentFake'), 'must ignore /* */ commented uniforms');
  assert.ok(res.uniforms.includes('uTime') && res.uniforms.includes('uA') && res.uniforms.includes('uB'));
  assert.ok(res.samplers.includes('uBackground'));
  assert.equal(res.features.hasSdf, true);
  assert.equal(res.features.hasFluid, false, 'single velocity uniform must NOT falsely set hasFluid');
  assert.equal(res.features.hasAurora, false, 'single glow uniform must NOT falsely set hasAurora');

  // Multi-signal positive tests
  const fluidRes = debloatGlsl('uniform float uCurl; uniform float uViscosity; void main(){ float x = curl + viscosity; }');
  assert.equal(fluidRes.features.hasFluid, true, 'curl + viscosity should set hasFluid=true');
  const auroraRes = debloatGlsl('float fbm(vec2 p){return 0.0;} void main(){ vec3 gradient = vec3(1.0); float ribbon = fbm(vec2(0.0)); }');
  assert.equal(auroraRes.features.hasAurora, true, 'ribbon + fbm + gradient should set hasAurora=true');
});

// ---------------------------------------------------------------------------
// 3. ir.mjs v3.0
// ---------------------------------------------------------------------------
await test('ir.mjs v3.0: v2->v3 upgrade, validation, provenance, monochrome palette, % radius, summary <=65 lines', () => {
  // v2 -> v3 upgrade
  const v2Raw = {
    version: '2.0',
    name: 'LegacyGlass',
    archetype: 'liquid-glass',
    geometry: { width: 300, height: 180, radius: 24 },
    optics: { refraction: 0.05, palette: ['#111111', '#f8fafc'] },
  };
  const upgraded = createDefaultIr(v2Raw);
  assert.equal(upgraded.version, '3.0');
  assert.equal(validateIr(upgraded).valid, true);
  assert.equal(upgraded.strategy.primary, 'webgl-shader');
  assert.deepEqual(upgraded.optics.palette, ['#111111', '#f8fafc'], 'must preserve 2-color monochrome palette without fake neon padding');

  // Empty palette stays empty when explicitly provided
  const emptyPal = createDefaultIr({ archetype: 'interactive-dom', optics: { palette: [] } });
  assert.deepEqual(emptyPal.optics.palette, []);

  // Provenance validation
  const withProv = createDefaultIr({
    archetype: 'interactive-dom',
    provenance: { 'geometry.size': 'measured', 'optics.palette': 'inferred', bogus: 'fake-tag' },
  });
  assert.equal(withProv.provenance['geometry.size'], 'measured');
  assert.equal(withProv.provenance['optics.palette'], 'inferred');
  assert.equal(withProv.provenance.bogus, undefined);

  // Invalid IR rejection
  assert.equal(validateIr({ ...upgraded, version: '2.0' }).valid, false);
  assert.equal(validateIr({ ...upgraded, archetype: 'not-real' }).valid, false);
  assert.equal(validateIr({ ...upgraded, geometry: { width: 4, height: 100, radius: 0 } }).valid, false);
  assert.equal(validateIr({ ...upgraded, passes: [] }).valid, false);
  assert.equal(validateIr({ ...upgraded, strategy: { primary: 'bad', renderMode: 'dom', confidence: 0.5 } }).valid, false);

  // % borderRadius parsing in buildIrFromUrl + monochrome palette preservation
  const built = buildIrFromUrl({
    blueprint: {
      root: { tag: 'div', selector: '#pill', rect: { width: 120, height: 80 }, styles: { borderRadius: '50%' } },
      elements: [
        { tag: 'button', role: 'tab', text: 'One', ariaSelected: true, rect: { x: 0, y: 0, width: 40, height: 32 }, styles: {} },
        { tag: 'button', role: 'tab', text: 'Two', ariaSelected: false, rect: { x: 40, y: 0, width: 40, height: 32 }, styles: {} },
      ],
    },
    tokens: {
      pageBackground: '#ffffff',
      backgrounds: [{ value: 'rgb(17, 17, 17)', count: 2 }],
      textColors: [{ value: 'rgb(255, 255, 255)', count: 2 }],
      typography: [],
    },
    forensics: { url: 'https://example.com', targetShaders: [], shaders: [], uniforms: [], uniformSamples: {}, uniformCausality: {} },
    probe: { hover: [], pointerSweep: [], drag: { moved: false } },
    material: { materialHint: 'interactive-dom', hasWebGL: false, hasTargetWebGL: false, hasSvgDisplacement: false, pointerReactive: false, draggable: false },
  });
  assert.equal(built.version, '3.0');
  assert.equal(built.archetype, 'interactive-dom');
  assert.equal(built.geometry.radius, 40, '50% borderRadius on 120x80 must resolve to 40px');
  assert.deepEqual(built.optics.palette, ['#ffffff', '#111111'], 'monochrome palette must not be padded with neon defaults');
  assert.equal(built.provenance['geometry.radius'], 'measured');
  assert.equal(built.structure.controls[0]?.kind, 'tabs');

  const summary = formatIrSummary(built);
  const lines = summary.trim().split('\n');
  assert.ok(lines.length >= 6 && lines.length <= 65, `formatIrSummary must be <=65 lines, got ${lines.length}`);
});

// ---------------------------------------------------------------------------
// 4. shader-kernels.mjs
// ---------------------------------------------------------------------------
await test('shader-kernels.mjs: manifests, liquid-metal dome SDF, non-shader throw, 4-target transpile', () => {
  assert.deepEqual(SHADER_ARCHETYPES, ['liquid-glass', 'liquid-metal', 'fluid-sim', 'aurora-mesh', 'holo-card-3d']);
  assert.ok(ARCHETYPES.includes('kinetic-dom'));

  // Non-shader archetypes must throw
  for (const nonShader of ['interactive-dom', 'kinetic-dom', 'svg-glass', 'css-backdrop']) {
    assert.throws(() => buildArchetypeFragmentShader(nonShader, {}), /non-shader/i, `${nonShader} must throw`);
    assert.throws(() => getKernelManifest(nonShader, {}), /non-shader/i, `getKernelManifest(${nonShader}) must throw`);
  }

  const ir = createDefaultIr({ archetype: 'liquid-metal', optics: { iridescence: 0.55 } });

  // Verify getKernelManifest & 4-target transpilation for ALL 5 shader archetypes
  for (const arch of SHADER_ARCHETYPES) {
    const manifest = getKernelManifest(arch, ir);
    assert.equal(manifest.archetype, arch);
    assert.match(manifest.vertex, /#version 300 es/);
    assert.match(manifest.fragment, /#version 300 es/);
    assert.ok(Array.isArray(manifest.uniforms) && manifest.uniforms.length >= 5, `${arch} manifest uniforms missing`);
    let expectedOffset = 0;
    for (const u of manifest.uniforms) {
      assert.equal(u.floatOffset, expectedOffset, `${arch} uniform ${u.name} floatOffset mismatch`);
      assert.ok(u.metalType && u.skslType && u.glslType && u.source);
      expectedOffset += u.floatCount;
    }

    if (arch === 'liquid-metal') {
      // Must recompute SDF inside heightField for accurate dome bevel normals
      const hfMatch = /float heightField\([^)]*\)\s*\{([\s\S]*?)\n\}/.exec(manifest.fragment);
      assert.ok(hfMatch, 'liquid-metal must define heightField');
      assert.match(hfMatch[1], /sdSquircleBox\s*\(\s*pos\b/, 'liquid-metal heightField must recompute sdSquircleBox at perturbed pos');
    }

    const sksl = transpileShader(manifest.fragment, 'sksl');
    assert.match(sksl, /half4 main\(float2 fragCoord\)/, `${arch} sksl missing main`);
    assert.ok(!/return\s+half4\([^;]+\);\s*return\s*;/.test(sksl), `${arch} sksl has double-return bug`);
    assert.ok(!sksl.includes('#version 300 es'));

    const metal = transpileShader(manifest.fragment, 'metal', { fnName: 'testEffect' });
    assert.match(metal, /#include <metal_stdlib>/);
    assert.match(metal, /struct UuiParams\s*\{/, `${arch} metal missing struct UuiParams`);
    assert.match(metal, /\[\[ stitchable \]\] half4 testEffect/);
    assert.ok(!/return\s+half4\([^;]+\);\s*return\s*;/.test(metal), `${arch} metal has double-return bug`);
    assert.ok(!/\bvec[234]\(/.test(metal), `${arch} metal still contains GLSL vecN(`);

    const flutter = transpileShader(manifest.fragment, 'flutter');
    assert.match(flutter, /#include <flutter\/runtime_effect\.glsl>/);
    assert.match(flutter, /FlutterFragCoord\(\)/);

    const wgsl = transpileShader(manifest.fragment, 'wgsl');
    assert.match(wgsl, /@fragment/);
    assert.match(wgsl, /struct Uniforms\s*\{/);
    assert.ok(!/return\s+[^;]+;\s*return\s*;/.test(wgsl), `${arch} wgsl has double-return bug`);
  }
});

// ---------------------------------------------------------------------------
// 5. static-server.mjs
// ---------------------------------------------------------------------------
await test('static-server.mjs: security headers, 403 sibling/symlink traversal, 400 bad URI, 405 POST, 200 HEAD', async () => {
  const base = await mkdtemp(join(tmpdir(), 'uui-srv-'));
  const servedDir = join(base, 'site');
  const siblingDir = join(base, 'site2');
  await mkdir(servedDir, { recursive: true });
  await mkdir(siblingDir, { recursive: true });
  await writeFile(join(servedDir, 'preview.html'), '<!doctype html><html><body>OK</body></html>', 'utf8');
  await writeFile(join(siblingDir, 'secret.txt'), 'TOP_SECRET', 'utf8');
  await symlink(join(siblingDir, 'secret.txt'), join(servedDir, 'escape-link.txt'));

  const srv = await serveDirectory(servedDir, 'preview.html', { autoBundleReact: false });
  try {
    // 200 GET + security headers
    const okGet = await rawHttpRequest(srv.url, 'GET', '/preview.html');
    assert.equal(okGet.status, 200);
    assert.equal(okGet.headers['x-content-type-options'], 'nosniff');
    assert.equal(okGet.headers['cache-control'], 'no-store');
    assert.match(okGet.body, /OK/);

    // 200 HEAD -> empty body, valid content-length
    const okHead = await rawHttpRequest(srv.url, 'HEAD', '/preview.html');
    assert.equal(okHead.status, 200);
    assert.equal(okHead.body, '', 'HEAD must return empty body');
    assert.ok(Number(okHead.headers['content-length']) > 0);
    assert.equal(okHead.headers['x-content-type-options'], 'nosniff');

    // 405 POST
    const postRes = await rawHttpRequest(srv.url, 'POST', '/preview.html');
    assert.equal(postRes.status, 405);
    assert.equal(postRes.headers['x-content-type-options'], 'nosniff');

    // 400 malformed URI & null byte
    const badUri = await rawHttpRequest(srv.url, 'GET', '/%E0%A4%A');
    assert.equal(badUri.status, 400);
    const nullUri = await rawHttpRequest(srv.url, 'GET', '/preview.html%00.txt');
    assert.equal(nullUri.status, 400);

    // 403 sibling traversal
    const trav1 = await rawHttpRequest(srv.url, 'GET', `/../${basename(siblingDir)}/secret.txt`);
    assert.equal(trav1.status, 403);
    assert.ok(!trav1.body.includes('TOP_SECRET'));
    const trav2 = await rawHttpRequest(srv.url, 'GET', `/%2e%2e/${basename(siblingDir)}/secret.txt`);
    assert.equal(trav2.status, 403);

    // 403 symlink escape
    const symRes = await rawHttpRequest(srv.url, 'GET', '/escape-link.txt');
    assert.equal(symRes.status, 403);
    assert.ok(!symRes.body.includes('TOP_SECRET'));
  } finally {
    await srv.close();
    await rm(base, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 6. emit.mjs across all 8 targets (WebGL IR + DOM IR), traversal rejection, strict tsc
// ---------------------------------------------------------------------------
await test('emit.mjs: all 8 targets on WebGL IR & DOM IR, zero holo-card-3d fallback, fragmentFile traversal & strict tsc', async () => {
  const workDir = await mkdtemp(join(tmpdir(), 'uui-emit-v3-'));
  try {
    const targets = ['react', 'html', 'framer', 'vue', 'svelte', 'swiftui', 'rn-skia', 'flutter'];

    // A. WebGL IR
    const webglIr = createDefaultIr({
      name: 'ChromePill',
      archetype: 'liquid-metal',
      optics: { iridescence: 0.45 },
    });
    const webglIrPath = join(workDir, 'webgl.ir.json');
    await writeFile(webglIrPath, JSON.stringify(webglIr, null, 2), 'utf8');

    for (const target of targets) {
      const outDir = join(workDir, `webgl-${target}`);
      const res = await runNode('emit.mjs', ['--ir', webglIrPath, '--target', target, '--out', outDir], workDir);
      assert.equal(res.code, 0, `webgl emit ${target} failed:\n${res.stderr}\n${res.stdout}`);
      assert.ok(existsSync(join(outDir, 'preview.html')), `webgl ${target} missing preview.html`);
      const preview = await readFile(join(outDir, 'preview.html'), 'utf8');
      assert.ok(preview.includes('preview.bundle.js') || preview.includes('ChromePill.js') || preview.includes('_preview-chrome-pill.js'));
    }
    await runStrictTypecheck(join(workDir, 'webgl-react'), ['ChromePill.tsx', 'Example.tsx', 'preview-entry.tsx']);
    assert.match(await readFile(join(workDir, 'webgl-swiftui/ChromePill.metal'), 'utf8'), /struct UuiParams/);
    assert.match(await readFile(join(workDir, 'webgl-flutter/shaders/chrome-pill.frag'), 'utf8'), /flutter\/runtime_effect\.glsl/);

    // B. DOM IR (3-tab control) — MUST NOT fall back to holo-card-3d on ANY target!
    const domIr = createDefaultIr({
      name: 'ModeTabs',
      archetype: 'interactive-dom',
      strategy: { primary: 'dom-css', renderMode: 'dom', confidence: 0.92, rationale: 'Semantic tab bar' },
      geometry: { width: 320, height: 48, radius: 12, borderRadiusCss: '12px' },
      structure: {
        rootTag: 'div',
        role: 'tablist',
        controls: [{ kind: 'tabs', labels: ['Overview', 'Metrics', 'Logs'], activeIndex: 0, keyboardPattern: 'arrow-horizontal' }],
        nodes: [
          { id: 't0', tag: 'button', role: 'tab', text: 'Overview', ariaSelected: true, rect: { x: 4, y: 4, w: 100, h: 40 }, styles: { color: '#ffffff', backgroundColor: '#2563eb' } },
          { id: 't1', tag: 'button', role: 'tab', text: 'Metrics', ariaSelected: false, rect: { x: 108, y: 4, w: 100, h: 40 }, styles: { color: '#cbd5e1', backgroundColor: 'transparent' } },
          { id: 't2', tag: 'button', role: 'tab', text: 'Logs', ariaSelected: false, rect: { x: 212, y: 4, w: 100, h: 40 }, styles: { color: '#cbd5e1', backgroundColor: 'transparent' } },
        ],
      },
      optics: { renderMode: 'dom', palette: ['#0f172a', '#2563eb', '#ffffff'] },
      domSlots: { background: '#0f172a', surfaceBg: '#1e293b', textColor: '#ffffff' },
    });
    const domIrPath = join(workDir, 'dom.ir.json');
    await writeFile(domIrPath, JSON.stringify(domIr, null, 2), 'utf8');

    for (const target of targets) {
      const outDir = join(workDir, `dom-${target}`);
      const res = await runNode('emit.mjs', ['--ir', domIrPath, '--target', target, '--out', outDir], workDir);
      assert.equal(res.code, 0, `dom emit ${target} failed:\n${res.stderr}\n${res.stdout}`);
      assert.ok(existsSync(join(outDir, 'preview.html')), `dom ${target} missing preview.html`);
      const files = await import('node:fs/promises').then((fs) => fs.readdir(outDir));
      for (const f of files) {
        if (!/\.(tsx|ts|js|css|vue|svelte|swift|dart|html|metal|frag)$/.test(f)) continue;
        const content = await readFile(join(outDir, f), 'utf8');
        assert.ok(!content.includes('holo-card-3d'), `DOM target ${target} (${f}) must NEVER fall back to holo-card-3d`);
        assert.ok(!content.includes('holoCard'), `DOM target ${target} (${f}) must NEVER emit holoCard shader`);
      }
      assert.ok(!existsSync(join(outDir, 'ModeTabs.metal')), 'DOM swiftui target must not emit fake shader .metal');
    }
    await runStrictTypecheck(join(workDir, 'dom-react'), ['ModeTabs.tsx', 'Example.tsx', 'preview-entry.tsx']);

    // C. Path traversal rejection on fragmentFile
    const evilIr = createDefaultIr({
      name: 'EvilShader',
      archetype: 'captured-shader',
      passes: [{ id: 'main', kind: 'captured-glsl', fragmentFile: '../../etc/passwd', vertexFile: null, inputs: [], output: 'screen' }],
    });
    const evilIrPath = join(workDir, 'evil.ir.json');
    await writeFile(evilIrPath, JSON.stringify(evilIr, null, 2), 'utf8');
    const evilRes = await runNode('emit.mjs', ['--ir', evilIrPath, '--target', 'react', '--out', join(workDir, 'evil-out')], workDir);
    assert.notEqual(evilRes.code, 0, 'emit.mjs must reject path traversal in fragmentFile');
    assert.match(evilRes.stderr + evilRes.stdout, /security|escape/i);
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
});

console.log(`\nAll ${passed} v3.0 unit tests passed!`);
