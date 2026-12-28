// Hardened ephemeral static HTTP server with React esbuild auto-bundling for unmake-ui v3.0.
import { createServer } from 'node:http';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { readFile, realpath, stat } from 'node:fs/promises';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isPathContained } from './common.mjs';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.cjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.glsl': 'text/plain; charset=utf-8',
  '.vert': 'text/plain; charset=utf-8',
  '.frag': 'text/plain; charset=utf-8',
  '.wgsl': 'text/plain; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
};

const SOURCE_EXTS = new Set(['.tsx', '.ts', '.jsx', '.js', '.mjs', '.css']);
const BUNDLE_OUT_NAMES = new Set(['preview.bundle.js', 'preview.bundle.css', 'preview.bundle.js.map']);
const EXCLUDED_DIRS = new Set(['node_modules', 'verification', '.git']);
const SCRIPTS_NODE_MODULES = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'node_modules');

function isBundleOutputName(name) {
  return BUNDLE_OUT_NAMES.has(name) || name.startsWith('preview.bundle.');
}

function scanSourcesSync(dirPath, acc = null) {
  const state =
    acc || {
      latestSourceMtimeMs: 0,
      latestCssMtimeMs: 0,
      hasTsxSources: false,
      hasCssSources: false,
    };
  let entries;
  try {
    entries = readdirSync(dirPath, { withFileTypes: true });
  } catch {
    return state;
  }
  for (const entry of entries) {
    if (entry.isDirectory()) {
      if (EXCLUDED_DIRS.has(entry.name)) continue;
      scanSourcesSync(join(dirPath, entry.name), state);
      continue;
    }
    if (!entry.isFile() && !entry.isSymbolicLink()) continue;
    if (isBundleOutputName(entry.name)) continue;
    const ext = extname(entry.name).toLowerCase();
    if (!SOURCE_EXTS.has(ext)) continue;
    try {
      const st = statSync(join(dirPath, entry.name));
      if (!st.isFile()) continue;
      if (ext === '.tsx') state.hasTsxSources = true;
      if (ext === '.css') state.hasCssSources = true;
      if (st.mtimeMs > state.latestSourceMtimeMs) state.latestSourceMtimeMs = st.mtimeMs;
      if (ext === '.css' && st.mtimeMs > state.latestCssMtimeMs) state.latestCssMtimeMs = st.mtimeMs;
    } catch {
      // Ignore transient stat failures
    }
  }
  return state;
}

async function getLatestSourceMtimeMs(dirPath) {
  return scanSourcesSync(resolve(dirPath)).latestSourceMtimeMs;
}

function safeStatMtimeMs(filePath) {
  try {
    return existsSync(filePath) ? statSync(filePath).mtimeMs : 0;
  } catch {
    return 0;
  }
}

function formatEsbuildError(error) {
  if (!error) return 'Unknown esbuild error';
  const parts = [];
  if (Array.isArray(error.errors)) {
    for (const item of error.errors) {
      if (!item) continue;
      const loc = item.location
        ? `${item.location.file || ''}:${item.location.line || 0}:${item.location.column || 0} `
        : '';
      parts.push(`${loc}${item.text || String(item)}`);
    }
  }
  if (parts.length > 0) return parts.join('\n');
  return error.message || String(error);
}

/**
 * Synchronously inspects a preview directory and reports whether the local React bundle
 * is missing, stale, unbuildable (missing entry despite React sources), or fresh.
 */
export function inspectReactPreviewSync(dirPath) {
  const root = resolve(dirPath);
  const entryPath = join(root, 'preview-entry.tsx');
  const bundlePath = join(root, 'preview.bundle.js');
  const bundleCssPath = join(root, 'preview.bundle.css');
  const hasEntry = existsSync(entryPath);
  const hasBundle = existsSync(bundlePath);
  const hasBundleCss = existsSync(bundleCssPath);
  const scan = scanSourcesSync(root);
  const bundleMtimeMs = safeStatMtimeMs(bundlePath);
  const bundleCssMtimeMs = safeStatMtimeMs(bundleCssPath);

  let stale = false;
  let reason = 'ok';

  if (hasEntry) {
    if (!hasBundle) {
      stale = true;
      reason = 'no-bundle';
    } else if (bundleMtimeMs < scan.latestSourceMtimeMs) {
      stale = true;
      reason = 'stale';
    } else if (scan.hasCssSources && (!hasBundleCss || bundleCssMtimeMs < scan.latestCssMtimeMs)) {
      stale = true;
      reason = 'stale-css';
    }
  } else if (scan.hasTsxSources) {
    stale = true;
    reason = 'no-entry';
  } else if (hasBundle) {
    if (scan.latestSourceMtimeMs > bundleMtimeMs) {
      stale = true;
      reason = 'no-entry';
    } else {
      stale = false;
      reason = 'no-entry';
    }
  } else {
    stale = false;
    reason = scan.latestSourceMtimeMs > 0 ? 'no-entry' : 'not-react';
  }

  return {
    root,
    hasEntry,
    hasTsxSources: scan.hasTsxSources,
    hasCssSources: scan.hasCssSources,
    hasBundle,
    hasBundleCss,
    latestSourceMtimeMs: scan.latestSourceMtimeMs,
    latestCssMtimeMs: scan.latestCssMtimeMs,
    bundleMtimeMs,
    bundleCssMtimeMs,
    stale,
    reason,
    error: null,
  };
}

