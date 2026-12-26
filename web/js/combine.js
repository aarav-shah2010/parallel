import { api } from './api.js';
import { act } from './inspector.js';
import { changed, family, state } from './state.js';
import { BLACK, route, slip } from './ink.js';
import { ask, badge, box, fill, h, hunkView, inkOf, plural, toast } from './ui.js';
import { literal } from './wire.js';

// The mix survives leaving this stage and reloading the page. It is dropped once the answers or the
// checkpoints it was built on have changed.
const store = (mid) => `parallel-mix-${mid}`;
const basisOf = (m) => JSON.stringify([m.rulings ?? {}, [...state.universes.values()].filter((u) => u.kind === 'explorer').map((u) => u.checkpoints.length)]);

const ZONE_NAMES = { logic: 'Logic', interface: 'Interface', tests: 'Tests' };
const fn = (call) => call.split('#').at(-1);

/** Pick changes from any universe down to single hunks, verify the mix, then approve it. */
export function combineView({ print }) {
  const left = h('section'); const right = h('section', { class: 'stack' });
  const el = h('div', { class: 'scroll', onscroll: () => print.wake() }, h('div', { class: 'combine' }, left, right));
  const rows = new Map(); let keep = true; let drawn = '';
  let options = null; let owners = {}; let picks = []; let openPath = null; let merged = null; let graftNote = null; let busy = ''; let key = ''; let loading = false; let token = 0;
  const mid = state.mission.id;
  const U = (id) => state.universes.get(id);
  const run = async (label, fn) => { busy = label; draw(); try { await fn(); } catch (e) { toast(e.message, true); } finally { busy = ''; draw(); } };

  const save = () => { try { localStorage.setItem(store(mid), JSON.stringify({ basis: basisOf(state.mission), owners, picks, graftNote, openPath })); } catch { /* storage is full or off */ } };
  function restore() {
    let kept = null;
    try { kept = JSON.parse(localStorage.getItem(store(mid))); } catch { /* unreadable, so start over */ }
    if (!kept?.picks?.length) return false;
    if (kept.basis !== basisOf(state.mission)) { toast('The mix was rebuilt to match your latest answers.'); return false; }
    ({ owners, picks, graftNote, openPath } = kept);
    return true;
  }

  async function suggest(next = owners) {
    const r = await api(`/missions/${mid}/fusion/suggest`, { owners: next });
    owners = r.owners; picks = r.picks; graftNote = null;
    openPath = null;
    await refresh();
  }
  async function refresh() {
    const t = ++token;
    const got = picks.length ? await api(`/missions/${mid}/fusion/preview`, { picks }).catch((e) => { toast(e.message, true); return null; }) : [];
    if (t === token) { merged = got; save(); draw(); }
  }
  const pickOf = (path, universe) => picks.find((p) => p.path === path && (universe == null || p.sources.some((s) => s.universe === universe)));
  const isTest = (path) => options.find((o) => o.path === path)?.zone === 'tests';

  function setHunks(path, universe, hunks) {
    let p = isTest(path) ? pickOf(path, universe) : pickOf(path);
    if (!p) { p = { path, sources: [] }; if (picks.some((x) => (x.as ?? x.path) === path)) p.as = path.replace(/(\.test)?(\.[^./]+)$/, `.${U(universe).letter.toLowerCase()}$1$2`); picks.push(p); }
    delete p.resolution;
    p.sources = p.sources.filter((s) => s.universe !== universe);
    if (hunks === 'all' || hunks.length) p.sources.push({ universe, hunks });
    if (!p.sources.length) picks = picks.filter((x) => x !== p);
    graftNote = null;
    refresh();
  }

  function drawLeft() {
    const zones = [...new Set(options.map((o) => o.zone))]; const m = state.mission;
    const required = Object.values(m.rulings ?? {}).includes('required');
    rows.clear();
    fill(left, h('h2', {}, 'Combine the best parts'), h('p', { class: 'dim', style: { 'margin-top': '6px' } }, 'Choose who supplies each part. Open a file to pick single changes.'),
      zones.map((z) => {
        const files = options.filter((o) => o.zone === z); const makers = [...new Set(files.flatMap((f) => f.by.map((b) => b.universe)))];
        return h('div', { class: 'part' }, h('h3', {}, ZONE_NAMES[z] ?? z),
          z !== 'tests' && h('div', { class: 'owner' }, makers.map((id) => h('button', { title: `Take ${ZONE_NAMES[z] ?? z} from ${U(id).name}`, 'aria-label': `Take ${z} from ${U(id).letter}, ${U(id).name}`, 'aria-pressed': String(owners[z] === id), onclick: () => run('Updating', () => suggest({ ...owners, [z]: id })) }, badge(U(id), { off: owners[z] !== id }))), h('span', { class: 'dim clip' }, U(owners[z])?.name)),
          files.map((f) => {
            const using = picks.filter((p) => p.path === f.path); const states = using.map((p) => merged?.find((x) => x.as === (p.as ?? p.path))?.status);
            const row = h('div', { class: 'pickfile' }, h('button', { class: `path${using.length ? '' : ' dim'}`, 'aria-expanded': String(openPath === f.path), onclick: () => { openPath = openPath === f.path ? null : f.path; save(); draw(); } }, f.path), states.includes('conflict') && h('span', { class: 'fail' }, 'Conflict'), using.flatMap((p) => p.sources).map((s) => badge(U(s.universe))), !using.length && h('span', { class: 'dim small' }, 'left out'));
            rows.set(f.path, row); return row;
          }));
      }),
      h('div', { class: 'part' }, required ? h('p', { class: 'dim small' }, 'If this mix misses an answer you gave, look for the smallest piece of another universe that adds it. Every candidate is merged and tested.') : h('p', { class: 'dim small' }, 'Answer the questions in Decide, and missing behavior can be filled in from other universes.'),
        required && h('button', { class: 'btn', style: { 'margin-top': '10px' }, disabled: !!busy, onclick: () => run('Testing grafts', async () => { const r = await api(`/missions/${mid}/fusion/graft`, { picks }); picks = r.picks; graftNote = r; openPath = null; await refresh(); }) }, busy === 'Testing grafts' ? 'Testing candidates' : 'Fill in what is missing'),
        graftNote && h('div', { style: { 'margin-top': '10px' }, role: 'status' }, graftNote.grafts.map((g) => h('p', {}, h('strong', { class: 'pass' }, 'Added '), `${plural(g.lines, 'line')} from ${g.letter} in ${g.path}. That covers: ${g.fixes.join(', ')}.`)), graftNote.unmet.map((n) => h('p', { class: 'fail' }, `No universe has a piece that fits for: ${n}`)), !graftNote.grafts.length && !graftNote.unmet.length && h('p', { class: 'pass' }, 'Nothing is missing.'), h('p', { class: 'dim small' }, `${plural(graftNote.trials, 'combination')} tested.`))),
      m.exam?.questions?.some((q) => q.options && q.answer && !['either', 'none'].includes(q.answer)) && h('label', { class: 'row part' }, h('input', { type: 'checkbox', checked: keep, onchange: (e) => { keep = e.target.checked; } }), 'Keep my answers as tests in the project'),
      h('button', { class: 'btn main big', style: { width: '100%', 'margin-top': '18px' }, disabled: !!busy || !picks.length || merged?.some((f) => f.status === 'conflict'), onclick: () => run('Building', async () => { const u = await api(`/missions/${mid}/fusion`, { picks, keepAnswers: keep }); state.universes.set(u.id, u); openPath = null; el.scrollTop = 0; changed(); }) }, busy === 'Building' ? 'Building' : 'Build and verify'));
  }

  function verdict(u) {
    const v = u.fusion.verified; const m = state.mission;
    const landed = m.approved?.universe === u.id;
    const d = v?.drift; const held = v?.required.filter((r) => r.pass).length;
    const example = (x) => h('code', {}, `${fn(x.call)}(${x.input.map(literal).join(', ')})`.slice(0, 260));
    return h('div', { class: `sheet result${v ? (v.ok ? ' good' : ' bad') : ''}`, 'data-id': u.id },
      h('div', { class: 'row wrap' }, h('h2', { class: 'grow' }, landed ? 'It is in your project' : v ? (v.ok ? 'It holds together' : 'Not good enough yet') : u.reason ?? 'Checking the result'), u.fusion.sources.map((s) => h('span', { class: 'row', style: { gap: '5px' } }, badge(U(s.id)), h('span', { class: 'num dim small' }, plural(s.lines, 'line'))))),
      h('ul', { style: { 'margin-top': '12px' } }, u.checks.map((c) => h('li', { class: c.status === 'passed' ? null : 'fail' }, `${c.name.replace(/^./, (x) => x.toUpperCase())} ${c.status}${c.total > 1 ? `, ${c.passed} of ${c.total}` : ''}`)),
        v?.required.length > 0 && h('li', { class: held === v.required.length ? null : 'fail' }, `${held} of ${v.required.length} things the universes tested or you decided still hold`), v?.required.filter((r) => !r.pass).slice(0, 6).map((r) => h('li', { class: 'dim' }, `Broken: ${r.name}`)),
        d && h('li', { class: d.changed.count ? 'fail' : null }, d.changed.count ? ['Combining changed an answer that every solution agreed on. The smallest example: ', example(d.changed.example)] : `${d.tried.toLocaleString()} inputs replayed. Nothing the solutions agreed on has changed.`),
        d?.novel.count > 0 && h('li', {}, `On ${plural(d.novel.count, 'input')} the result gives an answer that no single solution gave. The smallest: `, example(d.novel.example)),
        u.fusion.decisions && h('li', {}, 'Your answers are kept as tests in ', h('code', {}, u.fusion.decisions))),
      landed && h('p', { style: { 'margin-top': '10px' } }, m.approved.moved ? 'Your branch was moved forward to include it.' : m.approved.note ?? 'Your files were not touched. Merge the branch when you are ready:', ' ', !m.approved.moved && h('code', {}, `git merge ${m.approved.branch}`)),
      h('div', { class: 'row wrap', style: { 'margin-top': '16px' } }, v && !landed && h('button', { class: `btn${v.ok ? ' main' : ''}`, onclick: () => approve(u) }, v.ok ? 'Add to my project' : 'Add despite failures'), u.preview?.status === 'live' && h('a', { class: 'btn', href: u.preview.url, target: '_blank', rel: 'noreferrer' }, 'Open the app'), h('button', { class: 'btn', onclick: () => { state.selected = u.id; state.tab = 'changes'; changed(); } }, 'Review all changes')),
      u.preview?.status === 'live' && h('div', { style: { 'margin-top': '18px', height: '420px', overflow: 'hidden', background: '#fff' } }, h('iframe', { src: u.preview.url, title: 'Combined result running', sandbox: 'allow-scripts allow-same-origin allow-forms', style: { border: '0', width: '133.4%', height: '560px', transform: 'scale(.75)', 'transform-origin': '0 0' } })));
  }

  async function approve(u) {
    const ok = u.fusion.verified.ok; const m = state.mission;
    const r = await ask({
      title: ok ? 'Add this to your project?' : 'Add a result that fails verification?', danger: !ok,
      body: h('div', {}, h('p', {}, 'This creates a new branch in ', h('code', {}, m.project.root), '. Your current files and branches stay as they are.'), !ok && h('p', { class: 'fail', style: { 'margin-top': '8px' } }, `Failing: ${[...u.checks.filter((c) => c.status !== 'passed').map((c) => c.name), ...u.fusion.verified.required.filter((x) => !x.pass).map((x) => x.name)].join(', ')}`)),
      fields: [h('label', {}, h('span', {}, 'Branch name'), h('div', { class: 'row' }, 'parallel/', h('input', { class: 'field', name: 'branch', value: m.name, required: true }))), h('label', { class: 'row' }, h('input', { type: 'checkbox', name: 'fastForward' }), `Also move ${m.project.branch} forward to it, if nothing would be lost`)], confirm: ok ? 'Create branch' : 'Create branch anyway',
    });
    if (!r) return;
    const a = await act(() => api(`/missions/${mid}/approve`, { universe: u.id, branch: r.branch, fastForward: r.fastForward === 'on', acceptFailures: !ok }));
    if (a) toast(`Created branch ${a.branch}`);
  }

  async function drawFile(path) {
    const o = options.find((x) => x.path === path);
    const body = h('div');
    const targets = merged?.filter((f) => f.path === path) ?? [];
    right.append(h('div', { class: 'row' }, h('h3', { class: 'grow' }, `Who changed ${path}, and how`), h('button', { class: 'btn quiet', onclick: () => { openPath = null; draw(); } }, 'Close')), body);
    const conflict = targets.find((f) => f.status === 'conflict');
    if (conflict) {
      const pick = picks.find((p) => (p.as ?? p.path) === conflict.as);
      const edit = h('textarea', { class: 'field', style: { font: '12px/1.6 var(--mono)', height: '320px' }, spellcheck: 'false', 'aria-label': 'Resolve the conflict' });
      edit.value = conflict.content ?? '';
      body.append(h('div', { class: 'sheet bad', style: { 'margin-bottom': '14px' } }, h('h3', {}, 'These sources change the same lines'), h('p', { class: 'dim', style: { margin: '5px 0 10px' } }, conflict.reason, ' Turn off one of the overlapping changes below', conflict.content && ', or edit the result here'), conflict.content && [edit, h('button', { class: 'btn', style: { 'margin-top': '8px' }, onclick: () => { if (/^(<{7}|={7}|>{7})/m.test(edit.value)) return toast('Remove the conflict markers first.', true); pick.resolution = edit.value; refresh(); return undefined; } }, 'Use this version')]));
    }
    const diffs = await Promise.all(o.by.map((b) => api(`/universes/${b.universe}/diff?from=origin&to=${U(b.universe).checkpoints.at(-1).n}&path=${encodeURIComponent(path)}`).then((f) => ({ ...b, file: f[0] })).catch(() => null)));
    if (openPath !== path) return;
    const weight = (d) => (picks.some((p) => p.path === path && p.sources.some((s) => s.universe === d.universe)) ? 0 : 1);
    body.append(...diffs.filter((d) => d?.file).sort((a, b) => weight(a) - weight(b)).map((d) => {
      const src = pickOf(path, d.universe)?.sources.find((s) => s.universe === d.universe);
      const all = d.file.hunks.map((_, i) => i);
      const on = !src ? [] : src.hunks === 'all' ? all : src.hunks;
      const whole = d.file.binary || d.file.status === 'deleted' || all.length < 2;
      return h('div', { class: `source${src ? '' : ' out'}`, style: { '--c': inkOf(U(d.universe)) } }, h('label', { class: 'row' }, h('input', { type: 'checkbox', checked: !!src, onchange: (e) => setHunks(path, d.universe, e.target.checked ? 'all' : []) }), badge(U(d.universe)), h('span', { class: 'grow' }, U(d.universe).name), h('span', { class: 'num dim' }, `+${d.add} −${d.del}`)),
        d.file.binary ? h('p', { class: 'dim pad' }, 'Binary file, taken as a whole.') : d.file.hunks.map((k, i) => h('div', {}, !whole && h('label', { class: 'row', style: { padding: '5px 12px', 'font-size': '12.5px' } }, h('input', { type: 'checkbox', checked: on.includes(i), onchange: (e) => { const next = e.target.checked ? [...on, i].sort((a, b) => a - b) : on.filter((x) => x !== i); setHunks(path, d.universe, next.length === all.length ? 'all' : next); } }), h('span', { class: 'dim clip' }, `Change ${i + 1} of ${all.length}`)), hunkView(k))));
    }));
  }
  function drawRight() {
    const fusions = family().filter((u) => u.kind === 'fusion').reverse(); const lines = (merged ?? []).length;
    fill(right, ...(openPath ? [] : fusions.slice(0, 3).map(verdict)));
    if (openPath) drawFile(openPath);
    else if (!fusions.length) right.append(h('div', { class: 'sheet result' }, h('h2', {}, 'Nothing built yet'), h('p', { class: 'dim', style: { 'margin-top': '8px', 'max-width': '56ch' } }, `The mix takes ${plural(lines, 'file')}. Building merges them in a fresh copy, runs every check, replays the inputs from the search, and holds the result to your answers.`)));
    requestAnimationFrame(() => print.wake());
  }
  function draw() {
    if (!options) return;
    drawLeft(); drawRight();
    const shape = JSON.stringify([picks, openPath]); if (drawn && drawn !== shape) print.settle(9); drawn = shape; print.wake();
  }

  /** Each source runs along the files it supplies. Together they become one line: the result. */
  function lines({ w, h: height }) {
    if (!options) return [];
    const small = w <= 820; const used = new Map();
    for (const p of picks) for (const s of p.sources) used.set(s.universe, [...(used.get(s.universe) ?? []), p.path]);
    const target = right.firstElementChild; if (!target) return [];
    const r = box(target); const out = []; const ty = Math.max(-40, Math.min(small ? 1e6 : height + 60, r.top + 38)); const ids = [...used.keys()].sort();
    ids.forEach((id, i) => {
      [...new Set(used.get(id))].forEach((path, j) => {
        const row = rows.get(path); if (!row) return;
        const q = box(row); const share = picks.filter((p) => p.path === path).flatMap((p) => p.sources); const y = q.bottom - 5 - 4 * share.findIndex((x) => x.universe === id);
        const points = small ? [{ x: 14 + i * 2, y: y - 30, a: Math.PI / 2 }, { x: q.left - 8, y, a: 0 }, { x: q.right, y, a: 0 }] : [{ x: -30, y }, { x: q.right, y }, { x: r.left - 34, y: ty }, { x: r.left + 2, y: ty }];
        out.push({ id: j ? `${id}:${path}` : id, ink: inkOf(U(id)), path: route(points, 0.48), width: 4.5, slip: slip(i, ids.length, 0.7) });
      });
    });
    if (!small && out.length) out.push({ id: 'mix', ink: BLACK, path: route([{ x: r.left - 34, y: ty }, { x: r.left + 3, y: ty }]), width: 8 });
    return out;
  }

  return {
    el, lines, pace: 9,
    update() {
      const m = state.mission;
      const heads = [...state.universes.values()].map((u) => `${u.kind === 'explorer' ? u.checkpoints.length : `${u.status}${u.preview?.status}`}`).join();
      const k = JSON.stringify([m.exam?.ts, m.rulings, m.star, m.approved?.sha, heads, m.status === 'review']);
      if (k === key || loading) return;
      const first = !options || !picks.length;
      const rulingsMoved = key && JSON.parse(key)[1] && JSON.stringify(JSON.parse(key)[1]) !== JSON.stringify(m.rulings);
      key = k;
      if (![...state.universes.values()].some((u) => u.kind === 'explorer' && u.checkpoints.length)) { fill(left, h('h2', {}, 'Combine the best parts'), h('p', { class: 'empty' }, 'Solutions can be combined once they reach their first checkpoint.')); return; }
      loading = true;
      api(`/missions/${mid}/fusion`).then(async (o) => { options = o; if (first && restore()) await refresh(); else if (first || rulingsMoved) await suggest({}); draw(); }).catch((e) => toast(e.message, true)).finally(() => { loading = false; });
    },
  };
}
