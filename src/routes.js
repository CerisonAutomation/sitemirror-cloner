// Route enumeration and normalisation for sitemirror-cloner (MIT, CerisonAutomation).

const ASSET_EXT = /\.(png|jpe?g|gif|svg|webp|avif|ico|bmp|css|js|mjs|map|json|xml|txt|woff2?|ttf|otf|eot|mp4|webm|mp3|wav|ogg|mov|avi|pdf|zip|gz|wasm)$/i;

/** Normalise an absolute URL into a clean route URL: same origin, no hash, no query. */
export function normalizeRouteUrl(raw, base, origin) {
  if (!raw || typeof raw !== 'string') return null;
  const value = raw.trim();
  if (!value || value.startsWith('#') || /\s|[<>]/.test(value) || /^(mailto|tel|javascript|data|blob|about|ftp):/i.test(value)) return null;
  let u;
  try {
    u = new URL(value, base || undefined);
  } catch {
    return null;
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  if (origin && u.origin !== origin) return null;
  u.hash = '';
  u.search = '';
  u.hostname = u.hostname.toLowerCase();
  if (u.pathname === '') u.pathname = '/';
  // Drop a trailing slash only when the last segment has an extension (looks like a file).
  if (u.pathname !== '/' && /\.[a-z0-9]{1,8}$/i.test(u.pathname)) u.pathname = u.pathname.replace(/\/+$/, '');
  else u.pathname = u.pathname.replace(/\/+$/, '') + '/';
  return u.toString();
}

/** The Next.js App Router route path for a page URL ('/' for home). */
export function routePath(url) {
  const u = new URL(url);
  let p = u.pathname;
  if (p === '/' || p === '') return '/';
  p = p.replace(/\/+$/, '');
  if (/\.[a-z0-9]{1,8}$/i.test(p)) p = p.replace(/\.[a-z0-9]{1,8}$/i, '');
  return p === '' ? '/' : p + '/';
}

/** Directory under app/ for a route path, sanitized for the filesystem. */
export function appDirFor(routePath) {
  if (routePath === '/') return '';
  const segs = routePath.split('/').filter(Boolean);
  return segs.map((s) => s.replace(/[^\w.\-]+/g, '-').replace(/^-+|-+$/g, '') || 'x').join('/');
}

/** Merge sitemap URLs and crawled URLs into a clean route list. */
export function mergeRoutes(sitemapUrls, crawledUrls, origin, { maxPages = 50 } = {}) {
  const seen = new Set();
  const out = [];
  for (const list of [sitemapUrls, crawledUrls]) {
    for (const raw of list) {
      const url = normalizeRouteUrl(raw, origin, origin);
      if (!url) continue;
      const p = new URL(url).pathname;
      if (p !== '/' && ASSET_EXT.test(p)) continue;
      if (seen.has(url)) continue;
      seen.add(url);
      out.push(url);
      if (out.length >= maxPages) return out;
    }
  }
  return out;
}

/** Pull <loc> entries from a sitemap (or a sitemap index). */
export function parseSitemap(xml) {
  const locs = [];
  const re = /<loc>\s*([^<\s]+)\s*<\/loc>/gi;
  let m;
  while ((m = re.exec(xml))) locs.push(m[1]);
  return locs;
}

export function isSitemapIndex(xml) {
  return /<sitemapindex/i.test(xml);
}

/** True when a URL points at a sitemap file. */
export function looksLikeSitemap(url) {
  return /sitemap[^/]*\.xml(\.gz)?$/i.test(url);
}
