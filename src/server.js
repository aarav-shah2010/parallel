import { randomBytes, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEMO_STRATEGIES } from '../demo/playbooks.js';
import { createDemoProject, demoMission } from './demo.js';
import { UserError } from './util.js';

const webRoot = fileURLToPath(new URL('../web', import.meta.url));
const SHARED = { '/js/wire.js': fileURLToPath(new URL('probe/wire.js', import.meta.url)) }; // the one engine file the page needs too
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8' };
const HEADERS = {
  'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'cache-control': 'no-store',
  'content-security-policy': "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; font-src 'self'; frame-src http://127.0.0.1:* http://localhost:*; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
};

/**
 * Local HTTP API. It binds to 127.0.0.1 only, needs a random token on every API call, and rejects
 * foreign Host and Origin headers, so neither websites nor the previewed apps can drive it.
 */
export async function serve(engine, { port = 4141, token = randomBytes(24).toString('base64url') } = {}) {
  const streams = new Set();
  const push = (kind) => (data) => { const line = `${JSON.stringify({ kind, data })}\n`; for (const s of streams) s.write(line); };
  for (const kind of ['event', 'universe', 'mission', 'usage', 'deleted']) engine.on(kind, push(kind));

  const routes = [
    ['GET', '/api/state', async () => ({
      missions: [...engine.missions.values()].map(({ exam, ...m }) => m).reverse(), workers: await engine.listWorkers(),
      sandbox: (await import('./sandbox.js')).detectSandbox(), stances: engine.propose({ count: 10 }), demo: DEMO_STRATEGIES.map((x) => x.name),
    })],
    ['POST', '/api/inspect', ({ body }) => engine.inspect(String(body.path ?? '').trim())],
    ['POST', '/api/strategies', ({ body }) => ({ strategies: engine.propose(body), recall: engine.recall(body.goal ?? '') })],
    ['POST', '/api/missions', ({ body }) => engine.createMission(body)],
    ['POST', '/api/demo', async () => engine.createMission(await demoMission(engine.dataDir))],
    ['POST', '/api/demo/project', async () => ({ path: await createDemoProject(engine.dataDir) })],
    ['GET', '/api/missions/:id', ({ id }) => ({ ...engine.snapshot(id), events: engine.store.events(id) })],
    ['DELETE', '/api/missions/:id', ({ id }) => engine.deleteMission(id)],
    ['POST', '/api/missions/:id/hold', ({ id }) => engine.holdMission(id)],
    ['POST', '/api/missions/:id/release', ({ id }) => engine.releaseMission(id)],
    ['POST', '/api/missions/:id/budget', ({ id, body }) => engine.setBudget(id, body)],
    ['POST', '/api/missions/:id/exam', async ({ id }) => { await engine.examine(id); }],
    ['POST', '/api/missions/:id/rule', ({ id, body }) => engine.rule(id, body.ids ?? [], body.ruling ?? null)],
    ['POST', '/api/missions/:id/answer', ({ id, body }) => engine.answer(id, body.question, body.choice ?? null)],
    ['POST', '/api/missions/:id/weights', ({ id, body }) => engine.setWeights(id, body)],
    ['POST', '/api/missions/:id/star', ({ id, body }) => engine.setStar(id, body.universe)],
    ['POST', '/api/missions/:id/suggestion', ({ id, body }) => engine.answerSuggestion(id, body.suggestion, body.accept === true)],
    ['GET', '/api/missions/:id/fusion', ({ id }) => engine.fusionOptions(id)],
    ['POST', '/api/missions/:id/fusion/suggest', ({ id, body }) => engine.suggestFusion(id, body.owners)],
    ['POST', '/api/missions/:id/fusion/preview', ({ id, body }) => engine.previewFusion(id, body.picks)],
    ['POST', '/api/missions/:id/fusion/graft', ({ id, body }) => engine.graft(id, body.picks)],
    ['POST', '/api/missions/:id/fusion', ({ id, body }) => engine.fuse(id, body.picks, { keepAnswers: body.keepAnswers !== false })],
    ['POST', '/api/missions/:id/approve', ({ id, body }) => engine.approve(id, body.universe, body)],
    ['POST', '/api/universes/:id/pause', ({ id }) => engine.pause(id)],
    ['POST', '/api/universes/:id/resume', ({ id }) => engine.resume(id)],
    ['POST', '/api/universes/:id/stop', ({ id }) => engine.stop(id)],
    ['POST', '/api/universes/:id/redirect', ({ id, body }) => engine.redirect(id, body.message, body)],
    ['POST', '/api/universes/:id/branch', ({ id, body }) => engine.branch(id, body)],
    ['POST', '/api/universes/:id/preview', ({ id, body }) => (body.stop ? engine.stopPreview(id) : engine.startPreview(id))],
    ['GET', '/api/universes/:id/diff', ({ id, query }) => engine.diff(id, { from: query.get('from') ?? undefined, to: query.get('to') ?? undefined, path: query.get('path') ?? undefined })],
    ['GET', '/api/universes/:id/file', async ({ id, query }) => ({ content: await engine.file(id, query.get('path') ?? '', query.get('checkpoint')) })],
  ].map(([method, pattern, handler]) => ({ method, re: new RegExp(`^${pattern.replace(':id', '([\\w-]+)')}$`), handler }));

  const same = (a) => { const x = Buffer.from(String(a)); const y = Buffer.from(token); return x.length === y.length && timingSafeEqual(x, y); };
  const send = (res, status, body) => res.writeHead(status, { ...HEADERS, 'content-type': 'application/json' }).end(JSON.stringify(body ?? {}));

  let origins = [];
  const server = http.createServer(async (req, res) => {
    try {
      const host = req.headers.host ?? '';
      if (!origins.includes(`http://${host}`)) return send(res, 403, { error: 'Open PARALLEL at the address it printed.' });
      if (req.headers.origin && !origins.includes(req.headers.origin)) return send(res, 403, { error: 'Requests from other sites are not allowed.' });
      const url = new URL(req.url, `http://${host}`);
      if (!url.pathname.startsWith('/api/')) return serveFile(url.pathname, res);
      if (!same((req.headers.authorization ?? '').replace(/^Bearer /, ''))) return send(res, 401, { error: 'This window has no access.', hint: 'Open the full address that PARALLEL printed in the terminal, including the part after #.' });
      if (url.pathname === '/api/stream') {
        res.writeHead(200, { ...HEADERS, 'content-type': 'application/x-ndjson' });
        res.write('{"kind":"hello"}\n');
        streams.add(res);
        const beat = setInterval(() => res.write('{"kind":"beat"}\n'), 15000);
        res.on('close', () => { clearInterval(beat); streams.delete(res); });
        return;
      }
      for (const r of routes) {
        const m = r.method === req.method && url.pathname.match(r.re);
        if (!m) continue;
        const body = req.method === 'POST' ? await readJson(req) : {};
        return send(res, 200, await r.handler({ id: m[1], body, query: url.searchParams }));
      }
      return send(res, 404, { error: 'There is nothing at this address.' });
    } catch (e) {
      if (res.headersSent) return res.end();
      if (e instanceof UserError) return send(res, e.status, { error: e.message, hint: e.hint, ...e.detail });
      console.error(e);
      return send(res, 500, { error: e.message });
    }
  });

  function serveFile(name, res) {
    const file = SHARED[name] ?? path.join(webRoot, path.normalize(name === '/' ? '/index.html' : name));
    if (!(name in SHARED) && !file.startsWith(webRoot + path.sep) || !fs.statSync(file, { throwIfNoEntry: false })?.isFile()) return send(res, 404, { error: 'Not found' });
    res.writeHead(200, { ...HEADERS, 'content-type': TYPES[path.extname(file)] ?? 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  }

  await new Promise((resolve, reject) => {
    let tries = 0;
    server.on('error', (e) => { if (e.code === 'EADDRINUSE' && port && tries++ < 20) server.listen(port + tries, '127.0.0.1'); else reject(e); });
    server.listen(port, '127.0.0.1', resolve);
  });
  const at = server.address().port;
  origins = [`http://127.0.0.1:${at}`, `http://localhost:${at}`];
  return {
    port: at, token, url: `http://127.0.0.1:${at}/#${token}`,
    close: () => new Promise((r) => { for (const s of streams) s.end(); server.close(() => r()); server.closeAllConnections(); }),
  };
}

const MAX_BODY = 8 * 1024 * 1024;
async function readJson(req) {
  const chunks = [];
  let size = 0;
  // Read to the end even when it is too much, or the connection breaks before the answer arrives.
  for await (const c of req) { size += c.length; if (size <= MAX_BODY) chunks.push(c); }
  if (size > MAX_BODY) throw new UserError('That request is too large.', { status: 413 });
  if (!size) return {};
  try { return JSON.parse(Buffer.concat(chunks).toString()); } catch { throw new UserError('The request was not valid JSON.'); }
}
