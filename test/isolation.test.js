import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { describe, test } from 'node:test';
import { PortPool } from '../src/ports.js';
import { detectSandbox } from '../src/sandbox.js';
import { alive, lab, plan, PROJECT, until } from './support/lab.js';

const box = detectSandbox();
const skip = box.enforced ? false : 'this machine has no supported sandbox';
const DONE = { done: true };
const only = (extra) => ({ 'parallel.json': JSON.stringify({ ...JSON.parse(PROJECT['parallel.json']), checks: [], ...extra }) });

describe('isolation', { concurrency: 4 }, () => {
  test('a worker can write in its own world and nowhere else', { skip }, async (t) => {
    const L = await lab(t, { files: only() });
    const home = path.join(os.homedir(), `.parallel-probe-${process.pid}`);
    t.after(() => fs.rmSync(home, { force: true }));
    const m = await L.launch([plan('prober', [{ wait: 300 }, { tryWrite: 'mine' }, { tryWrite: path.join(L.project, 'src/sum.js') }, { tryWrite: path.join(L.project, '.git/config') }, { tryWrite: path.join(L.data, 'parallel.db') }, { tryWrite: home }, DONE]), plan('victim', [DONE])]);
    const [a, b] = [L.of(m, 'A'), L.of(m, 'B')];
    await L.settled(m);
    assert.deepEqual(L.logs(a).filter((l) => l.startsWith('write')).map((l) => l.split(' ')[1]), ['ok', 'blocked', 'blocked', 'blocked', 'blocked']);
    assert.equal(fs.existsSync(home), false);
    assert.equal(b.checkpoints.length, 0);
  });

  test('a worker cannot read the other universes, the database or credential folders', { skip }, async (t) => {
    const L = await lab(t, { files: only() });
    const secret = ['.ssh', '.aws', '.codex', '.claude', '.config/gh'].map((d) => path.join(os.homedir(), d)).find((d) => fs.existsSync(d));
    const m = await L.launch([plan('author', [{ write: { design: 'private' } }, DONE]), plan('peeker', [{ say: 'hi' }], [{ say: 'ready' }, DONE])], { concurrency: 1 });
    await L.settled(m);
    const [a, b] = [L.of(m, 'A'), L.of(m, 'B')];
    const { wrapCommand } = await import('../src/sandbox.js');
    const { spawnSync } = await import('node:child_process');
    const world = L.engine.dir(m, 'worlds', b.id);
    const run = (cmd) => { const [bin, ...args] = wrapCommand(['/bin/sh', '-c', cmd], { writable: [world], hidden: [L.data, L.project] }); return spawnSync(bin, args, { cwd: path.join(world, 'tree'), encoding: 'utf8' }); };
    assert.equal(fs.readFileSync(path.join(L.engine.tree(a), 'design'), 'utf8'), 'private');
    assert.notEqual(run(`cat '${path.join(L.engine.tree(a), 'design')}'`).status, 0);
    assert.notEqual(run(`cat '${path.join(L.data, 'parallel.db')}'`).status, 0);
    if (secret) assert.notEqual(run(`ls '${secret}'`).status, 0);
    assert.equal(run('cat src/sum.js').status, 0);
  });

  test('checks can reach this computer but not the internet', { skip: skip || (!box.network && 'the sandbox cannot restrict the network here') }, async (t) => {
    const server = http.createServer((_, r) => r.end('hi')).listen(0, '127.0.0.1');
    await new Promise((r) => server.once('listening', r));
    t.after(() => server.close());
    const probe = (url) => `node -e "fetch('${url}', { signal: AbortSignal.timeout(3000) }).then(() => console.log('reached'), (e) => { console.log(e.cause?.code); process.exit(1); })"`;
    // 192.0.2.1 is reserved for documentation, so nothing is contacted even if the block fails.
    const L = await lab(t, { files: only({ checks: [{ name: 'local', cmd: probe(`http://127.0.0.1:${server.address().port}`) }, { name: 'outside', cmd: probe('http://192.0.2.1') }] }) });
    const m = await L.launch([plan('any', [{ write: { x: '1' } }, DONE])], { maxTurns: 1 });
    await L.settled(m);
    const [local, outside] = L.of(m, 'A').checks;
    assert.equal(local.status, 'passed');
    assert.equal(outside.status, 'failed');
    assert.match(outside.tail.join(' '), /EPERM/, 'refused by the sandbox, not by a timeout');
  });

  test('workers get an allowlisted environment, and passed secrets never reach the log', async (t) => {
    process.env.PARALLEL_TEST_PRIVATE = 'do-not-leak-this';
    process.env.PARALLEL_TEST_KEY = 'hunter2-hunter2';
    t.after(() => { delete process.env.PARALLEL_TEST_PRIVATE; delete process.env.PARALLEL_TEST_KEY; });
    const L = await lab(t, { files: only(), worker: { passEnv: ['PARALLEL_TEST_KEY'] } });
    const m = await L.launch([plan('env', [{ env: true, show: 'PARALLEL_TEST_KEY' }, { say: 'token sk-abcdefghijklmnopqrstuv end' }, DONE])]);
    await L.settled(m);
    const logs = L.logs(L.of(m, 'A'));
    assert.match(logs.join('\n'), /PARALLEL_TEST_KEY/);
    assert.doesNotMatch(logs.join('\n'), /PARALLEL_TEST_PRIVATE/);
    assert.ok(logs.includes('[redacted]'));
    assert.ok(logs.includes('token [redacted] end'));
    assert.equal(fs.readFileSync(path.join(L.data, 'parallel.db')).includes('hunter2-hunter2'), false);
  });

  test('the memory limit is enforced', async (t) => {
    const L = await lab(t, { files: only({ limits: { memoryMb: 250 } }) });
    const m = await L.launch([plan('hungry', [{ eat: 400 }], [DONE])]);
    await L.settled(m, 30000);
    assert.match(L.events.find((e) => e.type === 'crash').data.why, /memory limit of 250 MB/);
  });

  test('time and output limits are enforced', async (t) => {
    const L = await lab(t, { files: only({ limits: { turnSeconds: 2, outputKb: 64 } }) });
    const m = await L.launch([plan('endless', [{ hang: true }], [DONE]), plan('chatty', [{ flood: 300 }, DONE])]);
    await L.settled(m, 30000);
    assert.match(L.events.find((e) => e.type === 'crash' && e.universe === L.of(m, 'A').id).data.why, /time limit of 2 s/);
    const chatty = L.logs(L.of(m, 'B'));
    assert.match(chatty.at(-1), /output limit of 64 KB reached/);
    assert.ok(chatty.length < 80);
  });

  test('a detached process a worker leaves behind is ended with it', async (t) => {
    const L = await lab(t, { files: only() });
    const m = await L.launch([plan('litterer', [{ stray: true, write: { x: '1' } }, { wait: 1300 }, DONE])]);
    const pid = await until('the stray exists', () => Number(L.logs(L.of(m, 'A')).find((l) => l.startsWith('stray'))?.split(' ')[1]));
    await L.settled(m);
    await until('the stray is gone', () => !alive(pid), 5000);
  });
});

