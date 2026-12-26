import { gaussian } from '../util.js';

/**
 * Stances are ways of attacking a problem, placed on six axes from -1 to 1. We choose a set that
 * is spread out in this space, because PlanSearch (arXiv 2409.03733) found that diversity of ideas,
 * not the number of samples, predicts how much search helps.
 *
 * axes: scope (small..large change), order (code first..tests first), abstraction (concrete..general),
 *       focus (inside-out..interface-in), reuse (write it..lean on what exists), risk (safe..bold)
 */
export const STANCES = [
  { id: 'smallest-change', name: 'Smallest change', v: [-1, 0, -0.8, -0.2, 0.5, -1], brief: 'Find the smallest diff that fully meets the goal. Touch as few files as possible, add no abstractions, and leave everything else exactly as it is.' },
  { id: 'tests-first', name: 'Tests first', v: [0, 1, -0.2, 0, 0, -0.6], brief: 'Before changing any behavior, write tests that pin down the goal, including edge cases and failure modes. Then write the simplest code that passes them.' },
  { id: 'model-first', name: 'Data model first', v: [0.4, 0.2, 0.8, -1, -0.3, 0], brief: 'Get the data representation right first. Choose structures that make invalid states impossible, then let the logic follow from them.' },
  { id: 'interface-first', name: 'Interface first', v: [0.3, -0.6, -0.3, 1, 0, 0.3], brief: 'Start from what the user or caller sees. Build the best possible interface, then fill in only the logic it needs.' },
  { id: 'exact-algorithm', name: 'Exact algorithm', v: [0.1, 0.3, 0.5, -0.8, -1, 0.7], brief: 'Treat this as an algorithm problem. Find a provably correct or optimal method, state its limits, and prefer correctness over brevity.' },
  { id: 'lean-on-existing', name: 'Build on what exists', v: [-0.4, -0.1, 0, 0, 1, -0.7], brief: 'Search the codebase and its current dependencies first. Reuse and extend existing patterns. Write new code only where nothing suitable exists.' },
  { id: 'rework', name: 'Rework the area', v: [1, 0, 0.6, -0.3, -0.5, 1], brief: 'Assume the current structure is part of the problem. Redesign the affected area so that the goal becomes easy, and remove code that is no longer needed.' },
  { id: 'performance', name: 'Performance first', v: [0.2, -0.2, 0.2, -0.7, -0.6, 0.4], brief: 'Measure first. Choose the approach with the best time and memory behavior at realistic sizes, and include a small benchmark that shows it.' },
  { id: 'defensive', name: 'Defensive', v: [0.2, 0.7, -0.1, 0.1, 0.1, -0.9], brief: 'Assume hostile or malformed input. Validate at the boundaries, handle every failure explicitly, and make errors easy to diagnose.' },
  { id: 'fast-prototype', name: 'Fast prototype', v: [-0.5, -1, -0.9, 0.5, 0.2, 0.6], brief: 'Get an end-to-end version working as quickly as possible, then harden only the parts that prove to matter.' },
];

const dist = (a, b) => Math.hypot(...a.map((x, i) => x - b[i]));

/**
 * Greedy farthest-point selection with a small learned bonus. `prior(stance)` returns
 * {mean, sd} from past missions; a draw from it nudges, but cannot override, the spread.
 */
export function proposeStrategies({ count, exclude = [], prior = () => ({ mean: 0.5, sd: 0 }), rand = Math.random, learnWeight = 0.8 }) {
  const taken = STANCES.filter((s) => exclude.includes(s.id));
  const pool = STANCES.filter((s) => !exclude.includes(s.id)).map((s) => {
    const p = prior(s.id);
    return { ...s, merit: p.mean + p.sd * gaussian(rand) };
  });
  const chosen = [];
  while (chosen.length < count && pool.length) {
    const against = [...taken, ...chosen];
    let best = 0;
    let bestValue = -Infinity;
    pool.forEach((s, i) => {
      const spread = against.length ? Math.min(...against.map((c) => dist(c.v, s.v))) : 1;
      const value = spread + learnWeight * (s.merit - 0.5);
      if (value > bestValue) { bestValue = value; best = i; }
    });
    chosen.push(pool.splice(best, 1)[0]);
  }
  return chosen.map(({ id, name, brief, merit }) => ({ stance: id, name, brief, merit: +merit.toFixed(3) }));
}

/** Smallest pairwise distance: how different the two most similar chosen stances are. */
export function spreadOf(stanceIds) {
  const v = stanceIds.map((id) => STANCES.find((s) => s.id === id)?.v).filter(Boolean);
  let min = Infinity;
  for (let i = 0; i < v.length; i++) for (let j = i + 1; j < v.length; j++) min = Math.min(min, dist(v[i], v[j]));
  return Number.isFinite(min) ? min : 0;
}
