// Deterministic GLSL / WGSL Preprocessor De-bloater & Semantic Feature Extractor
// for unmake-ui v3.0. Zero external dependencies.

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

function isBoilerplateMacro(sym) {
  return THREE_BOILERPLATE_MACROS.has(sym) || /^USE_|^NUM_/.test(sym);
}

function stripInlineComments(expr) {
  return String(expr || '')
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/\/\/[^\n]*/g, '')
    .trim();
}

function stripOuterParens(expr) {
  let s = expr.trim();
  while (s.startsWith('(') && s.endsWith(')')) {
    let depth = 0;
    let wrapsAll = true;
    for (let i = 0; i < s.length; i++) {
      if (s[i] === '(') depth++;
      else if (s[i] === ')') {
        depth--;
        if (depth === 0 && i < s.length - 1) {
          wrapsAll = false;
          break;
        }
      }
    }
    if (!wrapsAll) break;
    s = s.slice(1, -1).trim();
  }
  return s;
}

function splitTopLevelOp(expr, op) {
  const parts = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < expr.length; i++) {
    const ch = expr[i];
    if (ch === '(') depth++;
    else if (ch === ')') depth = Math.max(0, depth - 1);
    else if (depth === 0 && expr.slice(i, i + op.length) === op) {
      parts.push(expr.slice(start, i).trim());
      i += op.length - 1;
      start = i + 1;
    }
  }
  if (parts.length === 0) return null;
  parts.push(expr.slice(start).trim());
  return parts;
}

function evalMacroNumber(token, macros, knownUndefined) {
  const trimmed = token.trim();
  if (/^-?\d+$/.test(trimmed)) return Number(trimmed);
  if (trimmed === 'true') return 1;
  if (trimmed === 'false') return 0;
  if (/^[A-Za-z_]\w*$/.test(trimmed)) {
    if (macros.has(trimmed)) {
      const val = macros.get(trimmed);
      if (val === '' || val === 'true') return 1;
      if (val === 'false') return 0;
      if (/^-?\d+$/.test(val)) return Number(val);
      return null;
    }
    if (isBoilerplateMacro(trimmed) || knownUndefined.has(trimmed)) return 0;
  }
  return null;
}

/**
 * Evaluates a preprocessor `#if` / `#elif` expression under active `macros` Map.
 * Returns `true`, `false`, or `null` (indeterminate — keep directive intact).
 * Distinguishes `defined(X)` (true even when `#define X 0`) from truthy `#if X`.
 */
function evalIfExpr(rawExpr, macros, knownUndefined) {
  const expr = stripOuterParens(stripInlineComments(rawExpr));
  if (!expr) return null;

  // Logical OR (lowest precedence)
  const orParts = splitTopLevelOp(expr, '||');
  if (orParts) {
    let sawUnknown = false;
    for (const part of orParts) {
      const val = evalIfExpr(part, macros, knownUndefined);
      if (val === true) return true;
      if (val === null) sawUnknown = true;
    }
    return sawUnknown ? null : false;
  }

  // Logical AND
  const andParts = splitTopLevelOp(expr, '&&');
  if (andParts) {
    let sawUnknown = false;
    for (const part of andParts) {
      const val = evalIfExpr(part, macros, knownUndefined);
      if (val === false) return false;
      if (val === null) sawUnknown = true;
    }
    return sawUnknown ? null : true;
  }

  // Unary negation
  if (expr.startsWith('!')) {
    const inner = evalIfExpr(expr.slice(1), macros, knownUndefined);
    return inner === null ? null : !inner;
  }

  // defined(SYM) or defined SYM
  const defMatch = /^defined\s*(?:\(\s*([A-Za-z_]\w*)\s*\)|([A-Za-z_]\w*))$/.exec(expr);
  if (defMatch) {
    const sym = defMatch[1] || defMatch[2];
    if (macros.has(sym)) return true;
    if (isBoilerplateMacro(sym) || knownUndefined.has(sym)) return false;
    return null;
  }

  // Numeric comparisons: A > B, A >= B, A < B, A <= B, A == B, A != B
  const cmpMatch = /^([A-Za-z_]\w*|-?\d+)\s*(==|!=|>=|<=|>|<)\s*([A-Za-z_]\w*|-?\d+)$/.exec(expr);
  if (cmpMatch) {
    const lhs = evalMacroNumber(cmpMatch[1], macros, knownUndefined);
    const rhs = evalMacroNumber(cmpMatch[3], macros, knownUndefined);
    if (lhs === null || rhs === null) return null;
    switch (cmpMatch[2]) {
      case '==': return lhs === rhs;
      case '!=': return lhs !== rhs;
      case '>': return lhs > rhs;
      case '>=': return lhs >= rhs;
      case '<': return lhs < rhs;
      case '<=': return lhs <= rhs;
      default: return null;
    }
  }

  // Literals
  if (expr === '0' || expr === 'false') return false;
  if (/^-?[1-9]\d*$/.test(expr) || expr === 'true') return true;

  // Bare macro identifier (#if SYM): checks truthiness of value, NOT mere existence
  if (/^[A-Za-z_]\w*$/.test(expr)) {
    if (macros.has(expr)) {
      const val = macros.get(expr);
      if (val === '0' || val === 'false' || val === '') return false;
      if (/^-?[1-9]\d*$/.test(val) || val === 'true') return true;
      return null;
    }
    if (isBoilerplateMacro(expr) || knownUndefined.has(expr)) return false;
    return null;
  }

  return null;
}

