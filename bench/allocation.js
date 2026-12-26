// Does steering turns toward promising universes beat simpler ways to spend the same turn budget?
//
// This drives the shipped scheduler with simulated progress curves. The curves are assumptions, not
// measurements of any model, so the sweep includes worlds built to make adaptive spending fail.
import { chooseNext, hopeless } from '../src/intelligence/allocator.js';
import { clamp, gaussian, rng } from '../src/util.js';
import { mean, paired, pct, points, save, table } from './stats.js';

const CASES = Number(process.env.CASES ?? 4000); const BREADTH = process.env.BREADTH ? Number(process.env.BREADTH) : undefined; const FIELD = 8; const MAX = 6;
/** Each world returns the score a universe would show after turn t, and 1 means solved. */
const WORLDS = [
  { id: 'steady', name: 'Early progress predicts success', make: (r) => { const s = r() ** 1.6 * 0.42; return (t) => s * t + 0.05 * gaussian(r); } },
  { id: 'late', name: 'Slow starters win', make: (r) => { const late = r() < 0.25; const s = 0.1 + r() * 0.15; return (t) => (late ? (t < 4 ? 0.12 * t : t === 4 ? 0.7 : 1.05) : Math.min(0.85, 0.35 + s * t)) + 0.04 * gaussian(r); } },
  { id: 'luck', name: 'Success is luck, scores mean nothing', make: (r) => (() => (r() < 0.07 ? 1 : 0.2 + r() * 0.6)) },
  { id: 'easy', name: 'Most attempts succeed anyway', make: (r) => { const s = 0.3 + r() * 0.4; return (t) => s * t; } },
  // The two below were written after the scheduler was tuned, and it was not changed afterwards.
  { id: 'plateau', name: 'Held out: progress stalls, some break through', unseen: true, make: (r) => { const jump = r() < 0.35 ? 2 + Math.floor(r() * 5) : 99; const s = 0.25 + r() * 0.5; return (t) => (t >= jump ? 1 : s + 0.03 * t + 0.05 * gaussian(r)); } },
  { id: 'mixed', name: 'Held out: half steady, half pure luck', unseen: true, make: (r) => { if (r() < 0.5) return () => (r() < 0.06 ? 1 : 0.3 + r() * 0.5); const s = r() * 0.32; return (t) => s * t + 0.08 * gaussian(r); } },
];
const fresh = (world, r) => Array.from({ length: FIELD }, (_, i) => { const f = world.make(r); return { id: i, curve: Array.from({ length: MAX }, (_, t) => { const s = f(t + 1); return s >= 0.985 ? 1 : clamp(s, 0, 0.97); }) }; });

function play(field, budget, policy, r) {
  const us = field.map((f) => ({ id: f.id, scores: [], maxTurns: MAX, prior: { mean: 0.5, sd: 0.2 }, over: false, curve: f.curve }));
  let spent = 0; let first = null;
  const step = (u) => { const s = u.curve[u.scores.length]; u.scores.push(s); spent++; if (s >= 1) { first ??= spent; u.over = true; } if (u.scores.length >= MAX) u.over = true; };
  if (policy === 'sequential') { for (const u of us) while (!u.over && spent < budget) step(u); } else if (policy === 'halving') {
    let pool = us;
    while (pool.length && spent < budget) {
      const rung = Math.max(1, Math.floor(budget / 3 / pool.length));
      for (let k = 0; k < rung; k++) for (const u of pool) if (!u.over && spent < budget) step(u);
      const open = pool.filter((u) => !u.over).sort((a, b) => b.scores.at(-1) - a.scores.at(-1));
      pool = open.slice(0, Math.max(1, Math.ceil(open.length / 2)));
      if (!open.length) break;
    }
  } else {
    while (spent < budget) {
      const u = chooseNext(us.filter((x) => !x.over), { rand: r, policy: policy === 'even' ? 'even' : 'adaptive', turnsLeft: policy === 'wide' ? Infinity : budget - spent, breadth: BREADTH });
      if (!u) break;
      step(u);
      if (policy === 'stop') for (const h of hopeless(us.map((x) => ({ ...x, finished: x.over })))) us[h.id].over = true;
    }
  }
  return { solved: Number(first != null), spent, first: first ?? budget };
}

const ARMS = { sequential: 'One at a time, each to the end', even: 'All at once, evenly', halving: 'Successive halving', wide: 'Adaptive, ignoring the budget', adaptive: 'PARALLEL', stop: 'PARALLEL with auto stop' };
const out = { settings: { universes: FIELD, maxTurns: MAX, cases: CASES }, worlds: [] };
const started = Date.now();
for (const world of WORLDS) for (const budget of [12, 24]) {
  const r = rng(7); const got = Object.fromEntries(Object.keys(ARMS).map((k) => [k, []]));
  for (let c = 0; c < CASES; c++) { const field = fresh(world, r); for (const k of Object.keys(ARMS)) got[k].push(play(field, budget, k, r)); }
  const col = (k, f) => got[k].map((x) => x[f]);
  out.worlds.push({ id: world.id, name: world.name, heldOut: !!world.unseen, budget, solved: Object.fromEntries(Object.keys(ARMS).map((k) => [k, mean(col(k, 'solved'))])), spent: Object.fromEntries(Object.keys(ARMS).map((k) => [k, mean(col(k, 'spent'))])), firstSolution: Object.fromEntries(Object.keys(ARMS).map((k) => [k, mean(col(k, 'first'))])), adaptiveVsEven: paired(col('adaptive', 'solved'), col('even', 'solved')), adaptiveVsWide: paired(col('adaptive', 'solved'), col('wide', 'solved')), adaptiveVsSequential: paired(col('adaptive', 'solved'), col('sequential', 'solved')), stopVsAdaptive: paired(col('stop', 'solved'), col('adaptive', 'solved')) });
}
const seconds = (Date.now() - started) / 1000;
save('allocation', out);
console.log(`How often at least one of ${FIELD} universes solves the goal, for the same turn budget (${CASES} cases each, ${seconds.toFixed(1)} s)\n`);
console.log(table(['World', 'Turns', ...Object.values(ARMS)], out.worlds.map((w) => [w.name, w.budget, ...Object.keys(ARMS).map((k) => pct(w.solved[k]))])));
console.log('\nAverage turns actually spent\n');
console.log(table(['World', 'Budget', ...Object.values(ARMS)], out.worlds.map((w) => [w.name, w.budget, ...Object.keys(ARMS).map((k) => w.spent[k].toFixed(1))])));
for (const w of out.worlds) console.log(`\n${w.name}, ${w.budget} turns\n  adaptive against even:         ${points(w.adaptiveVsEven)}\n  adaptive against one by one:   ${points(w.adaptiveVsSequential)}\n  auto stop against no stopping: ${points(w.stopVsAdaptive)}`);
