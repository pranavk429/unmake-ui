// Deterministic GLSL / WGSL Preprocessor De-bloater & Semantic Feature Extractor
// for unmake-ui v2.0. Zero external dependencies.

const THREE_BOILERPLATE_MACROS = new Set([
  'USE_SHADOWMAP',
  'USE_FOG',
  'FOG_EXP2',
  'USE_SKINNING',
  'USE_MORPHTARGETS',
  'USE_MORPHNORMALS',
  'USE_MORPHTANGENTS',
  'USE_INSTANCING',
  'USE_INSTANCING_COLOR',
  'USE_BATCHING',
  'USE_LOGDEPTHBUF',
  'USE_CLIPPING_PLANES',
  'USE_ENVMAP',
  'USE_LIGHTMAP',
  'USE_AOMAP',
  'USE_BUMPMAP',
  'USE_NORMALMAP',
  'USE_DISPLACEMENTMAP',
  'USE_EMISSIVEMAP',
  'USE_ROUGHNESSMAP',
  'USE_METALNESSMAP',
  'USE_TRANSMISSION',
  'USE_THICKNESSMAP',
  'USE_IRIDESCENCE',
  'USE_SHEEN',
  'USE_CLEARCOAT',
  'USE_ANISOTROPY',
  'USE_POINTS_UV',
  'TONE_MAPPING',
  'OPAQUE',
  'DITHERING',
  'DECODE_VIDEO_TEXTURE',
  'PREMULTIPLIED_ALPHA',
  'ALPHATEST',
  'ALPHAHASH',
]);

/**
 * Strips inactive #ifdef/#ifndef/#if 0 dead branches (especially Three.js uber-shader chunks),
 * normalizes blank lines, and extracts uniform/sampler/function/optical metadata.
 */
