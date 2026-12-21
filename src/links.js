// Link and asset path rewriting for sitemirror-cloner (MIT, CerisonAutomation).
// Rewrites happen on exact attribute values captured from a real browser DOM,
// so the URLs we replace are absolute and unambiguous.

import { routePath } from './routes.js';
import { normalizeUrl } from 'sitemirror-mcp/util';

function escapeHtml(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function escapeJsx(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

/**
 * Build maps used by every rewrite pass:
 *   assetMap: absolute asset URL -> local public path (starts with /assets/)
 *   routeMap: absolute page URL -> app route path (starts with /)
 */
export function buildRewriteMaps(pageUrls, assetUrls, assetFiles) {
  const routeMap = new Map();
  for (const url of pageUrls) {
    try {
      routeMap.set(url, routePath(url));
    } catch { /* skip bad urls */ }
  }
  const assetMap = new Map();
  for (const url of assetUrls) {
    const file = assetFiles.get(url);
    if (file) assetMap.set(url, '/' + file);
  }
  return { routeMap, assetMap };
}

function replaceExactAttr(html, attrNames, map) {
  let out = html;
  for (const name of attrNames) {
    const re = new RegExp(`(\\s${name}\\s*=\\s*")([^"]*)(")`, 'gi');
    out = out.replace(re, (whole, head, value, tail) => {
      const mapped = map.get(value);
      return mapped ? head + mapped + tail : whole;
    });
  }
  return out;
}

/** Map a link value to an app route, keeping the #hash part. */
function mapLinkHref(value, routeMap) {
  if (routeMap.has(value)) return routeMap.get(value);
  const hash = value.indexOf('#');
  if (hash > 0) {
    const base = routeMap.get(value.slice(0, hash));
    if (base) return (base.endsWith('/') ? base : base + '/') + '#' + value.slice(hash + 1);
  }
  return null;
}

function rewriteSrcset(value, assetMap) {
  return value
    .split(',')
    .map((part) => {
      const trimmed = part.trim();
      if (!trimmed) return '';
      const [url, ...rest] = trimmed.split(/\s+/);
      const mapped = assetMap.get(url);
      return mapped ? [mapped, ...rest].join(' ') : trimmed;
    })
    .filter(Boolean)
    .join(', ');
}

function rewriteCssBlock(css, assetMap, baseUrl) {
  return css.replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/gi, (whole, quote, raw) => {
    const mapped = assetMap.get(raw) || assetMap.get(raw.trim())
      || (baseUrl ? assetMap.get(normalizeUrl(raw, baseUrl)) : null);
    if (!mapped) return whole;
    return `url(${quote || ''}${mapped}${quote || ''})`;
  });
}

/**
 * Rewrite one captured block of HTML in place:
 * - same-origin links -> app route paths (hashes kept)
 * - asset references -> local /assets/... paths
 * - CSS text inside style="" attributes -> local asset urls
 */
export function rewriteBlockHtml(html, { routeMap, assetMap }, pageUrl) {
  let out = replaceExactAttr(html, ['src', 'poster', 'data', 'data-src', 'data-bg', 'data-background'], assetMap);
  out = out.replace(/(\ssrcset\s*=\s*")([^"]*)(")/gi, (whole, head, value, tail) => head + rewriteSrcset(value, assetMap) + tail);
  out = out.replace(/(\sstyle\s*=\s*")([^"]*)(")/gi, (whole, head, css, tail) => head + rewriteCssBlock(css, assetMap, pageUrl) + tail);
  out = out.replace(/(\shref\s*=\s*")([^"]*)(")/gi, (whole, head, value, tail) => {
    const mapped = mapLinkHref(value, routeMap);
    // Keep anchors to external sites and pure hashes as they are.
    return mapped ? head + mapped + tail : whole;
  });
  return out;
}

/** Rewrite one CSS file body to local asset urls, resolving relative refs. */
export function rewriteAssetCss(css, assetMap, cssUrl) {
  return rewriteCssBlock(css, assetMap, cssUrl);
}

/** Rewrite slot values captured from the DOM (link hrefs, asset urls). */
export function rewriteSlotValue(value, maps, kind) {
  if (!value) return value;
  if (kind === 'link') return mapLinkHref(value, maps.routeMap) || value;
  if (kind === 'asset') return maps.assetMap.get(value) || value;
  return value;
}

export { escapeHtml, escapeJsx };
