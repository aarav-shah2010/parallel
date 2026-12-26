import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { childEnv, loadConfig } from './config.js';
import { commitAll, commitStats, createHub, git, inspectRepo, repoState, showFile, stateChanges, workingStats } from './git.js';
import { belief, BREADTH, chooseNext, hopeless, turnsNeeded } from './intelligence/allocator.js';
import { crossExamine, DEFAULT_WEIGHTS, objectives, rank } from './intelligence/consensus.js';
import { findDisagreements } from './intelligence/disagreement.js';
import { buildQuestions, claimsOf, decisionTests, driftOf, label, nextQuestion, rulingsFor, satisfies, standing } from './intelligence/questions.js';
import { createMemory } from './intelligence/memory.js';
import { changedSpan, compose, diffFiles } from './intelligence/merge.js';
import { findDuplicates, fingerprint, overlapMatrix } from './intelligence/similarity.js';
import { proposeStrategies, STANCES } from './intelligence/strategies.js';
import { summarize } from './intelligence/tap.js';
import { PortPool } from './ports.js';
import { askAll, RECORDER, RUNNER, Session } from './probe/session.js';
import { createRedactor } from './redact.js';
import { detectSandbox } from './sandbox.js';
import { Store } from './store.js';
import { Supervisor } from './supervisor.js';
import { clamp, matchesAny, newId, rng, safeJoin, Semaphore, sleep, slugify, UserError } from './util.js';
import { buildPrompt, loadWorkers } from './workers/index.js';

const LETTERS = 'ABCDEFGHIJKLMNPQRSTUVWXYZ';
const ACTIVE = new Set(['preparing', 'running', 'checking']);
const WAITING = new Set(['queued', 'ready']);
const OVER = new Set(['done', 'stopped', 'failed']);
/** Failures that a retry cannot fix. We hold the mission instead of hammering a provider. */
const ACCOUNT_PROBLEM = /rate.?limit|usage limit|quota|too many requests|\b429\b|unauthori[sz]ed|not logged in|log ?in required|authentication|insufficient (credit|balance)|billing/i;
const MAX_ATTEMPTS = 3;
const MAX_UNIVERSES = 24;

