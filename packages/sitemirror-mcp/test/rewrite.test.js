import test from 'node:test';
import assert from 'node:assert/strict';
import { extractRefs, rewriteHtml, rewriteCss } from '../src/rewrite.js';
import { pagePath, assetPath, rel, normalizeUrl } from '../src/util.js';

const base = 'https://example.com/blog/post/';

test('extractRefs finds pages and assets and ignores non-http schemes', () => {
  const html = `<a href="/about/">a</a><a href="mailto:x@y.z">m</a><a href="#top">t</a>
  <img src="img/a.png" srcset="img/a.png 1x, /b.png 2x"><script src="/app.js"></script>
  <meta property="og:image" content="/share.png"><meta name="viewport" content="width=device-width">`;
  const refs = extractRefs(html, base);
  assert.deepEqual(refs.pages, ['https://example.com/about/']);
  assert.ok(refs.assets.includes('https://example.com/blog/post/img/a.png'));
  assert.ok(refs.assets.includes('https://example.com/b.png'));
  assert.ok(refs.assets.includes('https://example.com/share.png'));
  assert.ok(!refs.assets.some((u) => u.includes('width=device-width')));
});

test('rewriteHtml makes links relative and leaves external links alone', () => {
  const html = `<a href="/about/">a</a><a href="https://other.test/x">o</a><img src="/i.png" integrity="sha" crossorigin>`;
  const pages = new Map([['https://example.com/about/', 'about/index.html']]);
  const assets = new Map([['https://example.com/i.png', 'assets/example.com/i.png']]);
  const out = rewriteHtml(html, 'https://example.com/', pages, assets, 'index.html');
  assert.ok(out.includes('href="./about/index.html"'));
  assert.ok(out.includes('href="https://other.test/x"'));
  assert.ok(out.includes('src="./assets/example.com/i.png"'));
  assert.ok(!out.includes('integrity'));
  assert.ok(!out.includes('crossorigin'));
});

test('rewriteCss rewrites url() and @import against the stylesheet location', () => {
  const css = '@import "/base.css";body{background:url(img/bg.png)}@font-face{src:url("/f/x.woff2")}';
  const assets = new Map([
    ['https://example.com/base.css', 'assets/example.com/base.css'],
    ['https://example.com/css/img/bg.png', 'assets/example.com/css/img/bg.png'],
    ['https://example.com/f/x.woff2', 'assets/example.com/f/x.woff2']
  ]);
  const out = rewriteCss(css, 'https://example.com/css/style.css', assets, 'assets/example.com/css/style.css');
  assert.ok(out.includes('@import "../base.css"'));
  assert.ok(out.includes('url(./img/bg.png)'));
  assert.ok(out.includes('url("../f/x.woff2")'));
});

test('page and asset paths are stable', () => {
  assert.equal(pagePath('https://example.com/'), 'index.html');
  assert.equal(pagePath('https://example.com/about/'), 'about/index.html');
  assert.equal(pagePath('https://example.com/a.html'), 'a.html');
  assert.equal(assetPath('https://example.com/i.png', 'image/png'), assetPath('https://example.com/i.png', 'image/png'));
  assert.equal(rel('about/index.html', 'assets/example.com/i.png'), '../assets/example.com/i.png');
});

test('normalizeUrl rejects unsafe and empty references', () => {
  assert.equal(normalizeUrl('javascript:alert(1)', base), null);
  assert.equal(normalizeUrl('#frag', base), null);
  assert.equal(normalizeUrl('', base), null);
  assert.equal(normalizeUrl('/x#y', base), 'https://example.com/x');
});
