import assert from 'node:assert/strict';
import { test } from 'node:test';
import { demoMission } from '../src/demo.js';
import { Engine } from '../src/engine.js';
import { sh, temp, until } from './support/lab.js';

test('the bundled demo, from six universes to one approved branch', async (t) => {
  const engine = await new Engine({ dataDir: temp(t, 'data'), pace: 0, seed: 1 }).start();
  t.after(() => engine.stopAll());
  const events = []; engine.on('event', (e) => events.push(e));
  const { mission: m } = await engine.createMission(await demoMission(engine.dataDir));
  assert.equal(m.worker.simulated, true);
  await until('it is ready for review', () => m.status === 'review', 90000);
  const of = (l) => engine.explorers(m).find((u) => u.letter === l);
  const us = engine.explorers(m);

  assert.ok(us.every((u) => u.status === 'done' && u.checks.every((c) => c.status === 'passed')), 'every universe passes its own checks');
  assert.equal(of('B').checkpoints[0].checks[0].status, 'failed', 'B starts with a failed build');
  assert.ok(events.some((e) => e.type === 'crash' && e.universe === of('F').id), 'F crashes and recovers');
  assert.ok(events.some((e) => e.type === 'duplicate'), 'A and E turn out to be the same idea');
  assert.equal(m.exam.contested.length, 4, 'and yet they disagree');

  const undecided = m.ranking[0].score;
  for (const g of m.exam.contested) engine.rule(m.id, g.ids, /under one/.test(g.claims[0].name) ? 'dismissed' : 'required');
  assert.notEqual(m.ranking[0].score, undecided);
  assert.ok(us.every((u) => m.exam.claims.some((c) => c.ruling === 'required' && !c.results[u.id])), 'no single universe meets every requirement');

  engine.setStar(m.id, of('C').id);
  const { picks } = await engine.suggestFusion(m.id);
  const g = await engine.graft(m.id, picks);
  assert.deepEqual(g.unmet, []);
  const f = await engine.fuse(m.id, g.picks);
  await until('it is verified', () => ['done', 'failed'].includes(f.status));
  assert.equal(f.status, 'done', JSON.stringify(f.fusion.verified));
  assert.ok(new Set(f.fusion.sources.map((s) => s.id)).size >= 3);

  const r = await engine.approve(m.id, f.id);
  assert.equal(sh(m.project.root, 'git branch --show-current; git status --porcelain'), 'main');
  assert.match(sh(m.project.root, `git log -1 --format=%B ${r.branch}`), /Parallel-Source: B Exact algorithm/);
});
