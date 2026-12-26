// When the attempts' own tests see little, does searching for disagreements help a person choose?
//
// The setting is the same as in selection.js: real functions, tests that share their author's
// mistakes, no language model. New here: each attempt wrote few tests, and the shipped search may
// invent inputs, starting from the inputs in those tests. The person answers every question
// correctly, by saying what the right solution does with the example on the screen.
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads';
import { crossExamine, objectives, rank } from '../src/intelligence/consensus.js';
import { compare, findDisagreements } from '../src/intelligence/disagreement.js';
import { buildQuestions, claimsOf, label, nextQuestion, rulingsFor, satisfies, standing } from '../src/intelligence/questions.js';
import { decode, encode } from '../src/probe/wire.js';
import { rng } from '../src/util.js';
import { mean, paired, pct, points, save, table } from './stats.js';
import { same, TASKS } from './tasks.js';

const N = 6; const CASES = Number(process.env.CASES ?? 1000); const INPUTS = Number(process.env.INPUTS ?? 600); const SEED = Number(process.env.SEED ?? 2026);
const SETTINGS = [
  { id: 'one-independent', name: '1 test each, independent mistakes', tests: 1, right: 0.4, shared: 0 },
  { id: 'one-trap', name: '1 test each, popular misreading', tests: 1, right: 0.25, shared: 0.9 },
  { id: 'four-independent', name: '4 tests each, independent mistakes', tests: 4, right: 0.4, shared: 0 },
  { id: 'four-trap', name: '4 tests each, popular misreading', tests: 4, right: 0.25, shared: 0.9 },
];
const ARMS = ['Six attempts, random pick', 'Majority vote on the tests', 'Majority vote on the search', 'Tests only, 1 answer', 'Tests and search, 1 answer', 'Tests only, 3 answers', 'Tests and search, 3 answers', 'Any attempt was right'];

const huge = (v) => (typeof v === 'number' || typeof v === 'string' ? Math.abs(Number(v)) > 1e5 : v && typeof v === 'object' ? Object.values(v).some(huge) : false); // these run in this process, without a deadline
const outcome = (fn, input) => { if (huge(input)) return { missing: true }; try { return { value: encode(fn(decode(structuredClone(input)))) }; } catch (e) { return { threw: { name: String(e?.name), message: '' } }; } };

