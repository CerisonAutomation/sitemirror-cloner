// Rendered-site capture for sitemirror-cloner (MIT, CerisonAutomation).
// Uses Playwright Chromium to visit routes, collect bounded asset URLs,
// and extract section skeletons with the in-page script in extract.js.

import './pwinit.js';
import { chromium } from 'playwright';
import { assetPath, createResponseBudget, fetchResource, isHttp, normalizeUrl, mapLimit, CHROME_UA, validateFetchUrl } from 'sitemirror-mcp/util';
import { normalizeRouteUrl, mergeRoutes, parseSitemap, isSitemapIndex, looksLikeSitemap, routePath } from './routes.js';
import { pageExtractSource } from './extract.js';
import { ensurePw } from './pwpath.js';

/** HTML error pages and arbitrary documents are not static assets. */
function allowedStaticAsset(got) {
  const type = String(got.contentType || '').split(';')[0].trim().toLowerCase();
  return /^(image|font|audio|video)\//.test(type) || ['text/css','application/font-woff','application/font-woff2','application/vnd.ms-fontobject','application/x-font-ttf','application/x-font-opentype'].includes(type);
}

async function fetchSitemaps(origin, { remaining, budget }) {
  const out = [];
  const queue = [new URL('/sitemap.xml', origin).toString()];
  const seen = new Set();
  while (queue.length && out.length < 2000 && seen.size < 30) {
    const sitemapUrl = queue.shift();
    if (seen.has(sitemapUrl)) continue;
    seen.add(sitemapUrl);
    const res = await fetchResource(sitemapUrl, { timeoutMs: remaining(), maxBytes: 4 * 1024 * 1024, budget });
    budget.consume();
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
    for (const loc of parseSitemap(xml)) { if (out.length >= 2000) break; out.push(normalizeUrl(loc, sitemapUrl) || loc); }
  }
  return out;
}

const ASSET_TYPES = new Set(['stylesheet', 'image', 'font', 'media']);
export function recordAssetHint(hints, url, resourceType, maxAssets = 800) {
  if (!ASSET_TYPES.has(resourceType) || typeof url !== 'string' || url.length > 4096 ||
      !isHttp(url) || hints.size >= maxAssets) return;
  hints.add(url);
}

function remainingTime(deadline, ceiling = 60000) {
  const ms = Math.min(ceiling, deadline - Date.now());
  if (ms <= 0) throw new Error('Rendered capture time budget exceeded');
  return ms;
}

/** One rendered page; do not retrieve browser response bodies in Node. */
export async function capturePage(browser, pageUrl, { timeoutMs = 25000, maxAssets = 800, maxRequests = 512 } = {}) {
  const deadline = Date.now() + timeoutMs;
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, serviceWorkers: 'block' });
  let timer;
  try {
    const page = await context.newPage();
    const hints = new Set();
    let requests = 0;
    let exceeded = false;
    // Admission limit mitigates runaway pages. Browser-process memory/egress
    // are still the responsibility of the isolated environment.
    if (context.route) await context.route('**/*', async route => {
      requests++;
      if (requests > maxRequests) { exceeded = true; await route.abort(); return; }
      if (!['GET', 'HEAD'].includes(route.request().method())) { await route.abort(); return; }
      await route.continue();
    });
    page.on('response', res => {
      if (res.status() >= 200 && res.status() < 300) recordAssetHint(hints, res.url(), res.request().resourceType(), maxAssets);
    });
    const run = async () => {
      const response = await page.goto(pageUrl, { waitUntil: 'domcontentloaded', timeout: remainingTime(deadline) });
      const status = response?.status() || 0;
      if (response?.url && new URL(response.url()).origin !== new URL(pageUrl).origin) throw new Error('Rendered page navigated outside the approved origin');
      if (status < 200 || status >= 300) return { ok: false, url: pageUrl, status, error: `HTTP ${status || 'no response'}` };
      // A slow analytics request should not force a second navigation.
      if (page.waitForLoadState) await page.waitForLoadState('networkidle', { timeout: Math.min(2000, remainingTime(deadline)) }).catch(() => {});
      if (exceeded) throw new Error('Browser request count exceeds page limit');
      const data = await page.evaluate(pageExtractSource());
      if (!data) throw new Error('Extraction failed');
      if (Buffer.byteLength(JSON.stringify(data)) > 2 * 1024 * 1024) throw new Error('Rendered DOM output exceeds 2 MiB');
      if (exceeded) throw new Error('Browser request count exceeds page limit');
      return { ok: true, url: pageUrl, status, data, assets: [...hints] };
    };
    return await Promise.race([run(), new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('Rendered page time budget exceeded')), remainingTime(deadline));
    })]).catch(error => ({ ok: false, url: pageUrl, status: 0, error: String(error.message || error) }));
  } finally { clearTimeout(timer); await context.close(); }
}

