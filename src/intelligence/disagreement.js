/**
 * Find inputs on which solutions behave differently, without anyone writing a test for it.
 *
 * Start from calls the project's own tests make, change them a little at a time, run every
 * solution on the same input, and keep what splits them. Then shrink each finding until nothing
 * more can be removed. This is differential testing (McKeeman, 1998) with several candidate
 * solutions as each other's reference. No model is involved, and no solution is assumed right.
 *
 * Inputs and outcomes are in the wire format of src/probe/wire.js.
 */

// ---------------------------------------------------------------- comparing

const LEVELS = ['refuse', 'count', 'value', 'order'];
const tidy = (n) => (Number.isInteger(n) ? n : Number(n.toPrecision(12)));
const canon = (w, loose) => {
  if (typeof w === 'number') return String(loose ? tidy(w) : w);
  if (w === null || typeof w !== 'object') return JSON.stringify(w);
  if (Array.isArray(w)) { const xs = w.map((x) => canon(x, loose)); return `[${(loose ? xs.sort() : xs).join()}]`; }
  if (w.$ === 'set' || w.$ === 'map') { const xs = w.v.map((x) => canon(x, false)); return `${w.$}[${(loose ? xs.sort() : xs).join()}]`; }
  return `{${Object.keys(w).sort().map((k) => `${JSON.stringify(k)}:${canon(w[k], loose)}`).join()}}`;
};
const size = (w) => (Array.isArray(w) ? w.length : w?.$ === 'map' || w?.$ === 'set' ? w.v.length : null);
const kind = (o) => (o.threw ? 'refuses' : o.hung ? 'hangs' : 'answers');

const blank = (w) => (typeof w === 'number' ? 0 : w === null || typeof w !== 'object' ? w : Array.isArray(w) ? w.map(blank) : Object.fromEntries(Object.entries(w).map(([k, v]) => [k, blank(v)])));
/** Same answer except for the numbers in it: a rounding rule, a lost cent, a different rate. */
const onlyAmounts = (d, outcomes) => d.level === 'value' && new Set(Object.keys(d.keys).map((u) => canon(blank(outcomes[u].value), true))).size === 1;

/** What an outcome looks like at one level of detail. Two solutions agree there when these match. */
export function lookAt(level, o) {
  if (!o || o.missing) return null;
  if (level === 'refuse' || !('value' in o)) return kind(o);
  if (level === 'count') return `answers with ${size(o.value)}`;
  return canon(o.value, level === 'value');
}
/** The coarsest level at which these outcomes differ, or null when they all agree. */
export function compare(outcomes) {
  const present = Object.entries(outcomes).filter(([, o]) => o && !o.missing);
  if (present.length < 2) return null;
  const split = (level) => { const keys = Object.fromEntries(present.map(([u, o]) => [u, lookAt(level, o)])); return new Set(Object.values(keys)).size > 1 ? { level, keys } : null; };
  const first = split('refuse');
  if (first) return first;
  if (!('value' in present[0][1])) return null; // everyone refuses: the wording may differ
  if (present.every(([, o]) => size(o.value) !== null)) { const c = split('count'); if (c) return c; }
  return split('value') ?? split('order');
}
/** Same letters for the same behavior, in a fixed order, so equal splits get equal names. */
const pattern = (ids, keys) => { const seen = new Map(); return ids.map((u) => { if (keys[u] == null) return '-'; if (!seen.has(keys[u])) seen.set(keys[u], seen.size); return seen.get(keys[u]); }).join('.'); };

// ---------------------------------------------------------------- inventing inputs

const isLeaf = (w) => w === null || typeof w !== 'object' || (w.$ && w.$ !== 'map' && w.$ !== 'set' && w.$ !== 'plain');
/** Every place in an input, with a name that stays the same for all elements of a list. */
function places(root) {
  const out = [];
  const go = (w, path, name) => {
    out.push({ w, path, name });
    if (isLeaf(w)) return;
    if (Array.isArray(w)) w.forEach((x, i) => go(x, [...path, i], `${name}.*`));
    else for (const k of Object.keys(w)) if (k !== '$') go(w[k], [...path, k], `${name}.${k}`);
  };
  root.forEach((x, i) => go(x, [i], String(i)));
  return out;
}
const put = (root, path, value, drop) => {
  const next = structuredClone(root); let at = next;
  for (const k of path.slice(0, -1)) at = at[k];
  const k = path.at(-1);
  if (!drop) at[k] = value; else if (Array.isArray(at)) at.splice(k, 1); else delete at[k];
  return next;
};
/** Values seen at each place. Reusing them keeps invented inputs believable. */
function learn(inputs) {
  const pool = new Map();
  for (const input of inputs) for (const { w, name } of places(input)) {
    if (!pool.has(name)) pool.set(name, new Map());
    const at = pool.get(name); if (at.size < 60) at.set(JSON.stringify(w), w);
  }
  return new Map([...pool].map(([k, v]) => [k, [...v.values()]]));
}

