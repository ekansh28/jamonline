import { createReadStream, statSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { extname, join, normalize, sep } from 'node:path';

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.wasm': 'application/wasm',
  '.txt': 'text/plain; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
};

function fileAt(root: string, rel: string): { path: string; size: number; mtime: Date } | null {
  const p = normalize(join(root, rel));
  if (p !== root && !p.startsWith(root.endsWith(sep) ? root : root + sep)) return null; // traversal guard
  try {
    const st = statSync(p);
    return st.isFile() ? { path: p, size: st.size, mtime: st.mtime } : null;
  } catch { return null; }
}

/** Serve the built SPA. Returns false when nothing was served (caller sends 404). */
export function serveStatic(req: IncomingMessage, res: ServerResponse, root: string, pathname: string): boolean {
  if (req.method !== 'GET' && req.method !== 'HEAD') return false;
  let rel: string;
  try { rel = decodeURIComponent(pathname); } catch { return false; }
  if (rel.includes('\0')) return false;
  let f = rel !== '/' ? fileAt(root, rel) : null;
  const isAsset = rel.startsWith('/assets/');
  if (!f) {
    // SPA fallback for client routes (paths without a file extension); real missing files 404.
    if (isAsset || extname(rel)) return false;
    f = fileAt(root, '/index.html');
    if (!f) return false;
  }
  res.statusCode = 200;
  res.setHeader('content-type', MIME[extname(f.path).toLowerCase()] ?? 'application/octet-stream');
  res.setHeader('content-length', f.size);
  res.setHeader('last-modified', f.mtime.toUTCString());
  res.setHeader('cache-control', isAsset ? 'public, max-age=31536000, immutable' : 'no-cache');
  if (req.method === 'HEAD') { res.end(); return true; }
  createReadStream(f.path).on('error', () => res.destroy()).pipe(res);
  return true;
}
