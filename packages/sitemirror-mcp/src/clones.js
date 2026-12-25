import fs from 'node:fs/promises';
import path from 'node:path';

export function clonesRoot() {
  return path.join(process.env.SITEMIRROR_HOME || path.join(process.cwd(), '.sitemirror'), 'clones');
}

export async function listClones() {
  const root = clonesRoot();
  const entries = await fs.readdir(root, { withFileTypes: true }).catch(() => []);
  const out = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const dir = path.join(root, entry.name);
    const reportPath = path.join(dir, 'mirror-report.json');
    const stat = await fs.lstat(reportPath).catch(() => null);
    if (!stat?.isFile() || stat.isSymbolicLink() || stat.size > 2 * 1024 * 1024) continue;
    const report = await fs.readFile(reportPath, 'utf8').then(JSON.parse).catch(() => null);
    if (!report) continue;
    out.push({
      name: entry.name,
      dir,
      origin: report?.origin || null,
      createdAt: report?.createdAt || null,
      pages: report?.totals?.pages ?? null,
      assets: report?.totals?.assets ?? null,
      bytes: report?.totals?.bytes ?? null,
      startUrl: report?.startUrl || null
    });
  }
  return out.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
}

export async function resolveClone(nameOrPath) {
  if (!nameOrPath) {
    const list = await listClones();
    if (!list.length) throw Object.assign(new Error('no clones yet: run mirror_site first'), { code: 'NO_CLONES' });
    nameOrPath = list[0].name;
  }
  const root = await fs.realpath(clonesRoot());
  const raw = String(nameOrPath);
  const candidate = path.isAbsolute(raw) ? path.resolve(raw) : path.resolve(root, raw);
  // Only direct, non-symlink child directories created by the mirror tool.
  const stat = await fs.lstat(candidate).catch(() => null);
  if (path.dirname(candidate) !== root || !stat?.isDirectory() || stat.isSymbolicLink() ||
    await fs.realpath(candidate) !== candidate) {
    throw Object.assign(new Error('No managed clone with that name or path'), { code: 'NO_CLONE' });
  }
  const reportPath = path.join(candidate, 'mirror-report.json');
  const reportStat = await fs.lstat(reportPath).catch(() => null);
  if (!reportStat?.isFile() || reportStat.isSymbolicLink()) {
    throw Object.assign(new Error('Directory is not a managed clone'), { code: 'NO_CLONE' });
  }
  return { name: path.basename(candidate), dir: candidate };
}

export async function deleteClone(name, confirm) {
  if (confirm !== 'delete') {
    const error = new Error('to delete a clone, pass confirm: "delete"');
    error.code = 'NEEDS_CONFIRM';
    throw error;
  }
  if (!name) throw Object.assign(new Error('Specify the clone to delete'), { code: 'NO_CLONE' });
  const clone = await resolveClone(name);
  await fs.rm(clone.dir, { recursive: true, force: true });
  return { deleted: true, name: clone.name, dir: clone.dir };
}
