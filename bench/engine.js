// What PARALLEL itself costs: setting up universes, running turns, and reading history back.
// The worker does almost nothing, so nearly all of the time measured here is overhead.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Engine } from '../src/engine.js';
import { mean, save, table } from './stats.js';

const work = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'parallel-bench-')));
process.on('exit', () => fs.rmSync(work, { recursive: true, force: true }));
const du = (d) => Number(execFileSync('du', ['-sk', d], { encoding: 'utf8' }).split('\t')[0]) / 1024;
const until = async (f) => { while (!f()) await new Promise((r) => setTimeout(r, 5)); };
const TURNS = 4;

function project(files) {
  const dir = path.join(work, `repo-${files}`);
  for (let i = 0; i < files; i++) { const f = path.join(dir, `src/d${i % 50}/f${i}.js`); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, `export const x${i} = ${i};\n`.repeat(60)); }
  fs.writeFileSync(path.join(dir, 'parallel.json'), '{"checks":[]}');
  execFileSync('/bin/sh', ['-c', 'git init -q -b main && git add -A && git -c user.name=b -c user.email=b@b commit -qm base'], { cwd: dir });
  return dir;
}
async function measure(files, universes, repo) {
  const data = path.join(work, `data-${files}-${universes}`);
  fs.mkdirSync(data);
  fs.writeFileSync(path.join(data, 'workers.json'), JSON.stringify([{ id: 'noop', argv: ['/bin/sh', '-c', 'cat > /dev/null; echo $$ > note.txt'] }]));
  const engine = await new Engine({ dataDir: data, pace: 0, seed: 1 }).start();
  const start = performance.now(); let first = 0; let events = 0;
  engine.on('event', (e) => { events++; if (e.type === 'turn') first ||= performance.now() - start; });
  const { mission: m } = await engine.createMission({ project: repo, goal: 'x', worker: 'noop', consent: true, strategies: Array.from({ length: universes }, (_, i) => ({ name: `u${i}`, brief: 'x' })), concurrency: universes, maxTurns: TURNS, budget: { turns: universes * TURNS } });
  await until(() => m.status === 'review');
  const total = performance.now() - start;
  const read = performance.now(); const log = engine.store.events(m.id).length;
  const row = { files, universes, firstTurnMs: first, totalMs: total, perTurnMs: mean(engine.explorers(m).map((u) => (u.checkpoints.at(-1).ts - m.created) / TURNS)), events: log, readLogMs: performance.now() - read, diskMbPerUniverse: du(path.join(data, 'missions', m.id, 'worlds')) / universes };
  await engine.stopAll();
  return row;
}

const rows = [];
for (const files of [50, 2000]) { const repo = project(files); for (const n of [1, 4, 8]) rows.push(await measure(files, n, repo)); }
save('engine', { machine: `${os.cpus()[0].model}, ${os.availableParallelism()} cores, ${process.platform}, Node ${process.version}`, turns: TURNS, rows });
console.log(`${os.cpus()[0].model}, ${os.availableParallelism()} cores, Node ${process.version}. ${TURNS} turns per universe, worker does nothing.\n`);
console.log(table(['Files in project', 'Universes', 'Until first turn', 'Whole mission', 'Per turn', 'Disk per universe'], rows.map((r) => [r.files, r.universes, `${Math.round(r.firstTurnMs)} ms`, `${Math.round(r.totalMs)} ms`, `${Math.round(r.perTurnMs)} ms`, `${r.diskMbPerUniverse.toFixed(1)} MB`])));
