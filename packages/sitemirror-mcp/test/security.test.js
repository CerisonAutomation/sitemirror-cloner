import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { gzipSync } from 'node:zlib';
import { fetchResource, isPublicAddress, resolvePublicAddresses, validateFetchUrl } from '../src/util.js';
import { resolveClone, deleteClone } from '../src/clones.js';
import { startPreview, stopPreview } from '../src/preview.js';
import { mirror } from '../src/crawl.js';

const withTemp = async (fn) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'sitemirror-security-'));
  try { await fn(dir); } finally { await fs.rm(dir, { recursive: true, force: true }); }
};
const withServer = async (fn) => {
  let requests = 0;
  const server = http.createServer((req, res) => {
    requests++;
    if (req.url === '/redirect') return res.writeHead(302, { Location: 'http://127.0.0.2/private' }).end();
    if (req.url === '/loop') return res.writeHead(302, { Location: '/loop' }).end();
    if (req.url === '/header') return res.writeHead(200, { 'Content-Length': 1024 }).end(Buffer.alloc(1024));
    if (req.url === '/chunked') { res.writeHead(200); res.write(Buffer.alloc(40)); res.end(Buffer.alloc(40)); return; }
    if (req.url === '/gzip') return res.writeHead(200, { 'Content-Encoding': 'gzip' }).end(gzipSync(Buffer.alloc(1024)));
    if (req.url === '/404') return res.writeHead(404).end('dummy');
    res.writeHead(200, { 'Content-Type': 'text/html' }).end('<h1>Fixture</h1>');
  });
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  try { await fn(origin, () => requests); } finally { await new Promise(resolve => server.close(resolve)); }
};

