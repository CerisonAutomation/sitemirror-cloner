// Link and asset path rewriting for the static generated application.
// Unmapped automatic resource references and outbound navigation are inert by default.
import { routePath, appDirFor } from './routes.js';
import { normalizeUrl } from 'sitemirror-mcp/util';

const PLACEHOLDER = /^\{\{[at]:(?:item\.)?(?:text|heading|asset|link)\d+\}\}$/;
const SAFE_DATA = /^data:(?:image\/(?:png|jpeg|gif|webp|avif|x-icon)|font\/(?:woff2?|ttf|otf));base64,[A-Za-z0-9+/=]+$/i;
const localAsset = p => typeof p === 'string' && p.startsWith('/assets/') && !p.includes('..') && !p.includes('\\');
const neutralAsset = '/sitemirror/blocked-resource.svg';

function escapeHtml(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
function escapeJsx(s) { return escapeHtml(s).replace(/'/g, '&#39;'); }
function htmlValue(s) { return s.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'"); }

export function buildRewriteMaps(pageUrls, assetUrls, assetFiles) {
  const routeMap = new Map();
  for (const url of pageUrls) {
    try {
      const dir = appDirFor(routePath(url));
      routeMap.set(url, dir ? `/${dir}/` : '/');
    } catch { /* skip bad urls */ }
  }
  const assetMap = new Map();
  for (const url of assetUrls) {
    const file = assetFiles.get(url);
    if (file && localAsset('/' + file)) assetMap.set(url, '/' + file);
  }
  return { routeMap, assetMap };
}

function mapLinkHref(value, routeMap, baseUrl) {
  if (PLACEHOLDER.test(value)) return value;
  if (value.startsWith('#')) return value;
  try {
    const url = new URL(value, baseUrl);
    const hash = url.hash;
    url.hash = '';
    url.search = '';
    const candidate = routeMap.get(url.toString()) || routeMap.get(url.toString().replace(/\/$/, '')) || routeMap.get(url.toString().replace(/\/$/, '') + '/');
    return candidate && /^\/(?!\/)/.test(candidate) ? candidate + hash : '#';
  } catch { return '#'; }
}

function mapAsset(value, assetMap, baseUrl) {
  if (PLACEHOLDER.test(value) || SAFE_DATA.test(value)) return value;
  if (!value) return neutralAsset;
  const mapped = assetMap.get(value) || (baseUrl && assetMap.get(normalizeUrl(value, baseUrl)));
  return localAsset(mapped) ? mapped : neutralAsset;
}

function rewriteSrcset(value, assetMap, baseUrl) {
  if (PLACEHOLDER.test(value)) return value;
  // A data URI can contain commas; conservatively discard ambiguous srcsets.
  if (/data:/i.test(value)) return '';
  return value.split(',').map(part => {
    const [url, ...rest] = part.trim().split(/\s+/);
    const mapped = mapAsset(url, assetMap, baseUrl);
    return mapped === neutralAsset ? '' : [mapped, ...rest].join(' ');
  }).filter(Boolean).join(', ');
}

function rewriteCssBlock(css, assetMap, baseUrl) {
  // All external CSS is rendered under a deny-by-default CSP as a second
  // layer; these common URL rewrites also avoid broken local resource paths.
  const imports = css.replace(/@import\s+[^;]*(?:;|$)/gi, '');
  return imports.replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/gi, (whole, quote, raw) => {
    const value = raw.trim();
    if (value.startsWith('#')) return whole;
    const mapped = mapAsset(value, assetMap, baseUrl);
    return mapped === neutralAsset ? `url("${neutralAsset}")` : `url(${quote || ''}${mapped}${quote || ''})`;
  });
}

export function rewriteBlockHtml(html, { routeMap, assetMap }, pageUrl) {
  let out = html;
  for (const name of ['src', 'poster', 'data', 'data-src', 'data-bg', 'data-background']) {
    const re = new RegExp(`(\\s${name}\\s*=\\s*")([^"]*)(")`, 'gi');
    out = out.replace(re, (_, head, value, tail) => head + escapeHtml(mapAsset(htmlValue(value), assetMap, pageUrl)) + tail);
  }
  out = out.replace(/(\ssrcset\s*=\s*")([^"]*)(")/gi, (_, head, value, tail) => head + escapeHtml(rewriteSrcset(htmlValue(value), assetMap, pageUrl)) + tail);
  out = out.replace(/(\sstyle\s*=\s*")([^"]*)(")/gi, (_, head, css, tail) => head + escapeHtml(rewriteCssBlock(htmlValue(css), assetMap, pageUrl)) + tail);
  out = out.replace(/(\shref\s*=\s*")([^"]*)(")/gi, (_, head, value, tail) => head + escapeHtml(mapLinkHref(htmlValue(value), routeMap, pageUrl)) + tail);
  // External SVG use/image references are not mirrored.
  out = out.replace(/(\sxlink:href\s*=\s*")([^"]*)(")/gi, (_, head, value, tail) => head + escapeHtml(value.startsWith('#') ? value : '#') + tail);
  return out;
}
export function rewriteAssetCss(css, assetMap, cssUrl) { return rewriteCssBlock(css, assetMap, cssUrl); }
export function rewriteSlotValue(value, maps, kind, baseUrl, attr) {
  if (!value) return value;
  if (kind === 'link') return mapLinkHref(value, maps.routeMap, baseUrl);
  if (kind === 'asset') return attr === 'srcset' ? rewriteSrcset(value, maps.assetMap, baseUrl) : mapAsset(value, maps.assetMap, baseUrl);
  return value;
}
export { escapeHtml, escapeJsx };
