import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDatabase } from './db.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const DEFAULT_DATA_DIR = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : path.join(ROOT, 'data');
const HOST = process.env.HOST || '0.0.0.0';
const PORT = Number(process.env.PORT) || 5173;
const MAX_JSON_BYTES = 8 * 1024 * 1024;

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
};

function resolveSafePath(baseDir, urlPathname, defaultFile = 'index.html') {
  let decoded;
  try {
    decoded = decodeURIComponent(urlPathname);
  } catch {
    return null;
  }

  const normalized = decoded === '/' && defaultFile ? defaultFile : decoded.replace(/^\/+/, '');
  const resolved = path.resolve(baseDir, normalized);
  const rootPrefix = baseDir.endsWith(path.sep) ? baseDir : `${baseDir}${path.sep}`;

  if (resolved !== baseDir && !resolved.startsWith(rootPrefix)) {
    return false;
  }

  return resolved;
}

function sendJson(res, statusCode, payload) {
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify(payload));
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let total = 0;
    const chunks = [];
    let settled = false;

    req.on('data', (chunk) => {
      if (settled) return;
      total += chunk.length;
      if (total > MAX_JSON_BYTES) {
        settled = true;
        reject(Object.assign(new Error('Payload terlalu besar.'), { statusCode: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      if (settled) return;
      settled = true;
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(Object.assign(new Error('JSON tidak valid.'), { statusCode: 400 }));
      }
    });

    req.on('error', (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    });
  });
}

export function createAppServer({ rootDir = path.resolve(ROOT), dataDir = DEFAULT_DATA_DIR } = {}) {
  const resolvedRoot = path.resolve(rootDir);
  const db = createDatabase(dataDir);
  const uploadsDir = db.getUploadsDir();

  const server = http.createServer(async (req, res) => {
    const method = req.method || 'GET';
    const rawPath = (req.url || '/').split('?')[0];
    if (/(^|[\\/])\.\.($|[\\/])|%2e%2e/i.test(rawPath)) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Forbidden');
      return;
    }

    const url = new URL(req.url || '/', `http://${HOST}:${PORT}`);
    const pathname = url.pathname;

    // 1. REST API routes
    if (pathname.startsWith('/api/')) {
      try {
        if (pathname === '/api/state' && method === 'GET') {
          sendJson(res, 200, db.getState());
          return;
        }
        if (pathname === '/api/profile' && method === 'PUT') {
          const body = await readJsonBody(req);
          sendJson(res, 200, db.updateProfile(body));
          return;
        }
        if (pathname === '/api/uploads' && method === 'POST') {
          const body = await readJsonBody(req);
          sendJson(res, 201, db.saveUpload(body));
          return;
        }
        if (pathname === '/api/records' && method === 'POST') {
          const body = await readJsonBody(req);
          sendJson(res, 200, db.saveRecord(body));
          return;
        }
        if (pathname === '/api/records' && method === 'DELETE') {
          sendJson(res, 200, db.resetRecords());
          return;
        }
        if (pathname === '/api/artworks/restore' && method === 'POST') {
          sendJson(res, 200, db.restoreDeleted());
          return;
        }
        if (pathname.startsWith('/api/artworks/') && method === 'DELETE') {
          const rawId = pathname.slice('/api/artworks/'.length);
          let artworkId;
          try {
            artworkId = decodeURIComponent(rawId);
          } catch {
            sendJson(res, 400, { error: 'ID artwork tidak valid.' });
            return;
          }
          sendJson(res, 200, db.deleteArtwork(artworkId));
          return;
        }
        sendJson(res, 404, { error: 'Endpoint API tidak ditemukan.' });
      } catch (err) {
        const status = err && err.statusCode ? err.statusCode : 400;
        sendJson(res, status, { error: err && err.message ? err.message : 'Permintaan gagal.' });
      }
      return;
    }

    if (method !== 'GET' && method !== 'HEAD') {
      res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Method Not Allowed');
      return;
    }

    // 2. Uploaded image files from dataDir/uploads
    if (pathname.startsWith('/uploads/')) {
      const rel = pathname.slice('/uploads/'.length);
      if (!rel || rel.includes('/') || rel.includes('\\')) {
        const check = resolveSafePath(uploadsDir, rel, '');
        if (check === null) {
          res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end('Bad Request');
          return;
        }
        if (check === false || rel.includes('..')) {
          res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end('Forbidden');
          return;
        }
      }
      const targetUpload = resolveSafePath(uploadsDir, rel, '');
      if (targetUpload === null) {
        res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Bad Request');
        return;
      }
      if (targetUpload === false) {
        res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Forbidden');
        return;
      }

      try {
        const body = await fs.readFile(targetUpload);
        const ext = path.extname(targetUpload).toLowerCase();
        const contentType = MIME_TYPES[ext] || 'application/octet-stream';
        res.writeHead(200, {
          'Content-Type': contentType,
          'Cache-Control': 'public, max-age=31536000, immutable',
        });
        res.end(method === 'HEAD' ? undefined : body);
      } catch (err) {
        if (err && (err.code === 'ENOENT' || err.code === 'ENOTDIR')) {
          res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end('Not Found');
          return;
        }
        res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Internal Server Error');
      }
      return;
    }

    // 3. Static workspace files (preserves path.resolve(ROOT, ...) smoke check)
    const targetPath = resolveSafePath(resolvedRoot, pathname, 'index.html');
    if (targetPath === null) {
      res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Bad Request');
      return;
    }
    if (targetPath === false) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Forbidden');
      return;
    }

    try {
      const stat = await fs.stat(targetPath);
      const filePath = stat.isDirectory() ? path.join(targetPath, 'index.html') : targetPath;
      const ext = path.extname(filePath).toLowerCase();
      const contentType = MIME_TYPES[ext] || 'application/octet-stream';
      const body = await fs.readFile(filePath);

      res.writeHead(200, {
        'Content-Type': contentType,
        'Cache-Control': 'no-store',
      });
      res.end(method === 'HEAD' ? undefined : body);
    } catch (err) {
      if (err && (err.code === 'ENOENT' || err.code === 'ENOTDIR')) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Not Found');
        return;
      }

      res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Internal Server Error');
    }
  });

  server.on('close', () => {
    try {
      db.close();
    } catch {
      // Ignore if already closed
    }
  });

  return { server, db };
}

const isEntrypoint = process.argv[1] && path.resolve(process.argv[1]) === __filename;
if (isEntrypoint) {
  const { server } = createAppServer();
  server.listen(PORT, HOST, () => {
    console.log(`Puzzle Wall dev server running at http://localhost:${PORT}`);
    console.log(`Database folder: ${DEFAULT_DATA_DIR}`);
  });
}
