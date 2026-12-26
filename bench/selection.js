// Does cross-examination pick better solutions than simpler ways, for the same number of attempts?
//
// Every attempt is a real function that really runs. An attempt's own tests expect whatever that
// attempt believes, because that is how tests written by the author of a bug behave. All attempts
// pass the project's visible checks, so those cannot tell them apart. No language model is involved:
// how often attempts are right, and how often they share a mistake, are inputs that we sweep.
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads';
import { crossExamine, objectives, rank } from '../src/intelligence/consensus.js';
import { rng } from '../src/util.js';
import { mean, paired, pct, points, save, table } from './stats.js';
import { same, TASKS } from './tasks.js';

const N = 6; const TESTS = 4; const CASES = Number(process.env.CASES ?? 3000);
const REGIMES = [
  { id: 'independent', name: 'Mistakes are independent', right: 0.4, shared: 0 },
  { id: 'hard', name: 'Mostly wrong, independent', right: 0.2, shared: 0 },
  { id: 'shared', name: 'Most wrong attempts share one mistake', right: 0.4, shared: 0.8 },
  { id: 'trap', name: 'A popular misreading outnumbers the right answer', right: 0.25, shared: 0.9 },
];

function field(rand, regime) {
  const task = TASKS[Math.floor(rand() * TASKS.length)];
  const trap = 1 + Math.floor(rand() * (task.solutions.length - 1));
  const pick = () => (rand() < regime.right ? 0 : rand() < regime.shared ? trap : 1 + Math.floor(rand() * (task.solutions.length - 1)));
  const attempts = Array.from({ length: N }, (_, i) => ({ id: `u${i}`, kind: pick() }));
  const run = (a, input) => task.solutions[a.kind](structuredClone(input));
  const tests = attempts.flatMap((a) => Array.from({ length: TESTS }, (_, k) => {
    const input = task.input(rand); const expected = run(a, input);
    return { id: `${a.id}:${k}`, author: a.id, file: 't', name: `${k}`, input, expected, results: Object.fromEntries(attempts.map((b) => [b.id, same(run(b, input), expected)])) };
  }));
  return { task, attempts, tests, run };
}

/** Selection exactly as the product does it: the shipped functions with the shipped weights. */
function examined(f, rand, questions) {
  const ids = f.attempts.map((a) => a.id); const prior = Object.fromEntries(ids.map((i) => [i, 1])); const rulings = {};
  let r = crossExamine(ids, f.tests, prior, rulings); let asked = 0;
  while (asked < questions) {
    const g = r.contested.find((c) => !c.ruling);
    if (!g) break;
    asked++;
    // The person answers one question correctly: is this expectation what we want?
    for (const c of g.claims) { const t = f.tests.find((x) => x.id === c.id); rulings[c.id] = same(f.task.solutions[0](structuredClone(t.input)), t.expected) ? 'required' : 'dismissed'; }
    r = crossExamine(ids, f.tests, prior, rulings);
  }
  const order = rank(objectives(ids.map((id) => ({ id, correct: 1, agreement: r.agreement[id], lines: 1, tokens: 1 }))));
  const best = order.filter((o) => o.score > order[0].score - 1e-9);
  return { id: best[Math.floor(rand() * best.length)].id, asked };
}
/** Plurality voting: group attempts by identical behavior on all test inputs, take the largest group. */
function plurality(f, rand) {
  const groups = new Map();
  for (const a of f.attempts) { const k = JSON.stringify(f.tests.map((t) => f.run(a, t.input))); groups.set(k, [...(groups.get(k) ?? []), a.id]); }
  const most = Math.max(...[...groups.values()].map((g) => g.length)); const tied = [...groups.values()].filter((g) => g.length === most);
  return tied[Math.floor(rand() * tied.length)][0];
}

const ARMS = ['One attempt', 'Six attempts, random pick', 'Six attempts, majority vote', 'Cross-examination', 'Cross-examination, 1 answer', 'Cross-examination, 3 answers', 'Any attempt was right'];

function measure(regime) {
  const rand = rng(42); const hits = ARMS.map(() => []); const asked = [];
  for (let c = 0; c < CASES; c++) {
    const f = field(rand, regime); const right = (id) => Number(f.attempts.find((a) => a.id === id).kind === 0);
    const three = examined(f, rand, 3); asked.push(three.asked);
    [right('u0'), right(`u${Math.floor(rand() * N)}`), right(plurality(f, rand)), right(examined(f, rand, 0).id), right(examined(f, rand, 1).id), right(three.id), Number(f.attempts.some((a) => a.kind === 0))].forEach((x, i) => hits[i].push(x));
  }
  const vs = (a, b) => paired(hits[a], hits[b]);
  return { ...regime, rates: Object.fromEntries(ARMS.map((a, i) => [a, mean(hits[i])])), questionsAsked: mean(asked), examVsRandom: vs(3, 1), examVsVote: vs(3, 2), oneAnswerVsVote: vs(4, 2) };
}

if (!isMainThread) parentPort.postMessage(measure(REGIMES[workerData]));
else {
  const started = Date.now();
  const regimes = await Promise.all(REGIMES.map((_, i) => new Promise((ok, no) => { new Worker(new URL(import.meta.url), { workerData: i }).on('message', ok).on('error', no); })));
  const seconds = (Date.now() - started) / 1000;
  save('selection', { settings: { attempts: N, testsPerAttempt: TESTS, cases: CASES }, regimes });
  console.log(`How often the chosen solution is right (${CASES} cases per column, ${seconds.toFixed(1)} s)\n`);
  console.log(table(['', ...REGIMES.map((r) => r.name)], ARMS.map((a) => [a, ...regimes.map((r) => pct(r.rates[a]))])));
  for (const r of regimes) console.log(`\n${r.name}\n  against a random pick:          ${points(r.examVsRandom)}\n  against a majority vote:        ${points(r.examVsVote)}\n  with one answer, against vote:  ${points(r.oneAnswerVsVote)}`);
}
