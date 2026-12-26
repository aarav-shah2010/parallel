import { api } from './api.js';
import { even, slip } from './ink.js';
import { act } from './inspector.js';
import { changed, describe, explorers, family, state } from './state.js';
import { badge, box, fill, h, inkOf, percent } from './ui.js';

const OBJECTIVES = [
  ['correct', 'Passes its checks', 'Share of the project\'s checks and its own tests that pass'],
  ['agreement', 'Matches answers and tests', 'Your answers come first. Then how many tests written by the other universes it passes'],
  ['lean', 'Changes little', 'Fewer changed lines than the others'],
  ['thrift', 'Costs little', 'Fewer tokens than the others'],
];
const BASE = 760;

/** Side by side: every solution running, ranked by what you care about. Its line becomes its top edge. */
export function compareView({ print }) {
  const grid = h('div', { class: 'grid' }); const worlds = new Map(); let order = []; let shape = '';
  const note = h('p', { class: 'dim', style: { 'margin-top': '6px', 'max-width': '70ch' } });
  let timer;
  const sliders = h('div', { class: 'weights' }, OBJECTIVES.map(([k, label, hint]) => h('label', { title: hint }, h('span', {}, label), h('input', { type: 'range', min: 0, max: 1, step: 0.05, value: state.mission.weights[k], oninput: (e) => { clearTimeout(timer); const v = +e.target.value; timer = setTimeout(() => act(() => api(`/missions/${state.mission.id}/weights`, { [k]: v })), 60); } }))));
  const el = h('div', { class: 'scroll', onscroll: () => print.wake() }, h('div', { class: 'compare' }, h('h2', {}, 'What matters most to you?'), note, sliders, grid));
  const sizes = new ResizeObserver((entries) => { for (const { target, contentRect: r } of entries) { const f = target.querySelector('iframe'); if (f) { const k = r.width / BASE; f.style.cssText = `width:${BASE}px;height:${r.height / k}px;transform:scale(${k})`; } } print.wake(); });

  function world(u) {
    const view = h('div', { class: 'view none' }); const caption = h('div', { class: 'bar' }); const measures = h('div', { class: 'measures' });
    const node = h('article', { class: 'world', 'aria-label': u.name }, caption, view, measures);
    sizes.observe(view);
    let shown;
    return {
      node,
      update(best) {
        const r = state.mission.ranking.find((x) => x.id === u.id); const doc = state.universes.get(u.id); const starred = state.mission.star === u.id;
        fill(caption, badge(u), h('h3', { class: 'grow clip' }, u.name), r ? h('span', { class: 'num score', title: 'Overall score with your weights' }, percent(r.score)) : '',
          u.kind === 'explorer' ? h('button', { class: 'btn', 'aria-pressed': String(starred), title: 'Use this look when combining', onclick: () => act(() => api(`/missions/${state.mission.id}/star`, { universe: u.id })) }, starred ? 'Best look' : 'Prefer this look') : '');
        const url = doc.preview?.status === 'live' ? doc.preview.url : null;
        const key = url ? `${url}#${doc.checkpoints.length}` : `none:${doc.preview?.reason}:${doc.status}`;
        if (key !== shown) {
          shown = key; view.classList.toggle('none', !url);
          fill(view, url ? h('iframe', { src: url, sandbox: 'allow-scripts allow-same-origin allow-forms', title: `${u.name} running` }) : h('div', {}, h('p', {}, state.mission.config.preview ? (doc.preview?.reason ?? describe(doc)) : 'This project has no preview command, so compare by the measures below.'), state.mission.config.preview && doc.checkpoints.length > 0 && h('button', { class: 'btn', style: { 'margin-top': '10px' }, onclick: () => act(() => api(`/universes/${u.id}/preview`, {})) }, 'Start preview')));
          sizes.unobserve(view); sizes.observe(view);
        }
        fill(measures, ...(r ? OBJECTIVES.flatMap(([k, label, hint]) => [h('span', { class: 'dim', title: hint }, label), h('span', { class: `num${best[k] != null && r[k] === best[k] ? ' best' : ''}` }, percent(r[k]))]) : [h('span', { class: 'dim' }, doc.kind === 'fusion' ? describe(doc) : 'Measured once every universe has finished.')]));
      },
    };
  }
  /** One trunk on the left. Each line leaves it at its row and becomes the top edge of its own card. */
  function lines({ w, h: height }) {
    const n = order.length; const small = w <= 820; const g = grid.getBoundingClientRect(); const tx = g.left - (small ? 20 : 30);
    return order.map((u, i) => {
      const r = box(worlds.get(u.id).node); const first = r.left - g.left < 8; const y = r.top; const score = state.mission.ranking.find((x) => x.id === u.id)?.score ?? 0.6;
      const p = [[tx, -30], [tx, y - 46]];
      const bend = (x0, y0, x1, y1, sx) => { for (let k = 1; k <= 14; k++) { const t = k / 14; const e = t * t * (3 - 2 * t); p.push(sx ? [x0 + (x1 - x0) * t, y0 + (y1 - y0) * e] : [x0 + (x1 - x0) * (1 - Math.cos(t * Math.PI / 2)), y0 + (y1 - y0) * Math.sin(t * Math.PI / 2)]); } };
      if (first) bend(tx, y - 46, r.left + 4, y, false); else { bend(tx, y - 46, tx + 30, y - 21, false); p.push([r.left - 30, y - 21]); bend(r.left - 30, y - 21, r.left + 10, y, true); }
      p.push([r.right - 2, y]);
      return { id: u.id, ink: inkOf(u), path: even(p), width: 3.5 + 6 * score, slip: slip(i, n, 0.8), alpha: y > height + 400 ? 0 : 1 };
    });
  }
  return {
    el, lines, pace: 9,
    update() {
      const m = state.mission; const rank = new Map(m.ranking.map((r, i) => [r.id, i]));
      order = [...family().filter((u) => u.kind === 'fusion').reverse(), ...explorers().sort((a, b) => (rank.get(a.id) ?? 99) - (rank.get(b.id) ?? 99))].filter((u) => u.checkpoints.length);
      const open = m.exam?.questions?.filter((q) => !q.answer && !q.minor).length ?? 0;
      fill(note, order.length ? 'Move a slider and the solutions reorder. Each one below is the real app, running on its own port. Try them.' : 'Solutions appear here after their first checkpoint.', open > 0 && [' ', h('button', { class: 'link', onclick: () => { state.stage = 'decide'; changed(); } }, `Your answers to ${open} open question${open > 1 ? 's' : ''} will change these scores.`)]);
      const best = Object.fromEntries(OBJECTIVES.map(([k]) => [k, Math.max(...m.ranking.map((r) => r[k] ?? 0))]));
      // Cards slide to their new rank along with their lines.
      const before = new Map(order.filter((u) => worlds.has(u.id)).map((u) => [u.id, box(worlds.get(u.id).node)]));
      order.forEach((u, i) => { if (!worlds.has(u.id)) { worlds.set(u.id, world(u)); grid.append(worlds.get(u.id).node); } const w = worlds.get(u.id); w.node.style.order = i; w.update(best); });
      const now = order.map((u) => u.id).join();
      if (now !== shape) {
        if (shape) { if (!print.calm.matches) for (const u of order) { const a = before.get(u.id); if (!a) continue; const b = box(worlds.get(u.id).node); if (a.left !== b.left || a.top !== b.top) worlds.get(u.id).node.animate([{ transform: `translate(${a.left - b.left}px, ${a.top - b.top}px)` }, { transform: 'none' }], { duration: 420, easing: 'cubic-bezier(.2,.8,.2,1)' }); } print.settle(9); }
        shape = now;
      }
      print.wake();
    },
    destroy() { sizes.disconnect(); },
  };
}
