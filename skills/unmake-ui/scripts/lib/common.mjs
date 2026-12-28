// Shared CLI, URL, SSRF, security, path, JSON, and formatting utilities for unmake-ui v3.0 (by Pranav / @pranavk429).
import { lookup } from 'node:dns/promises';
import { mkdir, readFile, realpath, rename, unlink, writeFile } from 'node:fs/promises';
import { isIPv4, isIPv6 } from 'node:net';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';

export function fail(message, code = 1) {
  console.error(`error: ${message}`);
  process.exit(code);
}

export function parseSize(value, label = '--viewport') {
  const match = /^(\d{1,5})x(\d{1,5})$/.exec(String(value).trim());
  if (!match) fail(`${label} must look like 1440x900, got "${value}"`);
  const rawW = Number(match[1]);
  const rawH = Number(match[2]);
  if (rawW <= 0 || rawH <= 0) fail(`${label} dimensions must be positive, got "${value}"`);
  return {
    width: Math.min(4096, Math.max(64, rawW)),
    height: Math.min(4096, Math.max(64, rawH)),
  };
}

export function parseHttpUrl(value, label = 'URL') {
  let url;
  try {
    url = new URL(value);
  } catch {
    fail(`${label} is not a valid URL: "${value}". Include http:// or https://`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    fail(`${label} must start with http:// or https://`);
  }
  return url;
}

export function toInt(value, label, min, max) {
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max) {
    fail(`${label} must be an integer between ${min} and ${max}`);
  }
  return n;
}

function isPrivateIpv4(ip) {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return false;
  }
  const [a, b, c] = parts;
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 (CGNAT)
  if (a === 127) return true; // 127.0.0.0/8 (loopback)
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 (link-local)
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 0 && c === 0) return true; // 192.0.0.0/24
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15
  if (a >= 224) return true; // multicast & reserved (224.0.0.0/4+)
  return false;
}

function expandIpv6(rawIp) {
  const noZone = rawIp.split('%')[0].toLowerCase();
  if (!isIPv6(noZone)) return null;

  // Handle embedded IPv4 tail (e.g., ::ffff:127.0.0.1)
  let work = noZone;
  const lastColon = work.lastIndexOf(':');
  if (lastColon !== -1 && work.slice(lastColon + 1).includes('.')) {
    const ipv4Tail = work.slice(lastColon + 1);
    const octets = ipv4Tail.split('.').map(Number);
    if (octets.length !== 4 || octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
      return null;
    }
    const hi = ((octets[0] << 8) | octets[1]).toString(16);
    const lo = ((octets[2] << 8) | octets[3]).toString(16);
    work = `${work.slice(0, lastColon + 1)}${hi}:${lo}`;
  }

  const halves = work.split('::');
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const missing = halves.length === 2 ? 8 - (left.length + right.length) : 0;
  if (missing < 0 || (halves.length === 1 && left.length !== 8)) return null;

  const groups = [...left, ...Array(missing).fill('0'), ...right].map((g) => parseInt(g || '0', 16));
  if (groups.length !== 8 || groups.some((g) => !Number.isInteger(g) || g < 0 || g > 0xffff)) {
    return null;
  }
  return groups;
}

function isPrivateIpv6(ip) {
  const g = expandIpv6(ip);
  if (!g) return false;

  const isAllZeroPrefix6 = g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0;
  // :: (unspecified) and ::1 (loopback)
  if (isAllZeroPrefix6 && g[6] === 0 && (g[7] === 0 || g[7] === 1)) return true;

  // ::ffff:0:0/96 (IPv4-mapped IPv6, handles both ::ffff:127.0.0.1 and URL-normalized ::ffff:7f00:1)
  if (g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0xffff) {
    const ipv4 = `${g[6] >> 8}.${g[6] & 0xff}.${g[7] >> 8}.${g[7] & 0xff}`;
    return isPrivateIpv4(ipv4);
  }

  // Deprecated IPv4-compatible ::a.b.c.d
  if (isAllZeroPrefix6 && (g[6] !== 0 || g[7] !== 0)) {
    const ipv4 = `${g[6] >> 8}.${g[6] & 0xff}.${g[7] >> 8}.${g[7] & 0xff}`;
    return isPrivateIpv4(ipv4);
  }

  // fc00::/7 (Unique Local Addresses)
  if ((g[0] & 0xfe00) === 0xfc00) return true;
  // fe80::/10 (Link-Local)
  if ((g[0] & 0xffc0) === 0xfe80) return true;
  // fec0::/10 (Deprecated Site-Local)
  if ((g[0] & 0xffc0) === 0xfec0) return true;
  // ff00::/8 (Multicast)
  if ((g[0] & 0xff00) === 0xff00) return true;

  return false;
}

