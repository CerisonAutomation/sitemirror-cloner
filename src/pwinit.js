// Side-effect module: must be imported before 'playwright' so the browser
// registry sees our local cache. The VM has no system chromium libraries and
// no root access, so browsers and shared libraries live in .cache/.
import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const cache = path.join(root, '.cache');
if (fs.existsSync(path.join(cache, 'playwright'))) {
  process.env.PLAYWRIGHT_BROWSERS_PATH = path.join(cache, 'playwright');
}
const libs = path.join(cache, 'apt', 'libs');
const fontsConf = path.join(cache, 'fonts.conf');
if (fs.existsSync(fontsConf)) {
  process.env.FONTCONFIG_FILE = fontsConf;
  fs.mkdirSync(path.join(cache, 'fontconfig-cache'), { recursive: true });
}
if (fs.existsSync(libs)) {
  const dirs = [path.join(libs, 'usr', 'lib', 'x86_64-linux-gnu'), path.join(libs, 'lib', 'x86_64-linux-gnu')]
    .filter((d) => fs.existsSync(d));
  if (dirs.length) {
    const current = process.env.LD_LIBRARY_PATH || '';
    for (const dir of dirs.reverse()) {
      if (!current.split(':').includes(dir)) process.env.LD_LIBRARY_PATH = dir + (current ? ':' + current : '');
    }
  }
}
