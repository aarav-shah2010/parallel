import { execFile, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import { wrapCommand } from './sandbox.js';
import { sleep } from './util.js';

const ps = (args) => new Promise((resolve) => {
  execFile('ps', args, { maxBuffer: 32 * 1024 * 1024, env: { PATH: process.env.PATH, LC_ALL: 'C' } }, (err, out) => resolve(err ? '' : out));
});

async function processTable() {
  const rows = new Map();
  for (const line of (await ps(['-axo', 'pid=,ppid=,pgid=,rss=,pcpu='])).split('\n')) {
    const [pid, ppid, pgid, rss, cpu] = line.trim().split(/\s+/).map(Number);
    if (pid) rows.set(pid, { pid, ppid, pgid, rss: rss * 1024, cpu });
  }
  return rows;
}
/**
 * Memory that `ps` misses. When a computer runs short, idle memory is compressed or swapped out and
 * the resident size falls, so a runaway process would look small exactly when it matters.
 */
const UNITS = { B: 1, K: 1024, M: 1024 ** 2, G: 1024 ** 3, T: 1024 ** 4 };
async function hiddenMemory(pids) {
  const sizes = new Map();
  if (process.platform === 'darwin') {
    const out = await new Promise((r) => { execFile('/usr/bin/top', ['-l', '1', '-stats', 'pid,mem'], { maxBuffer: 8 * 1024 * 1024 }, (err, o) => r(err ? '' : o)); });
    for (const [, pid, n, unit] of out.matchAll(/^\s*(\d+)\*?\s+([\d.]+)([BKMGT])/gm)) if (pids.has(+pid)) sizes.set(+pid, n * UNITS[unit]);
  } else {
    for (const pid of pids) {
      try { const s = fs.readFileSync(`/proc/${pid}/status`, 'utf8'); sizes.set(pid, (Number(s.match(/VmRSS:\s+(\d+)/)?.[1] ?? 0) + Number(s.match(/VmSwap:\s+(\d+)/)?.[1] ?? 0)) * 1024); } catch { /* it just ended */ }
    }
  }
  return sizes;
}
export const startTime = async (pid) => (await ps(['-o', 'lstart=', '-p', String(pid)])).trim();

/** Every process in the group plus every descendant, so `setsid` children cannot slip away. */
function familyOf(root, table) {
  const family = new Set([...table.values()].filter((p) => p.pgid === root || p.pid === root).map((p) => p.pid));
  for (let grew = true; grew;) {
    grew = false;
    for (const p of table.values()) if (!family.has(p.pid) && family.has(p.ppid)) { family.add(p.pid); grew = true; }
  }
  return family;
}
/** Every process whose environment carries one of the run markers, however far it has wandered. */
async function marked(markers) {
  const found = new Map();
  const note = (pid, text) => { const m = text.match(/PARALLEL_RUN=([0-9a-f]{16})/)?.[1]; if (m && markers.has(m) && pid !== process.pid) found.set(pid, m); };
  if (process.platform === 'linux') {
    for (const d of fs.readdirSync('/proc')) if (/^\d+$/.test(d)) try { note(Number(d), fs.readFileSync(`/proc/${d}/environ`, 'latin1')); } catch { /* gone, or not ours */ }
  } else for (const line of (await ps(['-axEww', '-o', 'pid=,command='])).split('\n')) if (line.includes('PARALLEL_RUN=')) note(parseInt(line, 10), line);
  return found;
}
/** Process ids listening on a TCP port, or null when this machine cannot tell us. */
const listeners = (port) => new Promise((resolve) => {
  execFile('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-t'], (err, out) => resolve(err?.code === 'ENOENT' ? null : out.split('\n').filter(Boolean).map(Number)));
});
const signal = (pid, sig) => { try { process.kill(pid, sig); return true; } catch { return false; } };

/**
 * Owns every child process. Each one runs in its own process group with CPU, file-size and
 * open-file limits, a wall clock that stops while paused, a memory ceiling, and an output cap.
 */
