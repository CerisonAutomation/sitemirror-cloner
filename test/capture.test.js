import test from 'node:test';
import assert from 'node:assert/strict';
import { capturePage } from '../src/capture.js';

for (const status of [404, 429, 503]) {
  test(`HTTP ${status} fails before extraction and closes the context`, async () => {
    let closed = 0;
    const page = {
      on() {},
      goto: async () => ({ status: () => status }),
      evaluate() { assert.fail('error-page content must not be extracted'); }
    };
    const context = {
      newPage: async () => page,
      close: async () => { closed++; }
    };
    const browser = { newContext: async () => context };
    const result = await capturePage(browser, 'https://example.test/missing');
    assert.equal(result.ok, false);
    assert.equal(result.status, status);
    assert.equal(result.error, `HTTP ${status}`);
    assert.equal(closed, 1);
  });
}
