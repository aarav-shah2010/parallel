// Loaded into a project's own tests with `node --import`. It writes down how the tests call the
// functions that the universes changed: the function, and the arguments. That is how PARALLEL
// learns to call code it has never seen. The code under test keeps running as it did.
import fs from 'node:fs';
import module from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { encode } from './wire.js';

const root = process.cwd();
const targets = new Set(JSON.parse(process.env.PARALLEL_PROBE_TARGETS ?? '[]'));
const out = path.join(process.env.PARALLEL_PROBE_OUT ?? '', `calls-${process.pid}.jsonl`);
const MAX_CALLS = 300;
const counts = new Map();
let depth = 0; // only calls from outside count, not what the code does internally

/** The names of a function's parameters, where they are plain names. */
const params = (fn) => {
  const list = Function.prototype.toString.call(fn).match(/^(?:async\s*)?(?:function\s*\*?\s*[\w$]*\s*)?\(([^(){}[\]]*)\)/)?.[1];
  return list == null ? [] : list.split(',').map((p) => p.trim().split('=')[0].trim()).map((p) => (/^[A-Za-z_$][\w$]*$/.test(p) ? p : null));
};

globalThis.__parallelWatch = (file, name, fn) => {
  if (typeof fn !== 'function' || /^class\b/.test(Function.prototype.toString.call(fn))) return fn;
  const id = `${file}#${name}`;
  const watched = function (...args) {
    const n = counts.get(id) ?? 0;
    if (depth === 0 && n < MAX_CALLS) {
      counts.set(id, n + 1);
      try { fs.appendFileSync(out, `${JSON.stringify({ call: id, args: encode(args, { strict: true }), ...(n === 0 && { params: params(fn) }) })}\n`); } catch { /* a call we cannot replay, such as one that takes a function */ }
    }
    depth++;
    try { return new.target ? Reflect.construct(fn, args, new.target) : fn.apply(this, args); } finally { depth--; }
  };
  return Object.defineProperties(watched, { name: { value: fn.name }, length: { value: fn.length }, ...without(Object.getOwnPropertyDescriptors(fn), ['name', 'length', 'prototype', 'arguments', 'caller']) });
};
globalThis.__parallelWatchAll = (file, exported) => {
  if (typeof exported === 'function') return globalThis.__parallelWatch(file, 'default', exported);
  if (!exported || typeof exported !== 'object') return exported;
  for (const [k, d] of Object.entries(Object.getOwnPropertyDescriptors(exported))) if (typeof d.value === 'function' && d.writable) exported[k] = globalThis.__parallelWatch(file, k, d.value);
  return exported;
};
const without = (o, keys) => Object.fromEntries(Object.entries(o).filter(([k]) => !keys.includes(k)));

/** Names a module exports, read from its text because the module has not run yet. */
export function exportsOf(source) {
  const names = new Set();
  for (const m of source.matchAll(/^[ \t]*export\s+(?:async\s+)?(?:function\s*\*?|const|let|var)\s+([A-Za-z_$][\w$]*)/gm)) names.add(m[1]);
  for (const m of source.matchAll(/^[ \t]*export\s*\{([^}]*)\}/gm)) for (const part of m[1].split(',')) { const n = part.trim().split(/\s+as\s+/).at(-1)?.trim(); if (n && /^[A-Za-z_$][\w$]*$/.test(n) && !part.trim().startsWith('type ')) names.add(n); }
  if (/^[ \t]*export\s+default\b/m.test(source)) names.add('default');
  return [...names];
}

// Older versions of Node cannot watch modules load. Then nothing is learned and the tests just run.
if (targets.size) module.registerHooks?.({
  load(url, context, next) {
    if (!url.startsWith('file:') || url.includes('?parallel-real')) return next(url, context);
    const file = path.relative(root, fileURLToPath(url)).split(path.sep).join('/');
    if (!targets.has(file)) return next(url, context);
    const loaded = next(url, context);
    const source = String(loaded.source ?? fs.readFileSync(fileURLToPath(url), 'utf8'));
    // A project that does not say which module system it uses leaves the format open.
    const format = loaded.format ?? (/^\s*(?:import|export)\b/m.test(source) ? 'module' : 'commonjs');
    if (format.startsWith('commonjs')) return { ...loaded, format, source: `${source}\n;module.exports = globalThis.__parallelWatchAll(${JSON.stringify(file)}, module.exports);` };
    if (!format.startsWith('module')) return loaded;
    const real = JSON.stringify(`${url}?parallel-real`);
    const lines = [`import * as real from ${real};`, `export * from ${real};`];
    for (const n of exportsOf(source)) lines.push(n === 'default' ? `export default globalThis.__parallelWatch(${JSON.stringify(file)}, 'default', real.default);` : `const w_${n} = globalThis.__parallelWatch(${JSON.stringify(file)}, '${n}', real.${n}); export { w_${n} as ${n} };`);
    return { format: 'module', source: lines.join('\n'), shortCircuit: true };
  },
});
