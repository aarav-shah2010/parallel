// The search for disagreements, tested with real processes and code that behaves badly on purpose.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { test } from 'node:test';
import { loadConfig } from '../src/config.js';
import { crossExamine } from '../src/intelligence/consensus.js';
import { compare, findDisagreements } from '../src/intelligence/disagreement.js';
import { buildQuestions, claimsOf, decisionTests, driftOf, label, nextQuestion, rulingsFor, satisfies, standing } from '../src/intelligence/questions.js';
import { askAll, RECORDER, RUNNER, Session } from '../src/probe/session.js';
import { decode, encode, literal } from '../src/probe/wire.js';
import { detectSandbox } from '../src/sandbox.js';
import { lab, plan, SUM, TEST, temp, until } from './support/lab.js';
import { rng } from '../src/util.js';

const { NODE_TEST_CONTEXT, ...clean } = process.env; // without it a nested test run would be skipped
const write = (dir, files) => { for (const [f, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), text); } return dir; };
const session = (t, dir, o) => {
  const start = (onLine) => {
    const child = spawn(process.execPath, [RUNNER], { cwd: dir, stdio: ['pipe', 'pipe', 'ignore'] });
    child.stdin.on('error', () => {});
    const p = { child, exited: false }; p.done = new Promise((r) => child.once('close', () => { p.exited = true; r(); }));
    createInterface({ input: child.stdout }).on('line', onLine);
    return p;
  };
  const s = new Session(start, (p) => { p.child.kill('SIGKILL'); return p.done; }, o);
  t.after(() => s.close());
  return s;
};
/** Several solutions to one file, searched with real processes. */
async function search(t, solutions, seeds, o = {}) {
  const dirs = Object.fromEntries(Object.entries(solutions).map(([u, src]) => [u, write(temp(t, 'probe'), { 'package.json': '{"type":"module"}', 'm.js': src })]));
  const open = () => Object.fromEntries(Object.entries(dirs).map(([u, d]) => [u, session(t, d, { nextMs: 500 })]));
  const standing = askAll(open());
  return findDisagreements({
    ids: Object.keys(solutions), seeds: { 'm.js#f': seeds }, rand: rng(3), inputs: 600, ms: 9000, ...o,
    ask: async (call, inputs, fresh) => { if (!fresh) return standing(call, inputs); const c = open(); const r = await askAll(c)(call, inputs); await Promise.all(Object.values(c).map((s) => s.close())); return r; },
  });
}

test('values survive the trip between processes, including the ones JSON drops', () => {
  const v = [undefined, null, NaN, -0, Infinity, 12n, new Date(5), new Map([['a', new Set([1])]]), new Uint8Array([1, 2]), { $: 'mine', deep: [{ x: undefined }] }, 'it\'s "q"\n'];
  assert.deepEqual(decode(JSON.parse(JSON.stringify(encode(v)))), v);
  for (const x of v) assert.deepEqual(new Function(`return (${literal(encode(x))})`)(), x);
  const loop = {}; loop.self = loop;
  assert.throws(() => encode(loop)); assert.throws(() => encode([() => 1])); assert.throws(() => encode(new (class A {})(), { strict: true }));
});

test('watching tests learns how code is called, in both module systems, without changing results', (t) => {
  const dir = write(temp(t, 'rec'), {
    'package.json': '{"type":"module"}',
    'src/a.js': 'let n = 0;\nexport const add = (a, b = 1) => { n++; return inner(a) + b; };\nexport function inner(x) { return x; }\nexport default async function main(list) { return list.length; }\nexport class Box { constructor(v) { this.v = v; } }\nexport const LIMIT = 3;\nexport const count = () => n;\nexport const each = (xs, fn) => xs.map(fn);\n',
    'src/b.cjs': 'exports.twice = (x) => x * 2;\n',
    't.test.js': "import test from 'node:test'; import assert from 'node:assert';\nimport main, { add, inner, Box, LIMIT, count, each } from './src/a.js'; import b from './src/b.cjs';\ntest('x', async () => { assert.equal(add(2, 3), 5); assert.equal(inner('q'), 'q'); assert.equal(await main([1, 2]), 2); assert.equal(new Box(4).v, 4); assert.equal(LIMIT, 3); assert.equal(count(), 1); assert.deepEqual(each([1], (x) => x + 1), [2]); assert.equal(b.twice(4), 8); });\n",
  });
  const out = path.join(dir, 'calls'); fs.mkdirSync(out);
  const r = spawnSync(process.execPath, ['--test', 't.test.js'], { cwd: dir, encoding: 'utf8', env: { ...clean, NODE_OPTIONS: `--import=${RECORDER}`, PARALLEL_PROBE_TARGETS: '["src/a.js","src/b.cjs"]', PARALLEL_PROBE_OUT: out } });
  assert.equal(r.status, 0, r.stdout);
  const calls = fs.readdirSync(out).flatMap((f) => fs.readFileSync(path.join(out, f), 'utf8').trim().split('\n').map((l) => JSON.parse(l)));
  const of = (name) => calls.filter((c) => c.call.endsWith(`#${name}`));
  assert.deepEqual(of('add').map((c) => c.args), [[2, 3]]);
  assert.deepEqual(of('add')[0].params, ['a', 'b']);
  assert.deepEqual(of('inner').map((c) => c.args), [['q']], 'calls the code makes to itself are not recorded');
  assert.deepEqual(of('default').map((c) => c.args), [[[1, 2]]]);
  assert.deepEqual(of('twice').map((c) => c.args), [[4]]);
  assert.equal(of('each').length, 0, 'a call that takes a function cannot be replayed');
});

