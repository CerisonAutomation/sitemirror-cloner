#!/usr/bin/env node
// sitemirror-cloner CLI (MIT, CerisonAutomation).
//
//   sitemirror-cloner <url> [outDir]   clone a public site into a Next.js app
//     --max-pages N     pages to capture (default 20)
//     --max-depth N     crawl depth (default 2)
//     --max-assets N    asset cap (default 800)
//     --puck            also emit a Puck-compatible config + page data
//     --verify          run content + visual verification after generation
//   sitemirror-cloner verify <appDir>   verify an existing generated app

import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { captureSite } from '../src/capture.js';
import { generateApp } from '../src/generate.js';
import { verifySite, summarizeVerification } from '../src/verify.js';

function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next && !next.startsWith('--')) { args[key] = next; i++; }
      else args[key] = true;
    } else args._.push(a);
  }
  return args;
}

const freePort = () => 30000 + Math.floor(Math.random() * 20000);

async function waitForServer(url, timeoutMs = 90000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.status < 500) return true;
    } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 800));
  }
  return false;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const command = args._[0];

  if (command === 'verify') {
    const appDir = path.resolve(args._[1] || '.');
    const report = JSON.parse(await fs.readFile(path.join(appDir, 'clone-report.json'), 'utf8'));
    const port = freePort();
    const liveBaseUrl = args['live-url'] || report.origin;
    const child = spawn(process.execPath, [path.join(appDir, 'node_modules', 'next', 'dist', 'bin', 'next'), 'start', '-H', '127.0.0.1', '-p', String(port)], { cwd: appDir, stdio: 'inherit', env: { ...process.env, NEXT_TELEMETRY_DISABLED: '1' } });
    try {
      const up = await waitForServer(`http://127.0.0.1:${port}/`);
      if (!up) throw new Error('next start did not come up; run `npm run build` in the app first');
      const result = await verifySite({ appDir, baseUrl: `http://127.0.0.1:${port}`, liveBaseUrl, routes: report.pages.map((p) => p.route) });
      await fs.writeFile(path.join(appDir, 'verify-report.json'), JSON.stringify(result, null, 2));
      console.log(summarizeVerification(result));
      process.exitCode = result.totals.failed ? 1 : 0;
    } finally {
      child.kill('SIGTERM');
    }
    return;
  }

  const url = command;
  if (!url || !/^https?:\/\//i.test(url)) {
    console.error('Usage: sitemirror-cloner <url> [outDir] [--max-pages N] [--max-depth N] [--puck] [--verify]');
    process.exit(1);
  }
  const outDir = args._[1] || path.join(process.cwd(), 'cloned-site');
  console.log(`[1/4] capturing ${url} ...`);
  const capture = await captureSite({
    url,
    maxPages: Number(args['max-pages'] ?? 20),
    maxDepth: Number(args['max-depth'] ?? 2),
    maxAssets: Number(args['max-assets'] ?? 800)
  });
  console.log(`      pages ${capture.totals.okPages}/${capture.totals.pages}, assets ${capture.totals.assets}, ${capture.durationMs}ms`);

  console.log('[2/4] generating Next.js app ...');
  const { plan, report } = await generateApp(capture, { outDir, puck: Boolean(args.puck) });
  console.log(`      components ${report.totals.components}, sections ${report.totals.sections}, app at ${outDir}`);

  if (args.puck) {
    const { emitPuck } = await import('../src/puck.js');
    await emitPuck(plan, { outDir });
    console.log('      puck config + page data written to puck/');
  }

  console.log('[3/4] installing + building the generated app ...');
  const run = (cmd, cmdArgs, opts = {}) => new Promise((resolve, reject) => {
    const child = spawn(cmd, cmdArgs, { stdio: 'inherit', env: { ...process.env, NEXT_TELEMETRY_DISABLED: '1' }, ...opts });
    child.on('error', reject);
    child.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`${cmd} exited ${code}`))));
  });
  await run('npm', ['ci', '--no-audit', '--no-fund'], { cwd: outDir });
  await run(process.execPath, [path.resolve(outDir, 'node_modules', 'next', 'dist', 'bin', 'next'), 'build'], { cwd: outDir });

  console.log('[4/4] verifying ...');
  const port = freePort();
  const child = spawn(process.execPath, [path.resolve(outDir, 'node_modules', 'next', 'dist', 'bin', 'next'), 'start', '-H', '127.0.0.1', '-p', String(port)], { cwd: outDir, stdio: 'inherit', env: { ...process.env, NEXT_TELEMETRY_DISABLED: '1' } });
  try {
    if (!(await waitForServer(`http://127.0.0.1:${port}/`))) throw new Error('generated app did not start');
    const result = await verifySite({ appDir: outDir, baseUrl: `http://127.0.0.1:${port}`, liveBaseUrl: report.origin, routes: report.pages.map((p) => p.route) });
    await fs.writeFile(path.join(outDir, 'verify-report.json'), JSON.stringify(result, null, 2));
    console.log(summarizeVerification(result));
    process.exitCode = result.totals.failed ? 1 : 0;
  } finally {
    child.kill('SIGTERM');
  }
}

main().catch((error) => {
  console.error(error.stack || error.message || error);
  process.exit(1);
});
