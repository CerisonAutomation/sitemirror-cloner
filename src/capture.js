// Rendered-site capture for sitemirror-cloner (MIT, CerisonAutomation).
// Uses Playwright Chromium to visit routes, collect every asset response,
// and extract section skeletons with the in-page script in extract.js.

import './pwinit.js';
import { chromium } from 'playwright';
import { assetPath, fetchResource, isHttp, normalizeUrl, mapLimit } from 'sitemirror-mcp/util';
import { normalizeRouteUrl, mergeRoutes, parseSitemap, isSitemapIndex, looksLikeSitemap, routePath } from './routes.js';
import { pageExtractSource } from './extract.js';
import { ensurePw } from './pwpath.js';

async function fetchSitemaps(origin, { timeoutMs }) {
  const out = [];
  const queue = [new URL('/sitemap.xml', origin).toString()];
  const seen = new Set();
  while (queue.length && out.length < 2000) {
    const sitemapUrl = queue.shift();
    if (seen.has(sitemapUrl)) continue;
    seen.add(sitemapUrl);
    const res = await fetchResource(sitemapUrl, { timeoutMs, maxBytes: 4 * 1024 * 1024 });
    if (!res.ok) continue;
    const xml = res.body.toString('utf8');
    if (isSitemapIndex(xml)) {
      for (const loc of parseSitemap(xml)) {
        if (looksLikeSitemap(loc)) queue.push(normalizeUrl(loc, sitemapUrl) || loc);
      }
      continue;
    }
    for (const loc of parseSitemap(xml)) out.push(normalizeUrl(loc, sitemapUrl) || loc);
  }
  return out;
}

/** One rendered page capture. */
export async function capturePage(browser, pageUrl, { routeMapHint, timeoutMs = 25000, onAsset } = {}) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  const assets = new Map(); // url -> {contentType, body}
  page.on('response', async (res) => {
    const url = res.url();
    if (res.request().resourceType() === 'document') return;
    if (!isHttp(url) || url.startsWith('data:') || url.startsWith('blob:')) return;
    if (assets.has(url)) return;
    const type = res.headers()['content-type'] || '';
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
  if (error) {
    await context.close();
    return { ok: false, url: pageUrl, status, error };
  }
  await page.waitForTimeout(300);
  const data = await page.evaluate(pageExtractSource()).catch((e) => null);
  await context.close();
  if (!data) return { ok: false, url: pageUrl, status, error: 'extraction failed' };
  return { ok: true, url: pageUrl, status, data, assets: [...assets.entries()] };
}

/**
 * Crawl + capture a whole site. Returns pages with section skeletons,
 * every asset response body, sitemap routes and a summary report.
 */
export async function captureSite(options = {}) {
  const started = Date.now();
  ensurePw();
  const startUrl = String(options.url || '').trim();
  if (!/^https?:\/\//i.test(startUrl)) {
    const error = new Error('url must start with http:// or https://');
    error.code = 'BAD_URL';
    throw error;
  }
  const origin = new URL(startUrl).origin;
  const maxPages = Math.max(1, Math.min(Number(options.maxPages ?? 20), 200));
  const maxDepth = Math.max(0, Math.min(Number(options.maxDepth ?? 2), 6));
  const timeoutMs = Math.max(5000, Math.min(Number(options.timeoutMs ?? 25000), 60000));
  const maxAssets = Math.max(50, Math.min(Number(options.maxAssets ?? 800), 4000));

  const sitemapUrls = await fetchSitemaps(origin, { timeoutMs });
  const routeOrder = mergeRoutes(sitemapUrls, [startUrl], origin, { maxPages });

  const browser = await chromium.launch({ headless: true });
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
    for (let i = 0; i < results.length; i++) {
      const item = batch[i];
      const result = results[i];
      if (!result.ok) {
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
  }
  await browser.close();

  // retry assets that Playwright could not hand us a body for
  if (failedAssets.size && assetBodies.size < maxAssets) {
    const retry = [...failedAssets].filter((u) => !assetBodies.has(u)).slice(0, maxAssets - assetBodies.size);
    const fetched = await mapLimit(retry, 6, async (u) => ({ u, res: await fetchResource(u, { timeoutMs }) }));
    for (const { u, res } of fetched) {
      if (res.ok) assetBodies.set(u, { contentType: res.contentType, body: res.body });
    }
  }

  // assign local asset files
  const assetFiles = new Map(); // url -> path under public/
  for (const [url, info] of assetBodies) assetFiles.set(url, assetPath(url, info.contentType, 'assets'));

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
}
