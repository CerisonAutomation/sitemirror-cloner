#!/usr/bin/env node
/**
 * End-to-end self test. Starts a small fixture website, then drives the MCP
 * server over stdio: initialize, tools/list, mirror_site, design_tokens,
 * list_clones, serve_clone, stop_preview. Fetches the copy over HTTP to prove
 * the assets resolve. No network, no API key.
 */
import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

function fixtureServer() {
  const files = {
    '/index.html': `<!doctype html><html lang="en"><head><title>Fixture Co</title>
<meta name="theme-color" content="#c79d52"><meta name="description" content="A test site">
<link rel="stylesheet" href="/style.css"></head>
<body style="background:url(/img/bg.jpg)"><h1>Fixture Co</h1>
<a href="/about/">About</a> <a href="/private/secret.html">Private</a> <a href="https://elsewhere.example/">Elsewhere</a>
<img src="/img/logo.png" srcset="/img/logo.png 1x, /img/bg.jpg 2x" integrity="sha384-x" crossorigin="anonymous">
<img src="/img/hero.webp" alt="hero">
<script src="/app.js"></script></body></html>`,
    '/about/index.html': '<!doctype html><html><head><title>About</title><link rel="stylesheet" href="../style.css"></head><body><a href="/">Home</a><p>About page</p></body></html>',
    '/style.css': `@import "/extra.css";
body{font-family:"Literata",Georgia,serif;color:#12283a;background:#f2f6fe;border-radius:12px}
.logo{background:url(img/logo.png) no-repeat;box-shadow:0 1px 2px rgba(0,0,0,.2)}
@font-face{font-family:Literata;src:url("/fonts/x.woff2") format("woff2")}`,
    '/extra.css': 'h1{font-size:2.5rem;color:#c79d52;gap:16px}',
    '/app.js': 'console.log("app");',
    '/robots.txt': 'User-agent: *\nDisallow: /private\n',
    '/private/secret.html': '<!doctype html><title>secret</title>',
    '/img/logo.png': PNG,
    '/img/bg.jpg': PNG,
    '/img/hero.webp': PNG,
    '/fonts/x.woff2': Buffer.from('wOF2fake')
  };
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    let key = url.pathname;
    if (key.endsWith('/')) key += 'index.html';
    const body = files[key];
    if (!body) { res.writeHead(404).end('nf'); return; }
    const type = key.endsWith('.css') ? 'text/css' : key.endsWith('.html') ? 'text/html; charset=utf-8'
      : key.endsWith('.js') ? 'text/javascript' : key.endsWith('.png') ? 'image/png'
      : key.endsWith('.jpg') ? 'image/jpeg' : key.endsWith('.webp') ? 'image/webp'
      : key.endsWith('.woff2') ? 'font/woff2' : 'application/octet-stream';
    res.writeHead(200, { 'content-type': type }).end(body);
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port })));
}

class McpClient {
  constructor(env) {
    this.proc = spawn(process.execPath, [path.join(import.meta.dirname, '..', 'bin', 'sitemirror-mcp.js')], {
      env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'pipe']
    });
    this.buffer = '';
    this.waiting = new Map();
    this.id = 0;
    this.proc.stdout.on('data', (chunk) => {
      this.buffer += chunk.toString();
      let idx;
      while ((idx = this.buffer.indexOf('\n')) >= 0) {
        const line = this.buffer.slice(0, idx).trim();
        this.buffer = this.buffer.slice(idx + 1);
        if (!line) continue;
        const msg = JSON.parse(line);
        if (msg.id !== undefined && this.waiting.has(msg.id)) {
          this.waiting.get(msg.id)(msg);
          this.waiting.delete(msg.id);
        }
      }
    });
    this.stderr = '';
    this.proc.stderr.on('data', (c) => { this.stderr += c.toString(); });
  }
  request(method, params) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`timeout on ${method}`)), 120000);
      this.waiting.set(id, (msg) => { clearTimeout(timer); msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result); });
      this.proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });
  }
  notify(method, params) {
    this.proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n');
  }
  async call(name, args) {
    const res = await this.request('tools/call', { name, arguments: args });
    const text = res.content?.[0]?.text || '';
    if (res.isError) throw new Error(`tool ${name} failed: ${text}`);
    return JSON.parse(text);
  }
  close() { this.proc.stdin.end(); this.proc.kill(); }
}