test('deny private, special-purpose, encoded and credentialled endpoints', () => {
  for (const address of ['127.0.0.1', '10.0.0.1', '192.168.1.1', '172.16.0.1', '100.64.0.1', '169.254.169.254', '0.0.0.0', '::', '::1', 'fe80::1', 'fc00::1', '::ffff:127.0.0.1']) assert.equal(isPublicAddress(address), false, address);
  for (const address of ['8.8.8.8', '2606:4700:4700::1111']) assert.equal(isPublicAddress(address), true, address);
  for (const url of ['http://2130706433', 'http://0x7f000001', 'http://[::ffff:127.0.0.1]', 'http://localhost.', 'http://user:pass@example.com', 'file:///etc/passwd']) {
    assert.throws(() => validateFetchUrl(url));
  }
});
test('DNS gate rejects any mixed public/private DNS answer', async () => {
  const publicAnswer = [{ address: '8.8.8.8', family: 4 }];
  assert.deepEqual(await resolvePublicAddresses('test.example', async () => publicAnswer), publicAnswer);
  await assert.rejects(resolvePublicAddresses('test.example', async () => [...publicAnswer, { address: '::ffff:127.0.0.1', family: 6 }]));
  await assert.rejects(resolvePublicAddresses('test.example', async () => []));
});
test('fetch does not contact local server by default and fixture allowance is exact', async () => withServer(async (origin, requests) => {
  assert.equal((await fetchResource(origin, { allowedLocalOrigin: '' })).ok, false);
  assert.equal(requests(), 0);
  assert.equal((await fetchResource(origin, { allowedLocalOrigin: origin })).ok, true);
  assert.equal(requests(), 1);
  const redirect = await fetchResource(origin + '/redirect', { allowedLocalOrigin: origin });
  assert.equal(redirect.ok, false);
  assert.match(redirect.error, /Non-public/);
  assert.equal(requests(), 2);
  const loop = await fetchResource(origin + '/loop', { allowedLocalOrigin: origin });
  assert.match(loop.error, /Too many redirects/);
}));
test('stream cap rejects declared, chunked and decompressed oversized responses', async () => withServer(async (origin) => {
  for (const route of ['/header', '/chunked', '/gzip']) {
    const r = await fetchResource(origin + route, { allowedLocalOrigin: origin, maxBytes: 64 });
    assert.equal(r.ok, false);
    assert.match(r.error, /exceeds 64 bytes/);
    assert.equal(r.body, undefined);
  }
  assert.equal((await fetchResource(origin, { allowedLocalOrigin: origin, maxBytes: 64 })).ok, true);
}));
test('delete and serve resolution only accept managed non-symlink direct child clones', async () => withTemp(async (dir) => {
  const previous = process.env.SITEMIRROR_HOME;
  process.env.SITEMIRROR_HOME = dir;
  try {
    const root = path.join(dir, 'clones');
    const good = path.join(root, 'good');
    const outside = path.join(dir, 'outside');
    await fs.mkdir(good, { recursive: true }); await fs.mkdir(outside);
    await fs.writeFile(path.join(good, 'mirror-report.json'), '{}');
    await fs.writeFile(path.join(outside, 'marker'), 'keep');
    await fs.symlink(outside, path.join(root, 'escape'), 'dir');
    await fs.mkdir(path.join(root, 'unmanaged'));
    // macOS /tmp is an alias of /private/tmp. The resolver returns the physical path.
    assert.equal((await resolveClone('good')).dir, await fs.realpath(good));
    for (const name of [outside, '../outside', root, '.', '..', 'escape', 'unmanaged']) {
      await assert.rejects(resolveClone(name));
      await assert.rejects(deleteClone(name, 'delete'));
    }
    await assert.rejects(deleteClone(undefined, 'delete'));
    await assert.rejects(deleteClone('good', 'no'));
    assert.equal(await fs.readFile(path.join(outside, 'marker'), 'utf8'), 'keep');
    assert.equal((await deleteClone('good', 'delete')).deleted, true);
    assert.equal(await fs.stat(good).catch(() => null), null);
  } finally {
    if (previous === undefined) delete process.env.SITEMIRROR_HOME;
    else process.env.SITEMIRROR_HOME = previous;
  }
}));
test('preview denies symlink, sibling traversal, missing files and write methods; disables scripts', async () => withTemp(async (dir) => {
  const root = path.join(dir, 'view'); const sibling = path.join(dir, 'view-other');
  await fs.mkdir(root); await fs.mkdir(sibling);
  await fs.writeFile(path.join(root, 'index.html'), 'safe');
  await fs.writeFile(path.join(sibling, 'private.txt'), 'private');
  await fs.symlink(path.join(sibling, 'private.txt'), path.join(root, 'escape.txt'));
  const preview = await startPreview({ root });
  try {
    const home = await fetch(preview.url);
    assert.equal(await home.text(), 'safe');
    assert.match(home.headers.get('content-security-policy'), /script-src 'none'/);
    assert.equal((await fetch(preview.url + 'escape.txt')).status, 403);
    assert.equal((await fetch(preview.url + '%2e%2e%2fview-other/private.txt')).status, 403);
    assert.equal((await fetch(preview.url + 'missing.css')).status, 404);
    assert.equal((await fetch(preview.url, { method: 'POST' })).status, 405);
    const head = await fetch(preview.url, { method: 'HEAD' });
    assert.equal(head.status, 200); assert.equal(await head.text(), '');
  } finally { await stopPreview(preview); }
}));
test('mirror never overwrites an existing output or treats a failed start page as success', async () => withTemp(async (dir) => withServer(async (origin) => {
  const previous = process.env.SITEMIRROR_FIXTURE_ORIGIN;
  process.env.SITEMIRROR_FIXTURE_ORIGIN = origin;
  const existing = path.join(dir, 'existing');
  await fs.mkdir(existing); await fs.writeFile(path.join(existing, 'index.html'), 'keep');
  try {
    await assert.rejects(mirror({ url: origin, outDir: existing }));
    assert.equal(await fs.readFile(path.join(existing, 'index.html'), 'utf8'), 'keep');
    await assert.rejects(mirror({ url: origin + '/404', outDir: path.join(dir, 'bad') }), /Start page/);
    assert.equal(await fs.stat(path.join(dir, 'bad', 'mirror-report.json')).catch(() => null), null);
  } finally {
    if (previous === undefined) delete process.env.SITEMIRROR_FIXTURE_ORIGIN;
    else process.env.SITEMIRROR_FIXTURE_ORIGIN = previous;
  }
})));

test('shared response budget stops asset downloads during reading and prevents a partial report', async () => withTemp(async (dir) => {
  let assetRequests = 0;
  const server = http.createServer((req, res) => {
    if (req.url === '/') return res.writeHead(200, {'Content-Type':'text/html'}).end('<html>' + Array.from({length:10},(_,i)=>`<img src="/asset-${i}.png">`).join('') + '</html>');
    assetRequests++;
    res.writeHead(200, {'Content-Type':'image/png'});
    const chunks = setInterval(() => { if (!res.destroyed) res.write(Buffer.alloc(300)); }, 5);
    res.on('close', () => clearInterval(chunks));
    const timer=setTimeout(()=>res.end(),300);
    res.on('close',()=>clearTimeout(timer));
  });
  await new Promise((resolve,reject) => server.once('error',reject).listen(0,'127.0.0.1',resolve));
  const origin=`http://127.0.0.1:${server.address().port}`;
  const previous=process.env.SITEMIRROR_FIXTURE_ORIGIN;
  process.env.SITEMIRROR_FIXTURE_ORIGIN=origin;
  try {
    await assert.rejects(mirror({url:origin,outDir:path.join(dir,'bounded'),respectRobots:false,concurrency:2,maxTotalBytes:2000}),{code:'BUDGET_EXCEEDED'});
    assert.equal(assetRequests,2,'no later batch starts after the aggregate budget is exceeded');
    assert.equal(await fs.stat(path.join(dir,'bounded','mirror-report.json')).catch(()=>null),null);
  } finally {
    if (previous===undefined) delete process.env.SITEMIRROR_FIXTURE_ORIGIN; else process.env.SITEMIRROR_FIXTURE_ORIGIN=previous;
    await new Promise(resolve=>server.close(resolve));
  }
}));

