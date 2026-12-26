import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { alive, lab, plan, PROJECT, rejects, sh, SUM, until } from './support/lab.js';

const good = { write: { 'src/sum.js': SUM('a + b') } };
const DONE = { done: true };

describe('running universes', { concurrency: 4 }, () => {
  test('a failed build is reported to the worker, which can fix it on its next turn', async (t) => {
    const L = await lab(t);
    const m = await L.launch([plan('fixer', [{ write: { 'src/sum.js': 'export const sum = (' } }], [good, DONE])]);
    await L.settled(m);
    const a = L.of(m, 'A');
    assert.deepEqual(a.scores.map((s) => s === 1), [false, true]);
    assert.equal(a.checkpoints[0].checks[0].status, 'failed');
    assert.equal(a.checkpoints[0].checks[1].status, 'skipped', 'tests are pointless when the build fails');
    assert.match(L.prompts(a)[1], /The last checks failed:\nbuild: /);
    assert.equal(a.status, 'done');
  });

  test('a crash keeps partial work aside, goes back to the last checkpoint and retries', async (t) => {
    const L = await lab(t);
    const m = await L.launch([plan('crasher', [good], [{ write: { 'src/sum.js': 'half a li' }, kill: true }], [{ write: { 'src/sum.js': SUM('a + b', 'a * 2') } }, DONE])]);
    await L.settled(m);
    const a = L.of(m, 'A');
    const crash = L.events.find((e) => e.type === 'crash');
    assert.match(crash.data.why, /SIGKILL/);
    assert.equal(sh(L.engine.hub(m), `git show ${crash.data.salvaged}:src/sum.js`), 'half a li');
    assert.equal(a.status, 'done');
    assert.equal(a.attempt, 0);
    assert.equal(sh(L.engine.hub(m), `git show ${a.checkpoints.at(-1).sha}:src/sum.js`), SUM('a + b', 'a * 2').trim());
  });

  test('a worker that always crashes is given up on after three attempts, and the others go on', async (t) => {
    const L = await lab(t);
    const boom = [{ exit: 3 }];
    const m = await L.launch([plan('broken', boom, boom, boom, boom), plan('fine', [good, DONE])], { budget: { turns: 20 } });
    await L.settled(m);
    assert.equal(L.of(m, 'A').status, 'failed');
    assert.match(L.of(m, 'A').reason, /Exited with code 3.*Gave up after 3/);
    assert.equal(L.events.filter((e) => e.type === 'crash').length, 3);
    assert.equal(L.of(m, 'B').status, 'done');
    assert.equal(m.status, 'review');
  });

  test('a rate limit holds the mission instead of retrying', async (t) => {
    const L = await lab(t);
    const m = await L.launch([plan('limited', [{ err: 'Error: 429 Too Many Requests', exit: 1 }], [good, DONE])]);
    await L.settled(m);
    assert.equal(m.status, 'held');
    assert.match(m.reason, /Puppet needs your attention/);
    assert.equal(L.events.filter((e) => e.type === 'turn').length, 1);
    await L.engine.releaseMission(m.id);
    await until('it finishes after being released', () => m.status === 'review');
    assert.equal(L.of(m, 'A').status, 'done');
  });

  test('the turn budget is never exceeded, even with everything running at once', async (t) => {
    const L = await lab(t);
    const busy = (n) => plan(`busy ${n}`, ...Array.from({ length: 6 }, (_, i) => [{ write: { [`f${n}-${i}`]: 'x' } }]));
    const m = await L.launch([busy(1), busy(2), busy(3), busy(4), busy(5)], { concurrency: 5, maxTurns: 6, budget: { turns: 7 } });
    await L.settled(m, 40000);
    assert.equal(m.spent.turns, 7);
    assert.equal(L.events.filter((e) => e.type === 'turn').length, 7);
    const started = L.engine.explorers(m).filter((u) => u.turn > 0);
    assert.ok(started.length >= 2 && started.length <= 3, `${started.length} started, but 7 turns cannot carry more than two or three`);
    assert.match(L.engine.explorers(m).find((u) => !u.turn).reason, /Never started, so that others could finish/);
    // An even split has no such restraint, so here only the reservation of running turns holds the line.
    const even = await L.launch([busy(1), busy(2), busy(3), busy(4), busy(5)], { concurrency: 5, maxTurns: 6, budget: { turns: 7 }, allocator: 'even' });
    await L.settled(even, 40000);
    assert.equal(even.spent.turns, 7);
  });

  test('raising the budget continues universes that were cut short', async (t) => {
    const L = await lab(t);
    const m = await L.launch([plan('slow', [{ write: { x: '1' } }], [good, DONE])], { budget: { turns: 1 } });
    await L.settled(m);
    assert.equal(L.of(m, 'A').turn, 1);
    assert.match(L.of(m, 'A').reason, /budget is spent/);
    assert.throws(() => L.engine.setBudget(m.id, { turns: 0 }), /cannot be lower/);
    L.engine.setBudget(m.id, { turns: 3 });
    await until('it runs again', () => m.status === 'review' && L.of(m, 'A').turn === 2);
  });

  test('more work than the budget allows needs an explicit yes', async (t) => {
    const L = await lab(t);
    const m = await L.launch([plan('one', [good, DONE], [{ write: { note: 'x' } }, DONE])], { budget: { turns: 1 } });
    await L.settled(m);
    const a = L.of(m, 'A');
    const e = await rejects(L.engine.redirect(a.id, 'more'), /more turn/, 409);
    assert.equal(e.detail.needTurns, 2);
    await rejects(L.engine.branch(a.id, { brief: 'other way' }), /more turn/, 409);
    assert.equal(m.budget.turns, 1);
    assert.equal(L.engine.explorers(m).length, 1);
    assert.deepEqual(a.inbox, []);
    await L.engine.redirect(a.id, 'more', { extend: true });
    await until('the extra turn is done', () => m.status === 'review' && a.turn >= 2);
    assert.ok(m.spent.turns <= m.budget.turns);
  });

  test('a worker that says it is done and changes nothing gets no more turns', async (t) => {
    const L = await lab(t);
    const m = await L.launch([plan('stuck', [{ write: { 'src/sum.js': 'export const sum = (' } }], [DONE], [DONE], [DONE])]);
    await L.settled(m);
    assert.equal(L.of(m, 'A').turn, 2);
    assert.match(L.of(m, 'A').reason, /checks fail/);
  });

  test('pause freezes the process where it is, and resume continues the same turn', async (t) => {
    const L = await lab(t);
    const m = await L.launch([plan('ticker', [{ ticks: 40 }, good, DONE])]);
    const a = L.of(m, 'A');
    const ticks = path.join(L.engine.tree(a), 'ticks.txt');
    const count = () => (fs.existsSync(ticks) ? fs.statSync(ticks).size : 0);
    await until('it starts ticking', () => count() > 3);
    await L.engine.pause(a.id);
    const frozen = count();
    await new Promise((r) => setTimeout(r, 400));
    assert.ok(count() - frozen <= 1, `kept going while paused: ${frozen} to ${count()}`);
    assert.equal(a.status, 'paused');
    await L.engine.resume(a.id);
    await L.settled(m);
    assert.equal(fs.statSync(ticks).size, 40);
    assert.equal(L.events.filter((e) => e.type === 'turn').length, 1);
  });

  test('stop ends the whole process family and keeps the work', async (t) => {
    const L = await lab(t);
    const m = await L.launch([plan('parent', [good, { stray: true, hang: true }])]);
    const a = L.of(m, 'A');
    const pid = await until('the child exists', () => Number(L.logs(a).find((l) => l.startsWith('stray'))?.split(' ')[1]));
    assert.ok(alive(pid));
    await L.engine.stop(a.id);
    await until('it stops', () => a.status === 'stopped');
    await until('its detached child is gone too', () => !alive(pid), 4000);
    assert.equal(a.checkpoints.length, 1);
  });

  test('redirect interrupts, saves a checkpoint and delivers the new direction', async (t) => {
    const L = await lab(t);
    const m = await L.launch([plan('steered', [{ write: { draft: '1' }, hang: true }], [good, DONE])]);
    const a = L.of(m, 'A');
    await until('it is working', () => a.stats.files.length > 0);
    await L.engine.redirect(a.id, 'Use the plus operator');
    await L.settled(m);
    assert.equal(a.checkpoints[0].label, 'Before new direction');
    assert.match(L.prompts(a)[1], /New direction from the user, which takes priority:\nUse the plus operator/);
  });

  test('a branch starts from the exact checkpoint and leaves its parent alone', async (t) => {
    const L = await lab(t);
    const m = await L.launch([plan('trunk', [{ write: { one: '1' } }], [{ write: { two: '2' } }, DONE])], { budget: { turns: 9 } });
    await L.settled(m);
    const a = L.of(m, 'A');
    const head = a.checkpoints.at(-1).sha;
    const b = await L.engine.branch(a.id, { checkpoint: 1, name: 'fork' });
    await until('the branch is prepared', () => b.prepared);
    assert.equal(sh(L.engine.hub(m), `git ls-tree -r --name-only ${b.parent.sha}`).includes('two'), false);
    assert.ok(fs.existsSync(path.join(L.engine.tree(b), 'one')));
    await L.settled(m);
    assert.equal(a.checkpoints.at(-1).sha, head);
  });

  test('facts travel between universes, code does not', async (t) => {
    const L = await lab(t);
    const m = await L.launch([
      plan('finder', [good, { say: 'PARALLEL:DISCOVERY The input can be empty.' }, { say: 'PARALLEL:DISCOVERY use const f = (a) => a + 1;' }, DONE]),
      plan('listener', [{ wait: 700, write: { x: '1' } }], [good, DONE]),
    ]);
    await L.settled(m);
    const heard = L.prompts(L.of(m, 'B')).join('\n'); // in its first or second turn, depending on who started sooner
    assert.match(heard, /The input can be empty/);
    assert.doesNotMatch(heard, /const f/);
  });

  test('a failing setup command stops that universe with a clear reason', async (t) => {
    const L = await lab(t, { files: { 'parallel.json': JSON.stringify({ ...JSON.parse(PROJECT['parallel.json']), setup: 'echo no such package; exit 7' }) } });
    const m = await L.launch([plan('any', [good])]);
    await L.settled(m);
    assert.match(L.of(m, 'A').reason, /Setup failed: exit code 7.*no such package/);
  });

  test('missions that cannot work are refused up front', async (t) => {
    const L = await lab(t);
    const s = [plan('any', [good])];
    await rejects(L.launch(s, { consent: false }), /Confirm that PARALLEL may run Puppet/);
    await rejects(L.launch(s, { goal: ' ' }), /Describe the goal/);
    await rejects(L.launch([]), /between 1 and 10/);
    await rejects(L.launch(s, { project: '/' }), /not a Git repository/);
    await rejects(L.launch(s, { project: 'relative' }), /full path/);
    await rejects(L.launch(s, { worker: 'nobody' }), /no worker called/);
    await rejects(L.launch([{ name: 'x', brief: 'y' }], { worker: 'simulated' }).then((m) => L.settled(m).then(() => { throw new Error(L.of(m, 'A').reason); })), /only know the bundled demo/);
  });
});