export class Supervisor extends EventEmitter {
  constructor(store) {
    super();
    this.store = store;
    this.procs = new Set();
    this.sweep = null;
    this.timer = setInterval(() => this.#sample().catch(() => {}), 1000);
    this.timer.unref();
  }

  /** Kill anything a previous, crashed server left behind. Start times guard against pid reuse. */
  async reapOrphans() {
    const reaped = [];
    const rows = this.store.runs();
    const strays = rows.length ? await marked(new Set(rows.map((r) => r.marker))) : new Map();
    for (const pid of strays.keys()) { signal(pid, 'SIGCONT'); signal(pid, 'SIGKILL'); }
    for (const row of rows) {
      if ([...strays.values()].includes(row.marker)) reaped.push(row);
      if (row.started && await startTime(row.pid) === row.started) {
        for (const pid of familyOf(row.pid, await processTable())) { signal(pid, 'SIGCONT'); signal(pid, 'SIGKILL'); }
        if (!reaped.includes(row)) reaped.push(row);
      }
      this.store.q.delRun.run(row.marker);
    }
    return reaped;
  }

  /**
   * @param {object} o
   * @param {string[]} o.argv   command and arguments, never passed through a shell unless argv[0] is one
   * @param {object} o.limits   {wallSeconds, cpuSeconds, memoryMb, fileMb, outputKb}
   * @param {object|null} o.isolation  options for wrapCommand, or null when the tool sandboxes itself
   */
  spawn({ argv, cwd, env, stdin, open = false, limits = {}, isolation, label = 'process', universe = null, onLine }) {
    const lim = { wallSeconds: 900, cpuSeconds: 900, memoryMb: 4096, fileMb: 1024, outputKb: 8192, ...limits };
    const limited = ['/bin/sh', '-c',
      `ulimit -t ${lim.cpuSeconds | 0}; ulimit -f ${(lim.fileMb * 2048) | 0}; ulimit -n 4096 2>/dev/null; exec "$@"`, 'sh', ...argv];
    const full = isolation ? wrapCommand(limited, isolation) : limited;
    const marker = randomBytes(8).toString('hex');
    // Written down before the process exists, so even a hard kill of this server leaves a trail to follow.
    if (this.store.db) this.store.q.addRun.run(marker, null, null, label);
    const child = spawn(full[0], full.slice(1), { cwd, env: { ...env, PARALLEL_RUN: marker }, detached: true, stdio: ['pipe', 'pipe', 'pipe'] });
    const p = {
      child, marker, pid: child.pid, label, universe, limits: lim, paused: false, killedFor: null, usage: { rss: 0, cpu: 0 },
      activeMs: 0, lastTick: Date.now(), exited: false, bytes: 0, tail: [],
    };
    this.procs.add(p);
    if (p.pid) startTime(p.pid).then((s) => { if (!p.exited && s && this.store.db) this.store.q.addRun.run(marker, p.pid, s, label); });

    const pump = (stream, name) => {
      let buf = '';
      let dropped = false;
      const emit = (line) => {
        p.tail.push(line); if (p.tail.length > 60) p.tail.shift();
        onLine?.(line, name);
      };
      stream.setEncoding('utf8');
      stream.on('data', (chunk) => {
        p.bytes += Buffer.byteLength(chunk);
        if (p.bytes > lim.outputKb * 1024) {
          if (!dropped) { dropped = true; emit(`[output limit of ${lim.outputKb} KB reached, the rest is hidden]`); }
          if (p.bytes > lim.outputKb * 1024 * 20) this.kill(p, 'output limit');
          return;
        }
        buf += chunk;
        const lines = buf.split('\n');
        buf = lines.pop();
        if (buf.length > 256 * 1024) { lines.push(buf); buf = ''; }
        lines.forEach(emit);
      });
      stream.on('end', () => { if (buf) emit(buf); });
    };
    pump(child.stdout, 'out');
    pump(child.stderr, 'err');
    child.stdin.on('error', () => {});
    if (!open) child.stdin.end(stdin ?? ''); // `open` keeps the line for a conversation

    p.done = new Promise((resolve) => {
      const finish = async (result) => {
        if (p.exited) return;
        p.exited = true;
        this.procs.delete(p);
        // A finished leader may leave background children in its group; they do not outlive it.
        if (p.pid) { signal(-p.pid, 'SIGKILL'); await this.#sweepUp(marker).catch(() => {}); }
        if (this.store.db) this.store.q.delRun.run(marker);
        resolve({ ...result, killedFor: p.killedFor, tail: p.tail, activeMs: p.activeMs });
      };
      child.on('error', (error) => finish({ code: null, signal: null, error }));
      child.on('exit', () => {
        // `close` waits for inherited pipes; do not let a stray grandchild hold the turn open.
        setTimeout(() => finish({ code: child.exitCode, signal: child.signalCode }), 1500).unref();
      });
      child.on('close', (code, sig) => finish({ code, signal: sig }));
    });
    return p;
  }

  /** End anything that detached itself from a finished run. Runs that end together share one scan. */
  async #sweepUp(marker) {
    this.sweep ??= { markers: new Set(), done: sleep(5).then(async () => {
      const { markers } = this.sweep;
      this.sweep = null;
      for (const pid of (await marked(markers)).keys()) signal(pid, 'SIGKILL');
    }) };
    this.sweep.markers.add(marker);
    return this.sweep.done;
  }
  /** Is this process, or one it started, the program listening on `port`? */
  async serves(p, port) {
    const pids = await listeners(port);
    if (!pids) { await sleep(600); return !p.exited; } // no lsof: a process that lost the port has quit by now
    const family = familyOf(p.pid, await processTable());
    return pids.some((pid) => family.has(pid));
  }

  async pause(p) {
    if (p.exited || p.paused) return;
    p.paused = true;
    for (const pid of familyOf(p.pid, await processTable())) signal(pid, 'SIGSTOP');
  }
  async resume(p) {
    if (p.exited || !p.paused) return;
    for (const pid of familyOf(p.pid, await processTable())) signal(pid, 'SIGCONT');
    p.paused = false;
    p.lastTick = Date.now();
  }
  /** Ask politely, then insist. Resolves once the process is gone. */
  async kill(p, why = 'stopped', graceMs = 2000) {
    if (p.exited) return p.done;
    p.killedFor ??= why;
    const family = familyOf(p.pid, await processTable());
    if (p.exited) return p.done;
    for (const pid of family) { signal(pid, 'SIGTERM'); signal(pid, 'SIGCONT'); }
    signal(-p.pid, 'SIGTERM');
    await Promise.race([p.done, sleep(graceMs)]);
    if (!p.exited) {
      const table = await processTable();
      for (const pid of new Set([...family, ...familyOf(p.pid, table)])) if (table.has(pid)) signal(pid, 'SIGKILL');
    }
    return p.done;
  }

  async #sample() {
    if (!this.procs.size) return;
    const table = await processTable();
    const now = Date.now();
    const families = new Map([...this.procs].filter((p) => p.pid).map((p) => [p, familyOf(p.pid, table)]));
    // Asking macOS takes about half a second of processor time, so skip short commands and ask less often.
    const lasting = [...families].filter(([p]) => p.activeMs > 3000).flatMap(([, f]) => [...f]);
    if (lasting.length && !this.weighing && now - (this.weighed ?? 0) > 5000) {
      this.weighed = now;
      this.weighing = hiddenMemory(new Set(lasting)).then((sizes) => { this.sizes = sizes; this.weighing = null; });
    }
    for (const p of this.procs) {
      if (!p.pid) continue;
      if (!p.paused) p.activeMs += now - p.lastTick;
      p.lastTick = now;
      p.usage = { rss: 0, cpu: 0 };
      for (const pid of families.get(p) ?? []) {
        const row = table.get(pid);
        if (row) { p.usage.rss += Math.max(row.rss, this.sizes?.get(pid) ?? 0); p.usage.cpu += row.cpu; }
      }
      if (p.killedFor) continue;
      if (p.usage.rss > p.limits.memoryMb * 1024 * 1024) this.kill(p, `memory limit of ${p.limits.memoryMb} MB`);
      else if (p.limits.wallSeconds && p.activeMs > p.limits.wallSeconds * 1000) this.kill(p, `time limit of ${p.limits.wallSeconds} s`);
    }
    this.emit('sample');
  }

  async shutdown() {
    clearInterval(this.timer);
    await Promise.all([...this.procs].map((p) => this.kill(p, 'shutdown', 1500)));
  }
}
