import { api } from './api.js';
import { state } from './state.js';
import { act } from './inspector.js';
import { INKS, inkAt, route, slip } from './ink.js';
import { ask, badge, box, compact, fill, h, percent, toast } from './ui.js';

const HEADLINE = 'Explore every promising possibility before choosing one.';
const PLATES = 6;

/**
 * The first screen. Six plates of the headline slide into register while six lines run together
 * under it, then part again toward the approaches. That is the whole idea in one movement.
 */
export function launchView({ onOpen, onDelete, print }) {
  const { workers, sandbox, missions } = state.app;
  const real = workers.filter((w) => !w.simulated);
  const form = { project: '', goal: '', worker: real.find((w) => w.available)?.id ?? '', count: 4, strategies: [], info: null };
  const strategiesBox = h('div');
  const infoBox = h('div');
  const consentBox = h('div');
  const recallBox = h('div');
  const go = h('button', { class: 'btn main', type: 'submit' }, 'Launch universes');

  let mode = 'home'; let ports = []; let first = true;
  const syncGhosts = () => { ports = mode === 'form' ? [...strategiesBox.querySelectorAll('.strategy .badge')] : [...names.querySelectorAll('.badge')]; if (!first) print.settle(9); print.wake(); };
  async function inspect() {
    form.info = null;
    if (!form.project.trim()) { infoBox.replaceChildren(); return; }
    try {
      const i = form.info = await api('/inspect', { path: form.project });
      const cmds = [i.config.setup && ['Setup', i.config.setup.cmd ?? i.config.setup], ...i.config.checks.map((c) => [c.name, c.cmd]), i.config.preview && ['Preview', i.config.preview.cmd]].filter(Boolean);
      fill(infoBox, h('div', { class: 'dim', style: { 'font-size': '13px' } },
        h('p', {}, `On ${i.branch} at ${i.head.slice(0, 7)}. `, i.dirty.length ? `Your ${i.dirty.length} uncommitted file${i.dirty.length > 1 ? 's' : ''} will be copied into every universe.` : 'No uncommitted changes.'),
        cmds.length ? h('div', { style: { 'margin-top': '8px' } }, h('p', {}, `These commands from ${i.config.source === 'detected' ? 'your project' : 'parallel.json'} will run in every universe. Only launch projects you trust.`), cmds.map(([n, c]) => h('p', { style: { 'margin-top': '4px' } }, `${n}: `, h('code', {}, c)))) : h('p', { class: 'fail', style: { 'margin-top': '8px' } }, 'No build or test command was found. Without one, results cannot be verified. Add "checks" to parallel.json.')));
    } catch (e) { fill(infoBox, h('p', { class: 'fail' }, e.message)); }
  }
  async function propose() {
    const r = await api('/strategies', { goal: form.goal, count: form.count });
    form.strategies = r.strategies;
    drawStrategies();
    fill(recallBox, ...(r.recall.length ? [h('p', { class: 'dim', style: { 'font-size': '13px' } }, `You approved something similar before: "${r.recall[0].goal.slice(0, 90)}". It was built from ${r.recall[0].sources.map((s) => s.name).join(', ')}.`)] : []));
  }
  function drawStrategies() {
    fill(strategiesBox, ...form.strategies.map((s, i) => h('div', { class: 'strategy' },
      badge({ index: i, letter: 'ABCDEFGHIJ'[i], name: s.name, kind: 'explorer' }),
      h('input', { value: s.name, 'aria-label': 'Strategy name', oninput: (e) => { s.name = e.target.value; } }),
      h('button', { type: 'button', class: 'btn quiet', title: 'Remove this strategy', onclick: () => { form.strategies.splice(i, 1); drawStrategies(); } }, 'Remove'),
      h('textarea', { class: 'field', 'aria-label': `Brief for ${s.name}`, oninput: (e) => { s.brief = e.target.value; } }, s.brief))),
    h('div', { class: 'row' }, h('button', { type: 'button', class: 'btn', disabled: form.strategies.length >= 10, onclick: () => { form.strategies.push({ name: 'My approach', brief: 'Describe how this universe should solve the goal.' }); drawStrategies(); } }, 'Add your own'), h('button', { type: 'button', class: 'btn quiet', onclick: propose }, 'Suggest a different set')));
    syncGhosts(); drawReach();
  }
  const input = (props, onset) => h('input', { class: 'field', ...props, oninput: (e) => onset(e.target.value) });
  const opts = { concurrency: 3, turns: 16, maxTurns: 5, tokens: 2, earlyStop: 'suggest', allocator: 'adaptive', model: '' };
  const pick = (key, choices) => h('select', { class: 'field', onchange: (e) => { opts[key] = e.target.value; } }, choices.map(([v, t]) => h('option', { value: v, selected: opts[key] === v }, t)));

  const reach = h('p', { class: 'dim', style: { 'font-size': '13px' } });
  function drawReach() {
    const full = Math.floor(opts.turns / opts.maxTurns); const n = form.strategies.length;
    fill(reach, full >= n ? `Enough turns for all ${n} universes to run to the end.` : `Enough turns for ${full || 'less than one'} of ${n} universes to use all ${opts.maxTurns} turns. ${full * 2 >= n ? 'Many finish sooner, so all may still get a chance.' : 'Some may never start. Add turns or remove strategies.'}`);
    reach.classList.toggle('fail', full * 2 < n);
  }
  function drawConsent() {
    drawReach();
    const w = workers.find((x) => x.id === form.worker);
    fill(consentBox, w ? h('label', { class: 'consent' }, h('input', { type: 'checkbox', name: 'consent', required: true }), h('div', {}, `Run ${w.label} on my account, up to ${opts.turns} turns. `, h('span', { class: 'dim', style: { display: 'inline' } }, `${w.billing} ${w.note} Your code is sent to whatever service that tool uses.`))) : h('p', { class: 'fail' }, 'No AI worker was found on this machine. Install Codex CLI or Claude Code, or add your own tool in workers.json. The demo works without one.'));
    go.disabled = !w;
  }

  const plates = h('h1', { class: 'register' }, h('span', { class: 'solid' }, HEADLINE), INKS.slice(0, PLATES).map((c) => h('span', { class: 'plate', 'aria-hidden': 'true', style: { '--c': c } }, HEADLINE)));
  const under = h('div', { class: 'under' });
  const names = h('ul', { class: 'names', 'aria-label': 'The six approaches in the demo' }, state.app.demo.map((n, i) => h('li', {}, badge({ index: i, letter: 'ABCDEF'[i], name: n, kind: 'explorer' }), n)), h('li', { class: 'dim small', style: { 'font-weight': '400' } }, 'Six ways to solve the same task. The demo runs all of them.'));
  const formEl = h('form', {
      onsubmit: async (e) => {
        e.preventDefault();
        go.disabled = true; go.textContent = 'Creating universes';
        try {
          const r = await api('/missions', { project: form.info?.root ?? form.project, goal: form.goal, worker: form.worker, model: opts.model, consent: e.target.consent?.checked === true, strategies: form.strategies, concurrency: opts.concurrency, maxTurns: opts.maxTurns, allocator: opts.allocator, earlyStop: opts.earlyStop, budget: { turns: opts.turns, tokens: opts.tokens * 1e6 } });
          onOpen(r.mission.id);
        } catch (err) { toast(err.message, true); go.disabled = false; go.textContent = 'Launch universes'; }
      },
    },
    h('label', {}, h('span', {}, 'Project folder (a Git repository)'), h('input', { class: 'field', placeholder: '/Users/you/code/project', required: true, oninput: (e) => { form.project = e.target.value; }, onchange: inspect })), infoBox,
    h('label', {}, h('span', {}, 'What should be true when this is done?'), h('textarea', { class: 'field', required: true, placeholder: 'Search results load in under 200 ms and keep their current order.', oninput: (e) => { form.goal = e.target.value; }, onchange: () => propose().catch((e) => toast(e.message, true)) })), recallBox,
    h('div', {}, h('h3', {}, 'Strategies'), h('p', { class: 'dim', style: { 'margin-bottom': '8px' } }, 'Chosen to be as different from each other as possible. Each one gets its own copy of the project. Edit them freely.'), strategiesBox),
    h('div', { class: 'three' },
      h('label', {}, h('span', {}, 'Worker'), h('select', { class: 'field', onchange: (e) => { form.worker = e.target.value; drawConsent(); } }, real.map((w) => h('option', { value: w.id, disabled: !w.available, selected: w.id === form.worker }, w.available ? w.label : `${w.label} (not installed)`)))),
      h('label', {}, h('span', {}, 'Turn budget'), input({ type: 'number', min: 1, max: 300, value: opts.turns }, (v) => { opts.turns = +v; drawConsent(); })),
      h('label', {}, h('span', {}, 'Token budget (millions)'), input({ type: 'number', min: 0.1, step: 0.1, value: opts.tokens }, (v) => { opts.tokens = +v; }))),
    reach,
    h('details', {}, h('summary', {}, 'More options'), h('div', { class: 'three' },
      h('label', {}, h('span', {}, 'At the same time'), input({ type: 'number', min: 1, max: 10, value: opts.concurrency }, (v) => { opts.concurrency = +v; })),
      h('label', {}, h('span', {}, 'Turns per universe'), input({ type: 'number', min: 1, max: 30, value: opts.maxTurns }, (v) => { opts.maxTurns = +v || 1; drawReach(); })),
      h('label', {}, h('span', {}, 'Model (optional)'), input({ placeholder: 'Tool default' }, (v) => { opts.model = v; })),
      h('label', {}, h('span', {}, 'Weak universes'), pick('earlyStop', [['suggest', 'Ask me'], ['auto', 'Stop automatically'], ['off', 'Never stop']])),
      h('label', {}, h('span', {}, 'Spending turns'), pick('allocator', [['adaptive', 'Best first'], ['finish', 'One by one'], ['even', 'Evenly']])))),
    consentBox, h('div', {}, go));
  formEl.className = 'launch'; formEl.hidden = true;
  const own = h('button', { class: 'btn big', onclick: () => open(mode === 'home' ? 'form' : 'home') }, 'Use my own project');
  const demo = h('button', { class: 'btn main big', onclick: async () => { demo.disabled = true; try { onOpen((await api('/demo', {})).mission.id); } catch (err) { toast(err.message, true); demo.disabled = false; } } }, 'Run the demo');
  const page = h('div', { class: 'home' }, h('section', {}, plates, under,
    h('p', { class: 'lead', style: { 'margin-top': '0' } }, 'Several AI agents solve your problem separately. Parallel then gives every solution the same inputs. Where they all agree, you can move on. Where they do not, you decide.'),
    h('div', { class: 'row wrap', style: { 'margin-top': '26px' } }, demo, own),
    h('p', { class: 'dim small', style: { 'margin-top': '14px', 'max-width': '56ch' } }, 'The demo uses six scripted workers, so there is no AI and no cost. The code, builds, tests and running apps are real. ', sandbox.enforced ? `Checks run inside ${sandbox.label}: they can write only to their own copy${sandbox.network ? ' and reach only this computer' : ''}.` : 'This machine has no supported sandbox, so checks run with your full permissions. Only open projects you trust.'),
    missions.length > 0 && h('div', { style: { 'margin-top': '30px' } }, h('h3', {}, 'Earlier missions'), h('ul', { class: 'past' }, missions.slice(0, 6).map((m) => h('li', {},
      h('button', { class: 'go', onclick: () => onOpen(m.id) }, h('strong', { class: 'clip', style: { display: 'block' } }, m.name), h('span', { class: 'dim small' }, `${new Date(m.created).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}, ${missionState(m)}`)),
      h('button', { class: 'btn quiet', 'aria-label': `Delete ${m.name}`, onclick: () => onDelete(m) }, 'Delete')))))),
  h('section', {}, names, formEl));
  const el = h('div', { class: 'scroll', onscroll: () => print.wake() }, page);

  function open(next) {
    mode = next; page.classList.toggle('form', next === 'form'); formEl.hidden = next !== 'form'; names.hidden = next === 'form'; own.textContent = next === 'form' ? 'Back' : 'Use my own project';
    el.scrollTop = 0; syncGhosts(); if (next === 'form') formEl.querySelector('input')?.focus({ preventScroll: true });
  }
  /** Separate on the left, one line under the headline, separate again toward each approach. */
  function lines({ w, h: height }) {
    const u = box(under); const n = Math.max(1, ports.length); const small = w <= 820; const y = u.top + 27; const end = small ? w * 0.72 : u.right;
    return ports.map((p, i) => {
      const r = box(p); const at = { x: r.left + r.width / 2, y: r.top + r.height / 2 }; const from = y + (i - (n - 1) / 2) * Math.min(130, height / n);
      const points = small ? [{ x: w + 30, y, a: Math.PI }, { x: 30, y, a: Math.PI }, { x: 9, y: y + 21, a: Math.PI / 2 }, { x: 9, y: at.y - 40, a: Math.PI / 2 }, { x: at.x, y: at.y, a: 0 }] : [{ x: -40, y: from }, { x: u.left + 30, y }, { x: end, y }, { x: at.x, y: at.y }];
      return { id: `s${i}`, ink: inkAt(i), path: route(points, small ? 0.6 : 0.5), width: 8, slip: slip(i, n, 0.9) };
    });
  }
  const api_ = {
    el, lines, pace: 3.6,
    enter() {
      drawConsent(); propose().catch((e) => toast(e.message, true)); syncGhosts(); first = false;
      if (print.calm.matches) return;
      // Six separate prints slide into register. The text is readable from the first frame.
      [...plates.querySelectorAll('.plate')].forEach((p, i) => { const a = (i / PLATES) * Math.PI * 2 + 0.5; const d = 30 + (i % 3) * 16; p.animate([{ transform: `translate(${Math.cos(a) * d}px, ${Math.sin(a) * d * 0.62}px)` }, { transform: 'none' }], { duration: 1500, easing: 'cubic-bezier(.16,.9,.2,1)', fill: 'backwards' }); });
      plates.querySelector('.solid').animate([{ opacity: 0 }, { opacity: 0, offset: 0.62 }, { opacity: 1 }], { duration: 1400, fill: 'backwards' });
      const { w, h: height } = print.size; const n = ports.length;
      print.from(Object.fromEntries(ports.map((_, i) => { const y = ((i + 0.5) / n) * height; return [`s${i}`, { path: route([{ x: -w * 0.9, y }, { x: w * 0.02, y: y + 40 }]), width: 16 }]; })));
    },
    destroy() {},
  };
  return api_;
}

