import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { loadConfig } from '../src/config.js';
import { commitAll, git } from '../src/git.js';
import { belief, chooseNext, hopeless } from '../src/intelligence/allocator.js';
import { crossExamine, objectives, rank } from '../src/intelligence/consensus.js';
import { createMemory } from '../src/intelligence/memory.js';
import { applyHunks, changedSpan, compose, diffFiles } from '../src/intelligence/merge.js';
import { findDuplicates, fingerprint, overlapMatrix } from '../src/intelligence/similarity.js';
import { proposeStrategies, spreadOf, STANCES } from '../src/intelligence/strategies.js';
import { summarize } from '../src/intelligence/tap.js';
import { createRedactor } from '../src/redact.js';
import { Store } from '../src/store.js';
import { matchesAny, rng, safeJoin, slugify } from '../src/util.js';
import { temp } from './support/lab.js';

describe('cross-examination', () => {
  const t = (author, name, results) => ({ id: `${author}:${name}`, author, name, results });
  test('a test its own author fails is discarded', () => {
    const r = crossExamine(['a', 'b'], [t('a', 'x', { a: false, b: true })]);
    assert.deepEqual([r.claims.length, r.discarded], [0, 1]);
  });
  test('a lone wrong test loses trust; a lone right solution can still be ruled in', () => {
    const tests = [t('a', 'ok', { a: true, b: true, c: true, d: false }), t('b', 'ok2', { a: true, b: true, c: true, d: false }), t('d', 'odd', { a: false, b: false, c: false, d: true })];
    const us = ['a', 'b', 'c', 'd'];
    const r = crossExamine(us, tests, { a: 1, b: 1, c: 1, d: 1 });
    assert.ok(r.agreement.a > r.agreement.d);
    assert.ok(r.claims.find((c) => c.name === 'odd').trust < 0.2);
    const ruled = crossExamine(us, tests, { a: 1, b: 1, c: 1, d: 1 }, { 'd:odd': 'required', 'a:ok': 'dismissed', 'b:ok2': 'dismissed' });
    assert.ok(ruled.agreement.d > ruled.agreement.a, 'the user outranks the majority');
  });
  test('writing many copies of the same test does not buy influence', () => {
    const us = ['a', 'b', 'c'];
    const one = [t('a', '1', { a: true, b: false, c: true }), t('b', '2', { a: false, b: true, c: true })];
    const spam = [...one, ...Array.from({ length: 30 }, (_, i) => t('a', `copy${i}`, { a: true, b: false, c: true }))];
    assert.ok(Math.abs(crossExamine(us, one).agreement.b - crossExamine(us, spam).agreement.b) < 0.05);
  });
  test('claims that split the field the same way become one question', () => {
    const r = crossExamine(['a', 'b'], [t('a', '1', { a: true, b: false }), t('a', '2', { a: true, b: false }), t('b', '3', { a: true, b: true })]);
    assert.equal(r.contested.length, 1);
    assert.equal(r.contested[0].claims.length, 2);
  });
  test('ranking keeps every solution that nothing else beats on all counts', () => {
    const r = rank(objectives([{ id: 'best', correct: 1, agreement: 1, lines: 50, tokens: 100 }, { id: 'small', correct: 0.8, agreement: 0.9, lines: 10, tokens: 200 }, { id: 'worse', correct: 0.7, agreement: 0.8, lines: 60, tokens: 300 }]));
    assert.deepEqual(Object.fromEntries(r.map((x) => [x.id, x.frontier])), { best: true, small: true, worse: false });
  });
});

