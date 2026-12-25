import { fetchResource, normalizeUrl, isHttp } from './util.js';

const CSS_URL_RE = /url\(\s*(['"]?)([^'")]+)\1\s*\)/gi;

function bump(map, key, weight = 1) {
  if (!key) return;
  const clean = key.trim().replace(/\s+/g, ' ');
  if (!clean || clean.includes('var(')) return;
  map.set(clean, (map.get(clean) || 0) + weight);
}

function top(map, limit = 15) {
  return [...map.entries()].sort((a, b) => b[1] - a[1]).slice(0, limit).map(([value, count]) => ({ value, count }));
}

function collect(css, buckets) {
  const colorRe = /#[0-9a-fA-F]{3,8}\b|rgba?\([^)]*\)|hsla?\([^)]*\)/g;
  for (const m of css.match(colorRe) || []) bump(buckets.colors, m.replace(/\s+/g, ' ').toLowerCase());
  const decl = (prop, bucket) => {
    const re = new RegExp(`${prop}\\s*:\\s*([^;}]+)`, 'gi');
    for (const m of css.matchAll(re)) bump(bucket, m[1]);
  };
  decl('font-family', buckets.fonts);
  decl('font-size', buckets.fontSizes);
  decl('font-weight', buckets.fontWeights);
  decl('line-height', buckets.lineHeights);
  decl('border-radius', buckets.radii);
  decl('box-shadow', buckets.shadows);
  decl('gap', buckets.gaps);
}

export async function designTokens({ url, maxStylesheets = 10, timeoutMs = 20000 } = {}) {
  if (!Number.isInteger(maxStylesheets) || maxStylesheets < 1 || maxStylesheets > 30) throw new Error('maxStylesheets must be an integer from 1 to 30');
  const startUrl = String(url || '').trim();
  if (!/^https?:\/\//i.test(startUrl)) {
    const error = new Error('url must start with http:// or https://');
    error.code = 'BAD_URL';
    throw error;
  }
  const page = await fetchResource(startUrl, { timeoutMs });
  if (!page.ok) {
    const error = new Error(`could not fetch page: ${page.error || 'HTTP ' + page.status}`);
    error.code = 'FETCH_FAILED';
    throw error;
  }
  const html = page.body.toString('utf8');
  const base = page.finalUrl || startUrl;
  const buckets = {
    colors: new Map(), fonts: new Map(), fontSizes: new Map(), fontWeights: new Map(),
    lineHeights: new Map(), radii: new Map(), shadows: new Map(), gaps: new Map()
  };
  const sources = [];

  const rawTitle = (html.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1]?.trim() || null;
  const title = rawTitle ? rawTitle.replace(/&#0?38;|&amp;/g, '&').replace(/&quot;/g, '"') : null;
  const lang = (html.match(/<html[^>]*\blang=["']?([\w-]+)/i) || [])[1] || null;
  const themeColor = (html.match(/<meta[^>]+name=["']theme-color["'][^>]*content=["']([^"']+)/i) || [])[1] || null;
  const description = (html.match(/<meta[^>]+name=["']description["'][^>]*content=["']([^"']*)["']/i) || [])[1] || null;
  if (themeColor) bump(buckets.colors, themeColor.toLowerCase(), 3);

  const styleBlocks = [...html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)].map((m) => m[1]);
  for (const block of styleBlocks) collect(block, buckets);
  if (styleBlocks.length) sources.push({ type: 'inline-style', bytes: styleBlocks.join('').length });

  for (const m of html.matchAll(/<[^>]+\bstyle=["']([^"']+)["']/gi)) collect(m[1], buckets);

  const links = [];
  for (const m of html.matchAll(/<link\b[^>]*>/gi)) {
    const tag = m[0];
    if (!/rel=["']?stylesheet/i.test(tag)) continue;
    const href = (tag.match(/href=["']([^"']+)["']/i) || [])[1];
    const hrefUrl = href ? normalizeUrl(href, base) : null;
    if (hrefUrl && isHttp(hrefUrl)) links.push(hrefUrl);
  }
  for (const cssUrl of links.slice(0, maxStylesheets)) {
    const res = await fetchResource(cssUrl, { timeoutMs });
    if (!res.ok) { sources.push({ type: 'stylesheet', url: cssUrl, error: res.error || 'HTTP ' + res.status }); continue; }
    const css = res.body.toString('utf8');
    collect(css, buckets);
    sources.push({ type: 'stylesheet', url: cssUrl, bytes: css.length });
    const imports = [];
    for (const m of css.matchAll(CSS_URL_RE)) {
      const nested = normalizeUrl(m[2], res.finalUrl || cssUrl);
      if (nested && nested.endsWith('.css') && !imports.includes(nested)) imports.push(nested);
    }
    for (const nested of imports.slice(0, 3)) {
      const sub = await fetchResource(nested, { timeoutMs });
      if (sub.ok) {
        collect(sub.body.toString('utf8'), buckets);
        sources.push({ type: 'stylesheet', url: nested, bytes: sub.body.length });
      }
    }
  }

  const colors = top(buckets.colors, 20);
  const fonts = top(buckets.fonts, 8);
  const cssVariables = {};
  colors.slice(0, 12).forEach((c, i) => { cssVariables[`--color-${i + 1}`] = c.value; });
  fonts.forEach((f, i) => { cssVariables[`--font-${i + 1}`] = f.value; });

  return {
    url: startUrl,
    finalUrl: base,
    page: { title, lang, description, themeColor },
    sources,
    colors,
    fonts,
    fontSizes: top(buckets.fontSizes, 15),
    fontWeights: top(buckets.fontWeights, 8),
    lineHeights: top(buckets.lineHeights, 8),
    radii: top(buckets.radii, 10),
    shadows: top(buckets.shadows, 8),
    gaps: top(buckets.gaps, 8),
    cssVariables,
    note: 'Counts are how often each value appears in the CSS this page loads. They are a starting point for a new design, not a pixel-perfect copy.'
  };
}
