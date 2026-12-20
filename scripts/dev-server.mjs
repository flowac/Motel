import http from 'node:http';
import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { createSqliteD1Adapter } from './sqlite-d1-adapter.mjs';
import { onRequest } from '../functions/api/messages.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const PUBLIC_DIR = path.join(ROOT_DIR, 'public');
const MIGRATION_PATH = path.join(ROOT_DIR, 'migrations', '0001_init.sql');

const PORT = Number(process.env.PORT || 8789);
const HOST = process.env.HOST || '127.0.0.1';
const DB_PATH = process.env.DB_PATH || ':memory:';
const RATE_LIMIT_SALT =
  process.env.RATE_LIMIT_SALT || 'local-dev-salt-do-not-use-in-prod';

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webp': 'image/webp',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

const SECURITY_HEADERS = {
  'Content-Security-Policy':
    "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
};

const db = createSqliteD1Adapter(DB_PATH, MIGRATION_PATH);
const env = {
  DB: db,
  DEV_MODE: '1',
  RATE_LIMIT_SALT,
};

function readBodyBuffer(req, maxBytes = 65536) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error('BODY_OVER_CAP'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

async function handleApi(req, res, fullUrl) {
  const headers = new Headers();
  for (const [k, v] of Object.entries(req.headers)) {
    if (Array.isArray(v)) {
      headers.set(k, v.join(', '));
    } else if (v !== undefined) {
      headers.set(k, v);
    }
  }
  if (!headers.has('cf-connecting-ip') && !headers.has('x-forwarded-for')) {
    headers.set('x-forwarded-for', req.socket.remoteAddress || '127.0.0.1');
  }

  let body;
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    try {
      body = await readBodyBuffer(req);
    } catch {
      res.writeHead(413, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      });
      res.end(JSON.stringify({ error: 'Payload too large' }));
      return;
    }
  }

  const webReq = new Request(fullUrl, {
    method: req.method,
    headers,
    body,
  });

  const webRes = await onRequest({ request: webReq, env });
  const resHeaders = { ...SECURITY_HEADERS };
  webRes.headers.forEach((value, key) => {
    resHeaders[key] = value;
  });

  res.writeHead(webRes.status, resHeaders);
  if (webRes.status === 204 || req.method === 'HEAD') {
    res.end();
    return;
  }

  const buf = Buffer.from(await webRes.arrayBuffer());
  res.end(buf);
}

async function handleStatic(req, res, pathname) {
  const relPath = pathname === '/' ? '/index.html' : pathname;
  const decoded = decodeURIComponent(relPath);
  const target = path.resolve(PUBLIC_DIR, `.${decoded}`);

  if (!target.startsWith(PUBLIC_DIR + path.sep) && target !== PUBLIC_DIR) {
    res.writeHead(403, SECURITY_HEADERS);
    res.end('Forbidden');
    return;
  }

  try {
    const data = await readFile(target);
    const ext = path.extname(target).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';
    const cacheControl = pathname.startsWith('/assets/')
      ? 'public, max-age=31536000, immutable'
      : 'no-cache';

    res.writeHead(200, {
      ...SECURITY_HEADERS,
      'Content-Type': contentType,
      'Cache-Control': cacheControl,
    });
    res.end(data);
  } catch {
    res.writeHead(404, { ...SECURITY_HEADERS, 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not Found');
  }
}

const server = http.createServer(async (req, res) => {
  try {
    const urlObj = new URL(req.url || '/', `http://${HOST}:${PORT}`);
    if (urlObj.pathname === '/api/messages') {
      await handleApi(req, res, urlObj.toString());
      return;
    }
    await handleStatic(req, res, urlObj.pathname);
  } catch (err) {
    console.error('[dev-server] error:', err);
    res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ error: 'Internal server error' }));
  }
});

server.listen(PORT, HOST, () => {
  console.log(`Sunset Motel dev server running at http://${HOST}:${PORT} (db: ${DB_PATH})`);
});

process.on('SIGINT', () => {
  db.close();
  server.close(() => process.exit(0));
});
process.on('SIGTERM', () => {
  db.close();
  server.close(() => process.exit(0));
});
