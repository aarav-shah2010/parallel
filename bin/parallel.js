#!/usr/bin/env node
import { spawn, execFileSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';

const [major, minor] = process.versions.node.split('.').map(Number);
if (major < 22 || (major === 22 && minor < 13)) {
  console.error(`PARALLEL needs Node.js 22.13 or newer. This is ${process.version}.`);
  process.exit(1);
}
// node:sqlite still prints an "experimental" notice on some versions. Everything else is shown.
const warn = process.emitWarning;
process.emitWarning = (w, ...rest) => { if (!String(w).includes('SQLite')) warn.call(process, w, ...rest); };

const HELP = `PARALLEL: explore every promising possibility before choosing one.

  parallel                 open the app
  parallel demo            open the app and start the free demo (simulated workers, no AI)
  parallel doctor          check what this machine supports

Options
  --port <n>     port for the app (default 4141, the next free one if taken)
  --data <dir>   where missions are stored (default ~/.parallel, or PARALLEL_HOME)
  --pace <n>     speed of simulated workers: 1 is normal, 0.2 is five times faster
  --no-open      do not open a browser window
  --help         show this text`;

let args;
try {
  args = parseArgs({ allowPositionals: true, options: { port: { type: 'string' }, data: { type: 'string' }, pace: { type: 'string' }, 'no-open': { type: 'boolean' }, help: { type: 'boolean', short: 'h' } } });
} catch (e) { console.error(`${e.message}\n\n${HELP}`); process.exit(2); }
const { values: opt, positionals: [command = 'start'] } = args;
if (opt.help || command === 'help') { console.log(HELP); process.exit(0); }

if (command === 'doctor') {
  const { detectSandbox } = await import('../src/sandbox.js');
  const { loadWorkers } = await import('../src/workers/index.js');
  const s = detectSandbox();
  const line = (ok, name, text) => console.log(`${ok ? 'ok     ' : 'missing'}  ${name.padEnd(18)} ${text}`);
  line(true, 'Node.js', process.version);
  let gitVersion = null;
  try { gitVersion = execFileSync('git', ['--version'], { encoding: 'utf8' }).trim(); } catch { /* reported below */ }
  line(!!gitVersion, 'Git', gitVersion ?? 'Install Git to use PARALLEL.');
  line(s.enforced, 'Sandbox', s.enforced ? `${s.label}. Files: enforced. Network: ${s.network ? 'enforced' : 'not restricted'}.` : 'None. Checks, previews and simulated workers run with your full permissions.');
  for (const w of loadWorkers(opt.data ?? path.join(os.homedir(), '.parallel')).values()) { const d = await w.detect(); line(d.available, w.label, `${d.version ?? ''}  ${d.note}`); }
  process.exit(gitVersion ? 0 : 1);
}
if (!['start', 'demo'].includes(command)) { console.error(`Unknown command "${command}".\n\n${HELP}`); process.exit(2); }

const number = (name, fallback, lo, hi) => {
  if (opt[name] === undefined) return fallback;
  const n = Number(opt[name]);
  if (!(n >= lo && n <= hi)) { console.error(`--${name} must be between ${lo} and ${hi}.`); process.exit(2); }
  return n;
};
const { Engine } = await import('../src/engine.js');
const { serve } = await import('../src/server.js');
let engine;
let server;
let stopping = false;
async function stop(code = 0) {
  if (stopping) { if (code !== 1) console.log('Still saving. Press Ctrl+C again to force quit.'); if (stopping++ > 1) process.exit(1); return; }
  stopping = 1;
  console.log('\nStopping workers and saving checkpoints.');
  await Promise.race([Promise.allSettled([server?.close(), engine?.stopAll()]), new Promise((r) => setTimeout(r, 9000))]);
  process.exit(code);
}
for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(s, () => stop());
process.on('uncaughtException', (e) => { console.error('Unexpected error:', e); stop(1); });
process.on('unhandledRejection', (e) => { console.error('Unexpected error:', e); stop(1); });

try {
  engine = await new Engine({ dataDir: opt.data ?? process.env.PARALLEL_HOME ?? path.join(os.homedir(), '.parallel'), pace: number('pace', 1, 0, 20) }).start();
  server = await serve(engine, { port: number('port', 4141, 0, 65535) });
  let url = server.url;
  if (command === 'demo') {
    const { demoMission } = await import('../src/demo.js');
    const { mission } = await engine.createMission(await demoMission(engine.dataDir));
    url = `${server.url}/${mission.id}`;
    console.log('Demo started. Its workers are simulated: no AI, no cost. The builds, tests and previews are real.');
  }
  console.log(`\n  PARALLEL is running at ${url}\n  Data is in ${engine.dataDir}. Press Ctrl+C to stop.\n`);
  if (!opt['no-open']) {
    const opener = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'explorer' : 'xdg-open';
    spawn(opener, [url], { stdio: 'ignore', detached: true }).on('error', () => {}).unref();
  }
} catch (e) {
  console.error(e.name === 'UserError' ? `${e.message}${e.hint ? `\n${e.hint}` : ''}` : e);
  await engine?.stopAll();
  process.exit(1);
}