describe('ports and previews', { concurrency: 4 }, () => {
  const server = "import http from 'node:http';\nhttp.createServer((q, r) => r.end('universe ' + process.cwd())).listen(process.env.PORT, '127.0.0.1');\n";
  const preview = (cmd) => ({ ...only({ preview: { cmd } }), 'server.js': server });

  test('the pool skips ports that are in use and never leases one twice', async (t) => {
    const busy = net.createServer().listen(0, '127.0.0.1');
    await new Promise((r) => busy.once('listening', r));
    t.after(() => busy.close());
    const from = busy.address().port;
    const pool = new PortPool(from, from + 30);
    pool.next = from;
    const got = await Promise.all(Array.from({ length: 12 }, (_, i) => pool.lease(i)));
    assert.equal(new Set(got).size, 12);
    assert.ok(!got.includes(from));
  });

  test('every universe serves its own app on its own port', async (t) => {
    const L = await lab(t, { files: preview('node server.js') });
    const m = await L.launch(['a', 'b', 'c'].map((n) => plan(n, [{ write: { [n]: '1' } }, DONE])));
    await L.settled(m);
    const us = L.engine.explorers(m);
    await until('all previews are up', () => us.every((u) => u.preview?.status === 'live'));
    assert.equal(new Set(us.map((u) => u.preview.port)).size, 3);
    for (const u of us) assert.match(await (await fetch(u.preview.url)).text(), new RegExp(u.id));
    const { url } = us[0].preview;
    await L.engine.stopPreview(us[0].id);
    await until('it is down', () => us[0].preview.status === 'down');
    await assert.rejects(fetch(url));
  });

  test('a port that is taken between the lease and the start is replaced', async (t) => {
    const L = await lab(t, { files: preview('node server.js') });
    const lease = L.engine.ports.lease.bind(L.engine.ports);
    const thieves = [];
    t.after(() => thieves.forEach((s) => s.close()));
    L.engine.ports.lease = async (id) => {
      for (;;) {
        const port = await lease(id);
        if (thieves.length) return port;
        const s = http.createServer((q, r) => r.end('not the project')).listen(port, '127.0.0.1');
        if (await new Promise((r) => { s.once('listening', () => r(true)); s.once('error', () => r(false)); })) { thieves.push(s); return port; } // else another test took it first
      }
    };
    const m = await L.launch([plan('a', [{ write: { x: '1' } }, DONE])]);
    const a = L.of(m, 'A');
    await until('the preview is up', () => a.preview?.status === 'live');
    assert.notEqual(a.preview.port, thieves[0].address().port);
    assert.ok(L.logs(a).some((l) => /was taken by another program/.test(l)));
  });

  test('a preview that dies says why', async (t) => {
    const L = await lab(t, { files: { ...preview('node server.js'), 'server.js': "throw new Error('no database');" } });
    const m = await L.launch([plan('a', [{ write: { x: '1' } }, DONE])]);
    await L.settled(m);
    const a = L.of(m, 'A');
    await until('it failed', () => a.preview?.status === 'failed');
    await assert.rejects(L.engine.startPreview(a.id), /The preview did not start/);
    assert.equal(a.status, 'done', 'a broken preview does not fail the universe');
  });
});
