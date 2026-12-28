// Hardened ephemeral static HTTP server with React esbuild auto-bundling for unmake-ui v3.0.
import { createServer } from 'node:http';
import { existsSync } from 'node:fs';
import { readdir, readFile, realpath, stat } from 'node:fs/promises';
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

const SOURCE_EXTS = new Set(['.tsx', '.ts', '.jsx', '.css']);
const BUNDLE_OUT_NAMES = new Set(['preview.bundle.js', 'preview.bundle.css', 'preview.bundle.js.map']);
const SCRIPTS_NODE_MODULES = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'node_modules');

async function getLatestSourceMtimeMs(dirPath) {
  let latest = 0;
  let entries;
  try {
    entries = await readdir(dirPath, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    if (BUNDLE_OUT_NAMES.has(entry.name)) continue;
    if (!SOURCE_EXTS.has(extname(entry.name).toLowerCase())) continue;
    try {
      const st = await stat(join(dirPath, entry.name));
      if (st.mtimeMs > latest) latest = st.mtimeMs;
    } catch {
      // Ignore transient stat failures
    }
  }
  return latest;
}

/**
 * Ensures `preview.bundle.js` is built and up-to-date when `preview-entry.tsx` exists in `dirPath`.
 * Resolves `react` and `react-dom` from `skills/unmake-ui/scripts/node_modules` via `nodePaths`
 * so output directories anywhere on disk bundle cleanly with zero external CDN requests.
 */
export async function ensureReactPreviewBundle(dirPath, { force = false } = {}) {
  const root = resolve(dirPath);
  const entryPath = join(root, 'preview-entry.tsx');
  if (!existsSync(entryPath)) {
    return { bundled: false, rebuilt: false, reason: 'no-entry' };
  }

  const bundlePath = join(root, 'preview.bundle.js');
  if (!force && existsSync(bundlePath)) {
    try {
      const [bundleStat, latestSrcMtime] = await Promise.all([
        stat(bundlePath),
        getLatestSourceMtimeMs(root),
      ]);
      if (bundleStat.mtimeMs >= latestSrcMtime) {
        return { bundled: true, rebuilt: false, bundlePath };
      }
    } catch {
      // Fall through to rebuild
    }
  }

  let esbuild;
  try {
    esbuild = await import('esbuild');
  } catch (error) {
    return { bundled: false, rebuilt: false, reason: 'esbuild-unavailable', error: error.message };
  }

  const buildFn = esbuild.build || esbuild.default?.build;
  if (typeof buildFn !== 'function') {
    return { bundled: false, rebuilt: false, reason: 'esbuild-invalid' };
  }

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

  return { bundled: true, rebuilt: true, bundlePath };
}

export async function serveDirectory(dirPath, entryFile = 'preview.html', options = {}) {
  const { autoBundleReact = true } = options;
  const realRoot = await realpath(resolve(dirPath));

  const cleanEntry = String(entryFile || 'preview.html').replace(/^\/+/, '');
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

      if (autoBundleReact && rel === 'preview.bundle.js') {
        await ensureReactPreviewBundle(realRoot);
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