const checks = [];
function check(label, ok, detail = '') {
  checks.push({ label, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? '  -- ' + detail : ''}`);
}

async function main() {
  const { server, port } = await fixtureServer();
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'sitemirror-'));
  const client = new McpClient({ SITEMIRROR_HOME: home, SITEMIRROR_FIXTURE_ORIGIN: `http://127.0.0.1:${port}` });
  try {
    const init = await client.request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'selftest', version: '1' } });
    check('initialize returns server name', init.serverInfo?.name === 'sitemirror', `${init.serverInfo?.name} ${init.protocolVersion}`);
    client.notify('notifications/initialized', {});

    const tools = await client.request('tools/list', {});
    check('tools/list lists 6 tools', tools.tools?.length === 6, tools.tools?.map((t) => t.name).join(','));

    const t0 = Date.now();
    const mirror = await client.call('mirror_site', { url: `http://127.0.0.1:${port}/`, maxPages: 10, maxDepth: 2, name: 'fixture' });
    check('mirror_site copies pages', mirror.totals.pages >= 2, `${mirror.totals.pages} pages`);
    check('mirror_site copies assets', mirror.totals.assets >= 6, `${mirror.totals.assets} assets`);
    check('mirror_site blocks robots path', mirror.totals.robotsBlocked >= 1, JSON.stringify(mirror.robotsBlocked));
    check('mirror_site is fast', Date.now() - t0 < 30000, `${Date.now() - t0}ms`);

    const dir = mirror.dir;
    const index = await fs.readFile(path.join(dir, 'index.html'), 'utf8');
    check('links rewritten to relative', index.includes('./about/index.html') && !index.includes('href="http://127.0.0.1'), '');
    check('assets rewritten to relative', index.includes('./assets/') && !index.includes('src="http://127.0.0.1'), '');
    check('integrity and crossorigin removed', !index.includes('integrity=') && !index.includes('crossorigin='), '');
    check('inline style url rewritten', !index.includes('url(/img/bg.jpg)'), '');
    check('external link left alone', index.includes('https://elsewhere.example/'), '');

    const assetsRoot = path.join(dir, 'assets');
    const cssFile = (await fs.readdir(assetsRoot, { recursive: true })).find((f) => f.endsWith('.css'));
    const css = await fs.readFile(path.join(assetsRoot, cssFile), 'utf8');
    check('css @import rewritten', !/@import\s+"?\/extra\.css/.test(css), css.split('\n')[0]);
    check('css font url rewritten', !css.includes('url("/fonts/x.woff2")'), '');
    check('report written', !!(await fs.stat(path.join(dir, 'mirror-report.json'))), '');

    const tokens = await client.call('design_tokens', { url: `http://127.0.0.1:${port}/` });
    check('design_tokens finds colours', tokens.colors.length >= 3, tokens.colors.slice(0, 3).map((c) => c.value).join(' '));
    check('design_tokens finds literata', tokens.fonts.some((f) => f.value.toLowerCase().includes('literata')), '');

    const list = await client.call('list_clones', {});
    check('list_clones shows fixture', list.clones.some((c) => c.name === 'fixture'), '');

    const preview = await client.call('serve_clone', { clone: 'fixture' });
    const pageRes = await fetch(preview.url);
    const pageHtml = await pageRes.text();
    check('preview serves page', pageRes.status === 200 && pageHtml.includes('Fixture Co'), preview.url);
    const cssHref = pageHtml.match(/href="([^"]+\.css)"/)?.[1];
    const cssRes = await fetch(new URL(cssHref, preview.url));
    check('preview serves css', cssRes.status === 200, String(cssRes.status));
    const cssBody = await cssRes.text();
    const assetRefs = [...cssBody.matchAll(/url\(['"]?([^'")]+)['"]?\)/g)].map((m) => m[1]);
    let allAssets = true;
    for (const ref of assetRefs) {
      const res = await fetch(new URL(ref, new URL(cssHref, preview.url)));
      if (res.status !== 200) { allAssets = false; console.log('   missing', ref, res.status); }
    }
    check('every css asset resolves over http', allAssets && assetRefs.length >= 2, `${assetRefs.length} refs`);
    const imgRes = await fetch(new URL(pageHtml.match(/src="([^"]+\.(?:png|webp))"/)?.[1], preview.url));
    check('preview serves images', imgRes.status === 200 && (await imgRes.arrayBuffer()).byteLength > 50, String(imgRes.status));

    const stopped = await client.call('stop_preview', { id: preview.id });
    check('stop_preview stops it', stopped.stopped === true, '');
    const gone = await fetch(preview.url).then(() => false).catch(() => true);
    check('preview is really closed', gone, '');

    const deleted = await client.call('delete_clone', { clone: 'fixture', confirm: 'delete' });
    check('delete_clone removes files', deleted.deleted === true && !(await fs.stat(dir).catch(() => null)), '');

    const bad = await client.call('mirror_site', { url: 'nope' }).then(() => null).catch((e) => e.message);
    check('bad url is refused with a clear error', String(bad).includes('BAD_URL'), String(bad).slice(0, 60));
  } finally {
    client.close();
    server.close();
    await fs.rm(home, { recursive: true, force: true });
  }

  const failed = checks.filter((c) => !c.ok);
  console.log(`\n${checks.length - failed.length}/${checks.length} checks passed`);
  if (failed.length) process.exitCode = 1;
}

main().catch((error) => { console.error('SELFTEST ERROR', error); process.exitCode = 1; });