test('a universe that hangs, quits or prints cannot stop the questions', async (t) => {
  const dir = write(temp(t, 'bad'), { 'package.json': '{"type":"module"}', 'm.js': 'export function f(x) { if (x === 1) for (;;); if (x === 2) process.exit(0); if (x === 3) return new Promise(() => {}); if (x === 4) throw null; if (x === 5) process.kill(process.pid, "SIGKILL"); console.log(\'{"id":5,"value":"forged"}\'); return x; }' });
  const s = session(t, dir, { nextMs: 400 });
  const ask = (...xs) => s.ask(xs.map((x) => ({ call: 'm.js#f', args: [x] })));
  const start = Date.now(); const got = await ask(0, 1, 2, 3, 4, 5, 6);
  assert.deepEqual(got[0], { value: 0 }); assert.deepEqual(got[1], { hung: true });
  assert.equal(got[2].threw.name, 'Exit'); assert.deepEqual(got[3], { hung: true }); assert.ok(got[4].threw); assert.deepEqual(got[5], { hung: true });
  assert.deepEqual(got[6], { value: 6 }, 'and later questions still get real answers');
  assert.ok(Date.now() - start < 8000, 'an endless loop costs about its deadline, also in a new process');
  assert.deepEqual(await s.ask([{ call: 'm.js#nope', args: [] }, { call: 'gone.js#f', args: [] }]), [{ missing: true }, { missing: true }]);
});

test('it finds a planted bug nobody tested, and shows the smallest input that reveals it', async (t) => {
  const good = 'export const f = (items) => items.reduce((s, i) => s + i.price * i.qty, 0);';
  const r = await search(t, { a: good, b: good.replace('i.price * i.qty', '(i.qty > 9 ? i.price * i.qty * 0.9 : i.price * i.qty)'), c: good }, [[[{ price: 5, qty: 2 }]], [[{ price: 3, qty: 1 }, { price: 10, qty: 4 }]]]);
  const [q] = r.questions;
  assert.ok(q, 'the hidden discount is found'); assert.equal(q.minor, false);
  assert.deepEqual(q.options.map((o) => o.universes), [['a', 'c'], ['b']]);
  assert.equal(q.input[0].length, 1, 'one item is enough to show it'); assert.ok(q.input[0][0].qty > 9);
});

test('text is taken apart too: two ways to read "key=value" lines differ, and the example stays short', async (t) => {
  const a = "export const f = (s) => Object.fromEntries(s.split('&').map((p) => p.split('=')));";
  const b = "export const f = (s) => Object.fromEntries(s.split('&').map((p) => { const i = p.indexOf('='); return [p.slice(0, i), p.slice(i + 1)]; }));";
  const r = await search(t, { a, b, c: b }, [['a=1&b=2'], ['name=x']]);
  assert.ok(r.tried > 300, `only ${r.tried} inputs were tried`);
  const q = r.questions.find((x) => x.options.some((o) => o.universes.join() === 'a')); assert.ok(q, JSON.stringify(r)); assert.ok(q.input[0].length <= 4, `${JSON.stringify(q.input)} is not small`);
});

test('order alone is a smaller difference, and equal code raises no question', async (t) => {
  const asc = 'export const f = (xs) => [...new Set(xs)].sort((a, b) => a - b);';
  const same = await search(t, { a: asc, b: asc.replace('[...new Set(xs)]', 'Array.from(new Set(xs))') }, [[[3, 1, 2]]]);
  assert.deepEqual(same.questions, []); assert.ok(same.tried > 100 && same.agreed === same.tried);
  const turned = await search(t, { a: asc, b: asc.replace('a - b', 'b - a') }, [[[3, 1, 2]]]);
  assert.equal(turned.questions.length, 1); assert.equal(turned.questions[0].level, 'order'); assert.equal(turned.questions[0].minor, true);
});

