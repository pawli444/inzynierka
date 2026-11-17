/** Test-only static SPA server and remote browser, sharing the TLS proxy namespace. */
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { resolve, extname } from 'node:path';
import { spawn } from 'node:child_process';

const root = '/site';
const types: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
};
const server = createServer(async (req, res) => {
  try {
    const path = resolve(root, '.' + new URL(req.url ?? '/', 'http://localhost').pathname);
    if (!path.startsWith(root + '/') && path !== root) {
      res.writeHead(403).end();
      return;
    }
    let body: Buffer,
      extension = extname(path);
    try {
      body = await readFile(path);
    } catch {
      if (extension) {
        res.writeHead(404).end();
        return;
      }
      body = await readFile(root + '/index.html');
      extension = '.html';
    }
    res.setHeader('Content-Type', types[extension] ?? 'application/octet-stream');
    res.end(body);
  } catch {
    res.writeHead(500).end();
  }
});
server.listen(8081, '127.0.0.1');
const browser = spawn(
  process.execPath,
  [
    '/workspace/node_modules/playwright/cli.js',
    'run-server',
    '--host',
    '0.0.0.0',
    '--port',
    '3000',
    '--max-clients',
    '1',
  ],
  { stdio: 'inherit' },
);
browser.on('exit', (code) => server.close(() => process.exit(code ?? 1)));
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => browser.kill(signal));