export const missionState = (m) => ({
  preparing: 'preparing', running: 'exploring', examining: 'comparing solutions', held: 'paused', review: 'waiting for your decision',
  approved: `approved${m.approved ? `, branch ${m.approved.branch}` : ''}`, failed: 'failed to start',
}[m.status] ?? m.status);

async function editBudget(m) {
  const row = (name, label, value, step) => h('label', {}, h('span', {}, label), h('input', { class: 'field', type: 'number', name, step, value: String(value) }));
  const r = await ask({ title: 'Change the budget', body: h('p', { class: 'dim' }, 'Work stops when any limit is reached. Raising a limit continues universes that had to stop early.'), fields: [row('turns', 'Turns', m.budget.turns, 1), row('tokens', 'Tokens (millions)', m.budget.tokens / 1e6, 0.01), m.budget.usd && row('usd', 'Cost in US dollars', m.budget.usd, 0.01)], confirm: 'Save budget' });
  if (r) await act(() => api(`/missions/${m.id}/budget`, { turns: +r.turns, tokens: Math.round(+r.tokens * 1e6), ...(r.usd && { usd: +r.usd }) }));
}
export function gauge(m) {
  const share = Math.max(m.spent.turns / m.budget.turns, m.spent.tokens / m.budget.tokens, m.budget.usd ? m.spent.usd / m.budget.usd : 0);
  return h('button', { class: 'gauge num', onclick: () => editBudget(m), title: `${percent(share)} of the budget is used. Click to change it.` }, h('strong', {}, `${m.spent.turns} of ${m.budget.turns} turns`), h('br'), h('span', { class: 'dim' }, `${compact(m.spent.tokens)} ${m.worker.simulated ? 'simulated tokens' : 'tokens'}`));
}
