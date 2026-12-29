import fs from 'node:fs/promises';
import path from 'node:path';
import robotsParser from 'robots-parser';
import { assetPath, createResponseBudget, fetchResource, isHttp, mapLimit, normalizeUrl, pagePath, safeName, sha1, stamp, validateFetchUrl } from './util.js';
import { extractRefs, rewriteHtml, rewriteCss } from './rewrite.js';

function isCss(url, contentType) {
  return String(contentType || '').includes('text/css') || /\.css($|\?)/i.test(url);
}

async function robotsPolicy(origin, budget) {
  const url = new URL('/robots.txt', origin).toString();
  const res = await fetchResource(url, { timeoutMs: 8000, maxBytes: 200000, budget });
  // Missing file is allowed; authentication, throttling or network failure is
  // not permission to crawl.
  if (!res.ok && [404, 410].includes(res.status)) return robotsParser(url, '');
  if (!res.ok) throw Object.assign(new Error('Could not verify robots.txt; crawl refused'), {code:'ROBOTS_UNAVAILABLE'});
  return robotsParser(url, res.body.toString('utf8'));
}

function uniquePagePath(url, used) {
  let candidate = pagePath(url);
  if (!used.has(candidate)) { used.add(candidate); return candidate; }
  const dir = path.posix.dirname(candidate);
  const base = path.posix.basename(candidate, '.html');
  candidate = path.posix.join(dir, `${base}-${sha1(url).slice(0, 6)}.html`);
  used.add(candidate);
  return candidate;
}

function isBareOrigin(url) {
  try {
    const u = new URL(url);
    return (u.pathname === '/' || u.pathname === '') && !u.search;
  } catch { return false; }
}

