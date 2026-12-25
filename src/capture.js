// Rendered-site capture for sitemirror-cloner (MIT, CerisonAutomation).
// Uses Playwright Chromium to visit routes, collect every asset response,
// and extract section skeletons with the in-page script in extract.js.

import './pwinit.js';
import { chromium } from 'playwright';
import { assetPath, fetchResource, isHttp, normalizeUrl, mapLimit, CHROME_UA, validateFetchUrl } from 'sitemirror-mcp/util';
import { normalizeRouteUrl, mergeRoutes, parseSitemap, isSitemapIndex, looksLikeSitemap, routePath } from './routes.js';
import { pageExtractSource } from './extract.js';
import { ensurePw } from './pwpath.js';

/** A media/css url that came back as an HTML error page is not an asset. */
function looksLikeErrorPage(got, url) {
  const type = String(got.contentType || '').toLowerCase();
  if (!type.includes('text/html')) return false;
  return !/\.php($|\?)|\/$/i.test(new URL(url).pathname);
}

async function fetchSitemaps(origin, { timeoutMs }) {
  const out = [];
  const queue = [new URL('/sitemap.xml', origin).toString()];
  const seen = new Set();
  while (queue.length && out.length < 2000 && seen.size < 30) {
    const sitemapUrl = queue.shift();
    if (seen.has(sitemapUrl)) continue;
    seen.add(sitemapUrl);
    const res = await fetchResource(sitemapUrl, { timeoutMs, maxBytes: 4 * 1024 * 1024 });
    if (!res.ok) continue;
    const xml = res.body.toString('utf8');
    if (isSitemapIndex(xml)) {
      for (const loc of parseSitemap(xml)) {
        if (looksLikeSitemap(loc) && queue.length < 30) {
          const next = normalizeUrl(loc, sitemapUrl);
          if (next && new URL(next).origin === origin) queue.push(next);
        }
      }
      continue;
    }
    for (const loc of parseSitemap(xml)) out.push(normalizeUrl(loc, sitemapUrl) || loc);
  }
  return out;
}

/** One rendered page capture. */
export async function capturePage(browser, pageUrl, { routeMapHint, timeoutMs = 25000, onAsset } = {}) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, serviceWorkers: 'block' });
  try {
  const page = await context.newPage();
  const assets = new Map(); // url -> {contentType, body}
  page.on('response', async (res) => {
    const url = res.url();
    if (res.request().resourceType() === 'document') return;
    if (!isHttp(url) || url.startsWith('data:') || url.startsWith('blob:')) return;
    if (assets.has(url)) return;
    const type = res.headers()['content-type'] || '';
    if (type.includes('text/html')) {
      // some servers answer media/css requests with an HTML error page;
      // remember it as failed so the retry pass can fetch it properly
      assets.set(url, { contentType: type, body: null, failed: true });
      onAsset?.(url, type, null);
      return;
    }
    try {
      const body = await res.body();
      assets.set(url, { contentType: type, body: Buffer.from(body) });
      onAsset?.(url, type, Buffer.from(body));
    } catch {
      assets.set(url, { contentType: type, body: null, failed: true });
      onAsset?.(url, type, null);
    }
  });

  let status = 0;
  let error = null;
  try {
    const res = await page.goto(pageUrl, { waitUntil: 'networkidle', timeout: timeoutMs });
    status = res?.status() || 0;
  } catch (e) {
    // networkidle can time out on long-polling sites; fall back to load
    try {
      const res = await page.goto(pageUrl, { waitUntil: 'load', timeout: timeoutMs });
      status = res?.status() || 0;
      await page.waitForTimeout(1500);
    } catch (e2) {
      error = String(e2.message || e2);
    }
  }
  if (error || status < 200 || status >= 300) {
    return { ok: false, url: pageUrl, status, error: error || `HTTP ${status || 'no response'}` };
  }
  await page.waitForTimeout(300);
  const data = await page.evaluate(pageExtractSource()).catch((e) => null);
  if (!data) return { ok: false, url: pageUrl, status, error: 'extraction failed' };
  return { ok: true, url: pageUrl, status, data, assets: [...assets.entries()] };
  } finally { await context.close(); }
}

/**
 * Crawl + capture a whole site. Returns pages with section skeletons,
 * every asset response body, sitemap routes and a summary report.
 */
