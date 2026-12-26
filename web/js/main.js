import { api, openAtStart, stream } from './api.js';
import { combineView } from './combine.js';
import { compareView } from './compare.js';
import { decideView } from './decide.js';
import { exploreView } from './explore.js';
import { createPrint } from './ink.js';
import { act, createInspector, spend } from './inspector.js';
import { gauge, launchView } from './launch.js';
import { openPalette } from './palette.js';
import { createReplay } from './replay.js';
import { changed, family, isOver, onChange, state } from './state.js';
import { ask, fill, h, toast } from './ui.js';
import { titleOf } from './values.js';

const root = document.querySelector('#root');
const print = createPrint();
const inspector = createInspector();
const replay = createReplay({ onScrub: () => {} });
const STAGES = [['explore', 'Explore'], ['compare', 'Compare'], ['decide', 'Decide'], ['combine', 'Combine']];
let view = null; let current = null;

function select(id, toggle = true) { state.selected = toggle && state.selected === id ? null : id; changed(); }

// ---------------------------------------------------------------- loading

async function openMission(id) {
  const s = await api(`/missions/${id}`);
  Object.assign(state, { mission: s.mission, universes: new Map(s.universes.map((u) => [u.id, u])), events: s.events, stage: 'explore', selected: null, at: null, playing: false, tab: 'terminal' });
  sessionStorage.setItem('parallel-mission', id);
  state.question = null; topKey = ''; if (current !== 'home') { view?.destroy?.(); current = null; }
  changed();
}
async function goHome() {
  sessionStorage.removeItem('parallel-mission');
  state.app = await api('/state');
  Object.assign(state, { mission: null, universes: new Map(), events: [], selected: null, at: null, playing: false }); topKey = ''; view?.destroy?.(); current = null;
  changed();
}
function receive({ kind, data }) {
  const mine = state.mission?.id;
  if (kind === 'event' && data.mission === mine) { if (data.seq > (state.events.at(-1)?.seq ?? 0)) state.events.push(data); if (data.type === 'error' || data.type === 'notice') toast(data.data.message, true); changed('events'); } else if (kind === 'universe' && data.mission === mine) { state.universes.set(data.id, data); changed('docs'); } else if (kind === 'mission' && data.id === mine) { state.mission = data; changed('docs'); } else if (kind === 'usage') { state.usage = data; } else if (kind === 'deleted' && data === mine) goHome();
}

// ---------------------------------------------------------------- frame

async function remove(m) {
  const ok = await ask({ title: `Delete "${m.name}"?`, body: h('p', {}, 'This removes its universes, checkpoints and replay from Parallel. Branches you already approved stay in your project. It cannot be undone.'), confirm: 'Delete mission', danger: true });
  if (ok) { await act(() => api(`/missions/${m.id}`, undefined, 'DELETE')); await goHome(); }
}
const VIEWS = { explore: () => exploreView({ print, replay, onSelect: (id, n) => { select(id, n == null); if (n != null) { inspector.showCheckpoint(n); changed(); } }, beside: () => !inspector.el.hidden }), compare: () => compareView({ print }), decide: () => decideView({ print }), combine: () => combineView({ print }) };
const stage = h('main', { class: 'stage' }); const top = h('header', { class: 'top' }); let topKey = '';
/** Every screen shows the same lines. Changing the screen only sends them to new places. */
function show(name) {
  if (name === current) return;
  view?.destroy?.(); current = name;
  view = name === 'home' ? launchView({ onOpen: (id) => openMission(id).catch((e) => toast(e.message, true)), onDelete: remove, print }) : VIEWS[name]();
  fill(stage, view.el); stage.style.inset = name === 'home' ? '0' : '';
  view.enter?.(); view.update?.(); print.show(view, view.pace);
}
function render() {
  if (state.connection === 'denied') { fill(root, h('div', { class: 'home' }, h('div', {}, h('h2', {}, 'This window has no access'), h('p', { class: 'empty' }, 'Open the full address that Parallel printed in the terminal, including the part after the # sign.')))); return; }
  if (!state.app) return;
  if (!stage.isConnected) fill(root, print.canvas, stage, top, inspector.el);
  const home = !state.mission; top.hidden = home;
  inspector.update(); if (home) inspector.el.hidden = true;
  stage.classList.toggle('beside', !inspector.el.hidden && !home);
  show(home ? 'home' : state.stage);
  if (home) return;
  drawTop(); view.update?.();
}
function drawTop() {
  const m = state.mission; const open = m.exam?.questions?.filter((q) => !q.answer && !q.minor).length ?? 0;
  const key = JSON.stringify([m.id, m.status, m.spent, m.budget, open, state.stage, state.connection, m.name]);
  if (key === topKey) return;
  topKey = key; const focus = top.contains(document.activeElement) ? document.activeElement.dataset.k : null;
  fill(top, h('div', {}, h('button', { class: 'brand', title: 'All missions', 'aria-label': 'Parallel, all missions', onclick: () => goHome().catch((e) => toast(e.message, true)) }, h('img', { src: '/icon.svg', alt: '' }), 'Parallel'), h('span', { class: 'goal clip dim', title: m.goal }, m.name)),
    h('nav', { class: 'stops', 'aria-label': 'Stages' }, STAGES.map(([id, label], i) => h('button', { class: 'stop', 'data-k': id, title: `${label} (${i + 1})`, 'aria-current': state.stage === id ? 'page' : null, onclick: () => { state.stage = id; changed(); } }, label, id === 'decide' && open > 0 && h('span', { class: 'count', 'aria-label': `${open} open` }, open)))),
    h('div', {}, state.connection === 'lost' && h('span', { class: 'fail' }, 'Reconnecting'), gauge(m),
      m.status === 'running' ? h('button', { class: 'btn', onclick: () => act(() => api(`/missions/${m.id}/hold`, {})) }, 'Pause') : m.status === 'held' ? h('button', { class: 'btn main', onclick: () => act(() => api(`/missions/${m.id}/release`, {})) }, 'Resume') : '',
      h('button', { class: 'btn quiet kbdbtn', title: 'Type a command', onclick: palette }, navigator.platform.startsWith('Mac') ? '⌘K' : 'Ctrl K')));
  if (focus) top.querySelector(`[data-k="${focus}"]`)?.focus();
}