const inFlightBuilds = new Map();

async function buildReactBundle(root, state) {
  let esbuild;
  try {
    esbuild = await import('esbuild');
  } catch (error) {
    return {
      ...state,
      bundled: false,
      rebuilt: false,
      stale: true,
      reason: 'esbuild-unavailable',
      error: error?.message || String(error),
    };
  }

  const buildFn = esbuild.build || esbuild.default?.build;
  if (typeof buildFn !== 'function') {
    return {
      ...state,
      bundled: false,
      rebuilt: false,
      stale: true,
      reason: 'esbuild-invalid',
      error: 'Loaded esbuild module does not expose a build() function',
    };
  }

  const entryPath = join(root, 'preview-entry.tsx');
  const bundlePath = join(root, 'preview.bundle.js');
  try {
    await buildFn({
      entryPoints: [entryPath],
      bundle: true,
      format: 'esm',
      platform: 'browser',
      target: ['es2020'],
      jsx: 'automatic',
      outfile: bundlePath,
      nodePaths: [SCRIPTS_NODE_MODULES],
      logLevel: 'silent',
    });
  } catch (error) {
    return {
      ...state,
      bundled: false,
      rebuilt: false,
      stale: true,
      reason: 'esbuild-error',
      error: formatEsbuildError(error),
    };
  }

  const after = inspectReactPreviewSync(root);
  // A successful esbuild.build just regenerated the bundle from current sources.
  // Do not mark it stale solely because a source carries a future mtime.
  return {
    ...after,
    bundled: true,
    rebuilt: true,
    stale: false,
    reason: 'ok',
    error: null,
  };
}

/**
 * Ensures `preview.bundle.js` / `preview.bundle.css` are built and up-to-date when
 * `preview-entry.tsx` exists in `dirPath`. Resolves `react` and `react-dom` from
 * `skills/unmake-ui/scripts/node_modules` via `nodePaths` so output directories anywhere
 * on disk bundle cleanly with zero external CDN requests.
 *
 * Reports `stale`, `reason`, `error`, `latestSourceMtimeMs`, `bundleMtimeMs`,
 * `hasEntry`, and `hasTsxSources` so callers (verify/preview server) can detect stale or
 * unbuildable previews honestly instead of silently serving old bundles.
 */
export async function ensureReactPreviewBundle(dirPath, { force = false } = {}) {
  const root = resolve(dirPath);
  const entryPath = join(root, 'preview-entry.tsx');
  const bundlePath = join(root, 'preview.bundle.js');
  const bundleCssPath = join(root, 'preview.bundle.css');
  const state = inspectReactPreviewSync(root);

  if (!existsSync(entryPath)) {
    const isReactSourceTree = state.hasTsxSources || state.stale;
    if (isReactSourceTree) {
      return {
        ...state,
        bundlePath,
        bundleCssPath,
        bundled: false,
        rebuilt: false,
        stale: true,
        reason: 'no-entry',
        error:
          state.error ||
          'preview-entry.tsx is missing; cannot rebuild the preview bundle from the delivered source files.',
      };
    }
    return {
      ...state,
      bundlePath,
      bundleCssPath,
      bundled: false,
      rebuilt: false,
      stale: false,
      reason: 'no-entry',
      error: null,
    };
  }

  if (!force && !state.stale) {
    return {
      ...state,
      bundlePath,
      bundleCssPath,
      bundled: true,
      rebuilt: false,
      stale: false,
      reason: 'ok',
      error: null,
    };
  }

  if (inFlightBuilds.has(root)) {
    const pending = inFlightBuilds.get(root);
    if (!force) {
      return pending;
    }
    try {
      await pending;
    } catch {
      // Previous build failed; retry with force below.
    }
  }

  const buildPromise = buildReactBundle(root, state);
  inFlightBuilds.set(root, buildPromise);
  try {
    const result = await buildPromise;
    return { ...result, bundlePath, bundleCssPath };
  } finally {
    if (inFlightBuilds.get(root) === buildPromise) inFlightBuilds.delete(root);
  }
}