function stripHostBracketsAndDot(hostname) {
  let host = String(hostname || '').trim().toLowerCase();
  if (host.startsWith('[') && host.endsWith(']')) {
    host = host.slice(1, -1);
  }
  host = host.replace(/\.+$/, '');
  return host;
}

export function isPrivateHost(hostname) {
  const host = stripHostBracketsAndDot(hostname);
  if (!host) return false;

  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.endsWith('.localdomain')
  ) {
    return true;
  }

  if (isIPv4(host)) return isPrivateIpv4(host);
  if (isIPv6(host.split('%')[0])) return isPrivateIpv6(host);

  return false;
}

export async function assertSafeUrl(urlStr, { allowLocal = false } = {}) {
  let url;
  try {
    url = new URL(String(urlStr || ''));
  } catch {
    throw new Error(`Invalid URL: "${urlStr}". Include http:// or https://`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(`Unsupported URL protocol "${url.protocol}". Only http: and https: are allowed.`);
  }
  if (!url.hostname) {
    throw new Error(`URL "${urlStr}" is missing a hostname.`);
  }
  if (allowLocal) return url;

  if (isPrivateHost(url.hostname)) {
    throw new Error(
      `Blocked private/local host "${url.hostname}". Pass --allow-local to explicitly allow local URLs.`,
    );
  }

  const bareHost = stripHostBracketsAndDot(url.hostname);
  if (!isIPv4(bareHost) && !isIPv6(bareHost.split('%')[0])) {
    let records;
    try {
      records = await lookup(bareHost, { all: true, verbatim: true });
    } catch (error) {
      throw new Error(`DNS resolution failed for "${url.hostname}": ${error.message}`);
    }
    for (const rec of records || []) {
      if (isPrivateHost(rec.address)) {
        throw new Error(
          `Blocked "${url.hostname}" because it resolves to private/local IP ${rec.address}. Pass --allow-local to override.`,
        );
      }
    }
  }

  return url;
}

export async function writeJson(filePath, data) {
  const dir = dirname(filePath);
  await mkdir(dir, { recursive: true });
  const payload = `${JSON.stringify(data, null, 2)}\n`;
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  try {
    await writeFile(tmpPath, payload, 'utf8');
    await rename(tmpPath, filePath);
  } catch (error) {
    await unlink(tmpPath).catch(() => {});
    throw error;
  }
}

export async function readJson(filePath, label = filePath) {
  try {
    return JSON.parse(await readFile(filePath, 'utf8'));
  } catch (error) {
    fail(`cannot read ${label}: ${error.message}`);
  }
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function round(value, decimals = 2, fallback = 0) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  const d = Number.isFinite(decimals) ? Math.max(0, Math.min(12, Math.trunc(decimals))) : 2;
  const factor = 10 ** d;
  const result = Math.round(n * factor) / factor;
  return Object.is(result, -0) ? 0 : result;
}

export function slugify(text, maxLen = 40) {
  return (
    String(text || '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, maxLen) || 'item'
  );
}

export function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function sanitizeCssValue(str, fallback = '') {
  if (str === null || str === undefined) return fallback;
  let cleaned = String(str)
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/<\s*\/\s*style[^>]*>/gi, '')
    .replace(/<\s*\/\s*style/gi, '')
    .replace(/expression\s*\(/gi, '')
    .replace(/url\s*\(\s*['"]?\s*(?:javascript|vbscript)\s*:/gi, 'url(')
    .replace(/(?:javascript|vbscript)\s*:/gi, '')
    .replace(/@import\b/gi, '')
    .replace(/[;{}]/g, '')
    .trim();
  return cleaned || fallback;
}

export function safeJsonForScript(obj) {
  const raw = JSON.stringify(obj);
  return (raw === undefined ? 'null' : raw)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

export function isPathContained(rootDir, targetPath) {
  if (!rootDir || !targetPath) return false;
  const resolvedRoot = resolve(String(rootDir));
  const resolvedTarget = resolve(resolvedRoot, String(targetPath));
  const rel = relative(resolvedRoot, resolvedTarget);
  if (rel === '') return true;
  if (rel === '..' || rel.startsWith(`..${sep}`) || rel.startsWith('../') || isAbsolute(rel)) {
    return false;
  }
  return true;
}

export async function assertContainedRealpath(rootDir, targetPath) {
  const realRoot = await realpath(resolve(String(rootDir)));
  const candidate = resolve(realRoot, String(targetPath));
  const realTarget = await realpath(candidate);
  if (!isPathContained(realRoot, realTarget)) {
    throw new Error(`Path "${targetPath}" escapes root directory "${rootDir}"`);
  }
  return realTarget;
}