async function one(rand, s) {
  const task = TASKS[Math.floor(rand() * TASKS.length)]; const trap = 1 + Math.floor(rand() * (task.solutions.length - 1));
  const attempts = Array.from({ length: N }, (_, i) => ({ id: `u${i}`, kind: rand() < s.right ? 0 : rand() < s.shared ? trap : 1 + Math.floor(rand() * (task.solutions.length - 1)) }));
  const ids = attempts.map((a) => a.id); const truth = task.solutions[0]; const run = (a, x) => outcome(task.solutions[a.kind], x);
  const tests = attempts.flatMap((a) => Array.from({ length: s.tests }, (_, k) => { const input = task.input(rand); const want = run(a, input); return { id: `${a.id}:${k}`, author: a.id, file: 't', name: `${k}`, input, want, results: Object.fromEntries(attempts.map((b) => [b.id, same(run(b, input), want)])) }; }));
  const report = await findDisagreements({ ids, seeds: { 'm.js#f': tests.map((t) => [t.input]) }, rand, inputs: INPUTS, ms: 5000, ask: async (_, xs) => xs.map(([x]) => Object.fromEntries(attempts.map((a) => [a.id, run(a, x)]))) });
  const found = label(report.questions);
  const prior = Object.fromEntries(ids.map((i) => [i, 1]));
  const choose = (examples, answers) => {
    const claims = [...tests, ...claimsOf(examples, ids)]; let rulings = {}; let asked = 0; const done = new Set();
    let r = crossExamine(ids, claims, prior, rulings);
    while (asked < answers) {
      const q = nextQuestion(buildQuestions(r.contested.filter((g) => !g.ruling), examples, {}, ids).filter((x) => !done.has(x.id)), standing(claims, rulings, ids));
      if (!q) break;
      done.add(q.id); asked++;
      if (q.options) { const right = outcome(truth, q.input[0]); rulings = { ...rulings, ...rulingsFor(q, q.options.find((o) => satisfies(q, o.key, right))?.key ?? 'none') }; }
      else for (const t of q.tests) { const x = tests.find((y) => y.id === t.id); rulings[t.id] = same(outcome(truth, x.input), x.want) ? 'required' : 'dismissed'; }
      r = crossExamine(ids, claims, prior, rulings);
    }
    const order = rank(objectives(ids.map((id) => ({ id, correct: 1, agreement: r.agreement[id], lines: 1, tokens: 1 }))));
    const best = order.filter((o) => o.score > order[0].score - 1e-9);
    return best[Math.floor(rand() * best.length)].id;
  };
  const vote = (inputs) => { const g = Object.values(Object.groupBy(attempts, (a) => JSON.stringify(inputs.map((x) => run(a, x))))); const most = Math.max(...g.map((x) => x.length)); const top = g.filter((x) => x.length === most); return top[Math.floor(rand() * top.length)][0].id; };
  const right = (id) => Number(attempts.find((a) => a.id === id).kind === 0);
  const asked = tests.map((t) => t.input);
  // Two attempts really differ if any of 400 ordinary inputs tells them apart. Who notices?
  const probes = Array.from({ length: 400 }, () => task.input(rand)); let differ = 0; let byTests = 0; let bySearch = 0;
  const camps = report.questions.map((q) => q.options.map((o) => o.universes));
  const apart = (a, b, xs) => xs.some((x) => compare({ a: run(a, x), b: run(b, x) }));
  attempts.forEach((a, i) => attempts.slice(i + 1).forEach((b) => {
    if (a.kind === b.kind || !apart(a, b, probes)) return;
    differ++; const t = apart(a, b, asked); byTests += t; bySearch += t || camps.some((c) => { const [x, y] = [a, b].map((u) => c.findIndex((o) => o.includes(u.id))); return x >= 0 && y >= 0 && x !== y; });
  }));
  return { hits: [right(ids[Math.floor(rand() * N)]), right(vote(asked)), right(vote([...asked, ...report.corpus.map((c) => c.input[0])])), right(choose([], 1)), right(choose(found, 1)), right(choose([], 3)), right(choose(found, 3)), Number(attempts.some((a) => a.kind === 0))], differ, byTests, bySearch };
}

async function measure(s) {
  const rand = rng(SEED); const hits = ARMS.map(() => []); let differ = 0; let byTests = 0; let bySearch = 0;
  for (let c = 0; c < CASES; c++) { const r = await one(rand, s); r.hits.forEach((x, i) => hits[i].push(x)); differ += r.differ; byTests += r.byTests; bySearch += r.bySearch; }
  return { ...s, rates: Object.fromEntries(ARMS.map((a, i) => [a, mean(hits[i])])), pairsSeen: { differ, byTests: byTests / differ, byTestsAndSearch: bySearch / differ }, oneAnswer: paired(hits[4], hits[3]), threeAnswers: paired(hits[6], hits[5]), threeVsVote: paired(hits[6], hits[1]) };
}

if (!isMainThread) parentPort.postMessage(await measure(SETTINGS[workerData]));
else {
  const started = Date.now();
  const settings = await Promise.all(SETTINGS.map((_, i) => new Promise((ok, no) => { new Worker(new URL(import.meta.url), { workerData: i }).on('message', ok).on('error', no); })));
  save('questions', { settings: { attempts: N, inputs: INPUTS, cases: CASES, seed: SEED }, regimes: settings });
  console.log(`How often the chosen solution is right (${CASES} cases per column, ${((Date.now() - started) / 1000).toFixed(1)} s)\n`);
  console.log(table(['', ...settings.map((s) => s.name)], [...ARMS.map((a) => [a, ...settings.map((s) => pct(s.rates[a]))]), ['Real differences the tests show', ...settings.map((s) => pct(s.pairsSeen.byTests))], ['With the search', ...settings.map((s) => pct(s.pairsSeen.byTestsAndSearch))]]));
  for (const s of settings) console.log(`\n${s.name}\n  search or not, 1 answer:   ${points(s.oneAnswer)}\n  search or not, 3 answers:  ${points(s.threeAnswers)}\n  3 answers against a vote:  ${points(s.threeVsVote)}`);
}
