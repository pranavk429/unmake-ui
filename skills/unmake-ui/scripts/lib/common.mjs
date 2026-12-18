// Shared CLI, URL, JSON, and formatting utilities for unmake-ui (by Pranav / @pranavk429).
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

export function fail(message, code = 1) {
  console.error(`error: ${message}`);
  process.exit(code);
}

export function parseSize(value, label = '--viewport') {
  const match = /^(\d{2,5})x(\d{2,5})$/.exec(String(value).trim());
  if (!match) fail(`${label} must look like 1440x900, got "${value}"`);
  return { width: Number(match[1]), height: Number(match[2]) };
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

export function isPrivateHost(hostname) {
  return (
    hostname === 'localhost' ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.internal') ||
    /^(127\.|10\.|192\.168\.|169\.254\.|0\.|172\.(1[6-9]|2\d|3[01])\.)/.test(hostname) ||
    hostname === '[::1]'
  );
}

export async function writeJson(filePath, data) {
  await mkdir(dirname(filePath), { recursive: true });
  await writeFile(filePath, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
}

export async function readJson(filePath, label = filePath) {
  try {
    return JSON.parse(await readFile(filePath, 'utf8'));
  } catch (error) {
    fail(`cannot read ${label}: ${error.message}`);
  }
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function round(value, decimals = 2) {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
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
