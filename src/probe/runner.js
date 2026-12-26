// Runs inside one universe and answers questions about it. One JSON line in, one JSON line out:
//   {"id": 1, "call": "src/price.js#total", "args": [...]}
//   {"id": 1, "loaded": true}   (optional: the time spent loading is over)
//   {"id": 1, "value": ...}  or  {"id": 1, "threw": {"name": "TypeError", "message": "..."}}
// Projects in other languages can provide their own program that speaks the same protocol.
import fs from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';
import { decode, encode } from './wire.js';

function say(o) {
  let rest = Buffer.from(`${JSON.stringify(o)}\n`);
  while (rest.length) { try { rest = rest.subarray(fs.writeSync(1, rest)); } catch (e) { if (e.code !== 'EAGAIN') throw e; } }
}
// Anything the code prints goes to stderr, so it cannot be mistaken for an answer.
for (const k of ['log', 'info', 'debug', 'table', 'dir']) console[k] = console.error;
process.stdout.write = process.stderr.write.bind(process.stderr);
// Code that tries to end the process has not answered, but the ones after it still can.
const exit = process.exit.bind(process);
process.exit = () => { throw Object.assign(new Error('It ended the whole program.'), { name: 'Exit' }); };
process.on('uncaughtException', () => {}); process.on('unhandledRejection', () => {});

const loaded = new Map();
const find = async (call) => {
  if (!loaded.has(call)) {
    const [file, name] = call.split('#');
    loaded.set(call, import(pathToFileURL(path.resolve(file)).href).then((m) => m[name] ?? m.default?.[name] ?? (name === 'default' ? m.default : undefined)).catch(() => undefined));
  }
  return loaded.get(call);
};
const late = (ms) => new Promise((_, no) => { setTimeout(() => no(Object.assign(new Error('late'), { late: true })), ms).unref(); });

for await (const line of createInterface({ input: process.stdin })) {
  let q;
  try { q = JSON.parse(line); } catch { continue; }
  const fn = await find(q.call);
  say({ id: q.id, loaded: true }); // from here on only the function itself can be slow
  if (typeof fn !== 'function') { say({ id: q.id, missing: true }); continue; }
  try {
    let v = fn(...decode(q.args));
    if (typeof v?.then === 'function') v = await Promise.race([v, late(1000)]);
    try { say({ id: q.id, value: encode(v) }); } catch { say({ id: q.id, missing: true }); }
  } catch (e) {
    if (e?.late) say({ id: q.id, hung: true });
    else say({ id: q.id, threw: { name: String(e?.name ?? 'Error').slice(0, 80), message: String(e?.message ?? e).split('\n')[0].slice(0, 300) } });
  }
}
exit(0);
