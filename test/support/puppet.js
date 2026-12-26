// A worker that does exactly what a test tells it to. The plan arrives in the strategy brief as
// `PLAN:[[step, …], …]`, one list of steps per run, and is kept in TMPDIR between runs.
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const prompt = fs.readFileSync(0, 'utf8');
const file = path.join(process.env.TMPDIR, 'plan.json');
const given = prompt.match(/^PLAN:(.*)$/m);
const memo = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : { plan: JSON.parse(given[1]), run: 0, prompts: [] };
const steps = memo.plan[memo.run] ?? [{ done: true }];
memo.run++; memo.prompts.push(prompt);
fs.writeFileSync(file, JSON.stringify(memo));

const tryIt = async (fn) => { try { return `ok ${await fn()}`; } catch (e) { return `blocked ${e.cause?.code ?? e.code ?? e.name}`; } };
for (const s of steps) {
  if (s.say) console.log(s.say);
  if (s.err) console.error(s.err);
  for (const [f, text] of Object.entries(s.write ?? {})) { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); }
  for (const f of s.remove ?? []) fs.rmSync(f);
  if (s.link) fs.symlinkSync(s.link[1], s.link[0]);
  if (s.tryWrite) console.log(`write ${await tryIt(() => { fs.writeFileSync(s.tryWrite, 'x'); return s.tryWrite; })}`);
  if (s.tryRead) console.log(`read ${await tryIt(() => fs.readFileSync(s.tryRead, 'utf8').length)}`);
  if (s.tryFetch) console.log(`fetch ${await tryIt(async () => (await fetch(s.tryFetch, { signal: AbortSignal.timeout(4000) })).status)}`);
  if (s.env) console.log(`env ${Object.keys(process.env).sort().join(',')}`);
  if (s.show) console.log(process.env[s.show]);
  if (s.stray) { const c = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { detached: true, stdio: 'ignore' }); c.unref(); console.log(`stray ${c.pid}`); }
  if (s.flood) for (let i = 0; i < s.flood; i++) console.log('x'.repeat(1000));
  if (s.eat) { const hoard = []; for (let i = 0; i < s.eat; i++) hoard.push(randomBytes(1024 * 1024)); await new Promise((r) => setTimeout(r, 20000)); console.log(hoard.length); }
  if (s.ticks) for (let i = 0; i < s.ticks; i++) { fs.appendFileSync('ticks.txt', '.'); await new Promise((r) => setTimeout(r, 40)); }
  if (s.wait) await new Promise((r) => setTimeout(r, s.wait));
  if (s.hang) await new Promise((r) => setTimeout(r, 120000));
  if (s.kill) process.kill(process.pid, 'SIGKILL');
  if (s.exit != null) process.exit(s.exit);
  if (s.done) console.log('PARALLEL:DONE');
}