function extractRefsRawCss(css, base) {
  const out = new Set();
  const re = /url\(\s*(['"]?)([^'")]+)\1\s*\)/gi;
  let m;
  while ((m = re.exec(css))) {
    const url = normalizeUrl(m[2], base);
    if (url) out.add(url);
  }
  const imp = /@import\s+(['"])([^'"]+)\1/gi;
  while ((m = imp.exec(css))) {
    const url = normalizeUrl(m[2], base);
    if (url) out.add(url);
  }
  return [...out];
}

function stripQuery(url) {
  const u = new URL(url);
  u.search = '';
  return u.toString();
}

function dedupe(queue) {
  const seen = new Set();
  return queue.filter((item) => (seen.has(item.url) ? false : (seen.add(item.url), true)));
}

export async function mirror(options = {}) {
  const started = Date.now();
  const startUrl = String(options.url || '').trim();
  if (!/^https?:\/\//i.test(startUrl)) {
    const error = new Error('url must start with http:// or https://');
    error.code = 'BAD_URL';
    throw error;
  }
  const target = validateFetchUrl(startUrl, process.env.SITEMIRROR_FIXTURE_ORIGIN);
  const origin = target.origin;
  const maxPages = Math.max(1, Math.min(Number(options.maxPages ?? 20), 200));
  const maxDepth = Math.max(0, Math.min(Number(options.maxDepth ?? 2), 6));
  const maxAssets = Math.max(0, Math.min(Number(options.maxAssets ?? 300), 3000));
  const concurrency = Math.max(1, Math.min(Number(options.concurrency ?? 6), 12));
  const timeoutMs = Math.max(2000, Math.min(Number(options.timeoutMs ?? 20000), 60000));
  const maxBytes = Math.max(100000, Math.min(Number(options.maxBytes ?? 25 * 1024 * 1024), 100 * 1024 * 1024));
  if (![maxPages, maxDepth, maxAssets, concurrency, timeoutMs, maxBytes].every(Number.isSafeInteger)) throw new Error('Crawl limits must be integers');
  const respectRobots = options.respectRobots !== false;
  const keepQuery = options.keepQuery === true;

  const home = options.home || path.join(process.env.SITEMIRROR_HOME || path.join(process.cwd(), '.sitemirror'), 'clones');
  const name = options.name ? safeName(options.name) : `${safeName(target.host, 'site')}-${stamp()}`;
  const outDir = options.outDir ? path.resolve(options.outDir) : path.join(home, name);
  await fs.mkdir(path.dirname(outDir), { recursive: true });
  // A fresh exclusive directory avoids overwrites and pre-existing symlinks.
  await fs.mkdir(outDir, { mode: 0o700 });

  const failures = [];
  const robotsBlocked = [];
  const pages = [];
  const assets = new Map();
  const seen = new Set();
  const pendingAssets = new Set();

  // An optional lower internal limit enables deterministic adversarial fixtures.
  // Never allow callers to raise the hard 128 MiB cap.
  const maxTotalBytes = Math.min(128 * 1024 * 1024, options.maxTotalBytes ?? 128 * 1024 * 1024);
  const budget = createResponseBudget(maxTotalBytes);
  const robots = respectRobots ? await robotsPolicy(origin, budget) : null;
  budget.consume();

  const firstUrl = keepQuery ? target.toString() : stripQuery(target);
  let queue = [{ url: firstUrl, depth: 0 }];
  const pageUrls = new Set();

  while (queue.length && seen.size < maxPages) {
    const batch = queue.splice(0, Math.min(concurrency, maxPages - seen.size));
    const results = await mapLimit(batch, concurrency, async (item) => {
      if (seen.has(item.url)) return null;
      seen.add(item.url);
      if (respectRobots) {
        if (robots.isAllowed(item.url, 'SiteMirrorMCP') === false) {
          robotsBlocked.push({ url: item.url, rule: 'robots.txt' }); return null;
        }
      }
      return { item, res: await fetchResource(item.url, { timeoutMs, maxBytes, budget, checkTarget: target => {
        if (target.origin !== origin || (robots && robots.isAllowed(target.toString(), 'SiteMirrorMCP') === false)) throw new Error('Page redirect violates origin or robots policy');
      } }) };
    });

    budget.consume();
    for (const entry of results) {
      if (!entry) continue;
      const { item, res } = entry;
      if (!res.ok) {
        failures.push({ url: item.url, status: res.status, error: res.error || `HTTP ${res.status}` });
        continue;
      }
      const type = res.contentType || '';
      if (!type.includes('html') && type !== '') {
        assets.set(item.url, { file: assetPath(item.url, type), contentType: type, body: res.body, css: false });
        continue;
      }
      const html = res.body.toString('utf8');
      const pageFile = uniquePagePath(item.url, pageUrls);
      pages.push({ url: item.url, file: pageFile, html, finalUrl: res.finalUrl });
      const refs = extractRefs(html, res.finalUrl || item.url);
      for (const ref of (item.depth >= maxDepth ? [] : refs.pages)) {
        if (!isHttp(ref)) continue;
        if (new URL(ref).origin !== origin) continue;
        if (seen.has(ref) || queue.length >= maxPages) continue;
        queue.push({ url: keepQuery ? ref : stripQuery(ref), depth: item.depth + 1 });
      }
      for (const ref of refs.assets) {
        if (pendingAssets.size < maxAssets && !assets.has(ref) && isHttp(ref) && !isBareOrigin(ref)) pendingAssets.add(ref);
      }
    }
    queue = dedupe(queue);
  }

  let pending = [...pendingAssets];
  let level = 0;
  while (pending.length && assets.size < maxAssets && level <= 3) {
    const slice = pending.slice(0, Math.max(0, maxAssets - assets.size));
    pending = pending.slice(slice.length);
    const next = [];
    // Await and process only one concurrency-sized group at a time instead of
    // retaining every result in the asset queue. The shared budget interrupts
    // each stream before retaining a chunk that would breach the total.
    for (let offset = 0; offset < slice.length; offset += concurrency) {
      budget.consume();
      const downloaded = await mapLimit(slice.slice(offset, offset + concurrency), concurrency, async (url) => {
        const res = await fetchResource(url, { timeoutMs, maxBytes, budget });
        return { url, res };
      });
      budget.consume();
      for (const { url, res } of downloaded) {
        if (!res.ok) { failures.push({ url, status: res.status, error: res.error || `HTTP ${res.status}` }); continue; }
        const type = res.contentType || '';
        const css = isCss(url, type);
        const file = assetPath(url, type);
        assets.set(url, { file, contentType: type, body: res.body, css, raw: css ? res.body.toString('utf8') : null, finalUrl: res.finalUrl || url });
        if (css) {
          for (const ref of extractRefsRawCss(res.body.toString('utf8'), res.finalUrl || url)) {
            if (!assets.has(ref) && !next.includes(ref) && isHttp(ref)) next.push(ref);
          }
        }
      }
    }
    pending = [...next, ...pending];
    level += 1;
  }

  if (!pages.some(p => p.url === firstUrl)) throw Object.assign(new Error('Start page was not captured as HTML'), { code: 'EMPTY_CAPTURE' });
  const assetMap = new Map();
  for (const [url, info] of assets) assetMap.set(url, info.file);

  let assetBytes = 0;
  await mapLimit([...assets.entries()], 8, async ([url, info]) => {
    if (info.css) info.body = Buffer.from(rewriteCss(info.raw, info.finalUrl, assetMap, info.file));
    const full = path.join(outDir, info.file);
    await fs.mkdir(path.dirname(full), { recursive: true });
    await fs.writeFile(full, info.body);
    assetBytes += info.body.length;
  });

  const pageMap = new Map(pages.map((p) => [p.url, p.file]));
  let pageBytes = 0;
  for (const page of pages) {
    const html = rewriteHtml(page.html, page.finalUrl || page.url, pageMap, assetMap, page.file);
    const full = path.join(outDir, page.file);
    await fs.mkdir(path.dirname(full), { recursive: true });
    await fs.writeFile(full, html);
    pageBytes += Buffer.byteLength(html);
  }

  const report = {
    startUrl,
    origin,
    outDir,
    name,
    createdAt: new Date().toISOString(),
    durationMs: Date.now() - started,
    settings: { maxPages, maxDepth, maxAssets, respectRobots, keepQuery, maxTotalBytes },
    pages: pages.map((p) => ({ url: p.url, file: p.file })),
    assets: [...assets.entries()].map(([url, info]) => ({ url, file: info.file, contentType: info.contentType })),
    totals: { pages: pages.length, assets: assets.size, pageBytes, assetBytes, bytes: pageBytes + assetBytes, downloadedBytes: budget.consumed, failures: failures.length, robotsBlocked: robotsBlocked.length },
    failures,
    robotsBlocked,
    notMirrored: [...new Set(failures.map((f) => f.url))]
  };
  await fs.writeFile(path.join(outDir, 'mirror-report.json'), JSON.stringify(report, null, 2));
  await fs.writeFile(path.join(outDir, 'sitemap.txt'), pages.map((p) => p.url).join('\n') + '\n');
  await fs.writeFile(path.join(outDir, 'README.txt'), [
    `Static mirror of ${origin}`,
    `Made by SiteMirror MCP on ${report.createdAt}`,
    '',
    `Open ${pages[0] ? pages[0].file : 'index.html'} in a browser.`,
    'This copy is for reading and study. Do not republish it as your own site.',
    ''
  ].join('\n'));

  return report;
}
