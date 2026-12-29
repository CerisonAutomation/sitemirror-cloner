import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { generateApp } from '../src/generate.js';
import { captureSite } from '../src/capture.js';

const page = route => ({ ok: true, route, url: 'https://example.test' + route, blocks: [] });
const capture = pages => ({ pages, startUrl: 'https://example.test', origin: 'https://example.test', assetFiles: new Map(), assets: [] });
test('generation refuses empty, partial, colliding and pre-existing outputs', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'sitemirror-generate-'));
  const outDir = path.join(dir, 'out');
  try {
    await assert.rejects(generateApp(capture([]), { outDir }), /complete non-empty/);
    await assert.rejects(generateApp(capture([{ ok: false }]), { outDir }), /complete non-empty/);
    await assert.rejects(generateApp(capture([page('/A/'), page('/a/')]), { outDir }), /Ambiguous/);
    await assert.rejects(generateApp(capture([page('/'), page('/home/')]), { outDir }), /Ambiguous/);
    assert.equal(await fs.stat(outDir).catch(() => null), null);
    await fs.mkdir(outDir);
    await fs.writeFile(path.join(outDir, 'package.json'), 'keep');
    await assert.rejects(generateApp(capture([page('/')]), { outDir }), /EEXIST/);
    assert.equal(await fs.readFile(path.join(outDir, 'package.json'), 'utf8'), 'keep');
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});
test('rendered network access is disabled unless an operator explicitly opts in', async () => {
  const previous = process.env.SITEMIRROR_TRUSTED_BROWSER;
  delete process.env.SITEMIRROR_TRUSTED_BROWSER;
  try { await assert.rejects(captureSite({ url: 'https://example.test/' }), /requires SITEMIRROR_TRUSTED_BROWSER/); }
  finally { if (previous !== undefined) process.env.SITEMIRROR_TRUSTED_BROWSER = previous; }
});

test('--puck rejects before any capture or output',async()=>{
  const {spawnSync}=await import('node:child_process');
  const result=spawnSync(process.execPath,['bin/sitemirror-cloner.js','https://example.invalid','--puck'],{encoding:'utf8'});
  assert.equal(result.status,1);
  assert.match(result.stderr,/exporter is disabled/);
  assert.doesNotMatch(result.stdout,/capturing/);
});

test('generated output enforces static CSP and blocks missing network assets', async () => {
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'sitemirror-static-'));
  const outDir=path.join(dir,'app');
  try {
    const sample=page('/encoded-value/');
    sample.blocks=[{role:'section',sig:'section.hero',skeletonHtml:'<section><img src="{{a:asset0}}"><a href="{{a:link0}}">external</a><p>{{t:text0}}</p></section>',slots:[{name:'asset0',kind:'asset',attr:'src',value:'https://remote.test/pixel.png'},{name:'link0',kind:'link',value:'https://remote.test/'},{name:'text0',kind:'text',value:'{{t:process.env.SECRET}}'}],groups:[]}];
    await generateApp(capture([sample]),{outDir});
    const {default:config}=await import(path.join(outDir,'next.config.mjs'));
    const headers=(await config.headers())[0].headers;
    const csp=headers.find(h=>h.key==='Content-Security-Policy').value;
    for(const rule of ["script-src 'none'","connect-src 'none'","form-action 'none'","frame-src 'none'","img-src 'self' data:"]) assert.ok(csp.includes(rule));
    const files=await fs.readdir(path.join(outDir,'components','sitemirror'));
    const component=await fs.readFile(path.join(outDir,'components','sitemirror',files.find(f=>f.endsWith('.tsx'))),'utf8');
    assert.doesNotMatch(component,/remote.test|\{process\.env\.SECRET\}/);
    assert.match(component,/blocked-resource.svg/);
    await fs.access(path.join(outDir,'public','sitemirror','blocked-resource.svg'));
  } finally {await fs.rm(dir,{recursive:true,force:true});}
});
