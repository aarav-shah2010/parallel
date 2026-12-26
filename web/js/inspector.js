import { api } from './api.js';
import { changed, describe, isOver, state, universeAt, visibleEvents } from './state.js';
import { ask, badge, clock, compact, diffView, fill, h, inkOf, toast } from './ui.js';

/** Like `act`, but when the work needs more turns than the budget allows, ask before spending more. */
export const spend = (path, body) => act(async () => {
  try { return await api(path, body); } catch (e) {
    if (!e.needTurns) throw e;
    const m = state.mission;
    const yes = await ask({ title: `Add ${e.needTurns} turn${e.needTurns > 1 ? 's' : ''} to the budget?`, body: h('p', {}, `${m.spent.turns} of ${m.budget.turns} turns are used. The extra work runs ${m.worker.label} on your account.`), confirm: 'Add turns and continue' });
    return yes ? api(path, { ...body, extend: true }) : undefined;
  }
});
export const act = async (fn) => { try { return await fn(); } catch (e) { toast(e.message, true); return undefined; } };

/** Everything about one universe: what it says, what it changed, how it checks out, how to steer it. */
export function createInspector() {
  const el = h('aside', { class: 'inspector', 'aria-label': 'Selected universe' });
  let shownKey = ''; let paneKey = ''; let pane = null; let range = null; let forUniverse = null; let lastSeq = 0; let draft = '';

  function terminal(u) {
    const box = h('div', { class: 'term', role: 'log' });
    lastSeq = 0;
    append(box, u);
    return box;
  }
  function append(box, u) {
    for (const e of visibleEvents()) {
      if (e.seq <= lastSeq || e.universe !== u.id) continue;
      lastSeq = e.seq;
      const d = e.data;
      const line = {
        log: () => [d.source === 'tool' ? 'tool' : d.source === 'err' ? 'err' : '', d.text],
        turn: () => ['cp', `Turn ${d.turn}${d.attempt ? `, attempt ${d.attempt + 1}` : ''}, ${d.worker}${d.message ? `\nYou: ${d.message}` : ''}`],
        checkpoint: () => ['cp', `Checkpoint ${d.n}: ${d.label}, +${d.add} −${d.del}`],
        checks: () => [d.score >= 1 ? 'pass' : 'fail', d.checks.map((c) => `${c.name} ${c.status}${c.total > 1 ? ` ${c.passed}/${c.total}` : ''}`).join(', ')],
        discovery: () => ['mark', `${d.shared ? 'Shared with everyone' : 'Kept private because it looks like code'}: ${d.text}`],
        duplicate: () => ['mark', `${Math.round(d.overlap * 100)}% of this code also appears in ${d.letter}`],
        notice: () => ['err', d.message],
        crash: () => ['err', `${d.why}. ${d.retry ? 'Partial work was saved. Restarting from the last checkpoint.' : ''}`],
        recovered: () => ['mark', 'PARALLEL was interrupted. Back at the last checkpoint.'],
        redirect: () => ['mark', `You: ${d.text}`],
        funded: () => ['cp', `Chosen for turn ${d.turn} from ${d.of} waiting. Expected score ${Math.round(d.expected * 100)}%, give or take ${Math.round(d.uncertainty * 100)}`],
        error: () => ['err', d.message],
      }[e.type]?.();
      if (line) box.append(h('div', { class: line[0] }, line[1]));
    }
  }

  function changes(u) {
    const cps = u.checkpoints;
    const wrap = h('div', { class: 'pad' });
    const from = range?.from ?? 'base'; const to = range?.to ?? (state.at == null ? 'now' : cps.at(-1)?.n ?? null);
    const body = h('div', { style: { 'margin-top': '14px' } }, h('p', { class: 'dim' }, 'Loading changes'));
    wrap.append(h('div', { class: 'cps' }, h('button', { class: 'btn', 'aria-pressed': String(!range), onclick: () => { range = null; paneKey = ''; changed(); } }, 'Everything'),
      cps.map((c, i) => h('button', { class: 'btn', title: c.label, 'aria-pressed': String(range?.to === c.n), onclick: () => { range = { from: i ? cps[i - 1].n : 'base', to: c.n }; paneKey = ''; changed(); } }, `Checkpoint ${c.n}`))), body);
    if (to == null) { fill(body, h('p', { class: 'empty' }, 'No changes at this moment.')); return wrap; }
    api(`/universes/${u.id}/diff?from=${from}&to=${to}`).then((files) => {
      const cp = range && cps.find((c) => c.n === range.to);
      fill(body, ...[cp && h('div', { class: 'row', style: { 'margin-bottom': '12px' } }, h('span', { class: 'grow dim' }, `${cp.label}: +${files.reduce((s, f) => s + f.hunks.reduce((n, k) => n + k.lines.filter((l) => l[0] === '+').length, 0), 0)} lines in ${files.length} files`), u.kind === 'explorer' && h('button', { class: 'btn', onclick: () => branch(u, cp.n) }, 'Branch from here'))].filter(Boolean), ...[diffView(files)].flat());
    }).catch((e) => fill(body, h('p', { class: 'fail' }, e.message)));
    return wrap;
  }

  function checks(u) {
    const req = u.fusion?.verified?.required;
    return h('div', { class: 'pad' },
      !u.checks.length && h('p', { class: 'empty' }, state.mission.config.checks.length ? 'Checks run after every turn.' : 'This project has no checks. Add some to parallel.json so results can be verified.'),
      u.checks.map((c) => h('div', { class: 'check' }, h('div', { class: 'row' }, h('strong', { class: c.status === 'passed' ? 'pass' : c.status === 'failed' ? 'fail' : 'dim' }, c.status === 'passed' ? 'Passed' : c.status === 'failed' ? 'Failed' : 'Skipped'), h('span', { class: 'grow' }, c.name), h('span', { class: 'num dim' }, `${c.total > 1 ? `${c.passed}/${c.total}  ` : ''}${c.ms ? `${(c.ms / 1000).toFixed(1)} s` : ''}`)),
        c.reason && h('p', { class: 'fail' }, c.reason), c.failures?.map((f) => h('p', { class: 'dim' }, f)), c.tail?.length && h('pre', {}, c.tail.join('\n')))),
      req?.length > 0 && h('div', { class: 'check' }, h('strong', { class: req.every((r) => r.pass) ? 'pass' : 'fail' }, `${req.filter((r) => r.pass).length} of ${req.length} things the universes tested or you decided still hold`), req.filter((r) => !r.pass).map((r) => h('p', { class: 'dim' }, `Fails: ${r.name}`))),
      u.flags.editedTests && h('p', { class: 'fail', style: { 'margin-top': '12px' } }, `This universe changed tests that already existed: ${u.flags.editedTests.join(', ')}. Read those changes before trusting its results.`),
      h('dl', { class: 'dim', style: { 'margin-top': '16px', 'font-size': '13px' } }, h('dd', {}, `${compact(u.usage.tokens)} ${state.mission.worker.simulated ? 'simulated tokens' : 'tokens'}${u.usage.usd ? `, $${u.usage.usd.toFixed(2)}` : ''}, ${clock(u.usage.ms ?? 0)} of work`), state.usage[u.id] && h('dd', {}, `Now using ${Math.round(state.usage[u.id].rss / 1048576)} MB and ${Math.round(state.usage[u.id].cpu)}% of a core`)));
  }

  function preview(u) {
    if (state.at != null) return h('p', { class: 'empty pad' }, 'Previews show the present. Go back to live to see this one running.');
    const p = u.preview;
    if (p?.status === 'live') {
      return h('div', { style: { height: '100%', display: 'flex', 'flex-direction': 'column' } }, h('div', { class: 'row pad' }, h('code', { class: 'grow' }, p.url), h('a', { class: 'btn', href: p.url, target: '_blank', rel: 'noreferrer' }, 'Open'), h('button', { class: 'btn quiet', onclick: () => act(() => api(`/universes/${u.id}/preview`, { stop: true })) }, 'Stop')),
        h('iframe', { src: p.url, title: `${u.name} preview`, sandbox: 'allow-scripts allow-same-origin allow-forms', style: { flex: '1', border: '0', background: '#fff' } }));
    }
    return h('div', { class: 'pad' }, h('p', { class: 'empty' }, state.mission.config.preview ? (p?.reason ? `The preview is not running. ${p.reason}` : 'The preview is not running.') : 'This project has no preview command. Add "preview" to parallel.json.'), state.mission.config.preview && u.checkpoints.length > 0 && h('button', { class: 'btn', style: { 'margin-top': '12px' }, onclick: () => act(() => api(`/universes/${u.id}/preview`, {})) }, 'Start preview'));
  }

  async function branch(u, n) {
    const r = await ask({
      title: `Branch from ${u.letter}, checkpoint ${n}`, body: h('p', { class: 'dim' }, 'A new universe starts from exactly this state. The original stays as it is.'),
      fields: [h('label', {}, h('span', {}, 'Name'), h('input', { class: 'field', name: 'name', value: `${u.name}, second path` })), h('label', {}, h('span', {}, 'What should it do differently?'), h('textarea', { class: 'field', name: 'brief', required: true, placeholder: state.mission.worker.simulated ? 'Simulated workers understand: fewest payments, validation, map, receipt, ledger' : 'Keep the logic but replace the page with a map.' }))], confirm: 'Create branch',
    });
    if (r) { const b = await spend(`/universes/${u.id}/branch`, { checkpoint: n, ...r }); if (b) { state.stage = 'explore'; state.selected = b.id; changed(); } }
  }

  function controls(u) {
    if (state.at != null || u.kind === 'fusion') return null;
    const post = (what, body = {}) => act(() => api(`/universes/${u.id}/${what}`, body));
    const box = h('textarea', { class: 'field', rows: 2, style: { 'min-height': '52px' }, 'aria-label': `New direction for ${u.letter}`, placeholder: state.mission.worker.simulated ? 'Try: use the fewest payments' : 'Give it a new direction', oninput: () => { draft = box.value; } });
    box.value = draft;
    const send = async () => { if (!box.value.trim()) return box.focus(); const t = box.value; box.value = draft = ''; await spend(`/universes/${u.id}/redirect`, { message: t }); return undefined; };
    box.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) send(); });
    return h('div', { class: 'direct' }, box, h('div', { class: 'row wrap' }, h('button', { class: 'btn main', onclick: send }, 'Redirect'),
      !isOver(u) && (u.held || u.status === 'paused' ? h('button', { class: 'btn', onclick: () => post('resume') }, 'Resume') : h('button', { class: 'btn', onclick: () => post('pause') }, 'Pause')),
      !isOver(u) && h('button', { class: 'btn', onclick: () => post('stop') }, 'Stop'),
      u.checkpoints.length > 0 && h('button', { class: 'btn', onclick: () => branch(u, u.checkpoints.at(-1).n) }, 'Branch')));
  }

  return {
    el,
    showCheckpoint(n) { const u = state.universes.get(state.selected); const i = u?.checkpoints.findIndex((c) => c.n === n) ?? -1; if (i >= 0) { forUniverse = u.id; range = { from: i ? u.checkpoints[i - 1].n : 'base', to: n }; state.tab = 'changes'; paneKey = ''; } },
    update() {
      const doc = state.universes.get(state.selected);
      el.hidden = !doc;
      if (!doc) { shownKey = ''; return; }
      if (forUniverse !== doc.id) { forUniverse = doc.id; range = null; paneKey = ''; draft = ''; }
      const u = universeAt(doc);
      el.style.setProperty('--c', inkOf(u));
      const key = [u.id, u.status, u.reason, u.held, u.checkpoints.length, state.at == null, state.tab].join('|');
      const wantPane = { terminal: [u.id, state.at], changes: [u.id, u.checkpoints.length, state.at == null ? u.stats.add + u.stats.del : state.at, JSON.stringify(range)], checks: [u.id, u.scores.length, u.checks.length, u.status, state.at], preview: [u.id, u.preview?.url, u.preview?.status, u.checkpoints.length] }[state.tab].join('|') + state.tab;
      if (wantPane !== paneKey) {
        paneKey = wantPane;
        const top = pane?.scrollTop ?? 0; const same = pane?.dataset.tab === state.tab && pane?.dataset.u === u.id;
        pane = h('div', { class: 'pane', role: 'tabpanel', 'data-tab': state.tab, 'data-u': u.id }, { terminal, changes, checks, preview }[state.tab](u));
        if (same && state.tab !== 'terminal') requestAnimationFrame(() => { pane.scrollTop = top; }); else if (state.tab === 'terminal') requestAnimationFrame(() => { pane.scrollTop = pane.scrollHeight; });
        shownKey = '';
      } else if (state.tab === 'terminal') {
        const stick = pane.scrollHeight - pane.scrollTop - pane.clientHeight < 60;
        append(pane.firstChild, u);
        if (stick) pane.scrollTop = pane.scrollHeight;
      }
      if (key === shownKey) return;
      shownKey = key;
      const focused = el.contains(document.activeElement) && document.activeElement.tagName === 'TEXTAREA';
      fill(el, h('header', {}, h('div', { class: 'row' }, badge(u), h('h2', { class: 'grow' }, u.name), h('button', { class: 'btn quiet', 'aria-label': 'Close', onclick: () => { state.selected = null; changed(); } }, 'Close')),
        h('p', { class: 'why' }, describe(u), u.parent && `. Branched from ${u.parent.letter}, checkpoint ${u.parent.checkpoint}`), u.kind === 'explorer' && h('details', { class: 'small', style: { 'margin-bottom': '8px' } }, h('summary', {}, 'Strategy'), h('p', { style: { 'white-space': 'pre-wrap' } }, u.strategy.brief))),
      h('div', { class: 'tabs', role: 'tablist' }, [['terminal', 'Terminal'], ['changes', 'Changes'], ['checks', 'Checks'], ['preview', 'Preview']].map(([id, label]) => h('button', { class: 'tab', role: 'tab', 'aria-selected': String(state.tab === id), onclick: () => { state.tab = id; changed(); } }, label))),
      pane, controls(u) ?? '');
      if (focused) el.querySelector('textarea')?.focus();
    },
  };
}
