import { clamp } from '../util.js';

/**
 * Turn a cross-examination matrix into claims, trust and agreement.
 *
 * A claim is one test, written by one universe. It ran against every solution. Tests written by
 * models can be wrong, so neither tests nor solutions are assumed right: each is weighted by the
 * other until the weights settle, in the spirit of CodeT (arXiv 2207.10397). A universe's own
 * tests never count toward its own agreement score.
 *
 * Majorities can be wrong too. Claims that split the field are therefore returned as `contested`
 * and a user's ruling always replaces the computed trust.
 *
 * @param {string[]} universes
 * @param {{id:string, author:string, results:Record<string,boolean|null>}[]} tests  null = could not run
 * @param {Record<string,number>} prior     share of the project's own checks that pass
 * @param {Record<string,'required'|'dismissed'>} rulings
 */
export function crossExamine(universes, tests, prior = {}, rulings = {}) {
  // A test its own author fails proves nothing. Examples nobody wrote (no author) ask a question but
  // do not vote: they count only once a person has answered.
  const written = tests.filter((t) => t.author != null);
  const claims = tests.filter((t) => (t.author == null ? rulings[t.id] : t.results[t.author] === true));
  const discarded = written.length - claims.filter((c) => c.author != null).length;
  // Tests that split the field the same way probably ask the same question, so they share one vote.
  const pattern = (c) => universes.map((u) => String(c.results[u])).join();
  const same = new Map();
  for (const c of claims) same.set(pattern(c), (same.get(pattern(c)) ?? 0) + 1);
  // What a person required comes before every vote. Whoever breaks it is known to be wrong
  // somewhere, so its opinion about everything else counts for less as well.
  const required = [...new Map(claims.filter((c) => rulings[c.id] === 'required').map((c) => [pattern(c), c])).values()];
  const faith = Object.fromEntries(universes.map((u) => [u, (prior[u] ?? 0.5) * 0.2 ** required.filter((c) => c.results[u] === false).length]));
  let weight = Object.fromEntries(universes.map((u) => [u, clamp(faith[u], 0.01, 1)]));
  let trust = {};
  let agreement = {};
  for (let round = 0; round < 20; round++) {
    trust = {};
    for (const c of claims) {
      if (rulings[c.id]) { trust[c.id] = rulings[c.id] === 'required' ? 1 : 0; continue; }
      let yes = 0; let all = 0;
      for (const u of universes) {
        if (u === c.author || c.results[u] == null) continue;
        all += weight[u];
        if (c.results[u]) yes += weight[u];
      }
      trust[c.id] = all ? yes / all : 0.5;
    }
    agreement = {};
    for (const u of universes) {
      let yes = 0; let all = 0;
      for (const c of claims) {
        if (c.author === u || c.results[u] == null || rulings[c.id] === 'required') continue;
        const w = trust[c.id] / same.get(pattern(c));
        all += w;
        if (c.results[u]) yes += w;
      }
      const peers = all ? yes / all : null;
      const ran = required.filter((c) => c.results[u] != null);
      // One broken requirement always costs more than every vote together can give back.
      agreement[u] = ran.length ? (ran.filter((c) => c.results[u]).length + 0.25 * (peers ?? 0.5)) / (ran.length + 0.25) : peers;
    }
    weight = Object.fromEntries(universes.map((u) => [u, clamp(faith[u] * (agreement[u] ?? 0.5), 0.01, 1)]));
  }
  const rows = claims.map((c) => {
    const ran = universes.filter((u) => c.results[u] != null);
    const pass = ran.filter((u) => c.results[u]);
    const share = ran.length ? pass.length / ran.length : 1;
    return { ...c, trust: trust[c.id], pass: pass.length, ran: ran.length, ruling: rulings[c.id] ?? null, contested: pass.length < ran.length, split: 4 * share * (1 - share) };
  });
  const own = rows.filter((r) => r.author != null);
  return {
    claims: own,
    answered: rows.filter((r) => r.author == null),
    contested: groupContested(own.filter((r) => r.contested), universes),
    agreement,
    discarded,
  };
}

/** Claims that split the field the same way are usually one question asked several times. */
function groupContested(rows, universes) {
  const groups = new Map();
  for (const r of rows) {
    const key = universes.map((u) => (r.results[u] == null ? '-' : r.results[u] ? '1' : '0')).join('');
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(r);
  }
  return [...groups.values()].map((claims) => ({
    ids: claims.map((c) => c.id),
    claims,
    results: claims[0].results,
    split: claims[0].split,
    ruling: claims.every((c) => c.ruling === claims[0].ruling) ? claims[0].ruling : null,
  })).sort((a, b) => !!a.ruling - !!b.ruling || b.split - a.split || b.claims.length - a.claims.length);
}

export const DEFAULT_WEIGHTS = { correct: 0.4, agreement: 0.35, lean: 0.15, thrift: 0.1 };

/**
 * Four objectives in 0..1, higher is better. Lean and thrift are relative to the best of the group
 * so they compare solutions rather than pretend to measure absolute quality.
 */
export function objectives(universes) {
  const least = (f) => Math.min(...universes.map(f).filter((x) => x > 0), Infinity);
  const minLines = least((u) => u.lines);
  const minTokens = least((u) => u.tokens);
  return universes.map((u) => ({
    id: u.id,
    correct: u.correct ?? 0,
    agreement: u.agreement ?? null,
    lean: u.lines > 0 ? clamp(minLines / u.lines) : 0,
    thrift: u.tokens > 0 ? clamp(minTokens / u.tokens) : 0,
  }));
}

const AXES = ['correct', 'agreement', 'lean', 'thrift'];
export function rank(objs, weights = DEFAULT_WEIGHTS) {
  const val = (o, k) => o[k] ?? 0;
  const dominates = (a, b) => AXES.every((k) => val(a, k) >= val(b, k) - 1e-9) && AXES.some((k) => val(a, k) > val(b, k) + 1e-9);
  const total = AXES.reduce((s, k) => s + (weights[k] ?? 0), 0) || 1;
  return objs.map((o) => ({
    ...o,
    score: AXES.reduce((s, k) => s + (weights[k] ?? 0) * val(o, k), 0) / total,
    frontier: !objs.some((p) => p !== o && dominates(p, o)),
  })).sort((a, b) => b.score - a.score);
}
