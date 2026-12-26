// The search on real code that independent people wrote for the same job: public npm packages and
// Node's own functions. Nothing is installed. It uses packages that are already on this computer
// (below `npm root -g`, or a folder given as an argument) and skips the comparisons it cannot make.
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';
import { findDisagreements } from '../src/intelligence/disagreement.js';
import { askAll, RUNNER, Session } from '../src/probe/session.js';
import { literal } from '../src/probe/wire.js';
import { rng } from '../src/util.js';
import { save } from './stats.js';

const base = process.argv[2] ?? execFileSync('npm', ['root', '-g'], { encoding: 'utf8' }).trim();
/** The first copy of a package below the base folder, at most five levels of packages deep. */
function find(name, dir = base, depth = 0) {
  if (fs.existsSync(path.join(dir, name, 'package.json'))) return path.join(dir, name);
  if (depth > 4) return null;
  for (const d of fs.existsSync(dir) ? fs.readdirSync(dir) : []) for (const p of d.startsWith('@') ? fs.readdirSync(path.join(dir, d)).map((x) => path.join(d, x)) : [d]) { const hit = fs.existsSync(path.join(dir, p, 'node_modules')) && find(name, path.join(dir, p, 'node_modules'), depth + 1); if (hit) return hit; }
  return null;
}
const pkg = (name, use) => { const at = find(name); if (!at) return null; const meta = JSON.parse(fs.readFileSync(path.join(at, 'package.json'), 'utf8')); return { name: `${name} ${meta.version}`, code: `import { createRequire } from 'node:module';\nconst load = async () => { const { resolve } = createRequire(${JSON.stringify(path.join(at, '..', 'x.js'))}); try { return createRequire(${JSON.stringify(path.join(at, '..', 'x.js'))})(${JSON.stringify(at)}); } catch { return import(${JSON.stringify(pathToFileURL(at).href)} + '/index.js'); } };\nconst m = await load();\nexport const f = ${use};` }; };
const node = (what, code) => ({ name: `Node ${what}`, code });

const JOBS = [
  { job: 'Does this path match this pattern?', params: ['file', 'pattern'], seeds: [['src/app.js', 'src/*.js'], ['a/b/c.txt', '**/*.txt'], ['x.md', '*.{md,txt}'], ['lib/index.ts', 'lib/[a-i]*.ts'], ['README', '!(LICENSE)']], solutions: [pkg('minimatch', '(file, pattern) => (m.minimatch ?? m.default ?? m)(file, pattern)'), pkg('picomatch', '(file, pattern) => (m.default ?? m)(pattern)(file)'), node('path.matchesGlob', "import path from 'node:path';\nexport const f = (file, pattern) => path.matchesGlob(file, pattern);")] },
  { job: 'Read a query string', params: ['text'], seeds: [['a=1&b=2'], ['q=hello%20world&page=3'], ['tag=x&tag=y'], ['name=J%C3%BCrgen&empty=']], solutions: [pkg('qs', '(text) => ({ ...(m.default ?? m).parse(text) })'), node('querystring', "import qs from 'node:querystring';\nexport const f = (text) => ({ ...qs.parse(text) });")] },
  { job: 'Are these two values equal?', params: ['a', 'b'], seeds: [[{ a: 1, b: [2, 3] }, { a: 1, b: [2, 3] }], [[1, 2], [1, 3]], ['x', 'x'], [{ n: null }, {}]], solutions: [pkg('fast-deep-equal', '(a, b) => (m.default ?? m)(a, b)'), node('util.isDeepStrictEqual', "import util from 'node:util';\nexport const f = (a, b) => util.isDeepStrictEqual(a, b);")] },
  { job: 'Read a settings file (YAML)', params: ['text'], seeds: [['name: demo\nport: 8080\n'], ['list:\n  - a\n  - b\n'], ['on: true\nratio: 0.5\nnone: ~\n'], ['date: 2024-01-31\nid: 0123\n']], solutions: [pkg('yaml', '(text) => (m.default ?? m).parse(text)'), pkg('js-yaml', '(text) => (m.default ?? m).load(text)')] },
  { job: 'Remove terminal colors', params: ['text'], seeds: [['\u001b[31mred\u001b[0m text'], ['plain'], ['\u001b[1;32mok\u001b[39m\u001b[22m']], solutions: [pkg('strip-ansi', '(text) => m.default(text)'), node('util.stripVTControlCharacters', "import util from 'node:util';\nexport const f = (text) => util.stripVTControlCharacters(text);")] },
];

const lab = fs.mkdtempSync(path.join(os.tmpdir(), 'parallel-real-'));
const session = (dir) => new Session((onLine) => {
  const child = spawn(process.execPath, [RUNNER], { cwd: dir, stdio: ['pipe', 'pipe', 'ignore'] }); child.stdin.on('error', () => {});
  const p = { child, exited: false }; p.done = new Promise((r) => child.once('close', () => { p.exited = true; r(); }));
  createInterface({ input: child.stdout }).on('line', onLine); return p;
}, (p) => { p.child.kill('SIGKILL'); return p.done; });

const started = Date.now();
const results = await Promise.all(JOBS.map(async ({ job, params, seeds, solutions }, j) => {
  const used = solutions.filter(Boolean);
  if (used.length < 2) return { job, skipped: 'fewer than two of these packages are on this computer' };
  const dirs = Object.fromEntries(used.map((s, i) => { const d = path.join(lab, `${j}-${i}`); fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, 'm.mjs'), s.code); return [s.name, d]; }));
  const open = () => Object.fromEntries(Object.entries(dirs).map(([k, d]) => [k, session(d)])); const close = (s) => Promise.all(Object.values(s).map((x) => x.close()));
  const live = open(); const standing = askAll(live);
  const check = await standing('m.mjs#f', seeds); const missing = used.filter((s) => check.every((o) => o[s.name]?.missing)).map((s) => s.name);
  const r = await findDisagreements({ ids: Object.keys(dirs), seeds: { 'm.mjs#f': seeds }, rand: rng(2026), inputs: 3000, ms: 20000, ask: async (c, xs, fresh) => { if (!fresh) return standing(c, xs); const s = open(); try { return await askAll(s)(c, xs); } finally { await close(s); } } });
  await close(live);
  const show = (o) => (o.threw ? 'refuses' : o.hung ? 'never answers' : literal(o.value)).slice(0, 90);
  return { job, solutions: used.map((s) => s.name), missing, tried: r.tried, agreed: r.agreed, questions: r.questions.map((q) => ({ minor: q.minor, seen: q.seen, input: Object.fromEntries(q.input.map((v, i) => [params[i] ?? i, literal(v)])), answers: q.options.map((o) => ({ by: o.universes, says: show(o.outcome) })) })) };
}));
fs.rmSync(lab, { recursive: true, force: true });
save('real', { node: process.version, seconds: (Date.now() - started) / 1000, results });
for (const r of results) {
  console.log(`\n${r.job}`); if (r.skipped) { console.log(`  skipped: ${r.skipped}`); continue; }
  console.log(`  ${r.solutions.join(', ')}. ${r.tried} inputs, ${r.agreed} with the same answer.${r.missing.length ? ` Could not run: ${r.missing.join(', ')}` : ''}`);
  for (const q of r.questions) console.log(`  ${q.minor ? '(small) ' : ''}${Object.entries(q.input).map(([k, v]) => `${k} ${v}`).join(', ')}  [${q.seen}×]\n${q.answers.map((a) => `      ${a.says}   ${a.by.join(', ')}`).join('\n')}`);
}
console.log(`\n${((Date.now() - started) / 1000).toFixed(1)} s`);
