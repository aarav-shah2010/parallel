import { createReadStream, existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { settle } from './src/settle.js';
import { trip } from './src/trip.js';

const root = fileURLToPath(new URL('./public', import.meta.url));
const types = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml' };
const json = (res, status, body) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));

createServer(async (req, res) => {
  const { pathname } = new URL(req.url, 'http://localhost');
  if (pathname === '/api/trip') return json(res, 200, trip);
  if (pathname === '/api/settle' && req.method === 'POST') {
    let body = '';
    for await (const chunk of req) body += chunk;
    try {
      const { people, expenses } = JSON.parse(body);
      return json(res, 200, { payments: settle(people, expenses) });
    } catch (error) {
      return json(res, 400, { error: error.message });
    }
  }
  const file = join(root, normalize(pathname === '/' ? '/index.html' : pathname));
  if (!file.startsWith(root) || !existsSync(file)) return json(res, 404, { error: 'Not found' });
  res.writeHead(200, { 'content-type': types[extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-store' });
  createReadStream(file).pipe(res);
}).listen(Number(process.env.PORT ?? 3000), process.env.HOST ?? '127.0.0.1');
