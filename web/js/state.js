/**
 * One mission at a time. Everything visible is derived from documents (now) or, while replaying,
 * from folding the event log up to a moment in the past.
 */
export const state = {
  app: null, mission: null, universes: new Map(), events: [], usage: {}, connection: 'open',
  stage: 'explore', question: null, selected: null, tab: 'terminal', at: null, playing: false, version: 0,
};
const listeners = new Set();
let queued = false;
export const onChange = (fn) => listeners.add(fn);
export function changed(what = 'all') {
  state.version++;
  dirty.add(what);
  if (queued) return;
  queued = true;
  requestAnimationFrame(() => { queued = false; const d = new Set(dirty); dirty.clear(); for (const fn of listeners) fn(d); });
}
const dirty = new Set();

export const family = () => [...state.universes.values()].sort((a, b) => a.index - b.index);
export const explorers = () => family().filter((u) => u.kind === 'explorer');
export const nowTs = () => state.at ?? Infinity;
export const visibleEvents = () => (state.at == null ? state.events : state.events.filter((e) => e.ts <= state.at));

/** What a universe looked like at the replay moment. */
export function universeAt(u) {
  if (state.at == null) return u;
  const v = { ...u, status: 'unborn', reason: null, checkpoints: [], checks: [], scores: [], stats: { files: u.stats.files, add: 0, del: 0 }, usage: { tokens: 0 }, preview: null, turn: 0, flags: {} };
  for (const e of state.events) {
    if (e.ts > state.at) break;
    if (e.universe !== u.id) continue;
    const d = e.data;
    if (e.type === 'born') v.status = 'queued';
    else if (e.type === 'status') { v.status = d.status; v.reason = d.reason; } else if (e.type === 'files') v.stats = { ...v.stats, add: d.add, del: d.del };
    else if (e.type === 'checkpoint') v.checkpoints = [...v.checkpoints, d];
    else if (e.type === 'checks') { v.checks = d.checks; v.scores = [...v.scores, d.score]; } else if (e.type === 'usage') v.usage = { tokens: v.usage.tokens + d.tokens };
    else if (e.type === 'turn') v.turn = d.turn;
    else if (e.type === 'duplicate') v.flags = { duplicateOf: d.of, overlap: d.overlap };
  }
  return v;
}

export const isOver = (u) => ['done', 'stopped', 'failed'].includes(u.status);
export const isBusy = (u) => ['running', 'checking', 'preparing'].includes(u.status);

export function describe(u) {
  const failing = u.checks.filter((c) => c.status === 'failed');
  const tests = u.checks.filter((c) => c.kind === 'test' || /test/.test(c.name));
  const t = tests.length ? `${tests.reduce((s, c) => s + c.passed, 0)} of ${tests.reduce((s, c) => s + c.total, 0)} tests pass` : null;
  switch (u.status) {
    case 'unborn': return 'Not started yet';
    case 'queued': return 'Waiting for its first turn';
    case 'preparing': return 'Setting up its own copy';
    case 'running': return `Working, turn ${u.turn + 1}`;
    case 'paused': return 'Paused';
    case 'checking': return 'Running checks';
    case 'ready': return u.held ? (u.reason ?? 'Paused before its next turn') : u.reason ?? (failing.length ? `${failing.map((c) => c.name).join(' and ').replace(/^./, (c) => c.toUpperCase())} failed, next turn soon` : 'Waiting for its next turn');
    case 'done': return u.kind === 'fusion' ? 'Verified, ready to approve' : u.reason ?? t ?? 'Finished';
    case 'stopped': return u.reason ? `Stopped. ${u.reason}` : 'Stopped';
    case 'failed': return u.reason ?? 'Failed';
    default: return u.status;
  }
}
