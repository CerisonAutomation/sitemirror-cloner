import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeRouteUrl, routePath, appDirFor, mergeRoutes, parseSitemap, isSitemapIndex, looksLikeSitemap } from '../src/routes.js';

const ORIGIN = 'https://example.com';

test('normalizeRouteUrl strips queries, hashes and normalizes trailing slashes', () => {
  assert.equal(normalizeRouteUrl('https://example.com/about?x=1#top', ORIGIN, ORIGIN), 'https://example.com/about/');
  assert.equal(normalizeRouteUrl('/service/bank-accountopening/', ORIGIN, ORIGIN), 'https://example.com/service/bank-accountopening/');
  assert.equal(normalizeRouteUrl('https://example.com/a.html', ORIGIN, ORIGIN), 'https://example.com/a.html');
  assert.equal(normalizeRouteUrl('https://example.com', ORIGIN, ORIGIN), 'https://example.com/');
});

test('normalizeRouteUrl rejects other origins, unsafe schemes and junk', () => {
  assert.equal(normalizeRouteUrl('https://other.com/x', ORIGIN, ORIGIN), null);
  assert.equal(normalizeRouteUrl('javascript:alert(1)', ORIGIN, ORIGIN), null);
  assert.equal(normalizeRouteUrl('mailto:a@b.c', ORIGIN, ORIGIN), null);
  assert.equal(normalizeRouteUrl('#frag', ORIGIN, ORIGIN), null);
  assert.equal(normalizeRouteUrl('', ORIGIN, ORIGIN), null);
  assert.equal(normalizeRouteUrl('not a url at all %%%', ORIGIN, ORIGIN), null);
});

test('routePath maps urls to Next.js route paths', () => {
  assert.equal(routePath('https://example.com/'), '/');
  assert.equal(routePath('https://example.com/about/'), '/about/');
  assert.equal(routePath('https://example.com/service/bank-accountopening/'), '/service/bank-accountopening/');
  assert.equal(routePath('https://example.com/blog/post.html'), '/blog/post/');
  assert.equal(routePath('https://example.com/logo.png'), '/logo/');
});

test('appDirFor sanitizes route segments', () => {
  assert.equal(appDirFor('/'), '');
  assert.equal(appDirFor('/about/'), 'about');
  assert.equal(appDirFor('/service/bank-accountopening/'), 'service/bank-accountopening');
  assert.equal(appDirFor('/weird path/x/'), 'weird-path/x');
});

test('mergeRoutes dedupes, drops assets and honours the page cap', () => {
  const out = mergeRoutes(
    ['https://example.com/', 'https://example.com/about/', 'https://example.com/logo.png'],
    ['/about', '/contact/', 'https://other.com/x'],
    ORIGIN,
    { maxPages: 50 }
  );
  assert.deepEqual(out, ['https://example.com/', 'https://example.com/about/', 'https://example.com/contact/']);
  const capped = mergeRoutes(
    ['https://example.com/a/', 'https://example.com/b/', 'https://example.com/c/'],
    [],
    ORIGIN,
    { maxPages: 2 }
  );
  assert.equal(capped.length, 2);
});

test('sitemap parsing', () => {
  const xml = `<?xml version="1.0"?><urlset><url><loc>https://example.com/</loc></url><url><loc>https://example.com/a/</loc></url></urlset>`;
  assert.deepEqual(parseSitemap(xml), ['https://example.com/', 'https://example.com/a/']);
  const index = `<?xml version="1.0"?><sitemapindex><sitemap><loc>https://example.com/sitemap-1.xml</loc></sitemap></sitemapindex>`;
  assert.equal(isSitemapIndex(index), true);
  assert.equal(isSitemapIndex(xml), false);
  assert.equal(looksLikeSitemap('https://example.com/sitemap-2.xml'), true);
  assert.equal(looksLikeSitemap('https://example.com/page.xml'), false);
});