export function debloatGlsl(rawSource = '') {
  const source = String(rawSource || '');
  const rawLines = source.split(/\r?\n/);

  // Pass 1: collect active #define symbols before evaluating conditional blocks.
  const defined = new Set();
  for (const line of rawLines) {
    const m = /^\s*#define\s+([A-Za-z_]\w*)(?:\s+(.*))?$/.exec(line);
    if (m) {
      const val = (m[2] || '').trim();
      if (val !== '0' && val !== 'false') defined.add(m[1]);
    }
  }

  // Pass 2: prune dead preprocessor branches.
  const outLines = [];
  const stack = []; // { active: boolean, parentActive: boolean, seenTrue: boolean, stripped: boolean }

  const isCurrentlyActive = () => (stack.length === 0 ? true : stack[stack.length - 1].active);

  for (const line of rawLines) {
    const trimmed = line.trim();

    // Match #ifdef / #ifndef / #if
    const ifdefMatch = /^#ifdef\s+([A-Za-z_]\w*)/.exec(trimmed);
    const ifndefMatch = /^#ifndef\s+([A-Za-z_]\w*)/.exec(trimmed);
    const ifMatch = /^#if\s+(.+)$/.exec(trimmed);

    if (ifdefMatch || ifndefMatch || ifMatch) {
      const parentActive = isCurrentlyActive();
      let known = null;
      if (ifdefMatch) {
        const sym = ifdefMatch[1];
        if (defined.has(sym)) known = true;
        else if (THREE_BOILERPLATE_MACROS.has(sym) || /^USE_|^NUM_/.test(sym)) known = false;
      } else if (ifndefMatch) {
        const sym = ifndefMatch[1];
        if (defined.has(sym)) known = false;
        else if (THREE_BOILERPLATE_MACROS.has(sym)) known = true;
      } else if (ifMatch) {
        const expr = ifMatch[1].trim();
        if (expr === '0' || expr === 'false') known = false;
        else if (expr === '1' || expr === 'true') known = true;
        else {
          const numZero = /^NUM_[A-Z_]+\s*>\s*0$/.exec(expr);
          if (numZero && !defined.has(expr.split(/\s/)[0])) known = false;
        }
      }

      if (known === null) {
        stack.push({ active: parentActive, parentActive, seenTrue: false, stripped: false });
        if (parentActive) outLines.push(line);
      } else {
        const branchActive = parentActive && known;
        stack.push({ active: branchActive, parentActive, seenTrue: known, stripped: true });
      }
      continue;
    }

    if (/^#else\b/.test(trimmed)) {
      const top = stack[stack.length - 1];
      if (top) {
        if (top.stripped) {
          top.active = top.parentActive && !top.seenTrue;
          top.seenTrue = true;
        } else if (top.parentActive) {
          outLines.push(line);
        }
      }
      continue;
    }

    if (/^#elif\b/.test(trimmed)) {
      const top = stack[stack.length - 1];
      if (top) {
        if (top.stripped) {
          top.active = false;
        } else if (top.parentActive) {
          outLines.push(line);
        }
      }
      continue;
    }

    if (/^#endif\b/.test(trimmed)) {
      const top = stack.pop();
      if (top && !top.stripped && top.parentActive) {
        outLines.push(line);
      }
      continue;
    }

    if (isCurrentlyActive()) {
      outLines.push(line);
    }
  }

  // Collapse runs of blank lines & trim noise comments like // #include <...>
  const cleaned = [];
  let prevBlank = false;
  for (const line of outLines) {
    const isBlank = line.trim() === '';
    if (isBlank && prevBlank) continue;
    cleaned.push(line);
    prevBlank = isBlank;
  }

  const cleanSource = `${cleaned.join('\n').trim()}\n`;

  // Extract uniforms, samplers, functions, and optical feature flags.
  const uniforms = [];
  const samplers = [];
  const uniformTypes = {};
  for (const m of cleanSource.matchAll(/\buniform\s+(?:highp|mediump|lowp\s+)?(\w+)\s+(\w+)(?:\s*\[\s*\d+\s*\])?\s*;/g)) {
    const type = m[1];
    const name = m[2];
    if (!uniforms.includes(name)) uniforms.push(name);
    uniformTypes[name] = type;
    if (/sampler|image/i.test(type) && !samplers.includes(name)) samplers.push(name);
  }
  // Also support WGSL @group/@binding var<uniform> declarations.
  for (const m of cleanSource.matchAll(/var<uniform>\s+(\w+)\s*:\s*([\w<>]+)/g)) {
    const name = m[1];
    const type = m[2];
    if (!uniforms.includes(name)) uniforms.push(name);
    uniformTypes[name] = type;
  }

  const functions = [];
  for (const m of cleanSource.matchAll(/^\s*(?:float|vec[234]|int|bool|void|mat[234]|half[234]?|fn)\s+([A-Za-z_]\w*)\s*\(/gm)) {
    if (!functions.includes(m[1])) functions.push(m[1]);
  }

  const lower = cleanSource.toLowerCase();
  const features = {
    hasSdf: /\bsd[a-z0-9_]*\b|\bsmin\b|smoothmin|signed\s*dist|superellipse|squircle/.test(lower),
    hasRefraction: /\brefract\b|\bior\b|dispersion|chromatic|snell/.test(lower),
    hasFresnel: /\bfresnel\b|schlick/.test(lower),
    hasNoise: /\bfbm\b|\bsnoise\b|\bcnoise\b|\bperlin\b|\bsimplex\b|\bvoronoi\b|\bnoise\s*\(/.test(lower),
    hasIridescence: /iridesc|thin.?film|rainbow|holo|diffract|spectral/.test(lower),
    hasFluid: /advect|vortic|curl|divergence|pressure|navier|splat|velocity/.test(lower),
    hasAurora: /aurora|mesh.?grad|bloom|nebula|glow/.test(lower),
    isWgsl: /@fragment|@vertex|var<uniform>|vec4<f32>/.test(cleanSource),
  };

  return {
    cleanSource,
    lineCountRaw: rawLines.length,
    lineCountClean: cleanSource.split('\n').length,
    uniforms,
    uniformTypes,
    samplers,
    functions: functions.slice(0, 24),
    features,
  };
}