export async function serveDirectory(dirPath, entryFile = 'preview.html', options = {}) {
  const { autoBundleReact = true } = options;
  const realRoot = await realpath(resolve(dirPath));

  const cleanEntry =
    String(entryFile || 'preview.html')
      .split(/[?#]/)[0]
      .replace(/^\/+/, '') || 'preview.html';
  const resolvedEntry = resolve(realRoot, cleanEntry);
  if (!isPathContained(realRoot, resolvedEntry)) {
    throw new Error(`Entry file "${entryFile}" escapes root directory "${dirPath}"`);
  }
  if (existsSync(resolvedEntry)) {
    const realEntry = await realpath(resolvedEntry);
    if (!isPathContained(realRoot, realEntry)) {
      throw new Error(`Entry file "${entryFile}" symlink escapes root directory "${dirPath}"`);
    }
  }

  if (autoBundleReact) {
    await ensureReactPreviewBundle(realRoot);
  }

  const server = createServer(async (req, res) => {
    const baseHeaders = {
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    };

    try {
      const method = (req.method || 'GET').toUpperCase();
      if (method !== 'GET' && method !== 'HEAD') {
        res.writeHead(405, { ...baseHeaders, Allow: 'GET, HEAD', 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Method Not Allowed');
        return;
      }

      const rawUrlPath = (req.url || '/').split('?')[0];
      let decodedPath;
      try {
        decodedPath = decodeURIComponent(rawUrlPath);
      } catch {
        res.writeHead(400, { ...baseHeaders, 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Bad Request');
        return;
      }

      if (decodedPath.includes('\0')) {
        res.writeHead(400, { ...baseHeaders, 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Bad Request');
        return;
      }

      if (decodedPath === '/favicon.ico') {
        res.writeHead(204, baseHeaders);
        res.end();
        return;
      }

      const rel = decodedPath === '/' ? cleanEntry : decodedPath.replace(/^\/+/, '');
      const candidate = resolve(realRoot, rel);
      if (!isPathContained(realRoot, candidate)) {
        res.writeHead(403, { ...baseHeaders, 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Forbidden');
        return;
      }

      if (autoBundleReact && (rel === 'preview.bundle.js' || rel === 'preview.bundle.css')) {
        const build = await ensureReactPreviewBundle(realRoot);
        const buildFailed =
          build.reason === 'esbuild-error' ||
          build.reason === 'esbuild-unavailable' ||
          build.reason === 'esbuild-invalid' ||
          build.stale === true;
        if (buildFailed) {
          const message = `Preview bundle build failed (${build.reason || 'unknown'})${
            build.error ? `: ${build.error}` : ''
          }`;
          res.writeHead(500, { ...baseHeaders, 'Content-Type': 'text/plain; charset=utf-8' });
          if (method === 'HEAD') {
            res.end();
          } else {
            res.end(message);
          }
          return;
        }
      }

      let realTarget;
      try {
        realTarget = await realpath(candidate);
      } catch (err) {
        if (err && (err.code === 'ENOENT' || err.code === 'ENOTDIR')) {
          res.writeHead(404, { ...baseHeaders, 'Content-Type': 'text/plain; charset=utf-8' });
          res.end('Not Found');
          return;
        }
        throw err;
      }

      if (!isPathContained(realRoot, realTarget)) {
        res.writeHead(403, { ...baseHeaders, 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Forbidden');
        return;
      }

      const fileStat = await stat(realTarget);
      if (!fileStat.isFile()) {
        res.writeHead(404, { ...baseHeaders, 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Not Found');
        return;
      }

      const mime = MIME[extname(realTarget).toLowerCase()] || 'application/octet-stream';
      const data = await readFile(realTarget);
      res.writeHead(200, {
        ...baseHeaders,
        'Content-Type': mime,
        'Content-Length': String(data.byteLength),
      });
      if (method === 'HEAD') {
        res.end();
      } else {
        res.end(data);
      }
    } catch {
      res.writeHead(500, { ...baseHeaders, 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Internal Server Error');
    }
  });

  await new Promise((resolveListen, rejectListen) => {
    const onError = (err) => {
      server.off('listening', onListening);
      rejectListen(err);
    };
    const onListening = () => {
      server.off('error', onError);
      resolveListen();
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(0, '127.0.0.1');
  });

  const { port } = server.address();
  return {
    url: `http://127.0.0.1:${port}/${cleanEntry}`,
    rebuild: () => ensureReactPreviewBundle(realRoot, { force: true }),
    close: () =>
      new Promise((resolveClose) => {
        server.closeAllConnections?.();
        server.close(() => resolveClose());
      }),
  };
}