test('luck is not a disagreement: random and counting code raises no question and is not replayed later', async (t) => {
  const r = await search(t, { a: 'export const f = (x) => Math.floor(Math.random() * 1e9) + x;', b: 'export const f = (x) => Math.floor(Math.random() * 1e9) + x;' }, [[1]], { inputs: 200 });
  assert.deepEqual(r.questions, []); assert.deepEqual(r.corpus, []);
  const count = 'let n = 0; export const f = (x) => ({ id: ++n, x });';
  const c = await search(t, { a: count, b: count }, [[1], ['two']], { inputs: 200 });
  assert.deepEqual(c.questions, []); assert.ok(c.corpus.length < 5, 'answers that depend on earlier calls are dropped');
});

test('one universe that lacks the function or never answers does not spoil the rest', async (t) => {
  const r = await search(t, { a: 'export const f = (x) => x + 1;', b: 'export const f = (x) => x + 2;', c: 'export const other = 1;', d: 'syntax error here' }, [[1]], { inputs: 100 });
  assert.deepEqual(r.questions[0].options.map((o) => o.universes).flat().sort(), ['a', 'b']);
  const h = await search(t, { a: 'export const f = (n) => { while (n > 50); return n; };', b: 'export const f = (n) => n;', c: 'export const f = (n) => n;' }, [[3], [40]], { inputs: 60, ms: 6000 });
  assert.ok(h.questions.some((q) => q.options.some((o) => o.outcome.hung && o.universes.join() === 'a')), JSON.stringify(h.questions));
});

// ---------------------------------------------------------------- questions and answers

const found = label([{ call: 'src/m.js#f', level: 'count', input: [[1, 1]], wild: false, minor: false, seen: 9, options: [{ universes: ['a', 'b'], outcome: { value: [1] } }, { universes: ['c'], outcome: { value: [1, 1] } }] }]);
const universes = ['a', 'b', 'c'];

test('an example asks but does not vote until a person answers it', () => {
  const tests = [{ id: 't1', author: 'a', name: 'works', results: { a: true, b: true, c: true } }, ...claimsOf(found, universes)];
  const before = crossExamine(universes, tests, {}, {});
  const plain = crossExamine(universes, tests.slice(0, 1), {}, {});
  assert.deepEqual(before.trust, plain.trust); assert.equal(before.discarded, 0);
  const [q] = buildQuestions([], found, {}, universes);
  const after = crossExamine(universes, tests, {}, rulingsFor(q, q.options[1].key));
  const score = (x, u) => (x.scores ?? x.agreement ?? x.trust)[u];
  assert.ok(score(after, 'c') > score(after, 'a'), JSON.stringify(after).slice(0, 400));
});

test('answers cover the example and every test that splits the solutions the same way', () => {
  const contested = [{ ids: ['x1'], claims: [{ id: 'x1', name: 'keeps doubles', author: 'c', file: 't.js' }], results: { a: false, b: false, c: true }, ruling: null }];
  const [q, ...more] = buildQuestions(contested, found, {}, universes);
  assert.equal(more.length, 0); assert.equal(q.title, 'keeps doubles');
  const lone = q.options.find((o) => o.universes.join() === 'c');
  assert.equal(rulingsFor(q, lone.key).x1, 'required'); assert.equal(rulingsFor(q, 'either').x1, 'dismissed'); assert.equal(rulingsFor(q, null).x1, null);
  assert.equal(satisfies(q, lone.key, { value: [2, 2] }), true, 'only the count was in question'); assert.equal(satisfies(q, lone.key, { value: [1] }), false);
  assert.equal(satisfies(q, 'none', { value: [] }), true); assert.equal(satisfies(q, 'none', { value: [1] }), false); assert.equal(satisfies(q, lone.key, { missing: true }), false);
});

