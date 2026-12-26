import { randomBytes } from 'node:crypto';
import path from 'node:path';

export const newId = (prefix) => `${prefix}_${randomBytes(5).toString('hex')}`;
/** With `hold` false, a pending sleep does not keep the program running. */
export const sleep = (ms, hold = true) => new Promise((r) => { const t = setTimeout(r, ms); if (!hold) t.unref(); });
export const clamp = (v, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, v));

/** An error whose message is safe and useful to show to the user. */
export class UserError extends Error {
  constructor(message, { status = 400, hint, ...detail } = {}) {
    super(message);
    this.name = 'UserError';
    this.status = status;
    this.hint = hint;
    this.detail = detail; // machine-readable facts for the interface, such as { needTurns: 2 }
  }
}

/** Compile a small glob dialect (`*`, `**`, `?`, `{a,b}`) to a RegExp over posix paths. */
export function globToRegExp(glob) {
  let out = '';
  let depth = 0;
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*') {
      if (glob[i + 1] === '*') {
        i++;
        if (glob[i + 1] === '/') { i++; out += '(?:.*/)?'; } else out += '.*';
      } else out += '[^/]*';
    } else if (c === '?') out += '[^/]';
    else if (c === '{') { depth++; out += '(?:'; }
    else if (c === '}' && depth) { depth--; out += ')'; }
    else if (c === ',' && depth) out += '|';
    else out += c.replace(/[.+^$()|[\]\\{}]/g, '\\$&');
  }
  return new RegExp(`^${out}$`);
}
export const matchesAny = (file, globs = []) => globs.some((g) => globToRegExp(g).test(file));

/** Resolve `rel` inside `root`, refusing anything that escapes it. */
export function safeJoin(root, rel) {
  const full = path.resolve(root, rel);
  if (!full.startsWith(root + path.sep)) throw new UserError(`Path escapes the project: ${rel}`);
  return full;
}

/** Deterministic PRNG so scheduling decisions can be replayed and tested. */
export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
export function gaussian(rand) {
  const u = Math.max(rand(), 1e-12);
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rand());
}

/** Run at most `n` async jobs at once. */
export class Semaphore {
  constructor(n) { this.free = n; this.queue = []; }
  async run(fn) {
    if (this.free > 0) this.free--;
    else await new Promise((r) => this.queue.push(r));
    try { return await fn(); } finally {
      const next = this.queue.shift();
      if (next) next(); else this.free++;
    }
  }
}

export const slugify = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'result';
