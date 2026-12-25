#!/usr/bin/env node
// sitemirror-cloner CLI (MIT, CerisonAutomation).
//
//   sitemirror-cloner <url> [outDir]   clone a public site into a Next.js app
//     --max-pages N     pages to capture (default 20)
//     --max-depth N     crawl depth (default 2)
//     --max-assets N    asset cap (default 800)
//     --puck            reserved; disabled pending integration verification
//     --verify          run content + visual verification after generation
//   sitemirror-cloner verify <appDir>   verify an existing generated app

import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { captureSite } from '../src/capture.js';
import { generateApp } from '../src/generate.js';
import { verifySite, summarizeVerification } from '../src/verify.js';
import { startNextPreview } from '../src/next-preview.js';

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

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const command = args._[0];
  if (args.puck) throw new Error("The --puck exporter is disabled until its dependency and generated-app integration are verified.");

  if (command === 'verify') {
    const appDir = path.resolve(args._[1] || '.');
    const report = JSON.parse(await fs.readFile(path.join(appDir, 'clone-report.json'), 'utf8'));
    const liveBaseUrl = args['live-url'] || report.origin;
    const preview = await startNextPreview(appDir);
    try {
      const result = await verifySite({ appDir, baseUrl: preview.baseUrl, liveBaseUrl, routes: report.pages.map((p) => p.route), sourceUrls: Object.fromEntries(report.pages.map(p => [p.route,p.url])) });
      if (preview.child.exitCode !== null || preview.child.signalCode !== null) throw new Error('Next verification process exited');
      await fs.writeFile(path.join(appDir, 'verify-report.json'), JSON.stringify(result, null, 2));
      console.log(summarizeVerification(result));
      process.exitCode = result.totals.failed ? 1 : 0;
    } finally {
      await preview.stop();
    }
    return;
  }

  const url = command;
  if (!url || !/^https?:\/\//i.test(url)) {
    console.error('Usage: sitemirror-cloner <url> [outDir] [--max-pages N] [--max-depth N] [--verify]');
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
  const { plan, report } = await generateApp(capture, { outDir });
  console.log(`      components ${report.totals.components}, sections ${report.totals.sections}, app at ${outDir}`);

  console.log('[3/4] installing + building the generated app ...');
  const run = (cmd, cmdArgs, opts = {}) => new Promise((resolve, reject) => {
    const child = spawn(cmd, cmdArgs, { stdio: 'inherit', env: { ...process.env, NEXT_TELEMETRY_DISABLED: '1' }, ...opts });
    const timer = setTimeout(() => { child.kill('SIGTERM'); reject(new Error(`${cmd} exceeded the three-minute build/install deadline`)); }, 180000);
    child.once('error', error => { clearTimeout(timer); reject(error); });
    child.once('close', (code, signal) => { clearTimeout(timer); code === 0 ? resolve() : reject(new Error(`${cmd} exited ${code ?? signal}`)); });
  });
  await run('npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund', '--prefer-offline', '--fetch-retries', '0', '--fetch-timeout', '45000'], { cwd: outDir });
  await run(process.execPath, [path.resolve(outDir, 'node_modules', 'next', 'dist', 'bin', 'next'), 'build'], { cwd: outDir });

  console.log('[4/4] verifying ...');
  const preview = await startNextPreview(outDir);
  try {
    const result = await verifySite({ appDir: outDir, baseUrl: preview.baseUrl, liveBaseUrl: report.origin, routes: report.pages.map((p) => p.route), sourceUrls: Object.fromEntries(report.pages.map(p => [p.route,p.url])) });
    if (preview.child.exitCode !== null || preview.child.signalCode !== null) throw new Error('Next verification process exited');
    await fs.writeFile(path.join(outDir, 'verify-report.json'), JSON.stringify(result, null, 2));
    console.log(summarizeVerification(result));
    process.exitCode = result.totals.failed ? 1 : 0;
  } finally {
    await preview.stop();
  }
}

main().catch((error) => {
  console.error(error.stack || error.message || error);
  process.exit(1);
});
