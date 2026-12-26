// A simulated worker. No AI, no network: it replays a scripted turn from demo/playbooks.js while
// doing real file edits in the current directory, so everything around it is exercised for real.
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PLAYBOOKS, REACTIONS } from '../../demo/playbooks.js';

const solutions = fileURLToPath(new URL('../../demo/solutions', import.meta.url));
const job = JSON.parse(fs.readFileSync(0, 'utf8'));
const pace = Number(job.pace ?? 1);
const wait = (ms) => (ms * pace >= 1 ? new Promise((r) => setTimeout(r, ms * pace)) : null);
const emit = (e) => process.stdout.write(`${JSON.stringify(e)}\n`);

const walk = (dir, base = dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name), base) : [path.relative(base, path.join(dir, e.name))]));

/** Type each file out in a few pieces so its growth can be watched. */
async function writeFiles(dir, ms, only) {
  const root = path.join(solutions, dir);
  const list = walk(root).filter((f) => !only || f.startsWith(only)).filter((f) => !fs.existsSync(f) || fs.readFileSync(f, 'utf8') !== fs.readFileSync(path.join(root, f), 'utf8'));
  for (const f of list) {
    emit({ type: 'tool', text: `edit ${f}` });
    const lines = fs.readFileSync(path.join(root, f), 'utf8').split('\n');
    const pieces = Math.max(2, Math.min(7, Math.ceil(lines.length / 12)));
    fs.mkdirSync(path.dirname(f), { recursive: true });
    for (let i = 1; i <= pieces; i++) {
      fs.writeFileSync(f, i === pieces ? lines.join('\n') : `${lines.slice(0, Math.floor((lines.length * i) / pieces)).join('\n')}\n`);
      await wait(ms / list.length / pieces);
    }
  }
}

async function perform(steps) {
  for (const s of steps) {
    if (s.say) { emit({ type: 'say', text: s.say }); await wait(s.ms); }
    if (s.run) {
      emit({ type: 'tool', text: `$ ${s.run}` });
      emit({ type: 'tool', text: execSync(s.run, { encoding: 'utf8' }).trim().replaceAll('\n', '  ') });
      await wait(400);
    }
    if (s.remove && fs.existsSync(s.remove)) { emit({ type: 'say', text: s.why }); fs.rmSync(s.remove); }
    if (s.files) await writeFiles(s.files, s.ms, s.only);
    if (s.tokens) emit({ type: 'usage', tokens: s.tokens, simulated: true });
    if (s.discovery) { emit({ type: 'discovery', text: s.discovery }); await wait(500); }
    if (s.crashOnce && job.attempt === 0) { fs.appendFileSync('src/settle.js', '\n// half-written line'); await wait(600); process.kill(process.pid, 'SIGKILL'); }
    if (s.done) emit({ type: 'done' });
  }
}

const [facts, orders] = [[], []];
for (const line of (job.message ?? '').split('\n').filter(Boolean)) (line.startsWith('fact: ') ? facts : orders).push(line.replace(/^fact: /, ''));
for (const f of facts) { emit({ type: 'say', text: `Noted from another universe: ${f}` }); await wait(250); }

if (orders.length) {
  const text = orders.join(' ');
  const reaction = REACTIONS.find((r) => r.match.test(text));
  emit({ type: 'say', text: `New direction: ${text}` });
  if (reaction) await perform(reaction.steps);
  else { emit({ type: 'say', text: 'I am a simulated worker and only understand a few directions. Try: fewest payments, validation, map, receipt or ledger.' }); emit({ type: 'done' }); }
} else {
  const steps = PLAYBOOKS[job.playbook]?.turns[job.turn];
  if (steps) await perform(steps); else { emit({ type: 'say', text: 'Nothing left to do in this script.' }); emit({ type: 'done' }); }
}