test('answers become ordinary tests that pass on the right code and fail on the wrong code', (t) => {
  const extra = label([{ call: 'src/m.js#default', level: 'refuse', input: ['it\'s'], options: [{ universes: ['a'], outcome: { threw: { name: 'E', message: 'no' } } }, { universes: ['b'], outcome: { value: 1 } }] }, { call: 'src/m.js#g', level: 'value', input: [{ d: { $: 'date', v: '2026-01-01T00:00:00.000Z' } }], options: [{ universes: ['a'], outcome: { value: [{ n: 1 }, { n: 2 }] } }, { universes: ['b'], outcome: { value: [] } }] }]);
  const qs = [...found, ...extra].map((q) => ({ ...q, options: q.options.map((o) => ({ ...o, tests: [] })) }));
  qs.forEach((q, i) => { q.answer = q.options[i ? 0 : 1].key; });
  const src = decisionTests(qs, { file: 'test/deep/decisions.test.js', esm: true, universes: 3 });
  const right = "export const f = (x) => x;\nexport default () => { throw new Error('no'); };\nexport const g = async (o) => (o.d instanceof Date ? [{ n: 2 }, { n: 1 }] : []);";
  const run = (code) => { const dir = write(temp(t, 'dec'), { 'package.json': '{"type":"module"}', 'src/m.js': code, 'test/deep/decisions.test.js': src }); return spawnSync(process.execPath, ['--test'], { cwd: dir, encoding: 'utf8', env: clean }); };
  const ok = run(right); assert.equal(ok.status, 0, `${src}\n${ok.stdout}`);
  for (const [a, b] of [['=> x;', '=> [...new Set(x)];'], ["throw new Error('no');", ''], ['{ n: 1 }]', '{ n: 3 }]']]) assert.equal(run(right.replace(a, b)).status, 1, `${b} should fail`);
  assert.equal(decisionTests(qs.map((q) => ({ ...q, answer: 'either' })), { file: 'a.test.js', esm: true, universes: 3 }), null);
});

test('a combined result that changes what every solution agreed on is caught', () => {
  const c = (input, ...vs) => ({ call: 'm#f', input: [input], outcomes: Object.fromEntries(vs.map((v, i) => [universes[i], { value: v }])) });
  const corpus = [c(1, 5, 5), c(222, 5, 5), c(3, 1, 2), c(4, 7, 7)];
  const d = driftOf(corpus, [{ value: 6 }, { value: 6 }, { value: 9 }, { value: 7 }]);
  assert.equal(d.changed.count, 2); assert.deepEqual(d.changed.example.input, [1], 'the shortest example is shown');
  assert.equal(d.novel.count, 1); assert.equal(d.tried, 4); assert.equal(d.agreed, 3);
  assert.equal(compare({ a: { value: [1, 2] }, b: { value: [2, 1] } }).level, 'order');
});

// ---------------------------------------------------------------- the whole engine