/**
 * Strips inactive #ifdef/#ifndef/#if/#elif/#else dead branches (especially Three.js uber-shader chunks)
 * in a single pass tracking active #define/#undef state, normalizes blank lines,
 * strips comments before extraction, and extracts uniform/sampler/function/optical metadata.
 */
export function debloatGlsl(rawSource = '') {
  const source = String(rawSource || '');
  const rawLines = source.split(/\r?\n/);

  // Single-pass preprocessor tracking active macros only in active branches.
  const macros = new Map(); // name -> trimmed value string ("" if valueless #define)
  const knownUndefined = new Set(); // symbols explicitly #undef'd or only #define'd in dead branches
  const outLines = [];
  // stack frame: { active: boolean, parentActive: boolean, seenTrue: boolean, stripped: boolean }
  const stack = [];
  let inBlockComment = false;

  const isCurrentlyActive = () => (stack.length === 0 ? true : stack[stack.length - 1].active);

  for (const line of rawLines) {
    // Track multi-line block comments so directives inside /* ... */ are not processed.
    if (inBlockComment) {
      const closeIdx = line.indexOf('*/');
      if (closeIdx !== -1) inBlockComment = false;
      if (isCurrentlyActive()) outLines.push(line);
      continue;
    }

    const trimmed = line.trim();
    if (trimmed.startsWith('/*') && !trimmed.includes('*/')) {
      inBlockComment = true;
      if (isCurrentlyActive()) outLines.push(line);
      continue;
    }

    const ifdefMatch = /^#ifdef\s+([A-Za-z_]\w*)/.exec(trimmed);
    const ifndefMatch = /^#ifndef\s+([A-Za-z_]\w*)/.exec(trimmed);
    const ifMatch = /^#if\s+(.+)$/.exec(trimmed);

    if (ifdefMatch || ifndefMatch || ifMatch) {
      const parentActive = isCurrentlyActive();
      if (!parentActive) {
        stack.push({ active: false, parentActive: false, seenTrue: true, stripped: true });
        continue;
      }

      let known = null;
      if (ifdefMatch) {
        const sym = ifdefMatch[1];
        if (macros.has(sym)) known = true;
        else if (isBoilerplateMacro(sym) || knownUndefined.has(sym)) known = false;
      } else if (ifndefMatch) {
        const sym = ifndefMatch[1];
        if (macros.has(sym)) known = false;
        else if (isBoilerplateMacro(sym) || knownUndefined.has(sym)) known = true;
      } else if (ifMatch) {
        known = evalIfExpr(ifMatch[1], macros, knownUndefined);
      }

      if (known === null) {
        stack.push({ active: true, parentActive: true, seenTrue: false, stripped: false });
        outLines.push(line);
      } else {
        stack.push({ active: known, parentActive: true, seenTrue: known, stripped: true });
      }
      continue;
    }

    const elifMatch = /^#elif\s+(.+)$/.exec(trimmed);
    if (elifMatch) {
      const top = stack[stack.length - 1];
      if (top) {
        if (!top.parentActive) {
          top.active = false;
        } else if (top.stripped) {
          if (top.seenTrue) {
            top.active = false;
          } else {
            const known = evalIfExpr(elifMatch[1], macros, knownUndefined);
            if (known === true) {
              top.active = true;
              top.seenTrue = true;
            } else if (known === false) {
              top.active = false;
            } else {
              // Indeterminate #elif after pruned false branches: emit as a fresh #if.
              top.stripped = false;
              top.active = true;
              outLines.push(`#if ${elifMatch[1]}`);
            }
          }
        } else {
          top.active = true;
          outLines.push(line);
        }
      }
      continue;
    }

    if (/^#else\b/.test(trimmed)) {
      const top = stack[stack.length - 1];
      if (top) {
        if (!top.parentActive) {
          top.active = false;
        } else if (top.stripped) {
          top.active = !top.seenTrue;
          top.seenTrue = true;
        } else {
          top.active = true;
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
      const defMatch = /^#define\s+([A-Za-z_]\w*)(?:\s+(.*))?$/.exec(trimmed);
      if (defMatch) {
        macros.set(defMatch[1], stripInlineComments(defMatch[2] || ''));
        knownUndefined.delete(defMatch[1]);
      } else {
        const undefMatch = /^#undef\s+([A-Za-z_]\w*)/.exec(trimmed);
        if (undefMatch) {
          macros.delete(undefMatch[1]);
          knownUndefined.add(undefMatch[1]);
        }
      }
      outLines.push(line);
    } else {
      // A #define inside a dead branch means that symbol is not defined unless defined elsewhere.
      const deadDefMatch = /^#define\s+([A-Za-z_]\w*)/.exec(trimmed);
      if (deadDefMatch && !macros.has(deadDefMatch[1])) {
        knownUndefined.add(deadDefMatch[1]);
      }
    }

    // Track block comments that open mid-line and do not close on the same line.
    const openIdx = line.indexOf('/*');
    if (openIdx !== -1 && line.indexOf('*/', openIdx + 2) === -1) {
      inBlockComment = true;
    }
  }

  // Collapse runs of blank lines.
  const cleaned = [];
  let prevBlank = false;
  for (const line of outLines) {
    const isBlank = line.trim() === '';
    if (isBlank && prevBlank) continue;
    cleaned.push(line);
    prevBlank = isBlank;
  }

  const cleanSource = `${cleaned.join('\n').trim()}\n`;

  // Strip // and /* */ comments BEFORE regex extraction of uniforms, functions, and features.
  const codeNoComments = cleanSource
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/\/\/[^\n]*/g, '');

  const uniforms = [];
  const samplers = [];
  const uniformTypes = {};

  // Match GLSL uniforms with optional layout(...), optional precision qualifier, and comma-separated declarators.
  const uniformRe =
    /(?:layout\s*\([^)]*\)\s*)?\buniform\s+(?:(?:highp|mediump|lowp)\s+)?(\w+)\s+([^;{}]+);/g;
  for (const m of codeNoComments.matchAll(uniformRe)) {
    const type = m[1];
    const declList = m[2].split(',');
    for (const rawDecl of declList) {
      const nameMatch = /^\s*([A-Za-z_]\w*)(?:\s*\[\s*[^\]]*\s*\])?/.exec(rawDecl);
      if (!nameMatch) continue;
      const name = nameMatch[1];
      if (!uniforms.includes(name)) uniforms.push(name);
      uniformTypes[name] = type;
      if (/sampler|image/i.test(type) && !samplers.includes(name)) samplers.push(name);
    }
  }

  // Also support WGSL @group/@binding var<uniform> declarations.
  for (const m of codeNoComments.matchAll(/\bvar\s*<\s*uniform\s*>\s+(\w+)\s*:\s*([\w<>]+)/g)) {
    const name = m[1];
    const type = m[2];
    if (!uniforms.includes(name)) uniforms.push(name);
    uniformTypes[name] = type;
  }

  const functions = [];
  for (const m of codeNoComments.matchAll(
    /^\s*(?:(?:highp|mediump|lowp)\s+)?(?:float|vec[234]|int|uint|bool|void|mat[234](?:x[234])?|half[234]?|fn)\s+([A-Za-z_]\w*)\s*\(/gm,
  )) {
    if (!functions.includes(m[1])) functions.push(m[1]);
  }

  const lower = codeNoComments.toLowerCase();

  // Multi-signal fluid classification to avoid false positives on ordinary `velocity` uniforms.
  const fluidStrong = /\b(navier|vorticity|divergence|advect\w*)\b/.test(lower);
  const fluidSignals = [
    /\bcurl\b/,
    /\bpressure\b/,
    /\bsplat\b/,
    /\bvelocity\b/,
    /\bviscosit\w*\b/,
    /\bjacobian\b/,
    /\bfluid\b/,
  ].filter((re) => re.test(lower)).length;

  // Multi-signal aurora classification to avoid false positives on ordinary `glow` uniforms.
  const auroraStrong = /\baurora\b|mesh.?grad|\bnebula\b/.test(lower);
  const auroraSignals = [
    /\b(bloom|glow|ribbon|curtain)\b/,
    /\b(fbm|snoise|cnoise|simplex|perlin|domain.?warp|swirl)\b/,
    /\b(palette|color[123]|ucolor[123]|gradient)\b/,
  ].filter((re) => re.test(lower)).length;

  const features = {
    hasSdf: /\bsd[a-z0-9_]*\b|\bsmin\b|smoothmin|signed\s*dist|superellipse|squircle/.test(lower),
    hasRefraction: /\brefract\b|\bior\b|dispersion|chromatic|snell/.test(lower),
    hasFresnel: /\bfresnel\b|schlick/.test(lower),
    hasNoise: /\bfbm\b|\bsnoise\b|\bcnoise\b|\bperlin\b|\bsimplex\b|\bvoronoi\b|\bnoise\s*\(/.test(lower),
    hasIridescence: /iridesc|thin.?film|rainbow|holo|diffract|spectral/.test(lower),
    hasFluid: fluidStrong || fluidSignals >= 2,
    hasAurora: auroraStrong || auroraSignals >= 3,
    isWgsl: /@fragment|@vertex|var\s*<\s*uniform\s*>|vec4<f32>/.test(codeNoComments),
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
