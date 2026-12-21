#!/usr/bin/env node
/**
 * Live check against real public sites. Proves a mirrored copy opens and its
 * files resolve over HTTP. Usage: node scripts/real-check.mjs [url ...]
 */
import path from 'node:path';
import { mirror } from '../src/crawl.js';
import { designTokens } from '../src/tokens.js';
import { startPreview, stopPreview } from '../src/preview.js';

const home = path.join(import.meta.dirname, '..', '.sitemirror');
const targets = process.argv.slice(2).length
  ? process.argv.slice(2).map((url) => [url, {}])
  : [
    ['https://example.com/', { name: 'example-com', maxPages: 2 }],
    ['https://chatstackstudio.com/', { name: 'chatstackstudio', maxPages: 10, maxDepth: 1, maxAssets: 150 }]
  ];

let bad = 0;
for (const [url, opts] of targets) {
  const started = Date.now();
  const report = await mirror({ url, home, ...opts });
  const p = await startPreview({ root: report.outDir });
  const res = await fetch(p.url);
  const html = await res.text();
  const cssHref = html.match(/href="([^"]+\.css)"/)?.[1];
  let cssOk = 'no css';
  if (cssHref) {
    const cr = await fetch(new URL(cssHref, p.url));
    const body = await cr.text();
    const refs = [...body.matchAll(/url\(['"]?([^'")]+)['"]?\)/g)].map((m) => m[1]).filter((u) => !u.startsWith('data:'));
    let ok = 0;
    for (const ref of refs.slice(0, 25)) {
      const rr = await fetch(new URL(ref, new URL(cssHref, p.url)));
      if (rr.status === 200) ok += 1;
    }
    cssOk = `${ok}/${Math.min(refs.length, 25)} css files resolve, css ${cr.status}`;
  }
  const imgs = [...html.matchAll(/src="([^"]+)"/g)].map((m) => m[1]).slice(0, 10);
  let imgOk = 0;
  for (const src of imgs) {
    const rr = await fetch(new URL(src, p.url));
    if (rr.status === 200) imgOk += 1;
  }
  await stopPreview({ id: p.id });
  const pass = res.status === 200 && (imgs.length === 0 || imgOk === imgs.length);
  if (!pass) bad += 1;
  console.log(`${pass ? 'PASS' : 'FAIL'} ${url}`);
  console.log(`  ${report.totals.pages} pages, ${report.totals.assets} files, ${(report.totals.bytes / 1048576).toFixed(2)} MB, ${((Date.now() - started) / 1000).toFixed(1)}s`);
  console.log(`  page ${res.status}, ${cssOk}, images ${imgOk}/${imgs.length}, open failures ${report.failures.length}`);
  const pageFailures = report.failures.filter((f) => f.status === 404 && !/\.(css|js|png|jpg|webp|woff2?|svg|ico)$/i.test(f.url));
  if (pageFailures.length) console.log('  broken links:', pageFailures.slice(0, 4).map((f) => new URL(f.url).pathname).join(' '));
}
const tokens = await designTokens({ url: 'https://chatstackstudio.com/' });
console.log(`\ndesign_tokens: ${tokens.page.title}`);
console.log('  colours', tokens.colors.slice(0, 5).map((c) => c.value).join(' '));
console.log('  fonts', tokens.fonts.slice(0, 3).map((f) => f.value).join(' | '));
process.exitCode = bad ? 1 : 0;