export class Engine extends EventEmitter {
  constructor({ dataDir, pace = 1, seed }) {
    super();
    this.setMaxListeners(100);
    this.dataDir = path.resolve(dataDir);
    this.pace = pace;
    this.store = new Store(this.dataDir);
    this.dataDir = fs.realpathSync(this.dataDir);
    this.supervisor = new Supervisor(this.store);
    this.ports = new PortPool();
    this.memory = createMemory(this.store);
    this.workers = loadWorkers(this.dataDir);
    this.rand = rng(seed ?? Date.now());
    this.checkSlots = new Semaphore(Math.max(2, Math.floor(os.availableParallelism() / 2)));
    this.missions = new Map();
    this.universes = new Map();
    this.live = new Map(); // universe id -> running turn process
    this.previews = new Map(); // universe id -> {proc, port}
    this.jobs = new Set();
    this.locks = new Map();
    this.closing = false;
    this.supervisor.on('sample', () => this.#publishUsage());
  }

  async start() {
    const { missions, universes } = this.store.loadAll();
    for (const m of missions) this.missions.set(m.id, m);
    for (const u of universes) this.universes.set(u.id, u);
    const reaped = await this.supervisor.reapOrphans();
    for (const m of missions) await this.#recover(m, reaped.length);
    return this;
  }

  // ---------------------------------------------------------------- helpers

  mission(id) { const m = this.missions.get(id); if (!m) throw new UserError('That mission does not exist.', { status: 404 }); return m; }
  universe(id) { const u = this.universes.get(id); if (!u) throw new UserError('That universe does not exist.', { status: 404 }); return u; }
  family(m) { return [...this.universes.values()].filter((u) => u.mission === m.id).sort((a, b) => a.index - b.index); }
  explorers(m) { return this.family(m).filter((u) => u.kind === 'explorer'); }
  dir(m, ...rest) { return path.join(this.dataDir, 'missions', m.id, ...rest); }
  hub(m) { return this.dir(m, 'hub.git'); }
  tree(u) { return this.dir({ id: u.mission }, 'worlds', u.id, 'tree'); }
  snapshot(id) { const m = this.mission(id); return { mission: m, universes: this.family(m) }; }

  #event(m, u, type, data) {
    if (this.closing && !this.store.db) return;
    const e = this.store.addEvent(m.id, u?.id, type, data);
    this.emit('event', e);
    return e;
  }
  #save(doc) {
    if (!this.store.db) return;
    if (doc.mission) { this.store.saveUniverse(doc); this.emit('universe', doc); } else { this.store.saveMission(doc); this.emit('mission', doc); }
  }
  #status(m, u, status, reason = null) {
    u.status = status; u.reason = reason;
    this.#event(m, u, 'status', { status, reason });
    this.#save(u);
  }
  /** Track background work so shutdown can wait for it and no failure goes unreported. */
  #job(m, u, promise) {
    const job = promise.catch((e) => {
      if (this.closing) return;
      this.#event(m, u, 'error', { message: e.message, hint: e.hint });
      if (u && !OVER.has(u.status)) this.#status(m, u, 'failed', e.message);
    }).finally(() => { this.jobs.delete(job); if (!this.closing) this.#tick(m); });
    this.jobs.add(job);
    return job;
  }
  async #exclusive(key, fn) {
    const before = this.locks.get(key) ?? Promise.resolve();
    const run = before.then(fn, fn);
    this.locks.set(key, run.catch(() => {}));
    return run;
  }
  #publishUsage() {
    const usage = {};
    for (const [id, p] of this.live) usage[id] = { ...p.usage, ms: p.activeMs };
    this.emit('usage', usage);
  }
  #sandboxFor(m, writable, network = m.config.network) {
    return { sandbox: detectSandbox(), writable, hidden: [this.dataDir, m.project.root], network };
  }
  #redactor(names) { return createRedactor(names.map((n) => process.env[n])); }

  /** Run a project command (check, setup, preview, claim) in an isolated tree. */
  #command(m, { cmd, world, network, env = {}, limits, label, universe, open, onLine }) {
    const home = path.join(world, 'home');
    const tmp = path.join(world, 'tmp');
    fs.mkdirSync(home, { recursive: true }); fs.mkdirSync(tmp, { recursive: true });
    const redact = this.#redactor(m.config.env.pass);
    return this.supervisor.spawn({
      argv: ['/bin/sh', '-c', cmd], cwd: path.join(world, 'tree'),
      env: childEnv({ pass: m.config.env.pass, extra: { HOME: home, TMPDIR: tmp, npm_config_cache: path.join(home, '.npm'), ...env } }),
      isolation: this.#sandboxFor(m, [world], network), limits: { ...m.config.limits, wallSeconds: m.config.limits.checkSeconds, ...limits },
      label, universe, open, onLine: (l, s) => onLine?.(redact(l), s),
    });
  }

  async #addWorld(m, name, sha, branch) {
    const world = this.dir(m, 'worlds', name);
    const tree = path.join(world, 'tree');
    await this.#exclusive(m.id, async () => {
      await git(this.hub(m), ['worktree', 'remove', '--force', tree], { allowFail: true });
      fs.rmSync(tree, { recursive: true, force: true });
      fs.mkdirSync(world, { recursive: true });
      await git(this.hub(m), ['worktree', 'prune']);
      await git(this.hub(m), ['worktree', 'add', '--quiet', ...(branch ? ['-B', branch] : ['--detach']), tree, sha]);
    });
    for (const rel of m.config.link) {
      const from = path.join(m.project.root, rel);
      const to = safeJoin(tree, rel);
      if (!fs.existsSync(from) || fs.existsSync(to)) continue;
      // Copy-on-write where the filesystem supports it: instant, and nothing is shared by reference.
      await fs.promises.cp(from, to, { recursive: true, mode: fs.constants.COPYFILE_FICLONE, verbatimSymlinks: true });
    }
    return world;
  }
  async #dropWorld(m, name) {
    const world = this.dir(m, 'worlds', name);
    await this.#exclusive(m.id, () => git(this.hub(m), ['worktree', 'remove', '--force', path.join(world, 'tree')], { allowFail: true }));
    fs.rmSync(world, { recursive: true, force: true });
  }

  // ---------------------------------------------------------------- setup

  async inspect(dir) {
    const repo = await inspectRepo(dir);
    return { ...repo, config: loadConfig(repo.root), sandbox: detectSandbox() };
  }
  propose({ goal = '', count = 4, exclude = [] }) {
    return proposeStrategies({ count: clamp(count, 1, STANCES.length), exclude, prior: this.memory.prior(goal), rand: this.rand });
  }
  recall(goal) {
    return this.memory.recall(goal, [...this.missions.values()].filter((m) => m.approved))
      .map(({ mission: m, similarity }) => ({ id: m.id, goal: m.goal, similarity, sources: m.approved.sources, branch: m.approved.branch }));
  }
  async listWorkers() {
    return Promise.all([...this.workers.values()].map(async (w) => ({ id: w.id, label: w.label, simulated: w.simulated, sandbox: w.sandbox, billing: w.billing ?? null, ...(await w.detect()) })));
  }

  async createMission(o) {
    const goal = String(o.goal ?? '').trim();
    if (!goal) throw new UserError('Describe the goal first.');
    const worker = this.workers.get(o.worker ?? 'simulated');
    if (!worker) throw new UserError(`There is no worker called "${o.worker}".`);
    if (!worker.simulated && o.consent !== true) throw new UserError(`Confirm that PARALLEL may run ${worker.label} on your account.`, { hint: worker.billing });
    const det = await worker.detect();
    if (!det.available) throw new UserError(`${worker.label} is not available on this machine.`, { hint: det.note });
    const strategies = (o.strategies ?? []).filter((s) => s?.name && s?.brief);
    if (!strategies.length || strategies.length > 10) throw new UserError('Choose between 1 and 10 strategies.');
    const num = (v, d, lo, hi) => { const n = Number(v ?? d); if (!Number.isFinite(n)) throw new UserError('Budget values must be numbers.'); return clamp(n, lo, hi); };
    const repo = await inspectRepo(o.project);
    const config = loadConfig(repo.root);

    const m = {
      id: newId('m'), created: Date.now(), name: String(o.name || goal).slice(0, 80), goal, demo: !!o.demo,
      project: { root: repo.root, branch: repo.branch, head: repo.head, dirty: repo.dirty.length },
      base: null, config, worker: { id: worker.id, label: worker.label, simulated: worker.simulated, model: o.model || null },
      policy: {
        concurrency: num(o.concurrency, 4, 1, 10), maxTurns: num(o.maxTurns, 5, 1, 30), allocator: ['adaptive', 'finish', 'even'].includes(o.allocator) ? o.allocator : 'adaptive',
        earlyStop: ['off', 'suggest', 'auto'].includes(o.earlyStop) ? o.earlyStop : 'suggest', share: o.share !== false,
      },
      budget: { turns: num(o.budget?.turns, strategies.length * 4, 1, 300), tokens: num(o.budget?.tokens, 2_000_000, 1000, 1e9), usd: o.budget?.usd ? num(o.budget.usd, 0, 0.01, 10000) : null },
      spent: { turns: 0, tokens: 0, usd: 0 }, status: 'preparing', reason: null, suggestions: [], discoveries: [], similarity: null,
      exam: null, rulings: {}, answers: {}, weights: { ...DEFAULT_WEIGHTS }, ranking: [], star: null, approved: null, includeDirty: o.includeDirty !== false,
    };
    fs.mkdirSync(this.dir(m, 'scratch'), { recursive: true });
    this.missions.set(m.id, m);
    this.#save(m);
    this.#event(m, null, 'mission', { goal, worker: m.worker, budget: m.budget });
    const prior = this.memory.prior(goal);
    for (const s of strategies) this.#addUniverse(m, { strategy: s, prior: s.stance ? prior(s.stance) : { mean: 0.5, sd: 0.2 } });
    try {
      m.base = await createHub(repo, this.hub(m), this.dir(m, 'scratch', 'seed'), { includeDirty: m.includeDirty });
    } catch (e) {
      m.status = 'failed'; m.reason = e.message; this.#save(m);
      throw e;
    }
    m.status = 'running';
    this.#save(m);
    this.#tick(m);
    return this.snapshot(m.id);
  }

  #addUniverse(m, { strategy, prior, parent = null, kind = 'explorer' }) {
    const index = this.family(m).length;
    if (index >= MAX_UNIVERSES) throw new UserError(`A mission can hold ${MAX_UNIVERSES} universes.`);
    const n = this.family(m).filter((u) => u.kind === kind).length;
    const u = {
      id: newId('u'), mission: m.id, kind, index, letter: kind === 'fusion' ? `Fusion ${n + 1}` : LETTERS[n % LETTERS.length] + (n >= LETTERS.length ? Math.floor(n / LETTERS.length) : ''),
      name: strategy.name, strategy, parent, prior: { mean: prior.mean, sd: Math.max(prior.sd, 0.12) }, status: 'queued', reason: null, prepared: false,
      turn: 0, maxTurns: m.policy.maxTurns, attempt: 0, session: null, inbox: [], seen: 0, idleTurns: 0, saidDone: false, pendingEval: false,
      checkpoints: [], scores: [], checks: [], usage: { tokens: 0, usd: 0, ms: 0 }, stats: { files: [], add: 0, del: 0 }, preview: null, flags: {}, held: false, created: Date.now(),
    };
    this.universes.set(u.id, u);
    this.#event(m, u, 'born', { letter: u.letter, name: u.name, parent, kind, index });
    this.#save(u);
    return u;
  }

  // ---------------------------------------------------------------- scheduling

  #budgetLeft(m) {
    if (m.spent.turns >= m.budget.turns) return 'The turn budget is spent.';
    if (m.spent.tokens >= m.budget.tokens) return 'The token budget is spent.';
    if (m.budget.usd && m.spent.usd >= m.budget.usd) return 'The cost budget is spent.';
    return null;
  }

  #tick(m) {
    if (this.closing || m.status !== 'running') return;
    const all = this.explorers(m);
    let active = all.filter((u) => ACTIVE.has(u.status)).length;
    const inFlight = all.filter((u) => u.status === 'running').length;
    for (;;) {
      const waiting = all.filter((u) => WAITING.has(u.status) && !u.held);
      if (!waiting.length || active >= m.policy.concurrency) break;
      const owed = waiting.find((u) => u.pendingEval);
      if (!owed) {
        const spent = this.#budgetLeft(m) ?? (m.spent.turns + inFlight + (active - inFlight) >= m.budget.turns && active ? 'reserved' : null);
        if (spent === 'reserved') break;
        if (spent) {
          for (const u of waiting) { u.flags.cutShort = true; this.#status(m, u, u.checkpoints.length ? 'done' : 'stopped', u.turn ? spent : `Never started, so that others could finish. ${spent}`); }
          break;
        }
      }
      const running = all.filter((x) => ACTIVE.has(x.status));
      const breadth = m.policy.allocator === 'finish' ? 1 : BREADTH;
      const turnsLeft = m.budget.turns - m.spent.turns - running.reduce((n, x) => n + turnsNeeded(x), 0) / breadth;
      const u = owed ?? chooseNext(waiting, { rand: this.rand, policy: m.policy.allocator, turnsLeft, mayWait: running.length > 0 });
      if (!u) break; // better to leave a slot idle than to start work the budget cannot finish
      const b = belief(u, u.prior);
      this.#event(m, u, 'funded', { turn: u.turn + 1, expected: +b.mean.toFixed(2), uncertainty: +b.sd.toFixed(2), of: waiting.length });
      u.status = 'preparing'; // reserved synchronously, so the loop cannot fund it twice
      active++;
      this.#job(m, u, this.#step(m, u));
    }
    if (all.every((u) => OVER.has(u.status)) && !this.settling?.has(m.id)) {
      this.settling ??= new Set();
      this.settling.add(m.id);
      this.#job(m, null, this.examine(m.id).finally(() => this.settling.delete(m.id)));
    }
  }

  async #step(m, u) {
    if (!u.prepared) await this.#prepare(m, u);
    if (this.closing) return;
    if (!u.pendingEval && !await this.#turn(m, u)) return;
    await this.#evaluate(m, u);
  }

  async #prepare(m, u) {
    this.#status(m, u, 'preparing');
    const world = await this.#addWorld(m, u.id, u.parent?.sha ?? m.base, `universe/${u.id}`);
    if (m.config.setup) {
      const setup = typeof m.config.setup === 'string' ? { cmd: m.config.setup } : m.config.setup;
      const p = this.#command(m, { cmd: setup.cmd, network: setup.network, world, label: 'setup', universe: u.id, onLine: (text) => this.#event(m, u, 'log', { source: 'setup', text }) });
      const r = await p.done;
      if (r.code !== 0) throw new UserError(`Setup failed: ${r.killedFor ?? `exit code ${r.code}`}. ${r.tail.slice(-3).join(' ')}`);
    }
    u.prepared = true;
    this.#save(u);
  }

  /** One turn of agent work. Returns true when there is something to evaluate. */
  async #turn(m, u) {
    const worker = this.workers.get(m.worker.id);
    if (!worker) throw new UserError(`The worker "${m.worker.id}" is no longer configured.`);
    const world = this.dir(m, 'worlds', u.id);
    const tree = this.tree(u);
    const message = u.inbox.splice(0).join('\n');
    const facts = m.policy.share ? m.discoveries.slice(u.seen).filter((d) => d.universe !== u.id).map((d) => d.text) : [];
    u.seen = m.discoveries.length;
    const failures = u.checks.filter((c) => c.status === 'failed').map((c) => `${c.name}: ${c.failures?.join('; ') || c.tail?.slice(-8).join('\n')}`).join('\n');
    const prompt = buildPrompt({ goal: m.goal, strategy: u.strategy, turn: u.session || u.turn ? u.turn : 0, maxTurns: u.maxTurns, checks: m.config.checks, failures, message, discoveries: facts });
    const tmp = path.join(world, 'tmp');
    fs.mkdirSync(path.join(world, 'home'), { recursive: true }); fs.mkdirSync(tmp, { recursive: true });
    const promptFile = path.join(tmp, 'prompt.txt');
    fs.writeFileSync(promptFile, prompt);
    const c = worker.command({ strategy: u.strategy, turn: u.turn, attempt: u.attempt, message: [message, ...facts.map((f) => `fact: ${f}`)].filter(Boolean).join('\n'), pace: this.pace, cwd: tree, session: u.session, model: m.worker.model, promptFile });
    const native = worker.sandbox === 'native';
    const pass = [...(worker.passEnv ?? []), ...m.config.env.pass];
    const redact = this.#redactor(pass);
    this.#status(m, u, 'running');
    this.#event(m, u, 'turn', { turn: u.turn + 1, attempt: u.attempt, worker: worker.label, simulated: worker.simulated, message: message || undefined, facts: facts.length || undefined });
    const untouched = native ? await repoState(m.project.root).catch(() => null) : null;
    let problem = null;
    let done = false;
    const p = this.supervisor.spawn({
      argv: c.argv, cwd: tree, stdin: c.usePrompt ? prompt : c.stdin, label: `turn:${worker.id}`, universe: u.id,
      env: childEnv({ pass: [...pass, ...(worker.configEnv ?? [])], extra: native ? { HOME: os.homedir() } : { HOME: worker.simulated ? path.join(world, 'home') : os.homedir(), TMPDIR: tmp } }),
      isolation: native ? null : this.#sandboxFor(m, [world, ...(worker.writable ?? []).map((d) => d.replace(/^~/, os.homedir()))], worker.simulated ? 'localhost' : worker.network),
      limits: { ...m.config.limits, wallSeconds: m.config.limits.turnSeconds },
      onLine: (line, stream) => {
        if (stream === 'err') { this.#event(m, u, 'log', { source: 'err', text: redact(line) }); return; }
        for (const e of worker.parse(line)) {
          if (e.type === 'session') u.session = e.id;
          else if (e.type === 'done') done = true;
          else if (e.type === 'usage') this.#spend(m, u, e, p);
          else if (e.type === 'discovery') this.#discover(m, u, redact(e.text));
          else if (e.type === 'error') { problem = redact(e.text); this.#event(m, u, 'log', { source: 'err', text: problem }); } else this.#event(m, u, 'log', { source: e.type === 'tool' ? 'tool' : 'say', text: redact(e.text ?? '') });
        }
      },
    });
    this.live.set(u.id, p);
    if (u.held) await this.supervisor.pause(p);
    const stopWatching = this.#watch(m, u);
    const r = await p.done;
    stopWatching();
    this.live.delete(u.id);
    u.usage.ms += r.activeMs;
    if (untouched) {
      // These tools bring their own sandbox, which PARALLEL cannot wrap in a second one. So check that it held.
      const moved = await repoState(m.project.root).then((now) => stateChanges(untouched, now)).catch(() => []);
      const unexpected = moved.filter((x) => x !== `refs/heads/${m.approved?.branch}`);
      if (unexpected.length) this.#event(m, u, 'notice', { message: `Your project folder changed while ${worker.label} was working: ${unexpected.slice(0, 5).join(', ')}. If that was not you, stop this mission and check it.` });
    }
    if (this.closing) return false; // recovery handles the tree on the next start

    const cut = r.killedFor;
    if (cut === 'user stop') { await this.#checkpoint(m, u, 'Stopped by you'); this.#status(m, u, 'stopped', 'Stopped by you'); return false; }
    if (cut === 'redirect') { await this.#checkpoint(m, u, 'Before new direction'); this.#status(m, u, 'ready'); return false; }
    if (cut === 'budget') { await this.#checkpoint(m, u, 'Budget reached'); u.pendingEval = true; u.saidDone = true; u.flags.cutShort = true; m.spent.turns++; u.turn++; return true; }
    if (cut || r.code !== 0 || problem) {
      await this.#crashed(m, u, r.error ? `Could not start: ${r.error.message}` : problem ?? (cut ? `Hit the ${cut}` : r.signal ? `Killed by ${r.signal}` : `Exited with code ${r.code}`), r.tail);
      return false;
    }
    const sha = await this.#checkpoint(m, u, `Turn ${u.turn + 1}`);
    u.idleTurns = sha ? 0 : u.idleTurns + 1;
    u.turn++; u.attempt = 0; m.spent.turns++;
    u.saidDone = done || u.idleTurns >= 2;
    u.pendingEval = true;
    this.#save(u); this.#save(m);
    return true;
  }

  #spend(m, u, e, p) {
    u.usage.tokens += e.tokens ?? 0; m.spent.tokens += e.tokens ?? 0;
    u.usage.usd += e.costUsd ?? 0; m.spent.usd += e.costUsd ?? 0;
    this.#event(m, u, 'usage', { tokens: e.tokens ?? 0, usd: e.costUsd });
    this.#save(m);
    if (this.#budgetLeft(m)) for (const other of this.explorers(m)) { const q = this.live.get(other.id); if (q) this.supervisor.kill(q, 'budget'); }
    else if (p === undefined) return;
  }

  /** Facts are shared; designs are not. Anything that looks like code stays private. */
  #discover(m, u, text) {
    const clean = text.trim().slice(0, 240);
    if (!clean || m.discoveries.some((d) => d.text === clean)) return;
    const looksLikeCode = /=>|[{};]|\bfunction\b|\bimport\b/.test(clean);
    this.#event(m, u, 'discovery', { text: clean, shared: !looksLikeCode && m.policy.share });
    if (looksLikeCode) return;
    m.discoveries.push({ text: clean, universe: u.id, ts: Date.now() });
    this.#save(m);
  }

  #watch(m, u) {
    const tree = this.tree(u);
    let timer = null; let busy = false; let again = false; let closed = false; let wait = 250;
    const measure = async () => {
      timer = null;
      if (busy) { again = true; return; }
      busy = true;
      const t = Date.now();
      try { if (!closed) await this.#measure(m, u); } catch { /* files can vanish mid-read; the next change measures again */ }
      wait = Math.max(250, (Date.now() - t) * 4);
      busy = false;
      if (again && !closed) { again = false; timer = setTimeout(measure, wait); }
    };
    let watcher;
    const poke = () => { timer ??= setTimeout(measure, wait); };
    try { watcher = fs.watch(tree, { recursive: true }, poke); watcher.on('error', () => {}); } catch { watcher = null; }
    const poll = setInterval(poke, watcher ? 5000 : 1500);
    return () => { closed = true; clearTimeout(timer); clearInterval(poll); watcher?.close(); };
  }
  async #measure(m, u) {
    const files = await this.#exclusive(`tree:${u.id}`, () => workingStats(this.tree(u), u.parent?.sha ?? m.base));
    const before = new Map(u.stats.files.map((f) => [f.path, f]));
    const touched = files.filter((f) => { const b = before.get(f.path); return !b || b.add !== f.add || b.del !== f.del; }).map((f) => f.path);
    const gone = [...before.keys()].filter((p) => !files.some((f) => f.path === p));
    if (!touched.length && !gone.length) return;
    const sum = (k) => files.reduce((s, f) => s + f[k], 0);
    const add = sum('add'); const del = sum('del');
    const moved = Math.abs(add - u.stats.add) + Math.abs(del - u.stats.del);
    u.stats = { files, add, del };
    this.#event(m, u, 'files', { touched: [...touched, ...gone], add, del, moved, count: files.length });
    this.#save(u);
  }

  async #checkpoint(m, u, label) {
    await this.#measure(m, u);
    const sha = await this.#exclusive(`tree:${u.id}`, () => commitAll(this.tree(u), `${label} (${u.letter}: ${u.name})`));
    if (!sha) return null;
    const cp = { n: u.checkpoints.length + 1, sha, label, turn: u.turn + 1, ts: Date.now(), add: u.stats.add, del: u.stats.del, score: null };
    u.checkpoints.push(cp);
    this.#event(m, u, 'checkpoint', cp);
    this.#save(u);
    return sha;
  }
  #head(m, u) { return u.checkpoints.at(-1)?.sha ?? u.parent?.sha ?? m.base; }

  /** Keep the partial work under a salvage ref, go back to the last checkpoint, and maybe retry. */
  async #rollback(m, u, why) {
    if (!fs.existsSync(this.tree(u))) { u.prepared = false; return null; }
    const good = this.#head(m, u);
    return this.#exclusive(`tree:${u.id}`, async () => {
      const lock = (await git(this.tree(u), ['rev-parse', '--git-path', 'index.lock'])).trim();
      fs.rmSync(path.resolve(this.tree(u), lock), { force: true });
      const partial = await commitAll(this.tree(u), `Partial work saved after: ${why}`).catch(() => null);
      if (partial) await git(this.hub(m), ['update-ref', `refs/parallel/salvage/${u.id}/${Date.now()}`, partial]);
      await git(this.tree(u), ['reset', '--quiet', '--hard', good]);
      await git(this.tree(u), ['clean', '-fdq']);
      return partial;
    });
  }
  async #crashed(m, u, why, tail = []) {
    const salvaged = await this.#rollback(m, u, why);
    u.attempt++;
    const account = ACCOUNT_PROBLEM.test(`${why} ${tail.slice(-5).join(' ')}`);
    const retry = !account && u.attempt < MAX_ATTEMPTS;
    this.#event(m, u, 'crash', { why, retry, attempt: u.attempt, salvaged, tail: tail.slice(-8).map(this.#redactor([])) });
    if (account) {
      u.attempt = 0;
      this.#status(m, u, 'ready', why);
      this.#hold(m, `${m.worker.label} needs your attention: ${why}`);
    } else if (retry) {
      this.#status(m, u, 'ready', `${why}. Restarting from the last checkpoint.`);
      u.held = true; // a short, growing pause keeps a broken worker from spinning
      setTimeout(() => { if (!this.closing && u.status === 'ready') { u.held = false; this.#tick(m); } }, 800 * 2 ** u.attempt * this.pace).unref();
    } else this.#status(m, u, u.checkpoints.length ? 'done' : 'failed', `${why}. Gave up after ${u.attempt} attempts.`);
    m.spent.turns += account ? 0 : 1;
    this.#save(m);
  }

  // ---------------------------------------------------------------- evaluation

  async #runChecks(m, u, world) {
    const results = [];
    let blocked = false;
    for (const check of m.config.checks) {
      if (blocked) { results.push({ name: check.name, kind: check.kind, status: 'skipped', passed: 0, total: 1 }); continue; }
      const t = Date.now();
      const lines = [];
      const r = await this.checkSlots.run(async () => {
        if (this.closing) return { code: 1, killedFor: 'shutdown', tail: [] };
        const p = this.#command(m, { cmd: check.cmd, world, label: `check:${check.name}`, universe: u.id, onLine: (l) => lines.push(l) });
        return p.done;
      });
      const s = summarize(lines.join('\n'), r.code);
      const ok = r.code === 0 && !r.killedFor;
      results.push({
        name: check.name, kind: check.kind, status: ok ? 'passed' : 'failed', code: r.code, ms: Date.now() - t, passed: ok ? s.total : Math.min(s.passed, s.total - (s.passed === s.total ? 1 : 0)), total: s.total,
        failures: s.tests.filter((x) => !x.ok).map((x) => x.name).slice(0, 20), reason: r.killedFor ? `Hit the ${r.killedFor}` : undefined, tail: ok ? undefined : lines.slice(-25),
      });
      if (!ok && check.kind === 'build') blocked = true;
    }
    return results;
  }
  #scoreOf(checks) {
    if (!checks.length) return 0.5; // nothing to judge by, so claim neither success nor failure
    const w = (c) => (c.kind === 'test' ? 2 : 1);
    return checks.reduce((s, c) => s + w(c) * (c.total ? c.passed / c.total : 0), 0) / checks.reduce((s, c) => s + w(c), 0);
  }

  async #evaluate(m, u) {
    this.#status(m, u, 'checking');
    const checks = await this.#runChecks(m, u, this.dir(m, 'worlds', u.id));
    if (this.closing) return;
    u.checks = checks;
    const score = this.#scoreOf(u.checks);
    u.scores.push(score);
    const cp = u.checkpoints.at(-1);
    if (cp) { cp.score = score; cp.checks = u.checks.map(({ name, status, passed, total }) => ({ name, status, passed, total })); }
    u.pendingEval = false;
    if (m.config.crossTest && cp) {
      const touched = await commitStats(this.hub(m), m.base, cp.sha);
      const edited = [];
      for (const f of touched) if (matchesAny(f.path, [m.config.crossTest.glob]) && f.del > 0 && await showFile(this.hub(m), m.base, f.path)) edited.push(f.path);
      u.flags.editedTests = edited.length ? edited : undefined;
    }
    this.#event(m, u, 'checks', { score, checks: u.checks.map(({ name, status, passed, total, ms, failures }) => ({ name, status, passed, total, ms, failures })), n: cp?.n });
    const passing = u.checks.every((c) => c.status === 'passed');
    if (u.status !== 'checking') return this.#save(u); // the user stopped it while checks ran
    if ((u.saidDone && passing) || u.turn >= u.maxTurns || u.idleTurns >= 2 || (u.saidDone && u.idleTurns)) {
      this.#status(m, u, 'done', passing ? null : u.turn >= u.maxTurns ? 'Ran out of turns with failing checks' : u.flags.cutShort ? 'The budget is spent' : 'Says it is done, but checks fail');
    } else this.#status(m, u, 'ready');
    if (m.config.preview && m.config.preview.auto !== false && !this.previews.has(u.id) && !u.checks.some((c) => c.kind === 'build' && c.status !== 'passed')) {
      this.startPreview(u.id).catch(() => {}); // failure is already recorded as an event
    }
    await this.#compareWork(m);
    this.#prune(m);
  }

  async #compareWork(m) {
    const us = this.explorers(m).filter((u) => u.checkpoints.length);
    if (us.length < 2) return;
    const skip = m.config.crossTest ? [`:(exclude,glob)${m.config.crossTest.glob.replace(/\{([^}]*)\}/, '*')}`] : [];
    const prints = await Promise.all(us.map(async (u) => fingerprint(await git(this.hub(m), ['diff', '--no-ext-diff', '--no-textconv', '--no-renames', '-U0', m.base, this.#head(m, u), '--', '.', ...skip]))));
    const matrix = overlapMatrix(prints);
    const ids = us.map((u) => u.id);
    m.similarity = { ids, matrix: matrix.map((r) => r.map((x) => +x.toFixed(3))) };
    for (const d of findDuplicates(ids, matrix)) {
      let [keep, drop] = [this.universe(d.a), this.universe(d.b)];
      if (Math.min(keep.checkpoints.length, drop.checkpoints.length) < 2) continue; // first drafts often start alike
      if (drop.parent?.id === keep.id || keep.parent?.id === drop.id) continue; // a branch is meant to resemble its parent
      if ((drop.scores.at(-1) ?? 0) > (keep.scores.at(-1) ?? 0)) [keep, drop] = [drop, keep];
      if (drop.flags.duplicateOf || keep.flags.duplicateOf === drop.id) continue;
      drop.flags.duplicateOf = keep.id;
      drop.flags.overlap = d.overlap;
      this.#save(drop);
      this.#event(m, drop, 'duplicate', { of: keep.id, letter: keep.letter, overlap: d.overlap });
      this.#advise(m, drop, `${Math.round(d.overlap * 100)}% of its code also appears in ${keep.letter}`);
    }
    this.#save(m);
  }

  #prune(m) {
    const field = this.explorers(m).filter((u) => u.status !== 'failed').map((u) => ({ id: u.id, scores: u.scores, maxTurns: u.maxTurns, prior: u.prior, finished: OVER.has(u.status) }));
    for (const x of hopeless(field)) this.#advise(m, this.universe(x.id), `${Math.max(1, Math.round(x.chance * 100))}% chance of overtaking the leader`);
  }

  /** Early termination only acts by itself when the user chose "auto". Otherwise it asks. */
  #advise(m, u, why) {
    if (m.policy.earlyStop === 'off' || OVER.has(u.status)) return;
    if (m.policy.earlyStop === 'auto') {
      if (!WAITING.has(u.status)) return;
      this.#status(m, u, 'stopped', why);
      return;
    }
    if (m.suggestions.some((s) => s.universe === u.id)) return;
    m.suggestions.push({ id: newId('s'), universe: u.id, why });
    this.#event(m, u, 'advice', { why });
    this.#save(m);
  }
  answerSuggestion(mid, sid, accept) {
    const m = this.mission(mid);
    const s = m.suggestions.find((x) => x.id === sid);
    if (!s) return;
    s.answered = accept ? 'stopped' : 'kept';
    this.#save(m);
    if (accept) return this.stop(s.universe, s.why);
  }

  // ---------------------------------------------------------------- user control

  async pause(id) {
    const u = this.universe(id); const m = this.mission(u.mission);
    if (OVER.has(u.status)) throw new UserError('That universe has already finished.');
    u.held = true;
    const p = this.live.get(id);
    if (p) { await this.supervisor.pause(p); this.#status(m, u, 'paused'); } else { this.#event(m, u, 'held', {}); this.#save(u); }
  }
  async resume(id) {
    const u = this.universe(id); const m = this.mission(u.mission);
    u.held = false;
    const p = this.live.get(id);
    if (p) { await this.supervisor.resume(p); this.#status(m, u, 'running'); } else { this.#event(m, u, 'released', {}); this.#save(u); }
    this.#reopen(m);
  }
  async stop(id, why = 'Stopped by you') {
    const u = this.universe(id); const m = this.mission(u.mission);
    if (OVER.has(u.status)) return;
    const p = this.live.get(id);
    if (p) await this.supervisor.kill(p, 'user stop'); else this.#status(m, u, 'stopped', why);
    this.#tick(m);
  }
  async redirect(id, message, { extend = false } = {}) {
    const u = this.universe(id); const m = this.mission(u.mission);
    const text = String(message ?? '').trim();
    if (!text) throw new UserError('Write the new direction first.');
    if (u.kind === 'fusion') throw new UserError('A fusion has no agent to redirect. Branch from it instead.');
    if (OVER.has(u.status)) this.#extend(m, 2, extend);
    u.inbox.push(text); u.held = false; u.saidDone = false;
    this.#event(m, u, 'redirect', { text });
    const p = this.live.get(id);
    if (p) await this.supervisor.kill(p, 'redirect');
    else if (OVER.has(u.status)) { u.maxTurns = Math.max(u.maxTurns, u.turn + 2); this.#status(m, u, 'ready'); }
    this.#save(u);
    this.#reopen(m);
  }
  async branch(id, { checkpoint, name, brief, extend = false } = {}) {
    const from = this.universe(id); const m = this.mission(from.mission);
    const cp = checkpoint ? from.checkpoints.find((c) => c.n === Number(checkpoint)) : from.checkpoints.at(-1);
    if (!cp) throw new UserError('There is no checkpoint to branch from yet.');
    this.#extend(m, 3, extend);
    const text = String(brief ?? '').trim();
    const strategy = { ...from.strategy, name: String(name || `${from.name}, branched`).slice(0, 60), brief: text ? `${from.strategy.brief}\n\nStarting from an existing checkpoint of that work, now: ${text}` : from.strategy.brief };
    const u = this.#addUniverse(m, { strategy, prior: belief(from, from.prior), parent: { id: from.id, letter: from.letter, checkpoint: cp.n, sha: cp.sha } });
    u.turn = m.worker.simulated ? cp.turn : 0;
    u.maxTurns = u.turn + m.policy.maxTurns;
    if (text) u.inbox.push(text);
    this.#save(u);
    this.#reopen(m);
    return u;
  }
  /** New work may need a bigger budget. With a real worker that is the user's money, so it takes their yes. */
  #extend(m, turns, agreed) {
    const short = m.spent.turns + turns - m.budget.turns;
    if (short <= 0) return;
    if (!agreed && !m.worker.simulated) throw new UserError(`This needs ${short} more turn${short > 1 ? 's' : ''} than your budget allows.`, { status: 409, needTurns: short });
    m.budget.turns = m.spent.turns + turns; this.#event(m, null, 'budget', { turns: m.budget.turns }); this.#save(m);
  }
  #reopen(m) {
    if (['review', 'approved'].includes(m.status) && this.explorers(m).some((u) => WAITING.has(u.status))) { m.status = 'running'; m.reason = null; this.#save(m); }
    this.#tick(m);
  }
  #hold(m, reason) { m.status = 'held'; m.reason = reason; this.#event(m, null, 'hold', { reason }); this.#save(m); }
  async holdMission(mid) {
    const m = this.mission(mid);
    if (m.status !== 'running') return;
    this.#hold(m, 'Paused by you');
    for (const u of this.explorers(m)) if (this.live.has(u.id)) await this.pause(u.id);
  }
  async releaseMission(mid) {
    const m = this.mission(mid);
    if (m.status !== 'held') return;
    m.status = 'running'; m.reason = null;
    this.#event(m, null, 'release', {});
    this.#save(m);
    for (const u of this.explorers(m)) if (u.held) await this.resume(u.id);
    this.#tick(m);
  }
  setBudget(mid, { turns, tokens, usd }) {
    const m = this.mission(mid);
    for (const [k, v] of Object.entries({ turns, tokens, usd })) if (v != null) { if (!(Number(v) >= m.spent[k])) throw new UserError(`The ${k === 'usd' ? 'cost' : k.slice(0, -1)} budget cannot be lower than what is already spent.`); m.budget[k] = Number(v); }
    this.#event(m, null, 'budget', m.budget);
    this.#save(m);
    // Universes that only stopped because the money ran out pick up where they left off.
    if (!this.#budgetLeft(m)) for (const u of this.explorers(m)) if (u.flags.cutShort && u.status !== 'failed') { u.flags.cutShort = undefined; u.saidDone = false; if (u.turn < u.maxTurns) this.#status(m, u, 'ready'); }
    this.#reopen(m);
  }
  async deleteMission(mid) {
    const m = this.mission(mid);
    m.status = 'deleted';
    for (const u of this.family(m)) { const p = this.live.get(u.id); if (p) await this.supervisor.kill(p, 'user stop'); await this.stopPreview(u.id); }
    await Promise.allSettled([...this.jobs]);
    fs.rmSync(this.dir(m), { recursive: true, force: true });
    for (const u of this.family(m)) this.universes.delete(u.id);
    this.missions.delete(mid);
    this.store.deleteMission(mid);
    this.emit('deleted', mid);
  }

  // ---------------------------------------------------------------- previews

  async startPreview(id) {
    const u = this.universe(id); const m = this.mission(u.mission);
    if (!m.config.preview) throw new UserError('This project has no preview command.', { hint: 'Add "preview": {"cmd": "..."} to parallel.json.' });
    if (this.previews.has(id)) return u.preview;
    this.previews.set(id, { starting: true });
    let last = '';
    for (let attempt = 1; attempt <= 3; attempt++) {
      const port = await this.ports.lease(id);
      const proc = this.#command(m, {
        cmd: m.config.preview.cmd.replaceAll('{port}', String(port)), world: this.dir(m, 'worlds', id), env: { PORT: String(port), HOST: '127.0.0.1', BROWSER: 'none' },
        limits: { wallSeconds: 0, cpuSeconds: 86400 }, label: 'preview', universe: id,
      });
      this.previews.set(id, { proc, port });
      const url = await this.#waitForHttp(proc, port, m.config.preview.ready ?? '/');
      if (url && !this.closing) {
        u.preview = { url, port, status: 'live' };
        this.#event(m, u, 'preview', { url });
        this.#save(u);
        proc.done.then((r) => {
          this.ports.release(port);
          if (this.previews.get(id)?.proc !== proc) return;
          this.previews.delete(id);
          if (this.closing) return;
          u.preview = { status: 'down', reason: r.killedFor ?? r.tail.slice(-3).join(' ') };
          this.#event(m, u, 'preview', { down: true, reason: u.preview.reason });
          this.#save(u);
        });
        return u.preview;
      }
      last = proc.tail.slice(-4).join(' ') || 'It did not answer on its port in time.';
      const collided = /EADDRINUSE|address already in use/i.test(proc.tail.join(' '));
      await this.supervisor.kill(proc, 'preview failed', 500);
      this.ports.release(port);
      if (this.closing) break;
      if (!collided) break;
      this.#event(m, u, 'log', { source: 'err', text: `Port ${port} was taken by another program. Trying another one.` });
    }
    this.previews.delete(id);
    u.preview = { status: 'failed', reason: last };
    this.#event(m, u, 'preview', { down: true, reason: last });
    this.#save(u);
    throw new UserError(`The preview did not start. ${last}`, { hint: 'The preview command must listen on the PORT environment variable.' });
  }
  async #waitForHttp(proc, port, ready) {
    const until = Date.now() + 30000;
    while (Date.now() < until && !proc.exited && !this.closing) {
      for (const host of ['127.0.0.1', '[::1]']) {
        try {
          await fetch(`http://${host}:${port}${ready}`, { signal: AbortSignal.timeout(1500), redirect: 'manual' });
          if (!proc.exited && await this.supervisor.serves(proc, port)) return `http://${host === '[::1]' ? 'localhost' : host}:${port}`;
        } catch { /* not up yet */ }
      }
      await sleep(80);
    }
    return null;
  }
  async stopPreview(id) {
    const p = this.previews.get(id);
    if (!p?.proc) return;
    await this.supervisor.kill(p.proc, 'preview stopped', 800);
  }

  // ---------------------------------------------------------------- cross-examination

  /**
   * Find out where the solutions behave differently. Every universe's new tests run against every
   * solution, and PARALLEL invents inputs of its own to find differences nobody tested.
   */
  async examine(mid) {
    const m = this.mission(mid);
    const us = this.explorers(m).filter((u) => u.checkpoints.length);
    if (m.status === 'running') m.status = 'examining';
    this.#save(m);
    const worlds = new Map();
    try {
      const looks = this.#canProbe(m);
      if (us.length > 1 && (m.config.crossTest || looks)) {
        this.#event(m, null, 'exam', { phase: 'start', universes: us.length });
        await Promise.all(us.map(async (u) => { worlds.set(u.id, await this.#addWorld(m, `exam-${u.id}`, this.#head(m, u))); }));
        const suites = m.config.crossTest ? await Promise.all(us.map(async (u) => ({ u, files: await this.#newTests(m, u) }))) : [];
        const [cells, learned] = await Promise.all([
          Promise.all(us.map((t) => this.#interrogate(m, worlds.get(t.id), suites))),
          looks ? this.#watchCalls(m, us, worlds) : null,
        ]);
        const tests = [];
        for (const { u: author, files } of suites) {
          const own = cells[us.indexOf(author)];
          for (const f of files) {
            for (const name of own.get(`${author.id}:${f.path}`)?.keys() ?? []) {
              const results = Object.fromEntries(us.map((t, i) => [t.id, cells[i].get(`${author.id}:${f.path}`)?.get(name) ?? null]));
              tests.push({ id: `${author.id}:${f.path}:${name}`, author: author.id, file: f.path, name, results });
            }
          }
        }
        const probe = looks && !this.closing ? await this.#probe(m, us, worlds, learned) : null;
        const quiet = probe ? null : !m.config.probe ? 'off' : !detectSandbox().enforced && !m.config.probe.unsandboxed ? 'sandbox' : !looks ? 'command' : 'calls';
        m.exam = { ts: Date.now(), quiet, universes: us.map((u) => u.id), shas: Object.fromEntries(us.map((u) => [u.id, this.#head(m, u)])), tests, probe };
      } else m.exam = null;
      this.#judge(m);
      if (m.exam) this.#event(m, null, 'exam', { phase: 'end', claims: m.exam.claims.length, contested: m.exam.contested.length, questions: m.exam.questions.length });
    } finally {
      await Promise.all(us.map((u) => worlds.has(u.id) && this.#dropWorld(m, `exam-${u.id}`)));
      if (m.status === 'examining') m.status = 'review';
      this.#save(m);
    }
    return m.exam;
  }

  /** Invented inputs may ask code to delete things, so this runs only where a sandbox contains it. */
  #canProbe(m) {
    const p = m.config.probe;
    return !!p && (detectSandbox().enforced || p.unsandboxed === true) && (!!p.cmd || Object.keys(p.seeds).length > 0 || /^node\b.*--test/.test(m.config.crossTest?.cmd ?? ''));
  }
  /** Learn how to call the changed code by watching the tests call it. */
  async #watchCalls(m, us, worlds) {
    const seeds = Object.fromEntries(Object.entries(m.config.probe.seeds).map(([k, v]) => [k, structuredClone(v)]));
    const params = {}; const learned = { seeds, params };
    if (m.config.probe.cmd || !m.config.crossTest) return learned;
    const isTest = (f) => matchesAny(f, [m.config.crossTest.glob]);
    const changed = new Set();
    for (const u of us) for (const f of await commitStats(this.hub(m), m.base, this.#head(m, u))) if (/\.[cm]?[jt]s$/.test(f.path) && !f.binary && !isTest(f.path)) changed.add(f.path);
    if (!changed.size) return learned;
    await Promise.all(us.map(async (u) => {
      const world = worlds.get(u.id); const out = path.join(world, 'tmp', 'calls');
      fs.mkdirSync(out, { recursive: true });
      const files = (await git(path.join(world, 'tree'), ['ls-files', '-z'])).split('\0').filter((f) => f && isTest(f));
      if (!files.length) return;
      const quoted = files.map((f) => `'${f.replaceAll("'", "'\\''")}'`).join(' ');
      await this.checkSlots.run(() => (this.closing ? null : this.#command(m, {
        cmd: m.config.crossTest.cmd.replaceAll('{files}', quoted), world, label: 'watch', universe: u.id,
        env: { NODE_OPTIONS: `--import=${RECORDER}`, PARALLEL_PROBE_TARGETS: JSON.stringify([...changed]), PARALLEL_PROBE_OUT: out },
      }).done));
      for (const f of fs.readdirSync(out).sort()) {
        for (const line of fs.readFileSync(path.join(out, f), 'utf8').split('\n')) {
          let c; try { c = JSON.parse(line); } catch { continue; }
          const at = (seeds[c.call] ??= []);
          if (at.length < 400) at.push(c.args);
          if (c.params) params[c.call] ??= c.params;
        }
      }
    }));
    return learned;
  }
  #session(m, world, universe) {
    const { cmd, seconds } = m.config.probe;
    return new Session(
      (onLine) => this.#command(m, {
        cmd: cmd ?? `'${process.execPath}' '${RUNNER.replaceAll("'", "'\\''")}'`, world, network: 'none', open: true, label: 'probe', universe,
        limits: { wallSeconds: seconds * 4 + 30, outputKb: 256 * 1024 }, onLine: (l, s) => { if (s === 'out') onLine(l); },
      }),
      (p) => this.supervisor.kill(p, 'finished', 200),
    );
  }
  async #probe(m, us, worlds, { seeds, params }) {
    const calls = Object.keys(seeds).filter((c) => seeds[c].length).slice(0, 12);
    if (!calls.length) return null;
    this.#event(m, null, 'probe', { phase: 'start', calls, seeds: calls.reduce((n, c) => n + seeds[c].length, 0) });
    const open = () => Object.fromEntries(us.map((u) => [u.id, this.#session(m, worlds.get(u.id), u.id)]));
    const close = (s) => Promise.all(Object.values(s).map((x) => x.close()));
    const sessions = open(); const standing = askAll(sessions);
    let told = 0;
    try {
      const r = await findDisagreements({
        ids: us.map((u) => u.id), seeds: Object.fromEntries(calls.map((c) => [c, seeds[c]])), rand: rng(1), inputs: m.config.probe.inputs, ms: m.config.probe.seconds * 1000,
        ask: async (call, inputs, fresh) => {
          if (this.closing) return inputs.map(() => ({}));
          if (!fresh) return standing(call, inputs);
          const clean = open();
          try { return await askAll(clean)(call, inputs); } finally { await close(clean); }
        },
        onProgress: (p) => { if (Date.now() - told < 200 && !p.shrinking) return; told = Date.now(); this.#event(m, null, 'probe', { phase: 'search', ...p }); },
      });
      const { corpus, ...rest } = r;
      fs.writeFileSync(this.dir(m, 'scratch', 'corpus.json'), JSON.stringify(corpus));
      const probe = { ...rest, params, questions: label(rest.questions) };
      this.#event(m, null, 'probe', { phase: 'end', tried: probe.tried, agreed: probe.agreed, found: probe.questions.length });
      return probe;
    } finally { await close(sessions); }
  }
  /** Ask one finished tree the questions a person has answered. */
  async #askExamples(m, world, wanted) {
    const found = new Map((m.exam?.probe?.questions ?? []).map((q) => [q.id, q]));
    const ask = wanted.filter((c) => c.author == null && found.has(c.question));
    if (!ask.length) return new Map();
    const session = this.#session(m, world);
    try {
      const got = await session.ask(ask.map((c) => { const q = found.get(c.question); return { call: q.call, args: q.input }; }));
      return new Map(ask.map((c, i) => [c.id, satisfies(found.get(c.question), c.key, got[i])]));
    } finally { await session.close(); }
  }
  async #newTests(m, u) {
    const out = [];
    const sha = this.#head(m, u);
    for (const f of await commitStats(this.hub(m), m.base, sha)) {
      if (f.binary || !matchesAny(f.path, [m.config.crossTest.glob])) continue;
      const content = await showFile(this.hub(m), sha, f.path);
      if (content) out.push({ path: f.path, content });
    }
    return out;
  }
  /** Returns Map<`author:file`, Map<testName, pass>>; a file that cannot load yields an empty map. */
  async #interrogate(m, world, suites) {
    const out = new Map();
    {
      await Promise.all(suites.flatMap(({ u: author, files }) => files.map(async (f, i) => {
        // Same directory as the original so relative imports keep working; a distinct name so nothing is overwritten.
        const rel = path.posix.join(path.posix.dirname(f.path), `x_${author.index}_${i}_${path.posix.basename(f.path)}`);
        const dest = safeJoin(path.join(world, 'tree'), rel);
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.writeFileSync(dest, f.content);
        const lines = [];
        const r = await this.checkSlots.run(() => {
          if (this.closing) return { code: 1 };
          return this.#command(m, { cmd: m.config.crossTest.cmd.replaceAll('{files}', `'${rel.replaceAll("'", "'\\''")}'`), world, label: 'exam', universe: author.id, onLine: (l, s) => { if (s === 'out') lines.push(l); } }).done;
        });
        const { tests } = summarize(lines.join('\n'), r.code);
        const loaded = tests.filter((t) => !t.name.includes(path.posix.basename(rel)));
        out.set(`${author.id}:${f.path}`, new Map(loaded.map((t) => [t.name, t.ok])));
      })));
    }
    return out;
  }

  /** Which of these claims hold for a commit? Tests run, and answered examples are asked again. */
  async #holds(m, sha, name, wanted) {
    const world = await this.#addWorld(m, name, sha);
    try {
      const authors = [...new Set(wanted.filter((c) => c.author != null).map((c) => c.author))].map((id) => this.universe(id));
      const suites = await Promise.all(authors.map(async (a) => ({ u: a, files: await this.#newTests(m, a) })));
      const [got, examples] = await Promise.all([this.#interrogate(m, world, suites), this.#askExamples(m, world, wanted)]);
      return (c) => (c.author == null ? examples.get(c.id) === true : got.get(`${c.author}:${c.file}`)?.get(c.name) === true);
    } finally { await this.#dropWorld(m, name); }
  }

  /** Recompute everything derived from the exam, rulings and weights. Cheap, so it runs on every change. */
  #judge(m) {
    const us = this.explorers(m).filter((u) => u.checkpoints.length);
    const prior = Object.fromEntries(us.map((u) => [u.id, u.scores.at(-1) ?? 0.5]));
    if (m.exam) {
      const found = m.exam.probe?.questions ?? [];
      Object.assign(m.exam, crossExamine(m.exam.universes, [...m.exam.tests, ...claimsOf(found, m.exam.universes)], prior, m.rulings));
      m.exam.questions = buildQuestions(m.exam.contested, found, m.answers ??= {}, m.exam.universes);
      m.exam.standing = standing([...m.exam.claims, ...m.exam.answered], m.rulings, m.exam.universes);
      m.exam.next = nextQuestion(m.exam.questions, m.exam.standing)?.id ?? null;
    }
    m.ranking = rank(objectives(us.map((u) => ({ id: u.id, correct: prior[u.id], agreement: m.exam?.agreement?.[u.id] ?? null, lines: u.stats.add + u.stats.del, tokens: u.usage.tokens }))), m.weights);
    this.#save(m);
  }
  rule(mid, ids, ruling) {
    const m = this.mission(mid);
    if (!['required', 'dismissed', null].includes(ruling)) throw new UserError('Unknown ruling.');
    const known = new Set(m.exam?.tests.map((t) => t.id));
    for (const id of ids) { if (!known.has(id)) continue; if (ruling) m.rulings[id] = ruling; else delete m.rulings[id]; }
    this.#event(m, null, 'ruling', { ids, ruling, names: m.exam.tests.filter((t) => ids.includes(t.id)).map((t) => t.name) });
    this.#judge(m);
  }
  /** Answer one question: the key of the right outcome, 'either', 'none', or null to take it back. */
  answer(mid, id, choice = null) {
    const m = this.mission(mid);
    const q = m.exam?.questions?.find((x) => x.id === id);
    if (!q) throw new UserError('That question no longer exists.', { status: 404 });
    const allowed = q.options ? [...q.options.map((o) => o.key), 'either', 'none', null] : ['required', 'dismissed', null];
    if (!allowed.includes(choice)) throw new UserError('That is not one of the answers.');
    for (const [k, v] of Object.entries(rulingsFor(q, choice))) if (v) m.rulings[k] = v; else delete m.rulings[k];
    if (choice) m.answers[id] = choice; else delete m.answers[id];
    this.#event(m, null, 'ruling', { question: id, choice });
    this.#judge(m);
    return m.exam.questions.find((x) => x.id === id);
  }
  #required(m) { return [...(m.exam?.claims ?? []), ...(m.exam?.answered ?? [])].filter((c) => c.ruling === 'required'); }
  setWeights(mid, weights) {
    const m = this.mission(mid);
    for (const k of Object.keys(DEFAULT_WEIGHTS)) if (weights[k] != null) m.weights[k] = clamp(Number(weights[k]) || 0);
    this.#judge(m);
  }
  setStar(mid, uid) { const m = this.mission(mid); m.star = m.star === uid ? null : uid; this.#save(m); }

  // ---------------------------------------------------------------- inspection

  async diff(id, { from, to, path: only, context } = {}) {
    const u = this.universe(id); const m = this.mission(u.mission);
    const sha = (n) => n === 'base' || n == null ? u.parent?.sha ?? m.base : n === 'origin' ? m.base : u.checkpoints.find((c) => c.n === Number(n))?.sha;
    const a = sha(from);
    const b = to == null || to === 'now' ? null : sha(to);
    if (!a || (to != null && to !== 'now' && !b)) throw new UserError('That checkpoint does not exist.');
    const dir = b || !fs.existsSync(this.tree(u)) ? this.hub(m) : this.tree(u);
    const target = b ?? (dir === this.hub(m) ? this.#head(m, u) : null);
    const paths = only ? [`:(literal)${only}`] : [];
    return this.#exclusive(`tree:${u.id}`, () => diffFiles(dir, a, target, paths, context ?? 3));
  }
  async file(id, file, checkpoint) {
    const u = this.universe(id); const m = this.mission(u.mission);
    const sha = checkpoint ? u.checkpoints.find((c) => c.n === Number(checkpoint))?.sha : this.#head(m, u);
    const buf = await showFile(this.hub(m), sha ?? m.base, file);
    if (!buf) throw new UserError('That file does not exist in this universe.', { status: 404 });
    return buf.includes(0) ? '(binary file)' : buf.toString();
  }

  // ---------------------------------------------------------------- fusion

  #zones(m) {
    const z = m.config.zones;
    return (file) => (z && Object.keys(z).find((k) => matchesAny(file, z[k]))) || (m.config.crossTest && matchesAny(file, [m.config.crossTest.glob]) ? 'tests' : file.includes('/') ? file.split('/')[0] : 'root');
  }
  /** Every changed file, who changed it, and which part of the project it belongs to. */
  async fusionOptions(mid) {
    const m = this.mission(mid);
    const zoneOf = this.#zones(m);
    const files = new Map();
    for (const u of this.explorers(m).filter((x) => x.checkpoints.length)) {
      for (const f of await commitStats(this.hub(m), m.base, this.#head(m, u))) {
        if (!files.has(f.path)) files.set(f.path, { path: f.path, zone: zoneOf(f.path), by: [] });
        files.get(f.path).by.push({ universe: u.id, add: f.add, del: f.del, binary: f.binary });
      }
    }
    return [...files.values()].sort((a, b) => a.zone.localeCompare(b.zone) || a.path.localeCompare(b.path));
  }
  /**
   * Suggest a fusion: each zone from one owner, plus every test file whose claims hold for the
   * owner of the logic. Tests cannot judge looks, so the starred universe owns the interface.
   */
  async suggestFusion(mid, owners = {}) {
    const m = this.mission(mid);
    if (!m.ranking.length) this.#judge(m);
    const best = m.ranking[0]?.id;
    if (!best) throw new UserError('There are no finished solutions to combine yet.');
    const options = await this.fusionOptions(mid);
    const zones = [...new Set(options.map((o) => o.zone))].filter((z) => z !== 'tests');
    const own = Object.fromEntries(zones.map((z) => [z, owners[z] ?? (/interface|public|ui|web|styles/i.test(z) && m.star ? m.star : best)]));
    const picks = [];
    for (const o of options) {
      if (o.zone === 'tests') continue;
      if (o.by.some((b) => b.universe === own[o.zone])) picks.push({ path: o.path, sources: [{ universe: own[o.zone], hunks: 'all' }] });
    }
    const logic = own.logic ?? own.src ?? own.lib ?? best;
    const byFile = new Map();
    for (const t of m.exam?.claims ?? []) { const k = `${t.author}:${t.file}`; if (!byFile.has(k)) byFile.set(k, []); byFile.get(k).push(t); }
    const usedPaths = new Set();
    const skipped = [];
    for (const o of options.filter((x) => x.zone === 'tests')) {
      for (const b of o.by) {
        const claims = byFile.get(`${b.universe}:${o.path}`) ?? [];
        const holds = claims.length && claims.every((c) => c.results[logic] === true && c.ruling !== 'dismissed');
        if (!holds) { skipped.push({ path: o.path, universe: b.universe }); continue; }
        const letter = this.universe(b.universe).letter.toLowerCase();
        const as = usedPaths.has(o.path) || await showFile(this.hub(m), m.base, o.path) ? o.path.replace(/(\.test)?(\.[^./]+)$/, `.${letter}$1$2`) : o.path;
        usedPaths.add(as);
        picks.push({ path: o.path, as: as === o.path ? undefined : as, sources: [{ universe: b.universe, hunks: 'all' }] });
      }
    }
    return { owners: own, picks, skipped };
  }
  async composeFusion(mid, picks) {
    const m = this.mission(mid);
    if (!Array.isArray(picks) || !picks.length) throw new UserError('Pick at least one change to include.');
    const seen = new Set();
    for (const p of picks) {
      safeJoin(this.dir(m), String(p.path)); safeJoin(this.dir(m), String(p.as ?? p.path));
      const dest = p.as ?? p.path;
      if (seen.has(dest)) throw new UserError(`${dest} is picked twice.`);
      seen.add(dest);
      if (!p.sources?.length) throw new UserError(`${p.path} has no source.`);
    }
    const resolved = picks.map((p) => ({ ...p, sources: p.sources.map((s) => { const u = this.universe(s.universe); if (u.mission !== m.id) throw new UserError('That universe belongs to another mission.'); return { ...s, sha: this.#head(m, u), name: `${u.letter} ${u.name}` }; }) }));
    const files = await compose(this.hub(m), m.base, resolved, this.dir(m, 'scratch'));
    return files.map((f, i) => ({ ...f, as: picks[i].as ?? picks[i].path }));
  }
  previewFusion(mid, picks) {
    return this.composeFusion(mid, picks).then((files) => files.map((f) => ({ ...f, content: f.content && !f.content.includes(0) ? f.content.toString() : null })));
  }

  /** Build the fusion in its own world, then run the project's checks and every required claim on it. */
  async fuse(mid, picks, { keepAnswers = true } = {}) {
    const m = this.mission(mid);
    const files = await this.composeFusion(mid, picks);
    const kept = keepAnswers ? await this.#decisionFile(m, files) : null;
    if (kept) files.push(kept);
    const conflicts = files.filter((f) => f.status === 'conflict').map((f) => f.as);
    if (conflicts.length) throw new UserError(`Resolve the conflicts first: ${conflicts.join(', ')}`, { status: 409 });
    const share = {};
    for (const p of picks) for (const s of p.sources) {
      const [d] = await diffFiles(this.hub(m), m.base, this.#head(m, this.universe(s.universe)), [`:(literal)${p.path}`]);
      share[s.universe] = (share[s.universe] ?? 0) + (d?.hunks ?? []).filter((_, i) => s.hunks === 'all' || s.hunks.includes(i)).reduce((n, h) => n + h.lines.filter((l) => /^[+-]/.test(l)).length, 0);
    }
    const sources = Object.entries(share).map(([id, lines]) => ({ id, letter: this.universe(id).letter, name: this.universe(id).name, stance: this.universe(id).strategy.stance, lines }));
    const u = this.#addUniverse(m, { kind: 'fusion', strategy: { name: `From ${sources.map((s) => s.letter).join(' + ')}`, brief: 'Selected changes from several universes.' }, prior: { mean: 0.5, sd: 0.2 } });
    u.fusion = { sources, decisions: kept?.as ?? null, picks: picks.map(({ path: p, as, sources: s }) => ({ path: p, as, sources: s })), verified: null };
    this.#save(u);
    this.#job(m, u, this.#verify(m, u, files, sources));
    return u;
  }
  /** The answers a person gave, as a test file next to the project's own tests. */
  async #decisionFile(m, files) {
    if (!m.exam?.questions || !/^node\b.*--test/.test(m.config.crossTest?.cmd ?? '')) return null;
    const tracked = (await git(this.hub(m), ['ls-tree', '-r', '--name-only', '-z', m.base])).split('\0');
    const tests = [...tracked, ...files.map((f) => f.as), ...m.exam.tests.map((t) => t.file)].filter((f) => f && matchesAny(f, [m.config.crossTest.glob]) && /\.test\.[cm]?[jt]s$/.test(f)).sort((a, b) => a.split('/').length - b.split('/').length);
    if (!tests.length) return null;
    const taken = new Set([...tracked, ...files.map((f) => f.as)]);
    let file; for (let i = 1; !file || taken.has(file); i++) file = path.posix.join(path.posix.dirname(tests[0]), `decisions${i > 1 ? `-${i}` : ''}.test.js`);
    if (!matchesAny(file, [m.config.crossTest.glob])) return null;
    let type; try { type = JSON.parse(await showFile(this.hub(m), m.base, 'package.json')).type; } catch { /* no package.json */ }
    const content = decisionTests(m.exam.questions, { file, esm: type === 'module', universes: m.exam.universes.length });
    return content && { path: file, as: file, status: 'clean', content: Buffer.from(content) };
  }
  #materialize(tree, files) {
    const root = fs.realpathSync(tree);
    for (const f of files) {
      const dest = safeJoin(tree, f.as);
      if (f.status === 'deleted') { fs.rmSync(dest, { force: true }); continue; }
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      const parent = fs.realpathSync(path.dirname(dest));
      // A committed symlink could point elsewhere, so check where the write would really land.
      if ((parent !== root && !parent.startsWith(root + path.sep)) || fs.lstatSync(dest, { throwIfNoEntry: false })?.isSymbolicLink()) throw new UserError(`${f.as} would be written outside the project.`);
      fs.writeFileSync(dest, f.content);
    }
  }

  /**
   * Find the smallest piece of another solution that makes a selection meet a requirement it
   * misses. Each candidate is a hunk (or a whole file change) from a solution that does meet it,
   * merged for real and tested for real. A graft is kept only when it fixes something and breaks
   * nothing.
   */
  async graft(mid, picks, { maxTrials = 16 } = {}) {
    const m = this.mission(mid);
    const wanted = this.#required(m);
    if (!wanted.length) throw new UserError('Mark at least one claim as required first. Grafting looks for code that meets it.');
    const zoneOf = this.#zones(m);
    let trials = 0;
    const attempt = async (candidate) => {
      const files = await this.composeFusion(mid, candidate);
      if (files.some((f) => f.status === 'conflict')) return null;
      const name = `trial-${newId('t')}`;
      const world = await this.#addWorld(m, name, m.base);
      trials++;
      try {
        this.#materialize(path.join(world, 'tree'), files);
        const sha = await commitAll(path.join(world, 'tree'), 'Graft trial') ?? m.base;
        const checks = await this.#runChecks(m, { id: name }, world);
        const holds = await this.#holds(m, sha, `exam-${name}`, wanted);
        return {
          broken: checks.filter((c) => c.status !== 'passed').length,
          missing: wanted.filter((c) => !holds(c)).map((c) => c.id),
        };
      } finally { await this.#dropWorld(m, name); }
    };

    let best = structuredClone(picks);
    let state = await attempt(best);
    if (!state) throw new UserError('Resolve the conflicts first.', { status: 409 });
    const grafts = [];
    const before = state.missing;
    search: while (state.missing.length && trials < maxTrials) {
      const donors = this.explorers(m).filter((u) => m.exam.universes.includes(u.id))
        .map((u) => ({ u, meets: wanted.filter((c) => state.missing.includes(c.id) && c.results[u.id] === true).length })).filter((d) => d.meets)
        .sort((a, b) => b.meets - a.meets);
      for (const { u } of donors) {
        const candidates = [];
        for (const pick of best) {
          if (zoneOf(pick.path) === 'tests' || pick.sources.some((s) => s.universe === u.id)) continue;
          const [d] = await diffFiles(this.hub(m), m.base, this.#head(m, u), [`:(literal)${pick.path}`]);
          const size = (h) => h.lines.filter((l) => /^[+-]/.test(l)).length;
          d?.hunks.forEach((h, i) => candidates.push({ path: pick.path, hunks: [i], lines: size(h), title: h.title }));
          if (d?.hunks.length > 1) candidates.push({ path: pick.path, hunks: 'all', lines: d.hunks.reduce((n, h) => n + size(h), 0) });
        }
        candidates.sort((a, b) => a.lines - b.lines);
        while (candidates.length) {
          if (trials >= maxTrials) break search;
          // Try a few at once, but always prefer the smallest one that works.
          const batch = await Promise.all(candidates.splice(0, Math.min(3, maxTrials - trials)).map(async (c) => {
            const next = await Promise.all(best.map((p) => (p.path === c.path && zoneOf(p.path) !== 'tests' ? this.#swapIn(m, p, { universe: u.id, hunks: c.hunks }) : p)));
            return { c, next, got: await attempt(next) };
          }));
          const hit = batch.find(({ got }) => got && got.broken <= state.broken && got.missing.length < state.missing.length && got.missing.every((id) => state.missing.includes(id)));
          if (!hit) continue;
          const { c, next, got } = hit;
          grafts.push({ universe: u.id, letter: u.letter, path: c.path, hunks: c.hunks, lines: c.lines, fixes: state.missing.filter((id) => !got.missing.includes(id)).map((id) => wanted.find((w) => w.id === id).name) });
          best = next; state = got;
          continue search;
        }
      }
      break;
    }
    // Bring along the tests that now hold, so the requirement stays protected after the merge.
    const have = new Set(best.map((p) => p.as ?? p.path));
    for (const c of wanted) {
      if (c.author == null) continue;
      if (wanted.some((w) => state.missing.includes(w.id) && w.author === c.author && w.file === c.file) || best.some((p) => p.path === c.file && p.sources.some((s) => s.universe === c.author))) continue;
      const as = have.has(c.file) ? c.file.replace(/(\.test)?(\.[^./]+)$/, `.${this.universe(c.author).letter.toLowerCase()}$1$2`) : c.file;
      have.add(as);
      best.push({ path: c.file, as: as === c.file ? undefined : as, sources: [{ universe: c.author, hunks: 'all' }] });
    }
    const unmet = state.missing.map((id) => wanted.find((w) => w.id === id).name);
    this.#event(m, null, 'graft', { grafts, unmet, trials, already: before.length === 0 });
    return { picks: best, grafts, unmet, trials };
  }

  /** Add hunks from a donor to a pick, taking the place of any hunk that edits the same lines. */
  async #swapIn(m, pick, donor) {
    const hunksOf = async (id) => (await diffFiles(this.hub(m), m.base, this.#head(m, this.universe(id)), [`:(literal)${pick.path}`]))[0]?.hunks ?? [];
    const chosen = (all, which) => all.map((h, i) => ({ i, span: changedSpan(h) })).filter(({ i }) => which === 'all' || which.includes(i));
    const incoming = chosen(await hunksOf(donor.universe), donor.hunks);
    const sources = [];
    for (const s of pick.sources) {
      const mine = chosen(await hunksOf(s.universe), s.hunks);
      const keep = mine.filter((a) => !incoming.some((b) => a.span[0] <= b.span[1] + 1 && b.span[0] <= a.span[1] + 1));
      if (keep.length === mine.length) sources.push(s);
      else if (keep.length) sources.push({ universe: s.universe, hunks: keep.map((k) => k.i) });
    }
    return { ...pick, sources: [...sources, donor] };
  }

  async #verify(m, u, files, sources) {
    this.#status(m, u, 'preparing');
    const world = await this.#addWorld(m, u.id, m.base, `fusion/${u.id}`);
    u.prepared = true;
    const tree = path.join(world, 'tree');
    this.#materialize(tree, files);
    const trailers = sources.map((s) => `Parallel-Source: ${s.letter} ${s.name} (${s.lines} lines)`).join('\n');
    await this.#measure(m, u);
    const sha = await commitAll(tree, `${m.name}\n\nCombined by PARALLEL from ${sources.length} independent solution${sources.length > 1 ? 's' : ''}.\n\n${trailers}`);
    if (!sha) throw new UserError('The selected changes do not differ from the original project.');
    const cp = { n: 1, sha, label: 'Combined', turn: 1, ts: Date.now(), add: u.stats.add, del: u.stats.del, score: null };
    u.checkpoints.push(cp);
    this.#event(m, u, 'checkpoint', cp);
    this.#status(m, u, 'checking');
    u.checks = await this.#runChecks(m, u, world);
    const [required, drift] = await Promise.all([this.#verifyClaims(m, u), this.#drift(m, world)]);
    const score = this.#scoreOf(u.checks);
    u.scores = [score]; cp.score = score;
    const steady = !drift?.changed.count;
    const ok = u.checks.every((c) => c.status === 'passed') && required.every((c) => c.pass) && steady;
    u.fusion.verified = { sha, ok, ts: Date.now(), required, drift };
    this.#event(m, u, 'checks', { score, checks: u.checks.map(({ name, status, passed, total, ms, failures }) => ({ name, status, passed, total, ms, failures })), required: { passed: required.filter((c) => c.pass).length, total: required.length }, n: 1 });
    this.#status(m, u, ok ? 'done' : 'failed', ok ? null : steady ? 'It does not pass every check and answer' : 'Combining changed an answer that every solution agreed on');
    if (m.config.preview) this.startPreview(u.id).catch(() => {});
  }
  async #verifyClaims(m, u) {
    const wanted = [...(m.exam?.claims ?? []).filter((c) => !c.contested && !c.ruling), ...this.#required(m)];
    if (!wanted.length) return [];
    const holds = await this.#holds(m, this.#head(m, u), `exam-${u.id}`, wanted);
    return wanted.map((c) => ({ id: c.id, name: c.name, author: c.author, question: c.question, ruling: c.ruling, pass: holds(c) }));
  }
  /** Replay the inputs from the exam on a result, to catch changes in behavior that nobody asked for. */
  async #drift(m, world) {
    const file = this.dir(m, 'scratch', 'corpus.json');
    if (!m.exam?.probe || !fs.existsSync(file)) return null;
    const corpus = JSON.parse(fs.readFileSync(file, 'utf8'));
    const session = this.#session(m, world);
    try { return driftOf(corpus, await session.ask(corpus.map((c) => ({ call: c.call, args: c.input })))); } finally { await session.close(); }
  }

  /**
   * The only place that writes to the user's repository, and it only adds a branch. The working
   * tree moves only when the user also asks for a fast-forward and nothing would be lost.
   */
  async approve(mid, uid, { acceptFailures = false, fastForward = false, branch } = {}) {
    const m = this.mission(mid);
    const u = this.universe(uid);
    if (u.mission !== m.id) throw new UserError('That universe belongs to another mission.');
    const sha = this.#head(m, u);
    if (sha === m.base || !WAITING.has(u.status) && !OVER.has(u.status)) throw new UserError('Wait for this universe to finish first.');
    const ok = u.kind === 'fusion' ? u.fusion.verified?.ok && u.fusion.verified.sha === sha : u.checks.length > 0 && u.checks.every((c) => c.status === 'passed');
    if (!ok && !acceptFailures) throw new UserError('This result has not passed verification.', { status: 409, hint: 'Fix it, or confirm that you accept the failures.' });
    const root = m.project.root;
    const name = `parallel/${slugify(branch || m.name)}`;
    let target = name;
    for (let i = 2; (await git(root, ['show-ref', '--verify', '--quiet', `refs/heads/${target}`], { allowFail: true })).code === 0; i++) target = `${name}-${i}`;
    await git(root, ['fetch', '--quiet', '--no-tags', '--no-write-fetch-head', this.hub(m), `${u.kind === 'fusion' ? 'fusion' : 'universe'}/${u.id}:refs/heads/${target}`]);
    const landed = (await git(root, ['rev-parse', `refs/heads/${target}`])).trim();
    if (landed !== sha) throw new Error('The branch does not match the verified result.');
    const now = await inspectRepo(root);
    let moved = false;
    let note = null;
    if (fastForward) {
      if (now.dirty.length) note = 'Your project has uncommitted changes, so only the branch was created.';
      else if ((await git(root, ['merge-base', '--is-ancestor', now.head, sha], { allowFail: true })).code !== 0) note = `${now.branch} has new commits since this mission began, so only the branch was created.`;
      else { await git(root, ['merge', '--ff-only', '--quiet', target]); moved = true; }
    } else if (now.head !== m.project.head) note = `${now.branch} has new commits since this mission began. Merge the branch as usual.`;
    const sources = u.kind === 'fusion' ? u.fusion.sources : [{ id: u.id, letter: u.letter, name: u.name, stance: u.strategy.stance, lines: u.stats.add + u.stats.del }];
    m.approved = { universe: u.id, sha, branch: target, ts: Date.now(), sources, verified: !!ok, moved, note };
    m.status = 'approved';
    this.memory.learn({ mission: m.id, goal: m.goal, universes: this.explorers(m).filter((x) => x.scores.length).map((x) => ({ stance: x.strategy.stance, share: sources.find((s) => s.id === x.id)?.lines ?? 0, note: x.name })) });
    this.#event(m, u, 'approved', { branch: target, sha, moved, note });
    this.#save(m);
    return m.approved;
  }

  // ---------------------------------------------------------------- lifecycle

  /** After a crash or restart: keep partial work, return to the last checkpoint, wait for the user. */
  async #recover(m, reaped) {
    let interrupted = 0;
    if (m.status === 'preparing') { m.status = 'failed'; m.reason = 'PARALLEL stopped while preparing this mission. Start it again.'; this.#save(m); }
    for (const u of this.family(m)) {
      if (u.preview?.status === 'live') u.preview = { status: 'down', reason: 'PARALLEL was restarted' };
      if (ACTIVE.has(u.status) || u.status === 'paused') {
        interrupted++;
        if (u.kind === 'fusion') { this.#status(m, u, 'failed', 'Interrupted while being verified. Build it again.'); continue; }
        const salvaged = u.pendingEval ? null : await this.#rollback(m, u, 'PARALLEL stopped').catch(() => { u.prepared = false; return null; });
        this.#event(m, u, 'recovered', { salvaged, checkpoint: u.checkpoints.length });
        u.held = false;
        this.#status(m, u, 'ready', 'Interrupted. It will continue from the last checkpoint.');
      } else { if (WAITING.has(u.status)) u.held = false; this.#save(u); }
    }
    if (m.status === 'examining') m.status = 'running';
    if (m.status === 'running') this.#hold(m, interrupted ? `PARALLEL was interrupted. ${interrupted} universe${interrupted > 1 ? 's' : ''} went back to the last checkpoint${reaped ? ' and leftover processes were ended' : ''}.` : 'PARALLEL was restarted.');
  }

  async stopAll() {
    if (this.closing) return;
    this.closing = true;
    await this.supervisor.shutdown();
    await Promise.race([Promise.allSettled([...this.jobs]), sleep(5000, false)]);
    this.store.close();
  }
}
