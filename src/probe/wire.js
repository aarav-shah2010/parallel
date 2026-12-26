/**
 * Values that cross process borders. JSON loses `undefined`, NaN, dates, maps and sets, and those
 * are exactly the places where solutions tend to differ, so they travel with a tag: {"$": kind}.
 */
const MAX_NODES = 5000;
const plain = (v) => { const p = Object.getPrototypeOf(v); return p === null || p === Object.prototype || Object.getPrototypeOf(p) === null; };
export class Unsupported extends Error {}

/** @param strict  refuse class instances, because they cannot be rebuilt from their fields */
export function encode(value, { strict = false } = {}) {
  let nodes = 0;
  const path = new Set();
  const go = (v) => {
    if (++nodes > MAX_NODES) throw new Unsupported('too large');
    if (v === undefined) return { $: 'undefined' };
    if (v === null || typeof v === 'boolean' || typeof v === 'string') return v;
    if (typeof v === 'number') return Number.isFinite(v) && !Object.is(v, -0) ? v : { $: 'number', v: Object.is(v, -0) ? '-0' : String(v) };
    if (typeof v === 'bigint') return { $: 'bigint', v: String(v) };
    if (typeof v !== 'object') throw new Unsupported(typeof v);
    if (path.has(v)) throw new Unsupported('circular');
    path.add(v);
    try {
      if (Array.isArray(v)) return Array.from(v, go);
      if (v instanceof Date) return { $: 'date', v: Number.isNaN(+v) ? null : v.toISOString() };
      if (v instanceof Map) return { $: 'map', v: [...v].map(([k, x]) => [go(k), go(x)]) };
      if (v instanceof Set) return { $: 'set', v: [...v].map(go) };
      if (ArrayBuffer.isView(v) && !(v instanceof DataView)) return { $: 'bytes', n: v.constructor.name, v: Array.from(v, go) };
      if (!plain(v) && strict) throw new Unsupported(v.constructor?.name ?? 'object');
      const out = {};
      for (const k of Object.keys(v)) out[k] = go(v[k]);
      if (!plain(v)) return { $: 'object', n: v.constructor?.name ?? '', v: out };
      return '$' in out ? { $: 'plain', v: out } : out;
    } finally { path.delete(v); }
  };
  return go(value);
}

export function decode(w) {
  if (w === null || typeof w !== 'object') return w;
  if (Array.isArray(w)) return w.map(decode);
  const fields = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, decode(v)]));
  switch (w.$) {
    case undefined: return fields(w);
    case 'undefined': return undefined;
    case 'number': return Number(w.v);
    case 'bigint': return BigInt(w.v);
    case 'date': return new Date(w.v ?? NaN);
    case 'map': return new Map(w.v.map(([k, v]) => [decode(k), decode(v)]));
    case 'set': return new Set(w.v.map(decode));
    case 'bytes': return (globalThis[w.n] ?? Uint8Array).from(w.v.map(decode));
    default: return fields(w.v);
  }
}

const name = (k) => (/^[A-Za-z_$][\w$]*$/.test(k) ? k : JSON.stringify(k));
/** Write a value the way a person would type it in a test. */
export function literal(w) {
  if (w === null || typeof w !== 'object') return typeof w === 'string' ? `'${JSON.stringify(w).slice(1, -1).replaceAll('\\"', '"').replaceAll("'", "\\'")}'` : String(w);
  if (Array.isArray(w)) return `[${w.map(literal).join(', ')}]`;
  const fields = (o) => { const e = Object.entries(o); return e.length ? `{ ${e.map(([k, v]) => `${name(k)}: ${literal(v)}`).join(', ')} }` : '{}'; };
  switch (w.$) {
    case undefined: return fields(w);
    case 'undefined': return 'undefined';
    case 'number': return w.v;
    case 'bigint': return `${w.v}n`;
    case 'date': return w.v ? `new Date('${w.v}')` : 'new Date(NaN)';
    case 'map': return `new Map(${literal(w.v)})`;
    case 'set': return `new Set(${literal(w.v)})`;
    case 'bytes': return `${w.n}.from(${literal(w.v)})`;
    default: return fields(w.v);
  }
}
