import { api } from './api.js';
import { route, slip } from './ink.js';
import { act } from './inspector.js';
import { changed, state } from './state.js';
import { badge, box, fill, h, inkOf, plural } from './ui.js';
import { answerOf, briefOf, fileOf, inputView, outcomeView, titleOf } from './values.js';

/**
 * The part only a person can do. One input, the different answers to it, and who gave them.
 * The line comes in as one, and opens toward the answers.
 */
const QUIET = {
  off: 'The search for differences is turned off in parallel.json, so only their tests were compared.',
  sandbox: 'This computer has no sandbox that Parallel supports. Invented inputs could make code do harm, so only their tests were compared.',
  command: 'Parallel can only watch tests that run with "node --test". Add example calls under "probe" in parallel.json to search for differences here.',
  calls: 'The tests never called the changed functions directly, so there was nothing to try inputs on. Add example calls under "probe" in parallel.json.',
};
export function decideView({ print }) {
  const page = h('div', { class: 'decide' }); const el = h('div', { class: 'scroll', onscroll: () => print.wake() }, page);
  let key = ''; let shown = null; let ports = []; let input = null; let timer = null; let table = false;
  const U = (id) => state.universes.get(id);
  const m = () => state.mission; const exam = () => state.mission.exam;
  const main = () => exam()?.questions?.filter((q) => !q.minor) ?? [];

  function source(t) {
    const view = h('div', { class: 'hunk', style: { 'max-height': '320px', overflow: 'auto' } }, h('div', { class: 'in' }, h('span', { class: 'l dim' }, 'Loading')));
    api(`/universes/${t.author}/file?path=${encodeURIComponent(t.file)}`).then((r) => {
      const lines = r.content.split('\n'); const leaf = t.name.split(' > ').at(-1); const at = Math.max(0, lines.findIndex((l) => l.includes(leaf)));
      let end = lines.findIndex((l, i) => i > at && /^\S/.test(l) && !/^\}/.test(l)); if (end < 0) end = lines.length;
      fill(view.firstChild, ...lines.slice(at, Math.min(end, at + 60)).map((l) => h('span', { class: 'l' }, l || ' ')));
    }).catch((e) => fill(view, h('p', { class: 'fail pad' }, e.message)));
    return view;
  }
  const tests = (list) => list.length > 0 && h('details', { class: 'small', ontoggle: (e) => { const d = e.currentTarget; if (d.open && d.children.length < 2) d.append(...list.map((t) => h('div', { style: { 'margin-top': '8px' } }, h('p', {}, t.name), source(t)))); print.wake(); } }, h('summary', {}, `${[...new Set(list.map((t) => U(t.author)?.letter))].join(' and ')} wrote ${list.length === 1 ? 'a test' : `${list.length} tests`} for this`));

  async function answer(q, choice) {
    const again = q.answer === choice; clearTimeout(timer);
    const r = await act(() => api(`/missions/${state.mission.id}/answer`, { question: q.id, choice: again ? null : choice }));
    if (!r || again) return;
    // Long enough to see the line close, short enough not to wait.
    timer = setTimeout(() => { if (state.stage !== 'decide' || shown !== q.id) return; state.question = exam()?.next ?? 'end'; changed(); }, 900);
  }
  const go = (id) => { clearTimeout(timer); state.question = id; el.scrollTop = 0; changed(); };

  function steps(q) {
    const list = main();
    return h('nav', { class: 'wide steps', 'aria-label': 'Questions' }, list.map((x, i) => h('button', { class: `step${x.answer ? ' done' : ''}`, 'aria-current': x.id === q?.id ? 'step' : null, 'aria-label': `Question ${i + 1}: ${titleOf(x)}${x.answer ? ', answered' : ''}`, title: titleOf(x), onclick: () => go(x.id) }, i + 1)),
      h('span', { class: 'dim', style: { 'margin-left': '8px' } }, q?.minor ? 'One of the smaller differences' : ''), h('span', { class: 'grow' }), q && standing(), q && h('button', { class: 'btn quiet', onclick: () => { state.stage = 'combine'; changed(); } }, 'Skip to combining'));
  }

  /** Which solutions agree with everything the person has said so far. */
  function standing() {
    const x = exam(); if (!Object.keys(m().answers ?? {}).length || !x.standing) return null;
    return h('span', { class: 'who', style: { 'align-items': 'center', gap: '6px' } }, h('span', { class: 'dim small', style: { 'margin-right': '9px' } }, x.standing.length ? 'Still matching your answers' : 'None matches all your answers'), x.standing.map((id) => badge(U(id))));
  }
  function verdict() {
    const x = exam(); const alive = (x.standing ?? []).map((id) => U(id).letter); const said = Object.values(m().answers ?? {}).some((a) => !['either', 'dismissed'].includes(a));
    if (!main().length) return ['They agree on everything that was tried', 'That does not prove they are right. They may share a mistake, so look at one before you trust it.'];
    if (!said) return ['That was everything', 'None of your answers ruled a solution out, so take the one you like best.'];
    if (!alive.length) return ['No single solution matches all your answers', 'Together they might. Your answers are now requirements, and the combined result has to meet every one of them.'];
    const names = alive.length > 1 ? `${alive.slice(0, -1).join(', ')} and ${alive.at(-1)} match` : `Only ${alive[0]} matches`;
    return [`${names} all your answers`, 'Your answers are now requirements. A combined result has to meet every one of them too.'];
  }

  /** Every answer against every solution, so the verdict can be checked at a glance. */
  function answers(said, x) {
    const meets = (q, u) => (q.options ? (q.options.some((o) => o.universes.includes(u)) ? q.options.some((o) => o.key === q.answer && o.universes.includes(u)) : null) : q.results[u]);
    const numbers = (v) => (typeof v === 'number' ? [v] : v && typeof v === 'object' ? Object.values(v).flatMap(numbers) : []);
    const answered = (q) => { const o = q.options?.find((y) => y.key === q.answer); return !o ? (q.answer === 'none' ? 'None of these' : 'It should') : q.amounts && numbers(o.outcome.value).length ? numbers(o.outcome.value).slice(0, 5).join(', ') : answerOf(q, o); };
    return h('div', { class: 'sheet' }, h('table', { class: 'strands' },
      h('caption', {}, 'Each line is one solution. It breaks where the solution goes against your answer.'),
      h('thead', {}, h('tr', {}, h('td', {}), x.universes.map((id) => h('th', { scope: 'col' }, badge(U(id)))))),
      h('tbody', {}, said.map((q) => h('tr', {}, h('th', { scope: 'row' }, h('button', { class: 'link', onclick: () => go(q.id) }, briefOf(q)), h('div', { class: 'dim small' }, answered(q))), x.universes.map((id) => { const v = meets(q, id); return h('td', { class: v ? 'held' : 'broke', style: { '--ink-line': inkOf(U(id)) }, title: `${U(id).letter} ${v == null ? 'could not be asked' : v ? 'does this' : 'does something else'}` }, h('span', {}, v == null ? '?' : v ? h('span', { class: 'sr' }, 'yes') : '✕')); }))))));
  }

  function question(q) {
    const x = exam(); const chosen = q.answer; const missing = x.universes.filter((u) => (q.options ? !q.options.some((o) => o.universes.includes(u)) : q.results[u] == null));
    const options = q.options
      ? q.options.map((o) => ({ key: o.key, who: o.universes, title: answerOf(q, o), body: outcomeView(q, o), tests: o.tests, note: o.varies && 'The details differ a little between them.' }))
      : [{ key: 'required', who: x.universes.filter((u) => q.results[u] === true), title: 'Does this', tests: q.tests }, { key: 'dismissed', who: x.universes.filter((u) => q.results[u] === false), title: 'Does not', tests: [] }];
    input = h('div', { class: 'sheet' }, q.options ? inputView(q, x.probe?.params?.[q.call]) : h('p', {}, 'This comes from a test that one universe wrote. Some solutions pass it and some do not.'));
    ports = [];
    const cards = options.map((o) => {
      const node = h('article', { class: `option${chosen ? (chosen === o.key ? ' won' : ' lost') : ''}` },
        h('div', { class: 'row wrap' }, h('h2', { class: 'grow' }, o.title), h('div', { class: 'who' }, o.who.map((id) => badge(U(id))))), o.body, o.note && h('p', { class: 'dim small' }, o.note), tests(o.tests),
        h('div', {}, h('button', { class: 'btn main', 'aria-pressed': String(chosen === o.key), onclick: () => answer(q, o.key) }, chosen === o.key ? 'Chosen' : q.options ? 'This is right' : o.key === 'required' ? 'It should' : 'It need not')));
      ports.push({ node, who: o.who, won: chosen === o.key, lost: !!chosen && chosen !== o.key });
      return node;
    });
    const seenBy = q.title && q.options ? h('p', { class: 'dim', style: { 'margin-top': '10px', 'font-size': '16.5px' } }, `A test says: “${q.title}”`) : null;
    return [h('section', { class: 'ask' }, h('h1', {}, titleOf(q)), seenBy, input,
      q.options && h('p', { class: 'dim small', style: { 'margin-top': '12px' } }, `The smallest example found. The solutions split like this on ${q.seen.toLocaleString()} ${q.seen === 1 ? 'input' : 'inputs'}. It comes from ${fileOf(q.call)}.`),
      missing.length > 0 && h('p', { class: 'dim small', style: { 'margin-top': '6px' } }, `${missing.map((id) => U(id)?.letter).join(', ')} could not be asked.`)),
    h('section', { class: 'options' }, cards, q.options && h('div', { class: 'row wrap' }, h('button', { class: 'btn', 'aria-pressed': String(chosen === 'either'), onclick: () => answer(q, 'either') }, 'Any of these is fine'), h('button', { class: 'btn', 'aria-pressed': String(chosen === 'none'), onclick: () => answer(q, 'none') }, 'None of these is right')))];
  }

  function evidence() {
    const x = exam(); const minor = x.questions.filter((q) => q.minor); const agreed = x.claims.filter((c) => !c.contested);
    return h('section', { class: 'wide', style: { 'margin-top': '26px' } },
      h('p', { class: 'dim', style: { 'max-width': '78ch' } }, x.probe ? `${x.probe.tried.toLocaleString()} inputs were given to all ${x.universes.length} solutions. They matched down to the last detail on ${x.probe.agreed.toLocaleString()}. The differences are grouped: each kind is asked once, with its smallest example. ` : `${QUIET[x.quiet] ?? ''} `, x.claims.length ? `${plural(x.claims.length, 'test')} they wrote ran on every solution, and ${agreed.length} passed everywhere. ` : '', x.discarded ? `${plural(x.discarded, 'test')} failed on the solution that wrote ${x.discarded === 1 ? 'it' : 'them'} and ${x.discarded === 1 ? 'was' : 'were'} ignored. ` : '', 'More votes do not make an answer right: one universe may have seen what the rest missed.'),
      minor.length > 0 && h('details', { style: { 'margin-top': '14px' } }, h('summary', {}, plural(minor.length, 'smaller difference')), h('ul', {}, minor.map((q) => h('li', { style: { margin: '7px 0' } }, h('button', { class: 'link', onclick: () => go(q.id) }, titleOf(q)), h('span', { class: 'dim' }, `  ${q.options.map((o) => o.universes.map((u) => U(u).letter).join('')).join(' or ')}${q.answer ? ', answered' : ''}`))))),
      x.claims.length > 0 && h('details', { style: { 'margin-top': '10px' }, open: table, ontoggle: (e) => { table = e.currentTarget.open; } }, h('summary', {}, 'Every test on every solution'), h('div', { style: { 'overflow-x': 'auto' } }, h('table', { class: 'matrix' }, h('thead', {}, h('tr', {}, h('th', {}, 'Test'), h('th', {}, 'By'), x.universes.map((id) => h('th', { style: { 'text-align': 'center' } }, badge(U(id)))))),
        h('tbody', {}, [...x.claims].sort((a, b) => b.contested - a.contested || a.author.localeCompare(b.author)).map((c) => h('tr', {}, h('th', { scope: 'row' }, c.name), h('td', {}, badge(U(c.author), { off: true })), x.universes.map((id) => { const v = c.results[id]; return h('td', {}, h('span', { class: `cell ${v == null ? 'u' : v ? 'y' : 'n'}`, title: `${U(id).letter} ${v == null ? 'could not run this' : v ? 'passes' : 'fails'}` }, v == null ? '?' : v ? '✓' : '✕')); }))))))),
      h('div', { style: { 'margin-top': '16px' } }, h('button', { class: 'btn', onclick: () => act(() => api(`/missions/${state.mission.id}/exam`, {})) }, 'Search again')));
  }

  function lines({ w, h: height }) {
    const x = exam(); const ids = x?.universes ?? [...state.universes.values()].filter((u) => u.kind === 'explorer').map((u) => u.id); const n = ids.length; const small = w <= 820;
    const rail = 24; const from = small ? null : input?.isConnected ? box(input).bottom + 2 : height * 0.55;
    return ids.map((id, i) => {
      const u = U(id); const out = state.question === 'end' && x?.standing?.length && !x.standing.includes(id); const port = ports.find((p) => p.who.includes(id)); const line = { id, ink: inkOf(u), slip: slip(i, n, 0.9), width: 7, alpha: out ? 0 : 1 };
      if (!port) return { ...line, path: small ? route([{ x: rail, y: -20, a: Math.PI / 2 }, { x: rail, y: height + 20, a: Math.PI / 2 }]) : route([{ x: -20, y: from }, { x: w + 20, y: from }]) };
      const r = box(port.node); const y = r.top + 31; line.alpha = port.lost ? 0.42 : 1;
      if (small) return { ...line, path: route([{ x: rail, y: -20, a: Math.PI / 2 }, { x: rail, y: y - 36, a: Math.PI / 2 }, { x: r.left + 1, y, a: 0 }], 0.42) };
      const left = box(input);
      return { ...line, path: route([{ x: -20, y: from }, { x: left.right - 6, y: from }, { x: r.left + 2, y }, { x: port.won ? w + 30 : r.left + 3, y }], 0.46) };
    });
  }
  const arrows = (e) => { if (!['ArrowLeft', 'ArrowRight'].includes(e.key) || /INPUT|TEXTAREA/.test(e.target.tagName) || document.querySelector('dialog[open]')) return; const list = main(); const i = list.findIndex((q) => q.id === shown); const next = list[i + (e.key === 'ArrowRight' ? 1 : -1)]; if (next) { e.preventDefault(); go(next.id); } };
  addEventListener('keydown', arrows);

  return {
    el, lines, pace: 9,
    update() {
      const m = state.mission; const x = exam(); const list = main();
      if (state.question !== 'end' && !x?.questions?.some((q) => q.id === state.question)) state.question = list.find((q) => !q.answer)?.id ?? (list.length ? 'end' : null);
      const k = JSON.stringify([m.status, x?.ts, m.rulings, m.answers, state.question]);
      if (k === key) return;
      const first = !key; key = k; const moved = shown !== state.question; shown = state.question; input = null; ports = [];
      const focus = page.contains(document.activeElement) ? [...page.querySelectorAll('button')].indexOf(document.activeElement) : -1;
      const q = x?.questions?.find((y) => y.id === state.question);
      if (!x?.questions) {
        const can = m.config.crossTest || m.config.probe;
        fill(page, h('section', { class: 'wide' }, h('h2', {}, 'Where the solutions disagree'), h('p', { class: 'empty' }, m.status === 'examining' ? 'Giving every solution the same inputs and looking for different answers.' : can ? 'When the universes finish, every solution gets the same inputs. Where the answers differ, you decide which is right. That is usually a few questions instead of a stack of diffs.' : 'This project has no "crossTest" or "probe" setting in parallel.json, so solutions cannot be tested against each other.'), can && ['review', 'held'].includes(m.status) && h('button', { class: 'btn', style: { 'margin-top': '14px' }, onclick: () => act(() => api(`/missions/${m.id}/exam`, {})) }, 'Compare what is there now')));
      } else if (q) fill(page, steps(q), ...question(q), evidence());
      else {
        const [head, text] = verdict(); const said = list.filter((y) => y.answer && !['either', 'dismissed'].includes(y.answer));
        fill(page, steps(null), h('section', { class: said.length ? 'ask' : 'wide' }, h('h1', {}, head), h('p', { class: 'lead', style: { 'margin-top': '14px', 'max-width': '34em' } }, text), h('div', { style: { 'margin-top': '22px' } }, h('button', { class: 'btn main big', onclick: () => { state.stage = 'combine'; changed(); } }, 'Combine the best parts')), input = h('div', { class: 'rail', style: { height: '34px' } })), said.length > 0 && h('section', { class: 'options' }, answers(said, x)), evidence());
      }
      if (!moved && focus >= 0) page.querySelectorAll('button')[focus]?.focus({ preventScroll: true });
      if (!first) print.settle(q?.answer ? 9 : 8); print.wake();
    },
    destroy() { clearTimeout(timer); removeEventListener('keydown', arrows); },
  };
}
