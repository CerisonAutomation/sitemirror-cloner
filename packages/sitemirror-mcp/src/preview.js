import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createReadStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';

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
  if (!root || host !== '127.0.0.1') throw new Error('Preview requires a folder and loopback host');
  const dir = await fs.realpath(root);
  if (!(await fs.stat(dir)).isDirectory()) throw new Error('Preview folder not found');
  const inside = (file) => file === dir || file.startsWith(dir + path.sep);
  const server = http.createServer(async (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    // Mirrored pages are untrusted active content. Do not execute copied scripts
    // or let them make requests to other localhost services / remote sites.
    res.setHeader('Content-Security-Policy', "sandbox; default-src 'none'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; font-src 'self'; media-src 'self'; script-src 'none'; connect-src 'none'; form-action 'none'; base-uri 'none'");
    try {
      if (!['GET', 'HEAD'].includes(req.method)) { res.writeHead(405, { Allow: 'GET, HEAD' }).end(); return; }
      const url = new URL(req.url || '/', 'http://localhost');
      const requested = path.resolve(dir, '.' + decodeURIComponent(url.pathname));
      if (!inside(requested)) { res.writeHead(403).end('forbidden'); return; }
      let filePath = await fs.realpath(requested).catch(() => null);
      if (filePath && !inside(filePath)) { res.writeHead(403).end('forbidden'); return; }
      if (filePath && (await fs.stat(filePath)).isDirectory()) filePath = await fs.realpath(path.join(filePath, 'index.html')).catch(() => null);
      if (!filePath) { res.writeHead(404).end('not found'); return; }
      if (!inside(filePath)) { res.writeHead(403).end('forbidden'); return; }
      const info = await fs.stat(filePath);
      if (!info.isFile()) { res.writeHead(404).end('not found'); return; }
      res.writeHead(200, { 'content-type': MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream', 'content-length': info.size });
      if (req.method === 'HEAD') res.end();
      else await pipeline(createReadStream(filePath), res);
    } catch (error) {
      if (!res.headersSent) res.writeHead(error instanceof URIError ? 400 : 500).end('request failed');
      else res.destroy();
    }
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, resolve);
  });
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
