#!/usr/bin/env node
// Synthetic end-to-end fixture: render -> generate -> build -> verify.
// Never deletes an existing app and never contacts an external website by default.
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import { startNextPreview } from '../src/next-preview.js';
import { verifyStaticPolicy } from '../src/verify.js';

const OUT = process.env.E2E_OUT || path.join(await fs.mkdtemp(path.join(os.tmpdir(), 'sitemirror-e2e-')), 'app');

function run(cmd, args, opts = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: 'inherit', ...opts });
    child.on('error', reject);
    child.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`${cmd} ${args.join(' ')} exited ${code}`))));
  });
}

async function fixture() {
  const server = http.createServer((req, res) => {
    if (req.url === '/sitemap.xml') return res.writeHead(200, { 'Content-Type': 'application/xml' }).end('<?xml version="1.0"?><urlset><url><loc>' + origin + '/</loc></url><url><loc>' + origin + '/about/</loc></url></urlset>');
    if (req.url === '/style.css') return res.writeHead(200, { 'Content-Type': 'text/css' }).end('body{margin:0;font:18px Arial,sans-serif;color:#142532;background:#f3f6f7}header,footer{padding:24px;background:#d1f1f0}main{padding:32px}section{padding:20px;max-width:640px}h1{font-size:36px}a{margin-right:14px;color:#245a68}');
    if (!['/', '/about/'].includes(req.url)) return res.writeHead(404).end('not found');
    const about = req.url === '/about/';
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(`<!doctype html><html lang="en"><head><title>${about ? 'About' : 'Home'} | Fixture</title><link rel="stylesheet" href="/style.css"></head><body><header><nav><a href="/">Home</a><a href="/about/">About</a></nav></header><main><section><h1>${about ? 'About us' : 'Welcome'}</h1><p>${about ? 'This is a deterministic integration test.' : 'Synthetic content for repeatable browser verification.'}</p></section></main><footer><p>Fixture laboratory</p></footer></body></html>`);
  });
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  return { origin, close: () => new Promise(resolve => server.close(resolve)) };
}

async function main() {
  const local = process.env.E2E_URL ? null : await fixture();
  const target = process.env.E2E_URL || local.origin + '/';
  const env = { ...process.env };
  if (local) {
    // Only the test process allows its own fixture. Public targets keep the
    // operator's explicit SITEMIRROR_TRUSTED_BROWSER requirement.
    env.SITEMIRROR_FIXTURE_ORIGIN = local.origin;
    env.SITEMIRROR_TRUSTED_BROWSER = '1';
  }
  console.log(`== e2e: cloning ${target} into ${OUT}`);
  try {
    await run('node', ['bin/sitemirror-cloner.js', target, OUT, '--max-pages', '5', '--max-depth', '1'], { env });
    const report = JSON.parse(await fs.readFile(path.join(OUT, 'clone-report.json'), 'utf8'));
    const verify = JSON.parse(await fs.readFile(path.join(OUT, 'verify-report.json'), 'utf8'));
    console.log(JSON.stringify({ totals: report.totals, verified: verify.totals }, null, 2));
    if (local && (report.totals.pages !== 2 || verify.totals.pages !== 2)) throw new Error('Synthetic fixture must capture and verify both routes');
    // Verify actual server headers on both generated routes independently.
    const preview = await startNextPreview(OUT);
    try {
      for (const {route} of report.pages) {
        const response = await fetch(new URL(route, preview.baseUrl), {signal:AbortSignal.timeout(10000)});
        const headers = {csp:response.headers.get('content-security-policy'), nosniff:response.headers.get('x-content-type-options'), referrer:response.headers.get('referrer-policy')};
        if (!response.ok || !verifyStaticPolicy(headers)) throw new Error(`Static response policy failed: ${route}`);
        await response.body?.cancel();
        console.log(`PASS actual generated static policy: ${route}`);
      }
    } finally { await preview.stop(); }
    process.exitCode = verify.totals.failed ? 1 : 0;
  } finally { await local?.close(); }
}

main().catch((error) => { console.error(error.stack || error.message || error); process.exitCode = 1; });