test('bounded MCP framing discards oversized lines, preserves split UTF-8 and recovers', async () => {
  const { boundedLineReader } = await import('../src/server.js');
  const lines=[];let oversize=0;
  const read=boundedLineReader(line=>lines.push(line),()=>oversize++,8);
  read(Buffer.from('123456'));read(Buffer.from('789xxxx'));read(Buffer.from('ignored\n'));
  const utf8=Buffer.from('é\n');read(utf8.subarray(0,1));read(utf8.subarray(1));
  assert.equal(oversize,1);assert.deepEqual(lines,['é']);
});

test('robots longest allow rule works and redirects to disallowed paths are never followed', async () => withTemp(async dir => {
  const seen=[];
  const server=http.createServer((req,res)=>{
    seen.push(req.url);
    if(req.url==='/robots.txt') return res.end('User-agent: *\nDisallow: /private/*\nAllow: /private/public$\n');
    if(req.url==='/') return res.writeHead(200,{'Content-Type':'text/html'}).end('<a href="/private/public">allow</a><a href="/private/secret">deny</a><a href="/jump">jump</a>');
    if(req.url==='/jump') return res.writeHead(302,{Location:'/private/secret'}).end();
    return res.writeHead(200,{'Content-Type':'text/html'}).end('<p>ok</p>');
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const old=process.env.SITEMIRROR_FIXTURE_ORIGIN;
  process.env.SITEMIRROR_FIXTURE_ORIGIN=`http://127.0.0.1:${server.address().port}`;
  try {
    const report=await mirror({ url:process.env.SITEMIRROR_FIXTURE_ORIGIN,outDir:path.join(dir,'site') });
    assert.ok(seen.includes('/private/public'));
    assert.ok(!seen.includes('/private/secret'));
    assert.ok(report.failures.some(f=>f.url.endsWith('/jump')));
  } finally {if(old===undefined)delete process.env.SITEMIRROR_FIXTURE_ORIGIN;else process.env.SITEMIRROR_FIXTURE_ORIGIN=old;await new Promise(resolve=>server.close(resolve));}
}));

test('actual MCP stdio rejects a concurrent tool call and invalid schema without blocking ping', async () => {
  const {spawn}=await import('node:child_process');
  const {createInterface}=await import('node:readline');
  const server=http.createServer((req,res)=>setTimeout(()=>res.end('<html>synthetic</html>'),300));
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const origin=`http://127.0.0.1:${server.address().port}`;
  const child=spawn(process.execPath,[new URL('../bin/sitemirror-mcp.js',import.meta.url).pathname],{env:{...process.env,SITEMIRROR_FIXTURE_ORIGIN:origin},stdio:['pipe','pipe','ignore']});
  const replies=new Map();const callbacks=new Map();
  const lines=createInterface({input:child.stdout});
  lines.on('line',line=>{const message=JSON.parse(line);replies.set(message.id,message);callbacks.get(message.id)?.(message)});
  let id=0;
  const call=(method,params)=>{
    const key=++id;
    const promise=new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>reject(new Error('MCP test response timeout')),15000);
      callbacks.set(key,value=>{clearTimeout(timer);callbacks.delete(key);resolve(value)});
    });
    child.stdin.write(JSON.stringify({jsonrpc:'2.0',id:key,method,params})+'\n');
    return promise;
  };
  try {
    const slow=call('tools/call',{name:'design_tokens',arguments:{url:origin}});
    const busy=call('tools/call',{name:'list_clones',arguments:{}});
    const invalid=call('tools/call',{name:'list_clones',arguments:{toString:'invalid'}});
    const ping=call('ping',{});
    assert.equal((await busy).error.code,-32000);
    assert.equal((await invalid).error.code,-32602);
    assert.deepEqual((await ping).result,{});
    assert.equal((await slow).result.isError,false);
  } finally {child.kill();lines.close();await new Promise(resolve=>server.close(resolve));}
});
