// Verification for sitemirror-cloner (MIT, CerisonAutomation).
// 1) content fidelity: normalized text similarity between live page and clone
// 2) visual diff: full-page screenshots at 1440px and 390px, pixelmatch score

import './pwinit.js';
import { chromium } from 'playwright';
import { PNG } from 'pngjs';
import pixelmatch from 'pixelmatch';
import { createResponseBudget, fetchResource } from 'sitemirror-mcp/util';
import { ensurePw } from './pwpath.js';

export function normalizeText(t) {
  return String(t || '').toLowerCase().replace(/\s+/g, ' ').trim();
}

export function stripHtml(html) {
  return normalizeText(
    String(html || '')
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/&nbsp;/g, ' ')
      .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
  );
}

/** Sorensen-Dice over word bigrams: 1 = identical, 0 = no overlap. */
export function textSimilarity(a, b) {
  const words = (s) => normalizeText(s).normalize('NFC').split(/[^\p{L}\p{N}\p{M}']+/u).filter(Boolean);
  const A = words(a);
  const B = words(b);
  if (!A.length && !B.length) return 1;
  if (!A.length || !B.length) return 0;
  const grams = (ws) => {
    const m = new Map();
    for (let i = 0; i < ws.length - 1; i++) {
      const g = ws[i] + ' ' + ws[i + 1];
      m.set(g, (m.get(g) || 0) + 1);
    }
    if (ws.length === 1) m.set(ws[0], 1);
    return m;
  };
  const GA = grams(A);
  const GB = grams(B);
  let inter = 0;
  for (const [g, n] of GA) inter += Math.min(n, GB.get(g) || 0);
  const total = [...GA.values()].reduce((a, b) => a + b, 0) + [...GB.values()].reduce((a, b) => a + b, 0);
  return total ? (2 * inter) / total : 1;
}

export function assertScreenshotSize(width, height) {
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1 ||
      width > 4096 || height > 12000 || width * height > 16_000_000) {
    throw new Error('Screenshot exceeds 4096px width, 12000px height or 16 megapixel budget');
  }
}

async function screenshot(page, url, width, timeoutMs) {
  const context = await page.context().browser().newContext({ viewport: { width, height: width < 800 ? 844 : 900 }, deviceScaleFactor: 1, serviceWorkers: 'block' });
  let timer;
  try {
    let count = 0;
    let exceeded = false;
    await context.route('**/*', async route => {
      if (++count > 512) { exceeded = true; await route.abort(); return; }
      if (!['GET', 'HEAD'].includes(route.request().method())) { await route.abort(); return; }
      await route.continue();
    });
    const p = await context.newPage();
    const run = async () => {
      const response = await p.goto(url, { waitUntil: 'domcontentloaded', timeout: timeoutMs });
      if (!response?.ok()) throw new Error(`Screenshot navigation failed: HTTP ${response?.status() ?? 'no response'}`);
      await p.waitForLoadState('networkidle', { timeout: Math.min(2000, timeoutMs) }).catch(() => {});
      if (exceeded) throw new Error('Screenshot request count exceeds page limit');
      const size = await p.evaluate(() => ({
        width: Math.max(document.documentElement.scrollWidth, window.innerWidth),
        height: Math.max(document.documentElement.scrollHeight, document.body?.scrollHeight || 0, window.innerHeight)
      }));
      assertScreenshotSize(size.width, size.height);
      const png = await p.screenshot({ fullPage: true, animations: 'disabled', timeout: timeoutMs });
      if (exceeded) throw new Error('Screenshot request count exceeds page limit');
      // Validate the PNG IHDR before the decoder allocates its pixel buffer.
      if (png.length < 24) throw new Error('Invalid screenshot PNG');
      assertScreenshotSize(png.readUInt32BE(16), png.readUInt32BE(20));
      return PNG.sync.read(png);
    };
    return await Promise.race([run(), new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('Screenshot time budget exceeded')), timeoutMs);
    })]);
  } finally { clearTimeout(timer); await context.close(); }
}

// Only compare common pixels, but charge all unmatched area as mismatch.
// Otherwise an identical header with a missing body can receive a perfect score.
export function diffRatio(pngA, pngB) {
  const w = Math.min(pngA.width, pngB.width);
  const h = Math.min(pngA.height, pngB.height);
  if (w < 1 || h < 1) return 1;
  const crop = (img) => {
    const out = new PNG({ width: w, height: h });
    PNG.bitblt(img, out, 0, 0, w, h, 0, 0);
    return out;
  };
  const a = crop(pngA);
  const b = crop(pngB);
  const diff = new PNG({ width: w, height: h });
  const mismatched = pixelmatch(a.data, b.data, diff.data, w, h, { threshold: 0.1 });
  const overlap = w * h;
  const unmatched = pngA.width * pngA.height + pngB.width * pngB.height - 2 * overlap;
  return (mismatched + unmatched) / (overlap + unmatched);
}

// The generated app is intentionally static. Reject missing or weaker policy
// headers rather than calling a visually equivalent but unsafe clone a pass.
export function verifyStaticPolicy(headers = {}) {
  const policies = new Map();
  for (const directive of String(headers.csp || '').toLowerCase().split(';')) {
    const [key, ...values] = directive.trim().split(/\s+/);
    if (!key) continue;
    if (policies.has(key)) return false;
    policies.set(key, values.sort().join(' '));
  }
  const expected = {
    'default-src': "'none'", 'script-src': "'none'", 'connect-src': "'none'", 'form-action': "'none'",
    'frame-src': "'none'", 'object-src': "'none'", 'base-uri': "'none'", 'frame-ancestors': "'none'",
    'img-src': "'self' data:", 'font-src': "'self' data:", 'style-src': "'self' 'unsafe-inline'", 'media-src': "'self'"
  };
  return headers.nosniff?.toLowerCase() === 'nosniff' && headers.referrer?.toLowerCase() === 'no-referrer' &&
    policies.size === Object.keys(expected).length && Object.entries(expected).every(([key, value]) => policies.get(key) === value.split(' ').sort().join(' '));
}

