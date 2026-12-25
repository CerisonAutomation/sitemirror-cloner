import test from 'node:test';
import assert from 'node:assert/strict';
import { PNG } from 'pngjs';
import { diffRatio, textSimilarity, verifySite } from '../src/verify.js';

function image(width, height, rgba = [255, 255, 255, 255]) {
  const png = new PNG({ width, height });
  for (let i = 0; i < png.data.length; i += 4) png.data.set(rgba, i);
  return png;
}

test('identical images match and changed pixels count as mismatch', () => {
  const same = image(20, 20);
  assert.equal(diffRatio(same, image(20, 20)), 0);
  assert.equal(diffRatio(same, image(20, 20, [0, 0, 0, 255])), 1);
});

test('missing vertical content cannot pass just because the common area matches', () => {
  const tall = image(20, 100);
  const short = image(20, 20);
  assert.equal(diffRatio(tall, short), 0.8);
  assert.equal(diffRatio(short, tall), 0.8);
});

test('changed width and height count the union area, without double counting', () => {
  assert.equal(diffRatio(image(20, 40), image(40, 20)), 2 / 3);
});

test('text fidelity distinguishes different non-Latin text and handles canonical accents', () => {
  assert.equal(textSimilarity('こんにちは', '世界'), 0);
  assert.equal(textSimilarity('café', 'cafe\u0301'), 1);
});

test('invalid verification input fails before Chromium launch', async () => {
  await assert.rejects(verifySite({ routes: [] }), /at least one route/);
  await assert.rejects(verifySite({ routes: ['/'], widths: [] }), /viewport widths/);
  await assert.rejects(verifySite({ routes: ['/'], visualThreshold: NaN }), /between 0 and 1/);
});

test('screenshot allocation rejects oversized PNG dimensions before decoding', async () => {
  const { assertScreenshotSize } = await import('../src/verify.js');
  assert.doesNotThrow(()=>assertScreenshotSize(1440,8000));
  for (const [w,h] of [[1440,12001],[4097,100],[3840,10000],[0,1],[1,Infinity]]) assert.throws(()=>assertScreenshotSize(w,h),/Screenshot exceeds/);
});

test('visual success cannot replace exact generated static CSP and security headers', async () => {
  const {verifyStaticPolicy}=await import('../src/verify.js');
  const headers={csp:"default-src 'none'; script-src 'none'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; media-src 'self'; connect-src 'none'; form-action 'none'; base-uri 'none'; object-src 'none'; frame-src 'none'; frame-ancestors 'none'",nosniff:'nosniff',referrer:'no-referrer'};
  assert.equal(verifyStaticPolicy(headers),true);
  assert.equal(verifyStaticPolicy({}),false);
  assert.equal(verifyStaticPolicy({...headers,csp:headers.csp.replace("script-src 'none'","script-src 'self'")}),false);
  assert.equal(verifyStaticPolicy({...headers,csp:headers.csp+"; script-src https://other.test"}),false);
  assert.equal(verifyStaticPolicy({...headers,csp:headers.csp+"; script-src-elem https://other.test"}),false);
  assert.equal(verifyStaticPolicy({...headers,nosniff:null}),false);
});
