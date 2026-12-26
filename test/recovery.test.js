import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { alive, plan, repo, root, SUM, temp, until } from './support/lab.js';

/** The real command-line program in its own process, so it can really be killed. */
async function app(t, data) {
  const child = spawn(process.execPath, [path.join(root, 'bin/parallel.js'), '--no-open', '--port', '0', '--data', data, '--pace', '0'], { stdio: ['ignore', 'pipe', 'pipe'] });
  t.after(() => { if (child.exitCode == null && child.signalCode == null) child.kill('SIGKILL'); });
  let out = '';
  child.stdout.on('data', (d) => { out += d; }); child.stderr.on('data', (d) => { out += d; });
  const exit = new Promise((r) => child.once('exit', (code, signal) => r({ code, signal })));
  await until('the program starts', () => /running at \S+/.test(out) || child.exitCode != null, 10000);
  const [, base, token] = out.match(/running at (http:\S+)\/#([\w-]+)/) ?? [];
  const api = async (p, body) => {
    const r = await fetch(`${base}/api${p}`, { method: body ? 'POST' : 'GET', headers: { authorization: `Bearer ${token}` }, body: body && JSON.stringify(body) });
    const j = await r.json();
    if (!r.ok) throw new Error(j.error);
    return j;
  };
  return { child, api, exit, output: () => out };
}
const puppets = (data) => fs.writeFileSync(path.join(data, 'workers.json'), JSON.stringify([{ id: 'puppet', argv: [process.execPath, path.join(root, 'test/support/puppet.js')] }]));
const strays = async (a, id) => (await a.api(`/missions/${id}`)).events.filter((e) => e.type === 'log' && e.data.text.startsWith('stray')).map((e) => Number(e.data.text.split(' ')[1]));

describe('interruptions', { concurrency: 2 }, () => {
  test('after the server is killed, leftovers are ended and work resumes from the last checkpoint', async (t) => {
    const data = temp(t, 'data'); puppets(data);
    const project = repo(t);
    const one = await app(t, data);
    const { mission } = await one.api('/missions', {
      project, goal: 'Make sum add', worker: 'puppet', consent: true,
      strategies: [plan('worker', [{ write: { first: '1' } }], [{ write: { half: 'written' }, stray: true, hang: true }], [{ write: { 'src/sum.js': SUM('a + b') } }, { done: true }])],
    });
    const [pid] = await until('the second turn hangs', async () => { const s = await strays(one, mission.id); return s.length && s; });
    const { universes: [before] } = await one.api(`/missions/${mission.id}`);
    assert.equal(before.checkpoints.length, 1);
    one.child.kill('SIGKILL');
    await one.exit;
    assert.ok(alive(pid), 'a hard kill leaves the worker running, which is what must be cleaned up');
    // End the worker too, so that nothing but the run marker ties the leftover to its mission.
    process.kill(Number(execFileSync('ps', ['-o', 'ppid=', '-p', String(pid)], { encoding: 'utf8' })), 'SIGKILL');
    assert.ok(alive(pid));

    const two = await app(t, data);
    await until('the leftover is gone', () => !alive(pid), 5000);
    const s = await two.api(`/missions/${mission.id}`);
    assert.equal(s.mission.status, 'held');
    assert.match(s.mission.reason, /interrupted\. 1 universe went back to the last checkpoint and leftover processes were ended/);
    const world = path.join(data, 'missions', mission.id, 'worlds', before.id, 'tree');
    assert.deepEqual([fs.existsSync(path.join(world, 'first')), fs.existsSync(path.join(world, 'half'))], [true, false]);
    assert.ok(s.events.find((e) => e.type === 'recovered').data.salvaged, 'the half-written file was kept aside');

    await two.api(`/missions/${mission.id}/release`, {});
    const after = await until('it finishes', async () => { const x = await two.api(`/missions/${mission.id}`); return x.mission.status === 'review' && x; });
    assert.equal(after.universes[0].checks.every((c) => c.status === 'passed'), true);
    two.child.kill('SIGTERM');
    assert.deepEqual(await two.exit, { code: 0, signal: null });
  });

  test('Ctrl+C ends every worker before the program exits', async (t) => {
    const data = temp(t, 'data'); puppets(data);
    const a = await app(t, data);
    const { mission } = await a.api('/missions', { project: repo(t), goal: 'x', worker: 'puppet', consent: true, strategies: ['a', 'b'].map((n) => plan(n, [{ stray: true, hang: true }])) });
    const pids = await until('both hang', async () => { const s = await strays(a, mission.id); return s.length === 2 && s; });
    const started = Date.now();
    a.child.kill('SIGINT');
    assert.equal((await a.exit).code, 0);
    assert.ok(Date.now() - started < 8000);
    await until('they are gone', () => pids.every((p) => !alive(p)), 3000);
    assert.equal(fs.existsSync(path.join(data, 'lock')), false);
  });

  test('two servers cannot share a data directory, but a stale lock is taken over', async (t) => {
    const data = temp(t, 'data');
    const one = await app(t, data);
    const two = await app(t, data);
    assert.equal((await two.exit).code, 1);
    assert.match(two.output(), /already running with this data directory/);
    one.child.kill('SIGKILL');
    await one.exit;
    const three = await app(t, data);
    assert.equal((await three.api('/state')).missions.length, 0);
  });

  test('bad arguments explain themselves', async () => {
    const run = (...args) => new Promise((r) => { const c = spawn(process.execPath, [path.join(root, 'bin/parallel.js'), ...args]); let o = ''; c.stdout.on('data', (d) => { o += d; }); c.stderr.on('data', (d) => { o += d; }); c.on('exit', (code) => r([code, o])); });
    const [help, wrong, port, doctor] = await Promise.all([run('--help'), run('explode'), run('--port', 'x'), run('doctor')]);
    assert.equal(help[0], 0); assert.match(help[1], /parallel demo/);
    assert.equal(wrong[0], 2); assert.match(wrong[1], /Unknown command "explode"/);
    assert.equal(port[0], 2); assert.match(port[1], /--port must be between/);
    assert.equal(doctor[0], 0); assert.match(doctor[1], /Sandbox/);
  });
});