describe('spending turns', () => {
  const u = (id, scores, extra) => ({ id, scores, maxTurns: 6, ...extra });
  test('everyone gets one turn first, then promising ones get most of them', () => {
    assert.equal(chooseNext([u('a', [0.9]), u('b', [])], { rand: rng(1) }).id, 'b');
    const rand = rng(5); const n = { a: 0, b: 0 };
    for (let i = 0; i < 500; i++) n[chooseNext([u('a', [0.6, 0.9]), u('b', [0.1, 0.12])], { rand }).id]++;
    assert.ok(n.a > 400 && n.b > 5, JSON.stringify(n));
  });
  test('a small budget is not spread over more universes than it can carry', () => {
    const fresh = Array.from({ length: 8 }, (_, i) => u(`${i}`, []));
    const touched = (turnsLeft, policy) => { const field = structuredClone(fresh); const rand = rng(2); for (let left = turnsLeft; left > 0; left--) { const x = chooseNext(field.filter((y) => y.scores.length < 6), { rand, turnsLeft: left, policy }); x.scores.push(0.3); } return field.filter((x) => x.scores.length).length; };
    assert.ok(touched(12) <= 4, `${touched(12)}`);
    assert.equal(touched(12, 'finish'), 2);
    assert.equal(touched(12, 'even'), 8);
    assert.equal(touched(48), 8);
    assert.equal(chooseNext(fresh, { turnsLeft: 1, mayWait: true }), null);
    assert.ok(chooseNext(fresh, { turnsLeft: 1 }), 'but something always runs when nothing else does');
  });
  test('stopping needs evidence, keeps two alive and never picks the leader', () => {
    assert.deepEqual(hopeless([u('a', [1]), u('b', [0]), u('c', [0])]), []);
    assert.deepEqual(hopeless([u('a', [0.9, 1]), u('b', [0, 0])]), []);
    const field = [u('a', [0.9, 1, 1]), u('b', [0.8, 0.9, 0.95]), u('c', [0.1, 0.1, 0.1, 0.1])];
    assert.deepEqual(hopeless(field).map((x) => x.id), ['c']);
  });
  test('a learned prior matters less with every result', () => {
    const gap = (scores) => belief(u('x', scores), { mean: 0.9, sd: 0.1 }).mean - belief(u('x', scores), { mean: 0.1, sd: 0.1 }).mean;
    assert.ok(gap([]) > gap([0.5]) && gap([0.5]) > gap([0.5, 0.5, 0.5]));
  });
});

describe('strategies and memory', () => {
  test('chosen strategies are further apart than random ones', () => {
    const rand = rng(3); const pick = () => [...STANCES].sort(() => rand() - 0.5).slice(0, 4).map((s) => s.id);
    const random = Array.from({ length: 300 }, () => spreadOf(pick())).reduce((a, b) => a + b) / 300;
    const chosen = Array.from({ length: 50 }, () => spreadOf(proposeStrategies({ count: 4, rand }).map((s) => s.stance))).reduce((a, b) => a + b) / 50;
    assert.ok(chosen > random * 1.3, `${chosen} against ${random}`);
  });
  test('memory moves slowly and prefers evidence from the same kind of goal', (t) => {
    const store = new Store(temp(t)); t.after(() => store.close());
    const mem = createMemory(store);
    assert.equal(mem.posterior('x', 'fix').mean, 0.5);
    for (let i = 0; i < 3; i++) mem.learn({ mission: `m${i}`, goal: 'Fix the crash', universes: [{ stance: 'x', share: 10 }, { stance: 'y', share: 0 }] });
    const [fix, feature] = [mem.posterior('x', 'fix').mean, mem.posterior('x', 'feature').mean];
    assert.ok(fix > feature && feature > 0.5 && fix < 0.75, `${fix} ${feature}`);
    assert.ok(mem.posterior('y', 'fix').mean < 0.5);
  });
  test('duplicates are found through renames of nothing but whitespace, and different code is not flagged', () => {
    const code = (sep) => ['function a(x) {', 'const total = x.map((y) => y.price * y.count);', 'return total.reduce((p, q) => p + q, 0);', '}', 'export function show(x) { return `${a(x)} euros`; }'].map((l) => `+${l.split(' ').join(sep)}`).join('\n');
    const other = '+class Tree { constructor(root) { this.root = root; }\n+ walk(fn) { const queue = [this.root]; while (queue.length) { const n = queue.shift(); fn(n); queue.push(...n.children); } } }';
    const m = overlapMatrix([code(' '), code('  '), other].map(fingerprint));
    assert.deepEqual(findDuplicates(['a', 'b', 'c'], m).map((d) => [d.a, d.b]), [['a', 'b']]);
  });
});