// ---------------------------------------------------------------- commands and keys

function palette() {
  if (document.querySelector('dialog[open]')) return;
  const m = state.mission; const go = (s) => () => { state.stage = s; changed(); };
  const post = (path, body = {}) => () => act(() => api(path, body));
  if (!m) { openPalette([{ label: 'Run the demo', run: async () => { const r = await act(() => api('/demo', {})); if (r) openMission(r.mission.id); } }, ...state.app.missions.map((x) => ({ label: `Open ${x.name}`, hint: new Date(x.created).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }), run: () => openMission(x.id) }))], () => null); return; }
  const us = family(); const mine = us.filter((u) => u.kind === 'explorer');
  const tell = (text) => { const t = text.match(/^tell\s+([a-z])\s+(?:to\s+)?(.{3,})$/i); const u = t && mine.find((x) => x.letter.toLowerCase() === t[1].toLowerCase()); return u ? { label: `Tell ${u.letter}: ${t[2]}`, hint: 'Sends a new direction', run: () => spend(`/universes/${u.id}/redirect`, { message: t[2] }) } : null; };
  openPalette([
    ...STAGES.map(([id, label], i) => ({ label, hint: String(i + 1), run: go(id) })),
    ...(m.exam?.questions ?? []).filter((q) => !q.minor).map((q) => ({ label: titleOf(q), more: 'question decide', hint: q.answer ? 'Answered' : 'Open question', run: () => { state.question = q.id; go('decide')(); } })),
    ...us.map((u) => ({ label: `Show ${u.kind === 'fusion' ? u.letter : `${u.letter}, ${u.name}`}`, hint: 'Terminal, changes, checks, preview', run: () => select(u.id, false) })),
    m.status === 'running' && { label: 'Pause everything', run: post(`/missions/${m.id}/hold`) }, m.status === 'held' && { label: 'Resume everything', run: post(`/missions/${m.id}/release`) },
    ...mine.filter((u) => !isOver(u)).flatMap((u) => [{ label: `Stop ${u.letter}`, hint: u.name, run: post(`/universes/${u.id}/stop`) }, u.held || u.status === 'paused' ? { label: `Resume ${u.letter}`, hint: u.name, run: post(`/universes/${u.id}/resume`) } : { label: `Pause ${u.letter}`, hint: u.name, run: post(`/universes/${u.id}/pause`) }]),
    ['review', 'held'].includes(m.status) && { label: 'Search again for disagreements', run: post(`/missions/${m.id}/exam`) },
    { label: 'Replay the mission', hint: 'R', run: () => { state.stage = 'explore'; replay.toggle(); } }, { label: 'Show the whole line', hint: 'F', run: () => { state.stage = 'explore'; changed(); requestAnimationFrame(() => view.fit?.()); } }, { label: 'All missions', run: () => goHome() },
  ].filter(Boolean), tell);
}
addEventListener('keydown', (e) => {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); palette(); return; }
  if (!state.mission || e.metaKey || e.ctrlKey || e.altKey || document.querySelector('dialog[open]')) return;
  if (/TEXTAREA|SELECT/.test(e.target.tagName) || (e.target.tagName === 'INPUT' && !/range|checkbox/.test(e.target.type))) { if (e.key === 'Escape') e.target.blur(); return; }
  const us = family();
  const move = (d) => { if (!us.length) return; const i = us.findIndex((u) => u.id === state.selected); const u = us[(i + d + us.length) % us.length]; select(u.id, false); view.focus?.(u.id); };
  const keys = { 1: () => { state.stage = 'explore'; }, 2: () => { state.stage = 'compare'; }, 3: () => { state.stage = 'decide'; }, 4: () => { state.stage = 'combine'; }, '/': palette, f: () => view.fit?.(), '+': () => view.zoomBy?.(1.34), '=': () => view.zoomBy?.(1.34), '-': () => view.zoomBy?.(0.75), j: () => move(1), k: () => move(-1), Escape: () => { state.selected = null; }, r: () => { state.stage = 'explore'; replay.toggle(); } };
  const fn = keys[e.key];
  if (fn) { e.preventDefault(); fn(); changed(); }
});
addEventListener('resize', () => changed());

onChange(render);
try {
  state.app = await api('/state');
  if (openAtStart) await openMission(openAtStart).catch(() => sessionStorage.removeItem('parallel-mission'));
} catch (e) { if (e.status === 401) state.connection = 'denied'; else toast(e.message, true); }
changed();
stream(receive, async (s) => {
  const was = state.connection; state.connection = s; changed();
  // Anything may have happened while disconnected, so load the mission again.
  if (s === 'open' && was === 'lost') {
    try { if (state.mission) { const x = await api(`/missions/${state.mission.id}`); state.mission = x.mission; state.events = x.events; state.universes = new Map(x.universes.map((u) => [u.id, u])); } else await goHome(); changed(); } catch (e) { toast(e.message, true); }
  }
});
