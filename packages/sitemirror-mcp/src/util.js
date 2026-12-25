import { createHash } from 'node:crypto';
import path from 'node:path';
import dns from 'node:dns/promises';
import { isIP } from 'node:net';
import ipaddr from 'ipaddr.js';
import { Agent, fetch } from 'undici';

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
  return !cleaned || cleaned === '.' || cleaned === '..' ? fallback : cleaned;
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

// A public-only connection policy: validate literal addresses before the socket
// opens, and use the exact validated DNS answers for the socket lookup.
export function isPublicAddress(address) {
  try { return ipaddr.process(address).range() === 'unicast'; }
  catch { return false; }
}

export async function resolvePublicAddresses(hostname, lookup = dns.lookup) {
  const answers = await lookup(hostname, { all: true, verbatim: true });
  if (!answers.length || answers.some(({ address }) => !isPublicAddress(address))) {
    throw new Error('DNS returned a non-public address');
  }
  return answers;
}

export function validateFetchUrl(raw, allowedLocalOrigin = '') {
  const url = new URL(raw);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('Only credential-free HTTP(S) URLs are allowed');
  }
  const hostname = url.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '');
  const isFixture = hostname === '127.0.0.1' && url.origin === allowedLocalOrigin;
  if (!isFixture && ((isIP(hostname) && !isPublicAddress(hostname)) ||
    hostname === 'localhost' || hostname.endsWith('.localhost') || hostname.endsWith('.local'))) {
    throw new Error('Non-public destinations are blocked');
  }
  return url;
}

// Shared across all in-flight downloads; JavaScript executes each synchronous
// debit atomically before a chunk is retained. Failed/partial downloads count.
export function createResponseBudget(maxBytes) {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) throw new Error('Invalid response budget');
  let consumed = 0;
  let exceeded = false;
  const fail = () => Object.assign(new Error(`Mirror exceeded ${maxBytes} byte total response budget`), { code: 'BUDGET_EXCEEDED' });
  return {
    get consumed() { return consumed; },
    get exceeded() { return exceeded; },
    consume(bytes = 0) {
      if (exceeded || consumed + bytes > maxBytes) { exceeded = true; throw fail(); }
      consumed += bytes;
    }
  };
}

export async function readBoundedBody(response, maxBytes, budget) {
  const length = Number(response.headers.get('content-length'));
  if (Number.isFinite(length) && length > maxBytes) {
    await response.body?.cancel();
    throw new Error(`Response exceeds ${maxBytes} bytes`);
  }
  if (!response.body) return Buffer.alloc(0);
  const reader = response.body.getReader();
  const chunks = [];
  let received = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) return Buffer.concat(chunks, received);
      received += value.byteLength;
      budget?.consume(value.byteLength);
      if (received > maxBytes) throw new Error(`Response exceeds ${maxBytes} bytes`);
      chunks.push(Buffer.from(value));
    }
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error;
  } finally { reader.releaseLock(); }
}

export async function fetchResource(url, { timeoutMs = 20000, maxBytes = 25 * 1024 * 1024, headers = {}, allowedLocalOrigin = process.env.SITEMIRROR_FIXTURE_ORIGIN || '', budget, checkTarget } = {}) {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || !Number.isSafeInteger(timeoutMs) || timeoutMs < 1) {
    return { ok: false, url, status: 0, error: 'Invalid fetch limits' };
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const agent = new Agent({ connect: { lookup: (hostname, options, callback) => {
    resolvePublicAddresses(hostname).then((addresses) => {
      const family = options?.family;
      const filtered = family ? addresses.filter(a => a.family === family) : addresses;
      if (!filtered.length) return callback(new Error('No approved address for requested family'));
      if (options?.all) callback(null, filtered);
      else callback(null, filtered[0].address, filtered[0].family);
    }, callback);
  } } });
  let current = url;
  let requestHeaders = { 'user-agent': UA, accept: '*/*', ...headers };
  try {
    for (let redirects = 0; redirects <= 5; redirects++) {
      budget?.consume();
      const target = validateFetchUrl(current, allowedLocalOrigin);
      checkTarget?.(target);
      const res = await fetch(target, {
        redirect: 'manual', dispatcher: agent, signal: controller.signal,
        headers: requestHeaders
      });
      if ([301, 302, 303, 307, 308].includes(res.status) && res.headers.get('location')) {
        await res.body?.cancel();
        const next = new URL(res.headers.get('location'), target);
        if (next.origin !== target.origin) requestHeaders = { 'user-agent': UA, accept: '*/*' };
        current = next.toString();
        continue;
      }
      if (!res.ok) {
        await res.body?.cancel();
        return { ok: false, url, finalUrl: target.toString(), status: res.status, error: `HTTP ${res.status}` };
      }
      const body = await readBoundedBody(res, maxBytes, budget);
      return { ok: true, url, finalUrl: target.toString(), status: res.status,
        contentType: res.headers.get('content-type') || '', body,
        securityHeaders: { csp: res.headers.get('content-security-policy'), nosniff: res.headers.get('x-content-type-options'), referrer: res.headers.get('referrer-policy') } };
    }
    throw new Error('Too many redirects');
  } catch (error) {
    return { ok: false, url, status: 0, code: error.code, error: String(error.message || error) };
  } finally {
    clearTimeout(timer);
    await agent.destroy();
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