describe('merging', () => {
  test('applying any subset of hunks equals what git would apply (120 random files)', async (t) => {
    const dir = temp(t); const rand = rng(11); const int = (n) => Math.floor(rand() * n);
    await git(dir, ['init', '-q']);
    const cases = Array.from({ length: 120 }, (_, c) => {
      const base = Array.from({ length: 10 + int(60) }, (_, i) => `line ${i % 7}`); const next = [...base];
      for (let e = 0; e < 1 + int(6); e++) { const at = int(next.length); const kind = int(3); if (kind === 0) next.splice(at, 1 + int(3)); else if (kind === 1) next.splice(at, 0, `new ${c}.${e}`); else next[at] = `edit ${c}.${e}`; }
      const text = (l, end) => l.join('\n') + (end ? '\n' : '');
      return { a: text(base, int(4)), b: text(next, int(4)) };
    });
    cases.forEach((c, i) => fs.writeFileSync(path.join(dir, `${i}.txt`), c.a));
    const from = await commitAll(dir, 'a');
    cases.forEach((c, i) => fs.writeFileSync(path.join(dir, `${i}.txt`), c.b));
    const to = await commitAll(dir, 'b');
    let subsets = 0;
    for (const f of await diffFiles(dir, from, to)) {
      const c = cases[parseInt(f.path, 10)];
      assert.equal(applyHunks(c.a, f.hunks), c.b, `${f.path}, all hunks`);
      assert.equal(applyHunks(c.a, []), c.a);
      const some = f.hunks.filter(() => rand() < 0.5);
      if (!some.length || some.length === f.hunks.length) continue;
      subsets++;
      // Lines repeat in these files, so git needs the exact new position of every hunk to be a fair judge.
      let shift = 0;
      const patch = `--- a/x\n+++ b/x\n${some.map((h) => { const at = h.oldStart + shift + (h.oldLines ? 0 : 1) - (h.newLines ? 0 : 1); shift += h.newLines - h.oldLines; return { ...h, at }; }).map((h) => `@@ -${h.oldStart},${h.oldLines} +${h.at},${h.newLines} @@\n${h.lines.join('\n')}`).join('\n')}\n`;
      fs.writeFileSync(path.join(dir, 'x'), c.a);
      await git(dir, ['apply', '-'], { input: patch });
      assert.equal(applyHunks(c.a, some), fs.readFileSync(path.join(dir, 'x'), 'utf8'), `${f.path}, some hunks`);
    }
    assert.ok(subsets > 20, `only ${subsets} real subsets were compared`);
  });
  test('the changed span ignores context', () => {
    assert.deepEqual(changedSpan({ oldStart: 10, oldLines: 7, lines: [' a', ' b', ' c', '-d', '+D', ' e', ' f', ' g'] }), [13, 13]);
  });
  test('identical, deleted, binary and overlapping versions are each handled on purpose', async (t) => {
    const dir = temp(t); await git(dir, ['init', '-q']);
    const put = (o) => { for (const [k, v] of Object.entries(o)) if (v == null) fs.rmSync(path.join(dir, k), { force: true }); else fs.writeFileSync(path.join(dir, k), v); };
    put({ f: 'one\ntwo\nthree\n', bin: Buffer.from([0, 1]) });
    const base = await commitAll(dir, 'base');
    const commit = async (o) => { await git(dir, ['checkout', '-q', '--detach', base]); put(o); return commitAll(dir, 'x'); };
    const [a, b, gone, bin] = [await commit({ f: 'ONE\ntwo\nthree\n' }), await commit({ f: 'UNO\ntwo\nthree\n' }), await commit({ f: null }), await commit({ bin: Buffer.from([0, 9]) })];
    const src = (sha, name) => ({ sha, name, universe: name, hunks: 'all' });
    const run = async (p, ...s) => (await compose(dir, base, [{ path: p, sources: s }], temp(t)))[0];
    assert.equal((await run('f', src(a, 'a'), src(a, 'a2'))).status, 'clean');
    assert.equal((await run('f', src(gone, 'g'))).status, 'deleted');
    assert.equal((await run('f', src(a, 'a'), src(gone, 'g'))).status, 'conflict');
    const c = await run('f', src(a, 'a'), src(b, 'b'));
    assert.deepEqual([c.status, c.conflicts], ['conflict', 1]);
    assert.deepEqual([...(await run('bin', src(bin, 'b'))).content], [0, 9]);
  });
});

