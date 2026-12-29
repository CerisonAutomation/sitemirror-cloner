import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { startReadyProcess } from '../src/next-preview.js';

test('a responsive unrelated server cannot substitute for failed Next startup', async () => {
  const incumbent = createServer((req,res)=>res.end('unrelated process'));
  await new Promise(resolve=>incumbent.listen(0,'127.0.0.1',resolve));
  const {port}=incumbent.address();
  const ownerAttempt = startReadyProcess(process.execPath, ['-e', `require('node:net').createServer().listen(${port},'127.0.0.1')`], {timeoutMs:15000,output:null,errors:null});
  try {
    assert.equal(await (await fetch(`http://127.0.0.1:${port}/`)).text(),'unrelated process');
    await assert.rejects(ownerAttempt.ready,/exited before readiness/);
  } finally {await ownerAttempt.stop();await new Promise(resolve=>incumbent.close(resolve));}
});

test('missing executable rejects and cleans up', async () => {
  const attempt=startReadyProcess('/nonexistent-sitemirror-test-executable',[],{timeoutMs:15000,output:null,errors:null});
  try {await assert.rejects(attempt.ready,{code:'ENOENT'});} finally {await attempt.stop();}
});

test('readiness must originate in the selected process', async () => {
  const attempt=startReadyProcess(process.execPath,['-e','console.log("Ready in 10ms");setInterval(()=>{},1000)'],{timeoutMs:15000,output:null,errors:null});
  try {await attempt.ready;assert.equal(attempt.child.exitCode,null);} finally {await attempt.stop();}
});
