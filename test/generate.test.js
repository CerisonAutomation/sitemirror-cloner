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
