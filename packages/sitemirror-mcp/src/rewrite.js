import { normalizeUrl, rel } from './util.js';

const TAG_RE = /<([a-zA-Z][\w:.-]*)((?:"[^"]*"|'[^']*'|[^>"'])*)>/g;
const ATTR_RE = /([:\w.-]+)\s*=\s*("([^"]*)"|'([^']*)'|([^\s"'>]+))/g;
const STYLE_BLOCK_RE = /(<style\b[^>]*>)([\s\S]*?)(<\/style>)/gi;

export const META_ASSET_PROP = /^(og:image|og:image:url|og:image:secure_url|og:video|og:audio|twitter:image|twitter:image:src|msapplication-tileimage|thumbnail)$/i;

function parseAttrs(raw) {
  const attrs = [];
  ATTR_RE.lastIndex = 0;
  let m;
  while ((m = ATTR_RE.exec(raw))) {
    attrs.push({ name: m[1], quote: m[3] !== undefined ? '"' : m[4] !== undefined ? "'" : '', value: m[3] ?? m[4] ?? m[5] ?? '' });
  }
  return attrs;
}

function pageOrAsset(tag, attr) {
  const name = attr.toLowerCase();
  if (name === 'href') return tag === 'a' || tag === 'area' ? 'page' : 'asset';
  if (name === 'src') return tag === 'iframe' || tag === 'frame' ? 'page' : 'asset';
  if (name === 'poster' || name === 'data' || name === 'data-src' || name === 'data-bg' || name === 'data-background') return 'asset';
  if (name === 'srcset' || name === 'imagesrcset') return 'srcset';
  if (name === 'style') return 'css';
  if (name === 'content') return tag === 'meta' ? 'asset' : null;
  return null;
}

function splitSrcset(value) {
  return value.split(',').map((part) => part.trim()).filter(Boolean);
}

function metaPropOf(tag, attrs) {
  if (tag !== 'meta') return '';
  return attrs.find((a) => ['property', 'name', 'itemprop'].includes(a.name.toLowerCase()))?.value || '';
}

export function rewriteCss(css, cssUrl, assetMap, cssFile) {
  const swap = (raw) => {
    const url = normalizeUrl(raw, cssUrl);
    if (!url) return null;
    if (assetMap.has(url)) return rel(cssFile, assetMap.get(url));
    return null;
  };
  let out = css.replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/gi, (whole, q, raw) => {
    if (raw.startsWith('data:') || raw.startsWith('#')) return whole;
    const next = swap(raw);
    return next ? `url(${q || ''}${next}${q || ''})` : whole;
  });
  out = out.replace(/@import\s+(['"])([^'"]+)\1/gi, (whole, q, raw) => {
    const next = swap(raw);
    return next ? `@import ${q}${next}${q}` : whole;
  });
  return out;
}

/** Collect every page link and asset reference on an HTML page. */
export function extractRefs(html, pageUrl) {
  const pages = new Set();
  const assets = new Set();
  TAG_RE.lastIndex = 0;
  let m;
  while ((m = TAG_RE.exec(html))) {
    const tag = m[1].toLowerCase();
    const attrs = parseAttrs(m[2]);
    const metaProp = metaPropOf(tag, attrs);
    for (const attr of attrs) {
      const kind = pageOrAsset(tag, attr.name);
      if (!kind) continue;
      if (kind === 'asset' && attr.name.toLowerCase() === 'content' && !META_ASSET_PROP.test(metaProp)) continue;
      if (kind === 'css') {
        cssRefs(attr.value, pageUrl, assets);
        continue;
      }
      if (kind === 'srcset') {
        for (const candidate of splitSrcset(attr.value)) {
          const url = normalizeUrl(candidate.split(/\s+/)[0], pageUrl);
          if (url) assets.add(url);
        }
        continue;
      }
      const url = normalizeUrl(attr.value, pageUrl);
      if (!url) continue;
      if (kind === 'page') pages.add(url);
      else assets.add(url);
    }
  }
  STYLE_BLOCK_RE.lastIndex = 0;
  while ((m = STYLE_BLOCK_RE.exec(html))) cssRefs(m[2], pageUrl, assets);
  return { pages: [...pages], assets: [...assets] };
}

function cssRefs(css, base, into) {
  const re = /url\(\s*(['"]?)([^'")]+)\1\s*\)/gi;
  let m;
  while ((m = re.exec(css))) {
    const url = normalizeUrl(m[2], base);
    if (url) into.add(url);
  }
  const imp = /@import\s+(['"])([^'"]+)\1/gi;
  while ((m = imp.exec(css))) {
    const url = normalizeUrl(m[2], base);
    if (url) into.add(url);
  }
}

/** Rewrite every reference in a page to its local relative path. */
export function rewriteHtml(html, pageUrl, pageMap, assetMap, pageFile) {
  const fix = (tag, attr, value, metaProp) => {
    const kind = pageOrAsset(tag, attr.name);
    if (!kind) return null;
    if (kind === 'asset' && attr.name.toLowerCase() === 'content' && !META_ASSET_PROP.test(metaProp || '')) return null;
    if (kind === 'css') return rewriteCss(value, pageUrl, assetMap, pageFile);
    if (kind === 'srcset') {
      return splitSrcset(value).map((candidate) => {
        const [raw, ...rest] = candidate.split(/\s+/);
        const url = normalizeUrl(raw, pageUrl);
        const target = url && assetMap.get(url);
        return target ? [rel(pageFile, target), ...rest].join(' ') : candidate;
      }).join(', ');
    }
    const url = normalizeUrl(value, pageUrl);
    if (!url) return null;
    if (kind === 'page') {
      const target = pageMap.get(url);
      return target ? rel(pageFile, target) : null;
    }
    const target = assetMap.get(url);
    return target ? rel(pageFile, target) : null;
  };

  let out = html.replace(TAG_RE, (whole, tagName, rawAttrs) => {
    const tag = tagName.toLowerCase();
    const attrs = parseAttrs(rawAttrs);
    if (!attrs.length) return whole;
    const metaProp = metaPropOf(tag, attrs);
    let changed = false;
    const kept = [];
    for (const attr of attrs) {
      const lower = attr.name.toLowerCase();
      if (lower === 'integrity' || lower === 'crossorigin') { changed = true; continue; }
      const next = fix(tag, attr, attr.value, metaProp);
      if (next === null) { kept.push(attr); continue; }
      if (next === attr.value) { kept.push(attr); continue; }
      kept.push({ ...attr, value: next, quote: attr.quote || '"' });
      changed = true;
    }
    if (!changed) return whole;
    const rendered = kept.map((a) => `${a.name}=${a.quote}${a.value}${a.quote}`).join(' ');
    return `<${tagName}${rendered ? ' ' + rendered : ''}>`;
  });

  out = out.replace(STYLE_BLOCK_RE, (whole, open, css, close) => {
    const next = rewriteCss(css, pageUrl, assetMap, pageFile);
    return next === css ? whole : open + next + close;
  });
  return out;
}