/** Compare the live site against a running clone: text + screenshots. */
export async function verifySite({ appDir, baseUrl, liveBaseUrl, routes, sourceUrls = {}, widths = [1440, 390], textThreshold = 0.8, visualThreshold = 0.35 }) {
  if (!Array.isArray(routes) || routes.length === 0 || routes.length > 200) throw new Error('Verification requires at least one route');
  if (routes.some(route => typeof route !== 'string' || !/^\/(?!\/)/.test(route) || /[?#\\]/.test(route))) throw new Error('Verification routes must be local absolute paths');
  if (!Array.isArray(widths) || widths.length === 0 || widths.length > 4 || widths.some((width) => !Number.isInteger(width) || width < 1 || width > 3840)) {
    throw new Error('Verification requires positive integer viewport widths at most 3840px (max four)');
  }
  for (const [label, threshold] of Object.entries({ textThreshold, visualThreshold })) {
    if (!Number.isFinite(threshold) || threshold < 0 || threshold > 1) {
      throw new Error(`${label} must be between 0 and 1`);
    }
  }
  if (process.env.SITEMIRROR_TRUSTED_BROWSER !== '1') throw new Error('Rendered verification requires SITEMIRROR_TRUSTED_BROWSER=1 in an isolated trusted browser environment');
  ensurePw();
  const deadline = Date.now() + 5 * 60_000;
  const remaining = () => {
    const ms = Math.min(30000, deadline - Date.now());
    if (ms <= 0) throw new Error('Rendered verification time budget exceeded');
    return ms;
  };
  const textBudget = createResponseBudget(32 * 1024 * 1024);
  const browser = await chromium.launch({ headless: true, timeout: remaining(), executablePath: process.env.SITEMIRROR_CHROMIUM_PATH || undefined });
  const results = [];
  try {
    const page = await browser.newPage();
    for (const route of routes) {
      remaining();
      const source = sourceUrls[route] ? new URL(sourceUrls[route]) : null;
      const live = new URL(liveBaseUrl);
      // Set pathname, do not resolve a potentially protocol-relative URL.
      live.pathname = source?.pathname ?? route;
      live.search = source?.search ?? '';
      live.hash = '';
      const liveUrl = live.toString();
      const local = new URL(baseUrl);
      local.pathname = route;
      local.search = ''; local.hash = '';
      const localUrl = local.toString();
      const entry = { route, liveUrl, localUrl, checks: {} };
      // text fidelity
      const [liveRes, localRes] = await Promise.all([
        fetchResource(liveUrl, { timeoutMs: remaining(), maxBytes: 2 * 1024 * 1024, budget: textBudget }),
        fetchResource(localUrl, { timeoutMs: remaining(), maxBytes: 2 * 1024 * 1024, budget: textBudget, allowedLocalOrigin: new URL(baseUrl).origin })
      ]);
      textBudget.consume();
      entry.checks.security = { pass: localRes.ok && verifyStaticPolicy(localRes.securityHeaders) };
      if (liveRes.ok && localRes.ok) {
        const score = textSimilarity(stripHtml(liveRes.body.toString('utf8')), stripHtml(localRes.body.toString('utf8')));
        entry.checks.text = { score, pass: score >= textThreshold };
      } else {
        entry.checks.text = { score: 0, pass: false, error: `live ${liveRes.status || 'err'} local ${localRes.status || 'err'}` };
      }
      // visual diff
      entry.checks.visual = [];
      for (const width of widths) {
        try {
          const a = await screenshot(page, liveUrl, width, remaining());
          const b = await screenshot(page, localUrl, width, remaining());
          const ratio = diffRatio(a, b);
          entry.checks.visual.push({ width, ratio, pass: ratio <= visualThreshold });
        } catch (e) {
          entry.checks.visual.push({ width, ratio: 1, pass: false, error: String(e.message || e).slice(0, 160) });
        }
      }
      entry.pass = entry.checks.security.pass && entry.checks.text.pass && entry.checks.visual.every((v) => v.pass);
      results.push(entry);
    }
  } finally {
    await browser.close();
  }
  const passed = results.filter((r) => r.pass).length;
  return {
    baseUrl,
    appDir,
    textThreshold,
    visualThreshold,
    totals: { pages: results.length, passed, failed: results.length - passed },
    pages: results
  };
}

/** Format a verify result as a short human summary. */
export function summarizeVerification(result) {
  const lines = [];
  for (const p of result.pages) {
    const t = p.checks.text?.score?.toFixed(3) ?? 'n/a';
    const v = p.checks.visual.map((x) => `${x.width}px:${(1 - x.ratio).toFixed(3)}`).join(' ');
    lines.push(`${p.pass ? 'PASS' : 'FAIL'}  ${p.route}  text=${t}  staticPolicy=${p.checks.security?.pass ? "PASS" : "FAIL"}  visualMatch=${v}`);
  }
  lines.push(`Summary: ${result.totals.passed}/${result.totals.pages} pages passed (text>=${result.textThreshold}, visualMatch>=${1 - result.visualThreshold})`);
  return lines.join('\n');
}
