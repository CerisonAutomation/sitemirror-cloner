import test from 'node:test';
import assert from 'node:assert/strict';
import { buildRewriteMaps, rewriteBlockHtml, rewriteSlotValue, rewriteAssetCss } from '../src/links.js';
import { pagePath, assetPath, rel, normalizeUrl } from 'sitemirror-mcp/util';

const maps = buildRewriteMaps(
  ['https://example.com/', 'https://example.com/about/'],
  ['https://example.com/img/a.png', 'https://example.com/css/site.css'],
  new Map([['https://example.com/img/a.png', 'assets/example.com/img/a-1234abcd.png']])
);

test('rewriteBlockHtml maps links to app routes and neutralizes external links', () => {
  const html = `<a href="https://example.com/about/">About</a><a href="https://example.com/#top">Home</a><a href="https://other.com/x">Other</a>`;
  const out = rewriteBlockHtml(html, maps, 'https://example.com/');
  assert.ok(out.includes('href="/about/"'));
  assert.ok(out.includes('href="/#top"'));
  assert.ok(!out.includes('https://other.com/x'));
  assert.ok(out.includes('href="#"'));
});

test('rewriteBlockHtml maps asset urls, srcset and inline style urls', () => {
  const html = `<img src="https://example.com/img/a.png" srcset="https://example.com/img/a.png 2x"><div style="background:url(https://example.com/img/a.png)"></div><img src="https://unmapped.test/x.png">`;
  const out = rewriteBlockHtml(html, maps, 'https://example.com/');
  assert.ok(out.includes('src="/assets/example.com/img/a-1234abcd.png"'));
  assert.ok(out.includes('srcset="/assets/example.com/img/a-1234abcd.png 2x"'));
  assert.ok(out.includes('background:url(/assets/example.com/img/a-1234abcd.png)'));
  assert.ok(out.includes('src="/sitemirror/blocked-resource.svg"'));
});

test('rewriteSlotValue rewrites links and assets, leaves text alone', () => {
  assert.equal(rewriteSlotValue('https://example.com/about/', maps, 'link'), '/about/');
  assert.equal(rewriteSlotValue('https://example.com/img/a.png', maps, 'asset'), '/assets/example.com/img/a-1234abcd.png');
  assert.equal(rewriteSlotValue('https://unmapped.test/x', maps, 'asset'), '/sitemirror/blocked-resource.svg');
  assert.equal(rewriteSlotValue('hello world', maps, 'text'), 'hello world');
});

test('rewriteAssetCss rewrites url() references', () => {
  const css = 'body{background:url("https://example.com/img/a.png")}@font-face{src:url(https://fonts.test/f.woff2)}';
  const out = rewriteAssetCss(css, maps.assetMap);
  assert.ok(out.includes('url("/assets/example.com/img/a-1234abcd.png")'));
  assert.ok(!out.includes('https://fonts.test/f.woff2'));
});

test('sitemirror-mcp path helpers still behave (upstream contract)', () => {
  assert.equal(pagePath('https://example.com/'), 'index.html');
  assert.equal(pagePath('https://example.com/about/'), 'about/index.html');
  assert.equal(rel('about/index.html', 'assets/example.com/i.png'), '../assets/example.com/i.png');
  assert.equal(normalizeUrl('javascript:alert(1)', 'https://example.com/'), null);
  assert.ok(assetPath('https://example.com/i.png', 'image/png').startsWith('assets/example.com/'));
});

test('relative assets, srcset and CSS imports are constrained to captured mappings', () => {
  assert.equal(rewriteSlotValue('/img/a.png', maps, 'asset', 'https://example.com/'), '/assets/example.com/img/a-1234abcd.png');
  assert.equal(rewriteSlotValue('/img/a.png 1x, https://other.test/x.png 2x', maps, 'asset', 'https://example.com/', 'srcset'), '/assets/example.com/img/a-1234abcd.png 1x');
  assert.equal(rewriteSlotValue('https://other.test/', maps, 'link', 'https://example.com/'), '#');
  assert.equal(rewriteSlotValue('javascript:alert(1)', maps, 'link', 'https://example.com/'), '#');
  const css = rewriteAssetCss('@import url(https://other.test/css);body{background:url(/img/a.png)}', maps.assetMap, 'https://example.com/');
  assert.doesNotMatch(css,/other.test|@import/);
  assert.match(css,/assets\/example.com\/img\/a-1234abcd.png/);
});