describe('reading results', () => {
  test('TAP with nesting, skips and failures', () => {
    const out = 'TAP version 13\n# Subtest: group\n    # Subtest: inner\n    ok 1 - inner\n    # Subtest: bad\n    not ok 2 - bad\n    1..2\nnot ok 1 - group\n# Subtest: later\nok 2 - later # SKIP\n# Subtest: top\nok 3 - top\n1..3\n';
    assert.deepEqual(summarize(out, 1).tests, [{ name: 'group > inner', ok: true }, { name: 'group > bad', ok: false }, { name: 'top', ok: true }]);
  });
  test('summary lines and exit codes when there is no TAP', () => {
    assert.deepEqual(summarize('===== 3 failed, 9 passed in 0.1s =====', 1), { passed: 9, total: 12, tests: [] });
    assert.deepEqual(summarize('compiled', 0), { passed: 1, total: 1, tests: [] });
    assert.deepEqual(summarize('', 2), { passed: 0, total: 1, tests: [] });
  });
});

describe('small guards', () => {
  test('paths cannot escape', () => {
    assert.equal(safeJoin('/p', 'a/b'), '/p/a/b');
    for (const p of ['../x', '/etc/passwd', 'a/../../x', '']) assert.throws(() => safeJoin('/p', p), undefined, p);
  });
  test('globs', () => {
    assert.ok(matchesAny('src/a/b.js', ['src/**'])); assert.ok(matchesAny('a.test.ts', ['**/*.test.{js,ts}']));
    assert.ok(!matchesAny('srcx/a.js', ['src/**'])); assert.ok(!matchesAny('src/a/b.js', ['src/*.js']));
  });
  test('branch names', () => { assert.equal(slugify('  Fix: the “thing”!! '), 'fix-the-thing'); assert.ok(slugify('…')); });
  test('well-known secrets are redacted', () => {
    const r = createRedactor(['s3cret-value']);
    assert.equal(r('x s3cret-value ghp_abcdefghijklmnopqrstuvwx AKIAABCDEFGHIJKLMNOP'), 'x [redacted] [redacted] [redacted]');
  });
  test('project settings are checked before anything runs', (t) => {
    const dir = temp(t); const load = (o) => { fs.writeFileSync(path.join(dir, 'parallel.json'), typeof o === 'string' ? o : JSON.stringify(o)); return loadConfig(dir); };
    assert.throws(() => load('{'), /not valid JSON/);
    for (const [bad, re] of [[{ checks: 'x' }, /must be a list/], [{ checks: [{ cmd: 'x' }] }, /needs a "name"/], [{ link: ['../up'] }, /inside the project/], [{ network: 'some' }, /"network"/], [{ limits: { memoryMb: -1 } }, /positive/], [{ crossTest: { glob: 'x', cmd: 'y' } }, /\{files\}/]]) assert.throws(() => load(bad), re);
    fs.rmSync(path.join(dir, 'parallel.json'));
    fs.writeFileSync(path.join(dir, 'package.json'), '{"scripts":{"build":"tsc","test":"node --test","dev":"vite"}}');
    const c = loadConfig(dir);
    assert.deepEqual([c.checks.map((k) => k.cmd), c.link, c.preview.cmd, !!c.crossTest], [['npm run build', 'npm test'], ['node_modules'], 'npm run dev', true]);
  });
});
