// A disposable repository, data directory and engine for each test. Nothing outside the system's
// temporary folder is written.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Engine } from '../../src/engine.js';

export const root = fileURLToPath(new URL('../..', import.meta.url));
export const sh = (cwd, cmd) => execFileSync('/bin/sh', ['-c', cmd], { cwd, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' } }).trim();
export const temp = (t, name = 'lab') => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `parallel-${name}-`)));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  return dir;
};
export const until = async (what, fn, ms = 60000) => {
  const end = Date.now() + ms;
  for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) throw new Error(`Timed out waiting until ${what}`); await new Promise((r) => setTimeout(r, 20)); }
};
export const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

const TAP = 'node --test --test-reporter=tap';
export const PROJECT = {
  'package.json': '{"type":"module"}',
  'src/sum.js': 'export const sum = (a, b) => 0;\n\n// ------------------------------\n// keep\n// some\n// distance\n// ------------------------------\n\nexport const twice = (a) => 0;\n',
  'test/base.test.js': "import test from 'node:test';\nimport { sum } from '../src/sum.js';\ntest('sum returns a number', () => { if (typeof sum(1, 2) !== 'number') throw new Error('no'); });\n",
  'parallel.json': JSON.stringify({
    checks: [{ name: 'build', kind: 'build', cmd: 'node --check src/sum.js' }, { name: 'tests', kind: 'test', cmd: `${TAP} "test/*.test.js"` }],
    crossTest: { glob: 'test/**/*.test.js', cmd: `${TAP} {files}` }, zones: { logic: ['src/**'], tests: ['test/**'] },
  }),
};
export function repo(t, files = {}) {
  const dir = temp(t, 'repo');
  for (const [f, text] of Object.entries({ ...PROJECT, ...files })) { if (text == null) continue; fs.mkdirSync(path.join(dir, path.dirname(f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), text); }
  sh(dir, 'git init -q -b main && git add -A && git -c user.name=t -c user.email=t@t commit -qm first');
  return dir;
}
export const plan = (name, ...turns) => ({ name, stance: name, brief: `PLAN:${JSON.stringify(turns)}` });
export const SUM = (body, twice = '0') => PROJECT['src/sum.js'].replace('(a, b) => 0', `(a, b) => ${body}`).replace('(a) => 0', `(a) => ${twice}`);
export const TEST = (name, expr) => `import test from 'node:test';\nimport assert from 'node:assert';\nimport { sum, twice } from '../src/sum.js';\ntest('${name}', () => assert.ok(${expr}, String(twice)));\n`;

export async function lab(t, { files, data = temp(t, 'data'), pace = 0, worker = {} } = {}) {
  const project = repo(t, files);
  fs.writeFileSync(path.join(data, 'workers.json'), JSON.stringify([{ id: 'puppet', label: 'Puppet', argv: [process.execPath, path.join(root, 'test/support/puppet.js')], ...worker }]));
  const engine = await new Engine({ dataDir: data, pace, seed: 7 }).start();
  t.after(() => engine.stopAll());
  const events = [];
  engine.on('event', (e) => events.push(e));
  return {
    engine, project, data: engine.dataDir, events,
    launch: async (strategies, o = {}) => {
      const { mission } = await engine.createMission({ project, goal: 'Make sum add', worker: 'puppet', consent: true, strategies, ...o });
      return mission;
    },
    settled: (m, ms) => until(`the mission settles (it is ${m.status})`, () => ['review', 'held', 'failed'].includes(m.status), ms),
    of: (m, letter) => engine.family(m).find((u) => u.letter === letter),
    logs: (u) => events.filter((e) => e.universe === u.id && e.type === 'log').map((e) => e.data.text),
    prompts: (u) => JSON.parse(fs.readFileSync(path.join(engine.dir(engine.mission(u.mission), 'worlds', u.id), 'tmp/plan.json'), 'utf8')).prompts,
  };
}
export const rejects = async (promise, re, status) => {
  let error;
  try { await promise; } catch (e) { error = e; }
  if (!error) throw new Error(`Expected a rejection matching ${re}`);
  if (!re.test(error.message)) throw new Error(`Expected ${re}, got: ${error.message}`);
  if (status && error.status !== status) throw new Error(`Expected status ${status}, got ${error.status}`);
  return error;
};
