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
    const report = await fs.readFile(path.join(dir, 'mirror-report.json'), 'utf8').then(JSON.parse).catch(() => null);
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
    if (!list.length) {
      const error = new Error('no clones yet: run mirror_site first');
      error.code = 'NO_CLONES';
      throw error;
    }
    return list[0];
  }
  const raw = String(nameOrPath);
  if (raw.includes('/') || raw.includes('\\')) {
    const stat = await fs.stat(raw).catch(() => null);
    if (stat?.isDirectory()) return { name: path.basename(raw), dir: path.resolve(raw) };
  }
  const dir = path.join(clonesRoot(), raw);
  const stat = await fs.stat(dir).catch(() => null);
  if (!stat?.isDirectory()) {
    const error = new Error(`no clone named "${raw}". Use list_clones to see the names.`);
    error.code = 'NO_CLONE';
    throw error;
  }
  return { name: raw, dir };
}

export async function deleteClone(name, confirm) {
  if (confirm !== 'delete') {
    const error = new Error('to delete a clone, pass confirm: "delete"');
    error.code = 'NEEDS_CONFIRM';
    throw error;
  }
  const clone = await resolveClone(name);
  await fs.rm(clone.dir, { recursive: true, force: true });
  return { deleted: true, name: clone.name, dir: clone.dir };
}
