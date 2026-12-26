import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { lab, plan, rejects, sh, SUM, temp, TEST, until } from './support/lab.js';

const DONE = { done: true };

describe('combining and approving', { concurrency: 4 }, () => {
  const two = [
    plan('adder', [{ write: { 'src/sum.js': SUM('a + b'), 'test/add.test.js': TEST('adds', 'sum(2, 3) === 5') } }, DONE]),
    plan('doubler', [{ write: { 'src/sum.js': SUM('0', 'a * 2'), 'test/twice.test.js': TEST('doubles', 'twice(4) === 8') } }, DONE]),
  ];

  test('each universe is examined with the tests of the others', async (t) => {
    const L = await lab(t);
    const m = await L.launch(two);
    await L.settled(m);
    const [a, b] = ['A', 'B'].map((x) => L.of(m, x).id);
    const claim = (n) => m.exam.claims.find((c) => c.name === n);
    assert.deepEqual(claim('adds').results, { [a]: true, [b]: false });
    assert.deepEqual(claim('doubles').results, { [a]: false, [b]: true });
    assert.equal(m.exam.contested.length, 2);
    assert.equal(sh(L.engine.tree(L.of(m, 'A')), 'git status --porcelain'), '', 'the exam leaves no files behind');
  });

  test('changes to different parts of one file combine; the graft search finds the missing part', async (t) => {
    const L = await lab(t);
    const m = await L.launch(two);
    await L.settled(m);
    const [a, b] = [L.of(m, 'A'), L.of(m, 'B')];
    await rejects(L.engine.graft(m.id, [{ path: 'src/sum.js', sources: [{ universe: a.id, hunks: 'all' }] }]), /at least one claim as required/);
    for (const g of m.exam.contested) L.engine.rule(m.id, g.ids, 'required');
    const g = await L.engine.graft(m.id, [{ path: 'src/sum.js', sources: [{ universe: a.id, hunks: 'all' }] }]);
    assert.deepEqual(g.unmet, []);
    assert.deepEqual(g.grafts.map((x) => [x.letter, x.path]), [['B', 'src/sum.js']]);
    const f = await L.engine.fuse(m.id, g.picks);
    await until('it is verified', () => ['done', 'failed'].includes(f.status));
    assert.equal(f.status, 'done', f.reason);
    assert.equal(sh(L.engine.hub(m), `git show ${f.checkpoints[0].sha}:src/sum.js`), SUM('a + b', 'a * 2').trim());
    assert.ok(f.fusion.verified.required.every((c) => c.pass));
    assert.equal(b.checkpoints.length, 1);
  });

  test('overlapping edits come back as a conflict and cannot be built until resolved', async (t) => {
    const L = await lab(t);
    const m = await L.launch([plan('one', [{ write: { 'src/sum.js': SUM('a + b') } }, DONE]), plan('two', [{ write: { 'src/sum.js': SUM('b + a') } }, DONE])]);
    await L.settled(m);
    const pick = { path: 'src/sum.js', sources: ['A', 'B'].map((x) => ({ universe: L.of(m, x).id, hunks: 'all' })) };
    const [f] = await L.engine.previewFusion(m.id, [pick]);
    assert.equal(f.status, 'conflict');
    assert.match(f.content, /<<<<<<< A one[\s\S]*a \+ b[\s\S]*=======[\s\S]*b \+ a[\s\S]*>>>>>>> B two/);
    await rejects(L.engine.fuse(m.id, [pick]), /Resolve the conflicts first: src\/sum.js/, 409);
    const u = await L.engine.fuse(m.id, [{ ...pick, resolution: SUM('a + b') }]);
    await until('it is verified', () => u.status === 'done');
  });

  test('a combination that breaks the build is refused, and only an explicit yes overrides that', async (t) => {
    const L = await lab(t);
    const m = await L.launch(two);
    await L.settled(m);
    const u = await L.engine.fuse(m.id, [{ path: 'src/sum.js', sources: [{ universe: L.of(m, 'A').id, hunks: 'all' }], resolution: 'export const sum = (' }]);
    await until('it is verified', () => u.status === 'failed');
    await rejects(L.engine.approve(m.id, u.id), /not passed verification/, 409);
    assert.equal(sh(L.project, 'git branch --list "parallel/*"'), '');
    const r = await L.engine.approve(m.id, u.id, { acceptFailures: true });
    assert.equal(r.verified, false);
    assert.equal(sh(L.project, 'git branch --show-current; git status --porcelain'), 'main');
  });

  test('nothing in the original project changes before approval; approval only adds a branch', async (t) => {
    const L = await lab(t);
    const look = () => sh(L.project, 'git for-each-ref; git status --porcelain; git stash list; git worktree list; git config --local -l; find . -type f | sort | xargs shasum');
    const before = look();
    const m = await L.launch(two);
    await L.settled(m);
    assert.equal(look(), before);
    const files = sh(L.project, 'cat src/sum.js');
    const r = await L.engine.approve(m.id, L.of(m, 'A').id, { branch: 'My result; rm -rf /' });
    assert.equal(r.branch, 'parallel/my-result-rm-rf');
    assert.equal(sh(L.project, 'cat src/sum.js'), files);
    assert.equal(sh(L.project, 'git rev-parse parallel/my-result-rm-rf'), L.of(m, 'A').checkpoints.at(-1).sha);
    const again = await L.engine.approve(m.id, L.of(m, 'A').id, { branch: 'My result; rm -rf /' });
    assert.equal(again.branch, 'parallel/my-result-rm-rf-2', 'an existing branch is never moved');
  });

  test('a fast-forward happens only when nothing could be lost', async (t) => {
    const L = await lab(t);
    const m = await L.launch(two);
    await L.settled(m);
    const a = L.of(m, 'A').id;
    fs.writeFileSync(path.join(L.project, 'mine.txt'), 'unsaved');
    assert.match((await L.engine.approve(m.id, a, { fastForward: true })).note, /uncommitted changes/);
    sh(L.project, 'git add -A && git -c user.name=t -c user.email=t@t commit -qm mine');
    assert.match((await L.engine.approve(m.id, a, { fastForward: true })).note, /new commits/);
    sh(L.project, 'git reset -q --hard HEAD~1');
    const r = await L.engine.approve(m.id, a, { fastForward: true });
    assert.equal(r.moved, true);
    assert.equal(sh(L.project, 'git rev-parse main'), r.sha);
  });

  test('uncommitted work is copied into every universe and stays where it was', async (t) => {
    const L = await lab(t);
    fs.writeFileSync(path.join(L.project, 'wip.txt'), 'mine');
    fs.rmSync(path.join(L.project, 'test/base.test.js'));
    const m = await L.launch(two);
    await L.settled(m);
    const tree = L.engine.tree(L.of(m, 'A'));
    assert.equal(fs.readFileSync(path.join(tree, 'wip.txt'), 'utf8'), 'mine');
    assert.equal(fs.existsSync(path.join(tree, 'test/base.test.js')), false);
    assert.equal(sh(L.project, 'git status --porcelain'), 'D test/base.test.js\n?? wip.txt');
  });

  test('a committed symlink cannot make a combination write outside its world', async (t) => {
    const outside = temp(t, 'outside');
    const L = await lab(t);
    fs.symlinkSync(outside, path.join(L.project, 'door'));
    sh(L.project, 'git add -A && git -c user.name=t -c user.email=t@t commit -qm door');
    const m = await L.launch(two);
    await L.settled(m);
    const from = [{ universe: L.of(m, 'A').id, hunks: 'all' }];
    await rejects(L.engine.fuse(m.id, [{ path: 'src/sum.js', as: '../out.js', sources: from }]), /escapes the project/);
    const u = await L.engine.fuse(m.id, [{ path: 'src/sum.js', as: 'door/sum.js', sources: from }]);
    await until('it is refused', () => u.status === 'failed');
    assert.match(u.reason, /written outside the project/);
    assert.deepEqual(fs.readdirSync(outside), []);
  });

  test('deleting a mission removes its files but not the approved branch', async (t) => {
    const L = await lab(t);
    const m = await L.launch(two);
    await L.settled(m);
    const r = await L.engine.approve(m.id, L.of(m, 'A').id);
    await L.engine.deleteMission(m.id);
    assert.equal(fs.existsSync(L.engine.dir(m)), false);
    assert.equal(sh(L.project, `git rev-parse ${r.branch}`), r.sha);
    assert.throws(() => L.engine.mission(m.id), /does not exist/);
  });

  test('approval teaches the memory which strategies were used', async (t) => {
    const L = await lab(t);
    const m = await L.launch(two);
    await L.settled(m);
    await L.engine.approve(m.id, L.of(m, 'A').id);
    assert.ok(L.engine.memory.posterior('adder', 'feature').mean > 0.5);
    assert.ok(L.engine.memory.posterior('doubler', 'feature').mean < 0.5);
    assert.equal(L.engine.recall('Make the sum function add numbers')[0].id, m.id);
  });
});