export async function captureSite(options = {}) {
  const started = Date.now();
  if (process.env.SITEMIRROR_TRUSTED_BROWSER !== '1') throw new Error('Rendered capture requires SITEMIRROR_TRUSTED_BROWSER=1 in an isolated trusted browser environment; otherwise use the public-only static MCP mirror');
  ensurePw();
  const startUrl = String(options.url || '').trim();
  if (!/^https?:\/\//i.test(startUrl)) {
    const error = new Error('url must start with http:// or https://');
    error.code = 'BAD_URL';
    throw error;
  }
  const origin = validateFetchUrl(startUrl, process.env.SITEMIRROR_FIXTURE_ORIGIN).origin;
  const maxPages = Math.max(1, Math.min(Number(options.maxPages ?? 20), 200));
  const maxDepth = Math.max(0, Math.min(Number(options.maxDepth ?? 2), 6));
  const timeoutMs = Math.max(5000, Math.min(Number(options.timeoutMs ?? 25000), 60000));
  const maxAssets = Math.max(50, Math.min(Number(options.maxAssets ?? 800), 4000));

  if (![maxPages, maxDepth, timeoutMs, maxAssets].every(Number.isSafeInteger)) throw new Error('Capture limits must be integers');
  const sitemapUrls = await fetchSitemaps(origin, { timeoutMs });
  // the start URL always comes first so small page caps keep the home page
  const routeOrder = mergeRoutes([startUrl, ...sitemapUrls], [startUrl], origin, { maxPages });

  const browser = await chromium.launch({ headless: true, executablePath: process.env.SITEMIRROR_CHROMIUM_PATH || undefined });
  try {
  const pages = [];
  const assetBodies = new Map(); // url -> {contentType, body}
  const failedAssets = new Set();
  const queued = new Set(routeOrder);
  let queue = routeOrder.map((u, i) => ({ url: u, depth: i === 0 ? 0 : 1 }));

  const onAsset = (url, type, body) => {
    if (!body) { failedAssets.add(url); return; }
    if (assetBodies.size >= maxAssets && !assetBodies.has(url)) return;
    assetBodies.set(url, { contentType: type, body });
  };

  while (queue.length && pages.length < maxPages) {
    const batch = queue.splice(0, 3);
    const results = await mapLimit(batch, 3, (item) => capturePage(browser, item.url, { timeoutMs, onAsset }));
    let backoff = false;
    for (let i = 0; i < results.length; i++) {
      const item = batch[i];
      const result = results[i];
      if (!result.ok) {
        const status = result.status || 0;
        // rate limiting / temporary errors: put the page back with a pause
        if ([429, 502, 503, 504].includes(status) && (item.retries ?? 0) < 3) {
          queue.push({ ...item, retries: (item.retries ?? 0) + 1 });
          backoff = true;
          continue;
        }
        pages.push({ url: item.url, route: routePath(item.url), ok: false, error: result.error || `HTTP ${result.status}`, depth: item.depth });
        continue;
      }
      const d = result.data;
      pages.push({
        url: item.url,
        route: routePath(item.url),
        ok: true,
        title: d.title,
        description: d.description,
        lang: d.lang,
        text: d.text,
        blocks: d.blocks,
        styleTexts: d.styleTexts,
        depth: item.depth
      });
      // discover new same-origin routes
      const discovered = [];
      for (const raw of d.linkUrls) {
        const u = normalizeRouteUrl(raw, item.url, origin);
        if (u && !queued.has(u) && !new URL(u).pathname.match(/\.(png|jpe?g|gif|svg|webp|avif|ico|css|js|mjs|woff2?|ttf|otf|eot|mp4|webm|mp3|pdf|zip|xml|json|txt)$/i)) {
          queued.add(u);
          discovered.push({ url: u, depth: item.depth + 1 });
        }
      }
      for (const dsc of discovered) {
        if (dsc.depth <= maxDepth && pages.length + queue.length < maxPages) queue.push(dsc);
      }
    }
    if (backoff) await new Promise((r) => setTimeout(r, 6000));
    else await new Promise((r) => setTimeout(r, 300));
  }
  // Static retrieval uses the public-only pinned fetch policy, not the browser's
  // separate unrestricted API request context.
  const fetchViaBrowser = async (url) => {
    const r = await fetchResource(url, { timeoutMs, headers: { 'user-agent': CHROME_UA, referer: startUrl } });
    return r.ok ? { contentType: r.contentType, body: r.body } : null;
  };

  if (failedAssets.size && assetBodies.size < maxAssets) {
    const retry = [...failedAssets].filter((u) => !assetBodies.has(u)).slice(0, maxAssets - assetBodies.size);
    const fetched = await mapLimit(retry, 6, async (u) => ({ u, got: await fetchViaBrowser(u) }));
    for (const { u, got } of fetched) {
      if (got && !looksLikeErrorPage(got, u)) assetBodies.set(u, got);
    }
  }

  // fetch assets referenced inside CSS files but never requested by the
  // browser (e.g. font fallback formats like .eot/.ttf that a Chromium
  // page never downloads, leaving dead relative paths in the CSS)
  if (assetBodies.size < maxAssets) {
    const cssRefs = [];
    for (const [url, info] of assetBodies) {
      if (!String(info.contentType || '').includes('text/css') || !info.body) continue;
      for (const m of info.body.toString('utf8').matchAll(/url\(\s*(['"]?)([^'")]+)\1\s*\)/gi)) {
        if (m[2].startsWith('data:')) continue;
        const abs = normalizeUrl(m[2], url);
        if (abs && isHttp(abs) && !assetBodies.has(abs) && !cssRefs.includes(abs)) cssRefs.push(abs);
      }
    }
    const wanted = cssRefs.slice(0, maxAssets - assetBodies.size);
    const fetched = await mapLimit(wanted, 6, async (u) => ({ u, got: await fetchViaBrowser(u) }));
    for (const { u, got } of fetched) {
      if (got && !looksLikeErrorPage(got, u)) assetBodies.set(u, got);
    }
  }


  // assign local asset files: only assets whose body we actually hold,
  // so generated pages never reference files that were not written
  const assetFiles = new Map(); // url -> path under public/
  for (const [url, info] of assetBodies) {
    if (info.body) assetFiles.set(url, assetPath(url, info.contentType, 'assets'));
  }

  const styleTexts = [...new Set(pages.filter((p) => p.ok).flatMap((p) => p.styleTexts || []))];
  return {
    startUrl,
    origin,
    sitemapUrls,
    pages,
    assets: [...assetBodies.entries()].map(([url, info]) => ({ url, file: assetFiles.get(url), contentType: info.contentType, body: info.body, failed: false })),
    assetFiles,
    styleTexts,
    totals: { pages: pages.length, okPages: pages.filter((p) => p.ok).length, assets: assetBodies.size },
    durationMs: Date.now() - started
  };
  } finally { await browser.close(); }
}
