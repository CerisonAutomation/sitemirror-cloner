import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';

const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.gif': 'image/gif', '.webp': 'image/webp', '.avif': 'image/avif', '.ico': 'image/x-icon',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.otf': 'font/otf',
  '.mp4': 'video/mp4', '.webm': 'video/webm', '.mp3': 'audio/mpeg', '.txt': 'text/plain; charset=utf-8'
};

const servers = new Map();

export function listPreviews() {
  return [...servers.values()].map(({ id, url, root, startedAt }) => ({ id, url, root, startedAt }));
}

export async function startPreview({ root, port = 0, host = '127.0.0.1' } = {}) {
  const dir = path.resolve(String(root || ''));
  const stat = await fs.stat(dir).catch(() => null);
  if (!stat || !stat.isDirectory()) {
    const error = new Error(`clone folder not found: ${dir}`);
    error.code = 'NO_DIR';
    throw error;
  }
  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || '/', 'http://localhost');
      let filePath = path.join(dir, decodeURIComponent(url.pathname));
      if (!filePath.startsWith(dir)) { res.writeHead(403).end('forbidden'); return; }
      let info = await fs.stat(filePath).catch(() => null);
      if (info && info.isDirectory()) { filePath = path.join(filePath, 'index.html'); info = await fs.stat(filePath).catch(() => null); }
      if (!info) {
        const fallback = path.join(dir, 'index.html');
        if (await fs.stat(fallback).catch(() => null)) {
          res.writeHead(200, { 'content-type': MIME['.html'] });
          res.end(await fs.readFile(fallback));
          return;
        }
        res.writeHead(404, { 'content-type': 'text/plain' }).end('not found');
        return;
      }
      res.writeHead(200, { 'content-type': MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream' });
      res.end(await fs.readFile(filePath));
    } catch (error) {
      res.writeHead(500).end(String(error.message || error));
    }
  });
  await new Promise((resolve) => server.listen(port, host, resolve));
  const actual = server.address().port;
  const id = `preview-${actual}`;
  const entry = { id, url: `http://${host}:${actual}/`, root: dir, server, startedAt: new Date().toISOString() };
  servers.set(id, entry);
  return { id, url: entry.url, root: dir };
}

export async function stopPreview({ id } = {}) {
  const entry = servers.get(id);
  if (!entry) return { stopped: false, reason: 'no preview with that id' };
  await new Promise((resolve) => entry.server.close(resolve));
  servers.delete(id);
  return { stopped: true, id };
}
