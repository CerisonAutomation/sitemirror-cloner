import { createHash } from 'node:crypto';
import path from 'node:path';

export const UA = 'SiteMirrorMCP/0.1 (+keyless static mirror)';

export function sha1(value) {
  return createHash('sha1').update(value).digest('hex');
}

export function stamp(date = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}${p(date.getMonth() + 1)}${p(date.getDate())}-${p(date.getHours())}${p(date.getMinutes())}${p(date.getSeconds())}`;
}

export function safeName(input, fallback = 'root') {
  const cleaned = String(input || '').replace(/[^\w.\-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
  return cleaned || fallback;
}

const MIME_EXT = {
  'text/html': '.html', 'text/css': '.css', 'application/javascript': '.js', 'text/javascript': '.js',
  'application/json': '.json', 'application/manifest+json': '.webmanifest', 'image/svg+xml': '.svg',
  'image/png': '.png', 'image/jpeg': '.jpg', 'image/gif': '.gif', 'image/webp': '.webp', 'image/avif': '.avif',
  'image/x-icon': '.ico', 'image/vnd.microsoft.icon': '.ico', 'font/woff': '.woff', 'font/woff2': '.woff2',
  'font/ttf': '.ttf', 'font/otf': '.otf', 'video/mp4': '.mp4', 'video/webm': '.webm', 'audio/mpeg': '.mp3'
};

export function extFor(url, contentType = '') {
  const mime = String(contentType).split(';')[0].trim().toLowerCase();
  if (MIME_EXT[mime]) return MIME_EXT[mime];
  try {
    const guess = path.extname(new URL(url).pathname).toLowerCase();
    if (guess && guess.length <= 6) return guess;
  } catch { /* ignore */ }
  return '.bin';
}

export function assetPath(url, contentType, prefix = 'assets') {
  const u = new URL(url);
  const ext = extFor(url, contentType);
  const dir = path.posix.dirname(u.pathname);
  const base = path.posix.basename(u.pathname, path.posix.extname(u.pathname)) || 'index';
  const cleanDir = dir === '/' || dir === '.' ? '' : dir.replace(/^\/+|\/+$/g, '');
  const file = `${safeName(base, 'index')}-${sha1(url).slice(0, 8)}${ext}`;
  return path.posix.join(prefix, safeName(u.host, 'host'), cleanDir, file);
}

export function pagePath(url) {
  const u = new URL(url);
  if (u.pathname === '/' || u.pathname === '') return 'index.html';
  const trimmed = u.pathname.replace(/\/+$/, '');
  const hasExt = /\.[a-z0-9]{1,6}$/i.test(trimmed);
  const rel = trimmed.replace(/^\/+/, '');
  return hasExt ? rel : `${rel}/index.html`;
}

export function rel(fromFile, toFile) {
  const r = path.posix.relative(path.posix.dirname(fromFile), toFile);
  return r.startsWith('.') ? r : `./${r}`;
}

export async function mapLimit(items, limit, worker) {
  const out = new Array(items.length);
  let cursor = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const i = cursor++;
      out[i] = await worker(items[i], i);
    }
  });
  await Promise.all(runners);
  return out;
}

export const CHROME_UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export async function fetchResource(url, { timeoutMs = 20000, maxBytes = 25 * 1024 * 1024, headers = {} } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      redirect: 'follow',
      signal: controller.signal,
      headers: { 'user-agent': UA, accept: '*/*', ...headers }
    });
    const buffer = Buffer.from(await res.arrayBuffer());
    if (buffer.length > maxBytes) {
      return { ok: false, url, finalUrl: res.url, status: res.status, error: 'too large: ' + buffer.length + ' bytes' };
    }
    return {
      ok: res.ok,
      url,
      finalUrl: res.url || url,
      status: res.status,
      contentType: res.headers.get('content-type') || '',
      body: buffer
    };
  } catch (error) {
    return { ok: false, url, status: 0, error: String(error.message || error) };
  } finally {
    clearTimeout(timer);
  }
}

export function isHttp(url) {
  try {
    const u = new URL(url);
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch { return false; }
}

export function normalizeUrl(raw, base) {
  if (!raw || typeof raw !== 'string') return null;
  const value = raw.trim();
  if (!value || value.startsWith('#') || /^(mailto|tel|javascript|data|blob|about):/i.test(value)) return null;
  try {
    const u = new URL(value, base);
    u.hash = '';
    return u.toString();
  } catch { return null; }
}
