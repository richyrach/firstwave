// Static files: the map, the phone client, and the shared modules they
// import straight from src/ (no bundler, no build step).

import { readFile } from 'node:fs/promises';
import { join, normalize, extname } from 'node:path';

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json',
};

// Short entry points redirect to the real folders, so every page can use
// relative paths and run unchanged from a static host (GitHub Pages).
const REDIRECTS = {
  '/': '/web/dashboard/',
  '/phone': '/web/phone/',
  '/phone/': '/web/phone/',
};

const ALLOWED = ['web/', 'src/', 'models/', 'data/'];

/** Resolve a URL path to a file inside root, or null if it's not allowed. */
export function resolvePath(root, pathname) {
  let rel;
  try {
    rel = decodeURIComponent(pathname).replace(/^\/+/, '');
  } catch {
    return null;
  }
  if (rel.includes('\0')) return null;
  if (rel.endsWith('/')) rel += 'index.html';
  const clean = normalize(rel).replace(/\\/g, '/');
  if (clean.startsWith('..') || clean.includes('/../')) return null;
  if (!ALLOWED.some((p) => clean.startsWith(p))) return null;
  if (!TYPES[extname(clean)]) return null;
  return join(root, clean);
}

export async function serveStatic(req, res, pathname, root) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { Allow: 'GET, HEAD' });
    return res.end();
  }
  if (REDIRECTS[pathname]) {
    const q = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
    res.writeHead(302, { Location: REDIRECTS[pathname] + q });
    return res.end();
  }
  const file = resolvePath(root, pathname);
  if (!file) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('Not found');
  }
  try {
    const body = await readFile(file);
    res.writeHead(200, {
      'Content-Type': TYPES[extname(file)],
      'Cache-Control': 'no-cache',
      'Content-Length': body.length,
    });
    res.end(req.method === 'HEAD' ? undefined : body);
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found');
  }
}
