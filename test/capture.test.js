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

test('capture bounds asset hints and never reads Chromium response bodies', async () => {
  let listener;
  const page = {
    on(event, handler) { if (event === 'response') listener = handler; },
    goto: async () => {
      for (let i=0;i<100;i++) listener({url:()=>`https://example.test/asset-${i}.css`,status:()=>200,request:()=>({resourceType:()=> 'stylesheet'}),body:()=>assert.fail('Chromium body must not be read')});
      listener({url:()=> 'https://example.test/token',status:()=>200,request:()=>({resourceType:()=> 'xhr'}),body:()=>assert.fail('XHR must not be copied')});
      return { status:()=>200 };
    },
    evaluate:async()=>({blocks:[],text:'small page'})
  };
  const result=await capturePage({newContext:async()=>({newPage:async()=>page,close:async()=>{}})},'https://example.test',{maxAssets:3});
  assert.equal(result.ok,true);
  assert.equal(result.assets.length,3);
  assert.ok(result.assets.every(url=>url.endsWith('.css')));
});

test('capture rejects a stalled DOM evaluation and closes its context', async () => {
  let closed=0;
  const page={on(){},goto:async()=>({status:()=>200}),evaluate:()=>new Promise(()=>{})};
  const result=await capturePage({newContext:async()=>({newPage:async()=>page,close:async()=>{closed++}})},'https://example.test',{timeoutMs:100});
  assert.equal(result.ok,false);assert.match(result.error,/time budget exceeded/);assert.equal(closed,1);
});

test('capture bounds the browser request count and rejects non-read methods', async () => {
  let handler;let aborted=0;let continued=0;
  const route=method=>({request:()=>({method:()=>method}),abort:async()=>{aborted++},continue:async()=>{continued++}});
  const page={on(){},goto:async()=>{await handler(route('POST'));await handler(route('GET'));await handler(route('GET'));return {status:()=>200}},evaluate:()=>assert.fail('over-budget page must not be extracted')};
  const result=await capturePage({newContext:async()=>({route:async(_,h)=>{handler=h},newPage:async()=>page,close:async()=>{}})},'https://example.test',{maxRequests:2});
  assert.equal(result.ok,false);assert.match(result.error,/request count/);assert.equal(aborted,2);assert.equal(continued,1);
});