test('in a mission: a difference no test covers becomes a question, and its answer binds the result', { skip: detectSandbox().enforced ? false : 'the search only runs inside a sandbox' }, async (t) => {
  const l = await lab(t);
  // Both pass every test that either of them wrote. Only negative numbers tell them apart.
  const m = await l.launch([
    plan('Plain', [{ write: { 'src/sum.js': SUM('a + b', 'a * 2'), 'test/a.test.js': TEST('adds', 'sum(1, 2) === 3 && twice(4) === 8') } }, { done: true }]),
    plan('Careful', [{ write: { 'src/sum.js': SUM('Math.max(0, a) + Math.max(0, b)', 'a + a'), 'test/b.test.js': TEST('adds too', 'sum(5, 6) === 11 && twice(1) === 2') } }, { done: true }]),
  ]);
  await l.settled(m);
  assert.equal(m.exam.contested.length, 0, 'their tests see no difference');
  const q = m.exam.questions.find((x) => x.call === 'src/sum.js#sum' && !x.minor);
  assert.ok(q, JSON.stringify(m.exam.questions)); assert.ok(q.input.some((n) => n < 0));
  assert.deepEqual(m.exam.probe.params['src/sum.js#sum'], ['a', 'b']);
  const A = l.of(m, 'A'); const B = l.of(m, 'B');
  assert.throws(() => l.engine.answer(m.id, q.id, 'nonsense'), /not one of the answers/); assert.throws(() => l.engine.answer(m.id, 'q0', null), /no longer exists/);
  l.engine.answer(m.id, q.id, q.options.find((o) => o.universes.includes(B.id)).key);
  const score = (u) => m.ranking.find((r) => r.id === u.id).agreement;
  assert.ok(score(B) > score(A), 'the answer counts in the scores');
  const pick = (u) => [{ path: 'src/sum.js', sources: [{ universe: u.id, hunks: 'all' }] }];
  const build = async (u, o) => { const f = await l.engine.fuse(m.id, pick(u), o); await until('it is judged', () => ['done', 'failed'].includes(f.status)); return f; };
  const wrong = await build(A); assert.equal(wrong.status, 'failed', 'A breaks the answer');
  const right = await build(B); assert.equal(right.status, 'done', JSON.stringify(right.fusion.verified));
  assert.equal(right.fusion.verified.drift.changed.count, 0); assert.ok(right.fusion.verified.drift.tried > 50);
  const kept = await l.engine.file(right.id, right.fusion.decisions); assert.match(kept, /sum\(.*-\d/);
  assert.equal((await build(B, { keepAnswers: false })).fusion.decisions, null);
  l.engine.answer(m.id, q.id, null); assert.equal(Object.keys(m.rulings).length, 0, 'an answer can be taken back');
});

test('a CommonJS project is searched as well, and its answers are kept in its own style', { skip: detectSandbox().enforced ? false : 'the search only runs inside a sandbox' }, async (t) => {
  const js = (body) => `exports.short = (s) => ${body};\n`;
  const spec = (n) => `const test = require('node:test'); const assert = require('node:assert'); const { short } = require('../src/short.js');\ntest('${n}', () => assert.equal(short('a-b.c'), true));\n`;
  const run = 'node --test --test-reporter=tap';
  const l = await lab(t, { files: { 'package.json': '{}', 'src/sum.js': null, 'test/base.test.js': null, 'src/short.js': js('null'), 'parallel.json': JSON.stringify({ checks: [{ name: 'tests', kind: 'test', cmd: `${run} "test/*.test.js"` }], crossTest: { glob: 'test/**/*.test.js', cmd: `${run} {files}` } }) } });
  const m = await l.launch([plan('A', [{ write: { 'src/short.js': js('s.length > 0'), 'test/a.test.js': spec('one') } }, { done: true }]), plan('B', [{ write: { 'src/short.js': js('s.length > 2'), 'test/b.test.js': spec('two') } }, { done: true }])]);
  await l.settled(m);
  const q = m.exam.questions.find((x) => x.call === 'src/short.js#short'); assert.ok(q, JSON.stringify(m.exam.probe));
  const A = l.of(m, 'A'); l.engine.answer(m.id, q.id, q.options.find((o) => o.universes.includes(A.id)).key);
  assert.deepEqual(m.exam.standing, [A.id]);
  const f = await l.engine.fuse(m.id, [{ path: 'src/short.js', sources: [{ universe: A.id, hunks: 'all' }] }]); await until('it is judged', () => ['done', 'failed'].includes(f.status));
  assert.equal(f.status, 'done', JSON.stringify(f.fusion.verified)); assert.match(await l.engine.file(f.id, f.fusion.decisions), /require\(/);
});

test('what to ask next is what divides the solutions still standing', () => {
  const q = (id, ...camps) => ({ id, minor: false, answer: null, options: camps.map((us, i) => ({ key: `${i}`, universes: us })) });
  const qs = [q('q2', ['a', 'b', 'd'], ['c']), q('q1', ['a', 'b'], ['c', 'd'])];
  assert.equal(nextQuestion(qs, ['a', 'b', 'c', 'd']).id, 'q1'); assert.equal(nextQuestion(qs, ['c', 'd']).id, 'q2'); assert.equal(nextQuestion(qs.map((x) => ({ ...x, answer: 'x' })), ['a']), null);
  const claims = [{ id: '1', results: { a: true, b: false, c: null } }];
  assert.deepEqual(standing(claims, { 1: 'required' }, ['a', 'b', 'c']), ['a', 'c']); assert.deepEqual(standing(claims, { 1: 'dismissed' }, ['a', 'b', 'c']), ['a', 'b', 'c']);
});

test('no number of votes outweighs one answer', () => {
  const us = ['a', 'b', 'c', 'd']; const votes = Array.from({ length: 24 }, (_, i) => ({ id: `t${i}`, author: 'a', name: `${i}`, results: { a: true, b: true, c: true, d: i % 5 === 0 } }));
  const r = crossExamine(us, [...votes, { id: 'x', author: null, results: { a: false, b: false, c: false, d: true } }], {}, { x: 'required' });
  assert.ok(us.slice(0, 3).every((u) => r.agreement.d > r.agreement[u]), JSON.stringify(r.agreement));
});

test('settings for the search are checked', (t) => {
  const read = (probe) => loadConfig(write(temp(t, 'cfg'), { 'parallel.json': JSON.stringify({ probe }), 'package.json': '{}' })).probe;
  assert.equal(read(false), null); assert.equal(read({ inputs: 50 }).inputs, 50); assert.equal(read({}).seconds, 8);
  for (const bad of [{ inputs: 0 }, { seconds: 'x' }, { cmd: 4 }, { seeds: { f: [1] } }]) assert.throws(() => read(bad), /probe/);
});
