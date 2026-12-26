import { clamp, gaussian } from '../util.js';

/**
 * Decides which universe gets the next turn, and which are no longer worth funding.
 *
 * Each universe is a small belief about its final score: a mean that extrapolates the progress so
 * far with a shrinking gain per turn, and an uncertainty that narrows with evidence. The next turn
 * goes to the highest random draw from those beliefs (Thompson sampling), so strong candidates get
 * most of the budget while uncertain ones still get a chance.
 */
export function belief(u, prior = { mean: 0.5, sd: 0.25 }) {
  const h = u.scores ?? [];
  const n = h.length;
  if (!n) return { mean: prior.mean, sd: prior.sd };
  const last = h[n - 1];
  const previous = n > 1 ? h[n - 2] : 0;
  const turnsLeft = Math.max(0, (u.maxTurns ?? 6) - n);
  const gain = Math.max(0, last - previous) * 0.5 + (1 - last) * 0.15;
  let projected = last;
  let g = gain;
  for (let i = 0; i < turnsLeft; i++) { projected += g * (1 - projected); g *= 0.6; }
  const w = n / (n + 1); // the learned prior fades as evidence arrives
  return { mean: clamp(w * projected + (1 - w) * prior.mean), sd: (turnsLeft ? 0.28 : 0.05) / Math.sqrt(n + 0.5) };
}

/**
 * Work that stops halfway is worth nothing, so a small budget must not be spread over a wide field.
 * Keep only as many universes in play as the remaining turns can carry to the end, times `breadth`
 * because many finish early or drop out. Universes that are already under way come first.
 */
export const BREADTH = 2;
export const turnsNeeded = (u) => Math.max(1, (u.maxTurns ?? 6) - (u.scores?.length ?? 0));
function affordable(ready, turnsLeft, breadth, mayWait) {
  const order = ready.map((u) => ({ u, started: (u.scores?.length ?? 0) > 0, m: belief(u, u.prior).mean })).sort((a, b) => b.started - a.started || b.m - a.m);
  const keep = [];
  let cost = 0;
  for (const { u } of order) {
    if ((keep.length || mayWait) && cost + turnsNeeded(u) > turnsLeft * breadth) break;
    keep.push(u); cost += turnsNeeded(u);
  }
  return ready.filter((u) => keep.includes(u));
}

/**
 * @param {object[]} ready      universes that could run now
 * @param {string}   o.policy   'adaptive', 'even', or 'finish' (carry each one to its end before starting more)
 * @param {number}   o.turnsLeft budget left for these, not counting what running universes will need
 * @param {boolean}  o.mayWait  return null when nothing is worth starting yet, because others are running
 */
export function chooseNext(ready, { rand = Math.random, policy = 'adaptive', minTurns = 1, turnsLeft = Infinity, breadth = policy === 'finish' ? 1 : BREADTH, mayWait = false } = {}) {
  if (policy !== 'even') ready = affordable(ready, turnsLeft, breadth, mayWait);
  if (!ready.length) return null;
  const fewest = Math.min(...ready.map((u) => u.scores?.length ?? 0));
  // Everyone gets a first look before anyone gets a second one; "even" keeps doing that forever.
  if (policy === 'even' || fewest < minTurns) return ready.find((u) => (u.scores?.length ?? 0) === fewest);
  let best = null;
  let bestDraw = -Infinity;
  for (const u of ready) {
    const b = belief(u, u.prior);
    const draw = b.mean + b.sd * gaussian(rand);
    if (draw > bestDraw) { bestDraw = draw; best = u; }
  }
  return best;
}

/** P(a > b) for two independent normals. */
function beats(a, b) {
  const z = (a.mean - b.mean) / Math.hypot(a.sd, b.sd, 1e-6);
  const t = 1 / (1 + 0.2316419 * Math.abs(z));
  const tail = 0.3989423 * Math.exp(-z * z / 2) * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274))));
  return z > 0 ? 1 - tail : tail;
}

/** Universes whose chance of ending up best has fallen below `threshold`. Never empties the field. */
export function hopeless(universes, { minTurns = 2, threshold = 0.06, keep = 2 } = {}) {
  const b = universes.map((u) => ({ u, ...belief(u, u.prior) })).sort((x, y) => y.mean - x.mean);
  const leader = b[0];
  return b.slice(keep).filter((x) => !x.u.finished && (x.u.scores?.length ?? 0) >= minTurns)
    .map((x) => ({ id: x.u.id, chance: beats(x, leader) })).filter((x) => x.chance < threshold);
}