/**
 * Crawl + capture a whole site. Returns pages with section skeletons,
 * bounded static asset bodies, sitemap routes and a summary report.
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
  const maxAssets = Math.max(0, Math.min(Number(options.maxAssets ?? 800), 4000));

  if (![maxPages, maxDepth, timeoutMs, maxAssets].every(Number.isSafeInteger)) throw new Error('Capture limits must be integers');
  const maxRuntimeMs = Math.min(15 * 60_000, Number(options.maxRuntimeMs ?? 5 * 60_000));
  if (!Number.isSafeInteger(maxRuntimeMs) || maxRuntimeMs < 1) throw new Error('Invalid capture time budget');
  const deadline = started + maxRuntimeMs;
  const remaining = () => remainingTime(deadline, timeoutMs);
  const assetBudget = createResponseBudget(128 * 1024 * 1024);
  const domBudget = createResponseBudget(16 * 1024 * 1024);
  const sitemapUrls = await fetchSitemaps(origin, { remaining, budget: assetBudget });
  // the start URL always comes first so small page caps keep the home page
  const routeOrder = mergeRoutes([startUrl, ...sitemapUrls], [startUrl], origin, { maxPages });

  const browser = await chromium.launch({ headless: true, timeout: remaining(), executablePath: process.env.SITEMIRROR_CHROMIUM_PATH || undefined });
  try {
  const pages = [];
  const assetBodies = new Map(); // url -> {contentType, body}
  const assetHints = new Set();
  const queued = new Set(routeOrder);
  let queue = routeOrder.map((u, i) => ({ url: u, depth: i === 0 ? 0 : 1 }));

  while (queue.length && pages.length < maxPages) {
    const batch = queue.splice(0, Math.min(3, maxPages - pages.length));
    const results = await mapLimit(batch, 3, (item) => capturePage(browser, item.url, { timeoutMs: remaining(), maxAssets }));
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
      domBudget.consume(Buffer.byteLength(JSON.stringify(d)));
      for (const url of result.assets) if (assetHints.size < maxAssets) assetHints.add(url);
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
        if (u && item.depth < maxDepth && queued.size < maxPages && !queued.has(u) && !new URL(u).pathname.match(/\.(png|jpe?g|gif|svg|webp|avif|ico|css|js|mjs|woff2?|ttf|otf|eot|mp4|webm|mp3|pdf|zip|xml|json|txt)$/i)) {
          queued.add(u);
          discovered.push({ url: u, depth: item.depth + 1 });
        }
      }
      queue.push(...discovered);
    }
    if (backoff) await new Promise((r) => setTimeout(r, Math.min(6000, remaining())));
    remaining();
  }
  // Browser response bodies may be unbounded/decompressed. Download only
  // public static asset URLs with the independent streaming transport.
  const attempted = new Set();
  const download = async (wanted) => {
    for (let offset = 0; offset < wanted.length; offset += 6) {
      assetBudget.consume();
      const batch = wanted.slice(offset, offset + 6);
      const results = await mapLimit(batch, 6, async (url) => {
        attempted.add(url);
        const res = await fetchResource(url, { timeoutMs: remaining(), budget: assetBudget, headers: { 'user-agent': CHROME_UA } });
        return { url, res };
      });
      assetBudget.consume();
      for (const { url, res } of results) {
        if (res.ok && allowedStaticAsset(res)) assetBodies.set(url, { contentType: res.contentType, body: res.body });
      }
    }
  };
  await download([...assetHints]);
  for (let level = 0; level < 3 && attempted.size < maxAssets; level++) {
    const wanted = new Set();
    for (const [url, info] of assetBodies) {
      if (!String(info.contentType || '').includes('text/css')) continue;
      for (const m of info.body.toString('utf8').matchAll(/url\(\s*(['"]?)([^'")]+)\1\s*\)/gi)) {
        const abs = normalizeUrl(m[2], url);
        if (abs && abs.length <= 4096 && isHttp(abs) && !attempted.has(abs) && attempted.size + wanted.size < maxAssets) wanted.add(abs);
      }
    }
    if (!wanted.size) break;
    await download([...wanted]);
  }
  remaining();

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
