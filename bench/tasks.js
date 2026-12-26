// Small problems with one right answer and several plausible misreadings of each. Every function
// here really runs. The first solution is the reference; the others are mistakes people do make.
const int = (r, a, b) => a + Math.floor(r() * (b - a + 1));
const list = (r, n, f) => Array.from({ length: n }, () => f());
const merge = (touch, sort = true) => (xs) => {
  const out = [];
  for (const [a, b] of sort ? [...xs].sort((p, q) => p[0] - q[0]) : xs) { const l = out.at(-1); if (l && (touch ? a <= l[1] : a < l[1])) l[1] = Math.max(l[1], b); else out.push([a, b]); }
  return out;
};
const csv = ({ quotes = true, trim = false, empty = true } = {}) => (s) => {
  if (!quotes) return s.split(',').map((x) => (trim ? x.trim() : x)).filter((x) => empty || x);
  const out = []; let cur = ''; let q = false;
  for (let i = 0; i < s.length; i++) { const c = s[i]; if (q) { if (c === '"' && s[i + 1] === '"') { cur += '"'; i++; } else if (c === '"') q = false; else cur += c; } else if (c === '"') q = true; else if (c === ',') { out.push(cur); cur = ''; } else cur += c; }
  out.push(cur);
  return out.map((x) => (trim ? x.trim() : x)).filter((x) => empty || x);
};
const split = (mode) => ([cents, n]) => {
  if (mode === 'floor') return list(null, n, () => Math.floor(cents / n));
  if (mode === 'round') return list(null, n, () => Math.round(cents / n));
  const base = Math.floor(cents / n); const rest = cents - base * n;
  if (mode === 'last') return list(null, n, () => base).map((x, i) => (i === n - 1 ? x + rest : x));
  return list(null, n, () => base).map((x, i) => x + (i < rest ? 1 : 0));
};
const version = (mode) => ([a, b]) => {
  if (mode === 'text') return Math.sign(a < b ? -1 : a > b ? 1 : 0);
  const [x, y] = [a, b].map((v) => { const [core, pre] = v.split('-'); return { n: core.split('.').map(Number), pre }; });
  for (let i = 0; i < 3; i++) if ((x.n[i] ?? 0) !== (y.n[i] ?? 0)) return Math.sign((x.n[i] ?? 0) - (y.n[i] ?? 0));
  if (mode === 'nopre' || x.pre === y.pre) return 0;
  if (mode === 'prehigh') return x.pre ? 1 : -1;
  return !x.pre ? 1 : !y.pre ? -1 : Math.sign(x.pre < y.pre ? -1 : 1);
};
const page = (mode) => ([total, size, n]) => {
  const pages = mode === 'floor' ? Math.floor(total / size) : Math.ceil(total / size);
  const p = mode === 'noclamp' ? n : Math.min(Math.max(n, 1), Math.max(pages, 1));
  const start = mode === 'zero' ? p * size : (p - 1) * size;
  return { pages, from: total ? start + 1 : 0, to: Math.min(start + size, total) };
};
const slug = (mode) => (s) => {
  let t = mode === 'ascii' ? s : s.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  t = t.toLowerCase().replace(mode === 'spaces' ? /\s/g : /[^a-z0-9]+/g, '-');
  return mode === 'edges' ? t : t.replace(/^-+|-+$/g, '');
};
const top = (mode) => ([words, k]) => {
  const n = new Map();
  for (const w of words) { const x = mode === 'case' ? w : w.toLowerCase(); n.set(x, (n.get(x) ?? 0) + 1); }
  const by = { order: (a, b) => b[1] - a[1], reverse: (a, b) => b[1] - a[1] || (a[0] < b[0] ? 1 : -1) }[mode] ?? ((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
  const rows = [...n].sort(by);
  return (mode === 'ties' ? rows.filter((r) => r[1] >= (rows[k - 1]?.[1] ?? 0)) : rows.slice(0, k)).map((r) => r[0]);
};
const WORDS = ['tea', 'Tea', 'oak', 'elm', 'Oak', 'fig'];

export const TASKS = [
  { name: 'merge ranges', input: (r) => list(r, int(r, 1, 5), () => { const a = int(r, 0, 12); return [a, a + int(r, 1, 5)]; }), solutions: [merge(true), merge(false), merge(true, false), (xs) => [...xs].sort((a, b) => a[0] - b[0]), (xs) => merge(true)(xs).slice(0, 2)] },
  { name: 'parse a CSV row', input: (r) => list(r, int(r, 1, 4), () => ['a', ' b', '', '"c,d"', '"e""f"', 'gh'][int(r, 0, 5)]).join(','), solutions: [csv(), csv({ quotes: false }), csv({ trim: true }), csv({ empty: false }), csv({ quotes: false, trim: true })] },
  { name: 'split a bill', input: (r) => [int(r, 1, 2000), int(r, 1, 7)], solutions: [split('fair'), split('floor'), split('round'), split('last'), ([c, n]) => list(null, n, () => c / n)] },
  { name: 'compare versions', input: (r) => list(r, 2, () => `${int(r, 0, 1)}.${int(r, 0, 12)}.${int(r, 0, 1)}${r() < 0.4 ? ['-alpha', '-beta'][int(r, 0, 1)] : ''}`), solutions: [version('ok'), version('text'), version('nopre'), version('prehigh'), (x) => -version('ok')(x) || 0] },
  { name: 'page numbers', input: (r) => [int(r, 0, 40), int(r, 1, 10), int(r, 0, 7)], solutions: [page('ok'), page('floor'), page('noclamp'), page('zero'), (x) => ({ ...page('ok')(x), from: page('ok')(x).from - 1 })] },
  { name: 'make a slug', input: (r) => list(r, int(r, 1, 4), () => ['Café', 'a b', '--x', 'Hello!', '42', 'Ünï '][int(r, 0, 5)]).join([' ', '  ', '_'][int(r, 0, 2)]), solutions: [slug('ok'), slug('ascii'), slug('spaces'), slug('edges'), (s) => slug('ok')(s).slice(0, 8)] },
  { name: 'most common words', input: (r) => [list(r, int(r, 3, 9), () => WORDS[int(r, 0, 5)]), int(r, 1, 3)], solutions: [top('ok'), top('case'), top('order'), top('reverse'), top('ties')] },
];
export const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