/** Give every number at one place a small round value. Ties and exact matches, where rules differ, become common. */
function shrinkNumbers(input, rand) {
  const next = structuredClone(input); const units = new Map();
  for (const { w, path, name } of places(input)) {
    if (typeof w !== 'number' || w <= 0) continue;
    if (!units.has(name)) units.set(name, rand() < 0.6 ? 10 ** Math.floor(Math.log10(w)) : 1);
    let at = next; for (const k of path.slice(0, -1)) at = at[k];
    at[path.at(-1)] = (1 + Math.floor(rand() * 9)) * (Number.isInteger(w) ? Math.max(1, units.get(name)) : units.get(name));
  }
  return next;
}

/** Text with symbols in it probably follows a grammar. Plain words are more likely names, which are reused whole. */
const isText = (s) => /[^\p{L}\p{N}_ '\-]/u.test(s);
const pieces = (s) => s.match(/\p{L}+|\p{N}+|\s+|[^\p{L}\p{N}\s]/gu) ?? [];
/** Take text apart into words, numbers and symbols, and put it together differently. */
function rewrite(s, known, rand, wild) {
  const any = (xs) => xs[Math.floor(rand() * xs.length)];
  const all = [...new Set(known.filter((x) => typeof x === 'string').flatMap(pieces))];
  const now = pieces(s); const i = Math.floor(rand() * now.length); const c = [...now];
  const op = any(wild ? ['odd', 'odd', 'cut', 'insert'] : ['drop', 'drop', 'repeat', 'insert', 'insert', 'replace', 'swap', 'number', 'join', 'cut']);
  if (op === 'drop' && c.length > 1) c.splice(i, 1);
  else if (op === 'repeat' && c.length) c.splice(i, 0, c[i]);
  else if (op === 'replace' && c.length) c[i] = any(all);
  else if (op === 'swap' && c.length > 1) { const j = Math.min(i + 1, c.length - 1); [c[i], c[j]] = [c[j], c[i]]; }
  else if (op === 'number') { const j = c.findIndex((x, k) => k >= i && /^\p{N}/u.test(x)); if (j < 0) return s; c[j] = any(['0', '1', `0${c[j]}`, String(Number(c[j]) + 1), String(Number(c[j]) * 10)]); }
  else if (op === 'join') { const other = pieces(any(known.filter((x) => typeof x === 'string'))); return [...now.slice(0, i), ...other.slice(Math.floor(rand() * other.length))].join(''); }
  else if (op === 'cut') return rand() < 0.5 ? c.slice(0, i).join('') : c.slice(i).join('');
  else if (op === 'odd') c.splice(i, 0, any([' ', '\\', '%', '"', "'", '.', '..', '/', '\n', '\t', 'é', '\u0000', '-', '+', '#', '[', ']', '{', '}', '(', ')', ':', ',', ';', '&', '=', '*', '?', '!', '~', '@', '$', '|', '<', '>']));
  else c.splice(i, 0, any(all) ?? '');
  return c.join('');
}

export function vary(input, pool, rand, wild) {
  const any = (xs) => xs[Math.floor(rand() * xs.length)];
  if (!wild && rand() < 0.12) return shrinkNumbers(input, rand);
  const spots = places(input);
  for (let tries = 0; tries < 12; tries++) {
    const { w, path, name } = any(spots);
    const known = pool.get(name) ?? [];
    if (Array.isArray(w)) {
      const more = pool.get(`${name}.*`) ?? w;
      const op = any(wild ? ['empty', 'remove', 'insert'] : ['remove', 'insert', 'insert', 'repeat', 'swap', 'known']);
      if (op === 'empty' && w.length) return put(input, path, []);
      if (op === 'remove' && w.length > 1) return put(input, [...path, Math.floor(rand() * w.length)], null, true);
      if (op === 'insert' && more.length && w.length < 12) { const c = [...w]; c.splice(Math.floor(rand() * (w.length + 1)), 0, structuredClone(any(more))); return put(input, path, c); }
      if (op === 'repeat' && w.length && w.length < 12) return put(input, path, [...w, structuredClone(any(w))]);
      if (op === 'swap' && w.length > 1) { const c = [...w]; const [i, j] = [Math.floor(rand() * c.length), Math.floor(rand() * c.length)]; if (i !== j) { [c[i], c[j]] = [c[j], c[i]]; return put(input, path, c); } }
      if (op === 'known' && known.length > 1) return put(input, path, structuredClone(any(known)));
      continue;
    }
    if (typeof w === 'number') {
      if (wild) return put(input, path, any([0, -w || -1, w + 0.5, w * 1000, -1, String(w)]));
      const nums = known.filter((x) => typeof x === 'number'); const [lo, hi] = [Math.min(...nums, w), Math.max(...nums, w)];
      const whole = nums.every(Number.isInteger) && Number.isInteger(w);
      const inside = (x) => Math.max(lo > 0 ? (whole ? 1 : Number.EPSILON) : lo, x);
      const next = any([() => inside(w - 1), () => w + 1, () => any(nums.length ? nums : [w]), () => inside(w / 2), () => w * 2, () => lo + rand() * (hi - lo), () => 1 + rand() * Math.max(1, hi / 10)])();
      return put(input, path, whole ? Math.round(next) : next);
    }
    if (typeof w === 'string') {
      const others = known.filter((x) => typeof x === 'string' && x !== w);
      if (known.some((x) => typeof x === 'string' && isText(x)) && rand() < 0.85) { const next = rewrite(w, known.length ? known : [w], rand, wild); if (next !== w && next.length < 400) return put(input, path, next); continue; }
      if (wild && /^\d+$/.test(w) && rand() < 0.3) return put(input, path, Number(w));
      if (wild) return put(input, path, any(['', ` ${w}`, w.toUpperCase(), `${w}é`, w.slice(0, -1), `${w}${w}`]));
      if (others.length && (known.length < 12 || rand() < 0.6)) return put(input, path, any(others)); // a short list of values is probably a fixed set
      if (w.length > 1) { const [a, b] = [Math.floor(rand() * w.length), Math.floor(rand() * w.length)].sort((p, q) => p - q); return put(input, path, any([w.slice(0, a) + w.slice(b), w.slice(0, b) + w.slice(a), others.length ? w.slice(0, a) + any(others).slice(a) : w])); }
      continue;
    }
    if (typeof w === 'boolean') return put(input, path, !w);
    if (wild) { if (typeof path.at(-1) === 'string' && rand() < 0.5) return put(input, path, null, true); return put(input, path, any([null, { $: 'undefined' }])); }
    if (known.length > 1) return put(input, path, structuredClone(any(known)));
  }
  return input;
}

/** How hard an input is to read. Shrinking makes this as small as it can. */
export function effort(input) {
  let n = 0;
  for (const { w } of places(input)) {
    n += 3;
    if (typeof w === 'number') { const digits = String(Math.abs(w)).replace(/^0\.?|0+$|\./g, ''); n += digits.length * 2 + (w < 0 ? 2 : 0) + (Number.isInteger(w) ? 0 : 4) + Math.log10(Math.abs(w) + 1) * 0.6; } else if (typeof w === 'string') n += isText(w) ? w.length * 0.6 + pieces(w).length * 0.4 : Math.max(0, w.length - 8) * 0.6; // short names cost nothing, so they stay readable
  }
  return n;
}
function* simpler(input, pool, wild) {
  for (const { w, path, name } of places(input)) {
    if (Array.isArray(w)) {
      for (let half = Math.floor(w.length / 2); half >= 1; half = Math.floor(half / 2)) for (let i = 0; i + half <= w.length; i += half) if (w.length > half || wild) yield put(input, path, [...w.slice(0, i), ...w.slice(i + half)]);
    } else if (typeof w === 'number') {
      for (const x of [1, 10, 100, 1000, Math.round(w / 2), Math.round(w / 10) * 10, Math.round(w / 100) * 100, w - 1, ...(wild ? [0, -1] : [])]) if (x !== w && (wild || (x > 0) === (w > 0))) yield put(input, path, x);
    } else if (typeof w === 'string') {
      const known = pool.get(name) ?? [];
      if (isText(w) || known.some((x) => typeof x === 'string' && isText(x))) {
        const c = pieces(w);
        for (let half = Math.floor(c.length / 2); half >= 1; half = Math.floor(half / 2)) for (let i = 0; i + half <= c.length; i += half) yield put(input, path, [...c.slice(0, i), ...c.slice(i + half)].join(''));
        for (let i = 0; i < c.length; i++) if (c[i].length > 1) yield put(input, path, c.map((x, k) => (k === i ? x[0] : x)).join(''));
        continue;
      }
      for (const x of known.slice(0, 6)) if (typeof x === 'string' && x !== w) yield put(input, path, x);
      if (w.length > 1 && (wild || (pool.get(name)?.length ?? 0) >= 12 || (pool.get(name)?.length ?? 0) < 2)) { yield put(input, path, w.slice(0, Math.ceil(w.length / 2))); yield put(input, path, w.slice(Math.floor(w.length / 2))); for (let i = 0; i < Math.min(w.length, 12); i++) yield put(input, path, w.slice(0, i) + w.slice(i + 1)); }
    } else if (wild && typeof path.at(-1) === 'string') yield put(input, path, null, true);
  }
}

// ---------------------------------------------------------------- the search

const pairs = (ids, keys) => { const out = []; ids.forEach((a, i) => ids.slice(i + 1).forEach((b) => { if (keys[a] != null && keys[b] != null && keys[a] !== keys[b]) out.push(`${a}|${b}`); })); return out; };

/**
 * @param {string[]} ids                              the solutions
 * @param {Record<string, any[][]>} seeds             known calls: function -> list of arguments
 * @param {(call:string, inputs:any[][], fresh?:boolean) => Promise<Record<string,object>[]>} ask
 *        runs every solution on every input; `fresh` asks for a clean process
 * @returns {{questions: object[], tried: number, agreed: number, calls: object[], corpus: object[]}}
 */
export async function findDisagreements({ ids, seeds, ask, rand, inputs = 3000, ms = 8000, most = 6, onProgress = () => {}, now = Date.now }) {
  const end = now() + ms;
  const calls = Object.keys(seeds).filter((c) => seeds[c].length);
  const report = { questions: [], tried: 0, agreed: 0, calls: [], corpus: [] };
  for (const [n, call] of calls.entries()) {
    const stopAt = now() + (end - now()) / (calls.length - n) * 0.6;
    const began = now(); const pool = learn(seeds[call]);
    const seen = new Set(); const parents = []; const found = new Map();
    const stats = { call, tried: 0, agreed: 0 };
    const take = async (batch) => {
      const outcomes = await ask(call, batch.map((b) => b.input));
      batch.forEach((b, i) => {
        const o = outcomes[i];
        if (Object.values(o).filter((x) => x && !x.missing).length < 2) return;
        stats.tried++;
        const diff = compare(o);
        if (report.corpus.length < 800 && !Object.values(o).some((x) => x?.hung) && (!diff || stats.tried % 4 === 0)) report.corpus.push({ call, input: b.input, outcomes: o });
        if (!diff) { stats.agreed++; return; }
        b.refused = diff.level === 'refuse';
        const key = `${diff.level}/${pattern(ids, diff.keys)}`;
        const old = found.get(key); const amounts = onlyAmounts(diff, o);
        if (!old) { found.set(key, { key, call, level: diff.level, keys: diff.keys, pattern: pattern(ids, diff.keys), input: b.input, wild: b.wild, amounts, seen: 1 }); if (!b.refused) parents.push(b); return; }
        old.seen++;
        const better = [old.wild - b.wild, amounts - old.amounts, effort(old.input) - effort(b.input)].find((x) => x) ?? 0;
        if (better > 0) Object.assign(old, { input: b.input, wild: b.wild, keys: diff.keys, amounts });
      });
      onProgress({ call, tried: report.tried + stats.tried, agreed: report.agreed + stats.agreed, found: report.questions.length + found.size });
    };
    const first = [];
    for (const input of seeds[call]) { const k = JSON.stringify(input); if (!seen.has(k) && k.length < 6000) { seen.add(k); first.push({ input, wild: false }); } }
    parents.push(...first);
    for (let i = 0; i < first.length; i += 64) await take(first.slice(i, i + 64));
    let dry = 0;
    while (stats.tried < inputs && now() < stopAt && dry < 40) {
      // Believable inputs first. Strange ones when those run out, or when most of the time is gone.
      const wild = stats.tried > inputs * 0.7 || dry > 3 || now() > began + (stopAt - began) * 0.7;
      const batch = [];
      for (let i = 0; i < 200 && batch.length < 64; i++) {
        const from = parents[Math.floor(rand() * parents.length)];
        let input = from.input; const steps = 1 + Math.floor(rand() * 3);
        for (let s = 0; s < steps; s++) input = vary(input, pool, rand, wild);
        const k = JSON.stringify(input);
        if (seen.has(k) || k.length > 6000) continue;
        seen.add(k); batch.push({ input, wild: wild || from.wild });
      }
      if (!batch.length) { dry++; continue; }
      await take(batch);
      // Go on from inputs that every solution accepts. Refused ones hide everything that comes after.
      if (parents.length < 600) parents.push(...batch.filter((b) => !b.wild && !b.refused && rand() < 0.15));
    }

    // Keep the findings that tell a person something new, simplest first.
    const camps = (f) => Object.values(Object.groupBy(Object.values(f.keys), (k) => k)).map((c) => c.length);
    const fewest = (f) => Math.min(...camps(f));
    const rank = (f) => [f.wild ? 1 : 0, LEVELS.indexOf(f.level) + (f.level === 'value' && !f.amounts ? 0.5 : 0), new Set(Object.values(f.keys)).size, fewest(f), -f.seen];
    const order = [...found.values()].sort((a, b) => { const [x, y] = [rank(a), rank(b)]; const i = x.findIndex((v, k) => v !== y[k]); return i < 0 ? 0 : x[i] - y[i]; });
    const told = new Set(); const kept = [];
    for (const f of order) {
      const apart = pairs(ids, f.keys); const news = apart.some((p) => !told.has(p));
      const many = new Set(Object.values(f.keys)).size > 2;
      if (!news && (many || fewest(f) > 1)) continue; // a mixture of splits already on the list
      f.minor = f.level === 'order' || (!news && (f.wild || (f.level === 'value' && !f.amounts)));
      if (kept.filter((k) => k.minor === f.minor).length >= (f.minor ? 3 : most)) continue;
      kept.push(f); apart.forEach((p) => told.add(p));
    }

    const earlier = report.questions.length;
    for (const [i, f] of kept.entries()) {
      onProgress({ call, tried: report.tried + stats.tried, agreed: report.agreed + stats.agreed, found: earlier + kept.length, shrinking: { at: i + 1, of: kept.length } });
      const holds = (o) => { const d = compare(o); return d?.level === f.level && pattern(ids, d.keys) === f.pattern && (!f.amounts || onlyAmounts(d, o)); };
      let best = f.input;
      for (let round = 0; round < 30 && now() < end; round++) {
        const cost = effort(best);
        const options = []; const known = new Set();
        for (const c of simpler(best, pool, f.wild)) { const k = JSON.stringify(c); if (!known.has(k) && effort(c) < cost - 1e-9) { known.add(k); options.push(c); } if (options.length >= 160) break; }
        if (!options.length) break;
        options.sort((a, b) => effort(a) - effort(b));
        const got = await ask(call, options);
        const hit = got.findIndex(holds);
        if (hit < 0) break;
        best = options[hit];
      }
      // Ask again in clean processes. Whatever does not repeat is luck, not a disagreement.
      const [once] = await ask(call, [best], true); const [twice] = await ask(call, [best], true);
      const d = compare(once);
      if (!holds(once) || !holds(twice) || ids.some((u) => lookAt('order', once[u]) !== lookAt('order', twice[u]))) continue;
      const groups = new Map();
      for (const u of ids) if (d.keys[u] != null) groups.set(d.keys[u], [...(groups.get(d.keys[u]) ?? []), u]);
      report.questions.push({
        call, level: f.level, input: best, wild: f.wild, minor: f.minor, amounts: f.amounts, seen: f.seen,
        options: [...groups].map(([, us]) => ({ universes: us, outcome: once[us[0]], varies: new Set(us.map((u) => lookAt('order', once[u]))).size > 1 })).sort((a, b) => b.universes.length - a.universes.length),
      });
    }
    report.tried += stats.tried; report.agreed += stats.agreed; report.calls.push(stats);

    // Keep only answers that come out the same in a new process. Code that counts, draws random
    // numbers or reads the clock would otherwise look changed when the result is checked later.
    // Asking in the opposite order also exposes code that merely counts its calls.
    const mine = report.corpus.filter((c) => c.call === call).reverse();
    if (mine.length) {
      const again = await ask(call, mine.map((c) => c.input), true);
      const same = (x, y) => !x || x.missing || lookAt('order', x) === lookAt('order', y);
      const steady = new Set(mine.filter((c, i) => ids.every((u) => same(c.outcomes[u], again[i][u]))));
      report.corpus = report.corpus.filter((c) => c.call !== call || steady.has(c));
    }
  }
  return report;
}
