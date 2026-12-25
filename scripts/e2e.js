#!/usr/bin/env node
// End-to-end run of the whole pipeline against a small public site
// (MIT, CerisonAutomation): capture -> generate -> build -> verify.

import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';

const URL_TARGET = process.env.E2E_URL || 'https://eleventy-base-blog.netlify.app/';
const OUT = process.env.E2E_OUT || path.join(await fs.mkdtemp(path.join(os.tmpdir(), 'sitemirror-e2e-')), 'app');

function run(cmd, args, opts = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: 'inherit', ...opts });
    child.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`${cmd} ${args.join(' ')} exited ${code}`))));
  });
}

async function main() {
  console.log(`== e2e: cloning ${URL_TARGET} into ${OUT}`);
  // The generator requires a new output directory; never delete existing data.
  await run('node', ['bin/sitemirror-cloner.js', URL_TARGET, OUT, '--max-pages', '5', '--max-depth', '1']);
  const report = JSON.parse(await fs.readFile(path.join(OUT, 'clone-report.json'), 'utf8'));
  const verify = JSON.parse(await fs.readFile(path.join(OUT, 'verify-report.json'), 'utf8'));
  console.log('\n== clone summary');
  console.log(JSON.stringify({ totals: report.totals, components: report.components.map((c) => `${c.name}/${c.kind}`) }, null, 2));
  console.log('\n== verification summary');
  for (const p of verify.pages) {
    const t = p.checks.text.score.toFixed(3);
    const v = p.checks.visual.map((x) => `${x.width}px:${(1 - x.ratio).toFixed(3)}`).join(' ');
    console.log(`${p.pass ? 'PASS' : 'FAIL'}  ${p.route}  text=${t}  visualMatch=${v}`);
  }
  console.log(`\n${verify.totals.passed}/${verify.totals.pages} pages passed.`);
  process.exitCode = verify.totals.failed ? 1 : 0;
}

main().catch((error) => {
  console.error(error.stack || error.message || error);
  process.exit(1);
});
