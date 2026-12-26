import assert from 'node:assert/strict';
import http from 'node:http';
import { describe, test } from 'node:test';
import { Engine } from '../src/engine.js';
import { serve } from '../src/server.js';
import { temp } from './support/lab.js';

async function start(t, port = 0) {
  const engine = await new Engine({ dataDir: temp(t, 'data') }).start();
  const s = await serve(engine, { port });
  t.after(async () => { await s.close(); await engine.stopAll(); });
  // node:http, because fetch refuses to forge Host and Origin.
  const ask = (path, { method = 'GET', headers = {}, body, auth = true } = {}) => new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port: s.port, path, method, headers: { host: `127.0.0.1:${s.port}`, ...(auth && { authorization: `Bearer ${s.token}` }), ...headers } }, (res) => {
      let text = ''; res.on('data', (d) => { text += d; }); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text }));
    });
    r.on('error', reject); r.end(body);
  });
  return { ...s, engine, ask };
}

describe('the local server', () => {
  test('answers only with the right token, host and origin', async (t) => {
    const s = await start(t);
    assert.equal((await s.ask('/api/state')).status, 200);
    assert.equal((await s.ask('/api/state', { auth: false })).status, 401);
    assert.equal((await s.ask('/api/state', { headers: { authorization: 'Bearer wrong' } })).status, 401);
    assert.equal((await s.ask('/api/stream', { auth: false })).status, 401);
    assert.equal((await s.ask('/api/state', { headers: { host: 'evil.example' } })).status, 403, 'DNS rebinding');
    assert.equal((await s.ask('/api/demo', { method: 'POST', headers: { origin: 'https://evil.example' } })).status, 403);
    assert.equal((await s.ask('/api/demo', { method: 'POST', headers: { origin: 'http://127.0.0.1:43100' } })).status, 403, 'a previewed app is a foreign site too');
    assert.equal(s.engine.missions.size, 0);
    assert.ok(!(await s.ask('/', { auth: false })).text.includes(s.token));
  });

  test('serves only its own files, with a strict content policy', async (t) => {
    const s = await start(t);
    const home = await s.ask('/', { auth: false });
    assert.equal(home.status, 200);
    assert.match(home.headers['content-security-policy'], /default-src 'none'; script-src 'self'/);
    for (const p of ['/../package.json', '/%2e%2e/package.json', '/js/../../package.json', '//etc/passwd', '/js', '/nope']) assert.equal((await s.ask(p, { auth: false })).status, 404, p);
  });

  test('turns mistakes into clear answers', async (t) => {
    const s = await start(t);
    const post = (p, body) => s.ask(p, { method: 'POST', body });
    assert.deepEqual([(await post('/api/missions', '{bad')).status, (await post('/api/missions', '{}')).status], [400, 400]);
    assert.match((await post('/api/missions', '{}')).text, /Describe the goal first/);
    assert.equal((await s.ask('/api/missions/m_none')).status, 404);
    assert.equal((await s.ask('/api/nothing')).status, 404);
    assert.equal((await post('/api/missions', 'x'.repeat(9 * 1024 * 1024))).status, 413);
    assert.equal((await post('/api/missions/m_none/answer', '{"question":"q","choice":"x"}')).status, 404);
    assert.match((await post('/api/inspect', '{"path":"/definitely/not/here"}')).text, /There is no folder/);
  });

  test('takes the next port when its own is busy', async (t) => {
    const one = await start(t);
    const two = await start(t, one.port);
    assert.notEqual(two.port, one.port);
    assert.ok(two.port > one.port && two.port <= one.port + 20);
  });
});
