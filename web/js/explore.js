import { act } from './inspector.js';
import { api } from './api.js';
import { BLACK, N, slip } from './ink.js';
import { total, toT } from './replay.js';
import { changed, describe, family, isOver, state, universeAt } from './state.js';
import { badge, fill, h, inkOf, percent, plural } from './ui.js';
import { briefOf, titleOf } from './values.js';

/**
 * The whole mission as one line, read from left to right.
 *   It starts as one black line: your project. Each universe leaves it as its own ink.
 *   Distance from the middle grows with the number of lines changed. Thickness is the share of
 *   checks that pass. A break is a crash. A ring is a checkpoint, filled when every check passes.
 *   Then all universes get the same inputs and their lines run together, black where they agree.
 *   Every question is a place where the line opens, because the solutions gave different answers.
 */
const LEAD = 130; const LANE = 104; const MERGE = 170; const EYE = 262; const TAIL = 100; const RESULT = 270; const GAP = 60;
const smooth = (x) => { const t = Math.max(0, Math.min(1, x)); return t * t * (3 - 2 * t); };
const SAMPLES = 260;
const narrow = () => innerWidth <= 820;

export function exploreView({ print, onSelect, replay, beside }) {
  const tags = h('div'); const eyes = h('div'); const now = h('div', { class: 'now', role: 'status' });
  const start = h('div', { class: 'caption' }); const cable = h('div', { class: 'caption' }); const tip = h('div', { class: 'tip', hidden: true }); const peeks = h('div');
  const map = h('div', { class: 'map' }, start, cable, peeks, tags, eyes, tip);
  const facts = h('details', { class: 'over' });
  const apart = h('input', { type: 'range', min: 0, max: 1, step: 0.01, value: 0, 'aria-label': 'Pull the lines apart', oninput: () => { spread = +apart.value; print.wake(); } });
  const dock = h('div', { class: 'dock' }, replay.parts[0], replay.parts[1], replay.parts[2], replay.parts[3], facts,
    h('div', { class: 'row fitting' }, h('label', { class: 'row small', title: 'Follow single universes through the parts where they agree', style: { width: '190px' } }, 'Pull apart', apart),
      h('button', { class: 'btn quiet', 'aria-label': 'Zoom out', title: 'Zoom out', onclick: () => zoomBy(0.75) }, '−'), h('button', { class: 'btn quiet', 'aria-label': 'Zoom in', title: 'Zoom in', onclick: () => zoomBy(1.34) }, '+'), h('button', { class: 'btn quiet', title: 'Show the whole line (F)', onclick: () => fit() }, 'Fit'), legend()));
  const el = h('div', { style: { position: 'absolute', inset: '0' } }, map, now, dock);

  const cam = { x: 400, y: 0, k: 0.8, a: 1.2 }; let aim = { ...cam }; let free = false; let placed = false;
  let spread = 0; let hover = null; let scene = null; let shapeKey = ''; let nowKey = ''; let factKey = ''; let marks = [];
  const tagOf = new Map(); const eyeOf = new Map(); const peekOf = new Map();

  // ---------------------------------------------------------------- what happened, as geometry

  /** Universes with similar code run next to each other, and closer together. */
  function lanes(us) {
    const sim = state.mission.similarity;
    const like = (a, b) => { const i = sim?.ids.indexOf(a.id) ?? -1; const j = sim?.ids.indexOf(b.id) ?? -1; return i < 0 || j < 0 ? 0 : sim.matrix[i][j]; };
    const rest = us.filter((u) => !u.parent); const order = rest.splice(0, 1);
    while (rest.length) { const end = order.at(-1); let best = 0; rest.forEach((u, i) => { if (like(end, u) > like(end, rest[best]) + 0.25) best = i; }); order.push(...rest.splice(best, 1)); }
    for (const u of us.filter((x) => x.parent)) order.splice(order.findIndex((x) => x.id === u.parent.id) + 1, 0, u);
    const at = []; order.forEach((u, i) => at.push(i ? at[i - 1] + LANE * (1 - 0.42 * like(order[i - 1], u)) : 0));
    const mid = (at.at(-1) ?? 0) / 2;
    return new Map(order.map((u, i) => [u.id, at[i] - mid]));
  }

  let base = null; let baseKey = '';
  /** Per universe: what changed and when. Rebuilt only when something new was recorded. */
  function read() {
    const m = state.mission;
    const key = `${m.id}:${state.events.length}:${m.similarity?.ids.length}:${state.universes.size}`;
    if (key === baseKey) return base;
    baseKey = key;
    const us = family().filter((u) => u.kind === 'explorer');
    const lane = lanes(us); const by = new Map(us.map((u) => [u.id, { u, lane: lane.get(u.id), born: 0, end: null, far: [], good: [], cuts: [], marks: [] }]));
    let exam = null; let worked = false; let probes = [];
    for (const e of state.events) {
      const t = toT(e.ts); const b = by.get(e.universe); const d = e.data;
      if (e.type === 'exam' && d.phase === 'start') { exam = { t, ts: e.ts }; probes = []; worked = false; } else if (e.type === 'probe') probes.push({ ts: e.ts, ...d }); else if (e.type === 'turn' && b) worked = true;
      if (!b) continue;
      const mark = (kind, text, size = 0) => b.marks.push({ t, ts: e.ts, kind, text, size, n: d.n });
      if (e.type === 'born') { b.born = t; b.far.push([t, 0.3]); b.good.push([t, 0.15]); } else if (e.type === 'files') { b.far.push([t, 0.3 + 0.7 * (1 - Math.exp(-(d.add + d.del) / 70))]); mark('edit', `Changed ${plural(d.moved ?? 0, 'line')} in ${(d.touched ?? []).slice(0, 3).join(', ')}`, d.moved ?? 1); } else if (e.type === 'checks') { b.good.push([t, d.score]); const c = b.marks.findLast((x) => x.kind === 'checkpoint'); if (c) { c.full = d.score >= 1; c.text += `. ${d.checks.map((x) => `${x.name} ${x.status}${x.total > 1 ? ` ${x.passed}/${x.total}` : ''}`).join(', ')}`; } } else if (e.type === 'checkpoint') mark('checkpoint', `Checkpoint ${d.n}: ${d.label}`); else if (e.type === 'crash') { b.cuts.push(t); mark('crash', `${d.why}. ${d.retry ? 'Restarted from the last checkpoint.' : ''}`); } else if (e.type === 'discovery') mark('fact', `${d.shared ? 'Told everyone' : 'Kept private'}: ${d.text}`); else if (e.type === 'log') mark('log', d.text); else if (e.type === 'redirect') mark('you', `You: ${d.text}`); else if (e.type === 'status') b.end = ['stopped', 'failed'].includes(d.status) ? t : null;
    }
    base = { by, exam: exam && !worked ? exam : null, probes };
    return base;
  }

  /** Where the answers put each universe: big groups barely move, a lone one moves far. */
  function camps(q, ids) {
    const groups = q.options ? q.options.map((o) => o.universes) : [ids.filter((i) => q.results[i] === true), ids.filter((i) => q.results[i] === false)].filter((g) => g.length);
    const sorted = [...groups].sort((a, b) => b.length - a.length); const y = new Map(); const n = sorted.length;
    sorted.forEach((g, i) => { const p = n === 1 ? 0 : i / (n - 1); for (const id of g) y.set(id, p); });
    const mean = [...y.values()].reduce((s, v) => s + v, 0) / (y.size || 1);
    for (const [id, p] of y) y.set(id, (p - mean) * 118);
    return y;
  }

  function build() {
    const m = state.mission; const b = read(); const live = state.at == null;
    const t = live ? toT(Date.now()) : toT(state.at);
    const after = b.exam && (live || state.at >= b.exam.ts) ? b.exam : null;
    const T = b.exam ? b.exam.t : Math.max(live && ['running', 'preparing'].includes(m.status) ? t : total(), 14000);
    const WORK = b.exam ? 690 : 1000; const flat = b.exam ? 330 : 0; const per = WORK / Math.max(1, T);
    const us = [...b.by.values()].filter((x) => live || state.universes.get(x.u.id) && x.born <= t);
    const exam = m.exam && b.exam && m.exam.ts >= b.exam.ts && (live || state.at >= m.exam.ts) ? m.exam : null;
    const heard = b.probes.filter((p) => live || p.ts <= state.at); const last = heard.findLast((p) => p.tried != null);
    const tried = exam?.probe?.tried ?? last?.tried ?? 0;
    const length = after ? 70 + 52 * Math.log10(1 + tried) : 0;
    const questions = exam ? (exam.questions ?? []).filter((q) => !q.minor) : [];
    const x0 = WORK + flat + MERGE + length; const tail = x0 + questions.length * EYE;
    const fusions = after ? family().filter((u) => u.kind === 'fusion' && (live || toT(u.created ?? 0) <= t)) : [];
    const members = new Set(exam?.universes ?? (after ? us.filter((x) => x.u.checkpoints.length).map((x) => x.u.id) : []));
    const s = { m, t, T, WORK, flat, per, live, after, exam, tried, found: exam ? questions.length : last?.found ?? 0, shrinking: exam ? null : last?.shrinking, minor: exam ? (exam.questions?.length ?? 0) - questions.length : 0, questions, x0, tail, fusions, members, us, byId: new Map() };
    const cursor = live ? Infinity : t * per;
    s.eyes = questions.map((q, i) => { const y = camps(q, exam.universes); const side = i % 2 ? -1 : 1; const open = q.answer ? 0.2 : 1; for (const [k, v] of y) y.set(k, v * side); return { q, x: x0 + EYE * (i + 0.5), y, open, left: side > 0, reach: Math.max(...[...y.values()].map(Math.abs), 0) }; });
    us.forEach((x, i) => {
      // Follow the recorded values the way a moving thing follows a hand: no jumps, and the past stays put.
      const y = new Float32Array(SAMPLES + 1); const w = new Float32Array(SAMPLES + 1); let f = 0; let g = 0.15; let a = 0; let c = 0;
      const ease = 1 - Math.exp(-WORK / SAMPLES / 34);
      for (let k = 0; k <= SAMPLES; k++) {
        const at = (k / SAMPLES) * T;
        while (a < x.far.length && x.far[a][0] <= at) a++; while (c < x.good.length && x.good[c][0] <= at) c++;
        const parent = x.u.parent && s.byId.get(x.u.parent.id);
        if (at < x.born) { y[k] = parent ? parent.y[k] : 0; f = 0; w[k] = parent ? 0 : 3; continue; }
        f += ((a ? x.far[a - 1][1] : 0) - f) * ease; g += ((c ? x.good[c - 1][1] : 0) - g) * ease;
        const from = parent ? parent.y[Math.min(k, Math.round((x.born / T) * SAMPLES))] : 0;
        y[k] = parent ? from + (x.lane - from) * smooth(f * 1.3) : x.lane * f; w[k] = 2.6 + g * 5.4;
      }
      const inside = members.has(x.u.id) && after;
      const stop = inside ? tail + TAIL + (m.approved?.universe === x.u.id ? RESULT : 0) : Math.min(WORK, (x.end ?? T) * per);
      const born = x.u.parent ? x.born * per : -LEAD;
      s.byId.set(x.u.id, { ...x, i, y, w, start: born, stop: Math.min(stop, after ? Infinity : live ? t * per : cursor), inside });
    });
    [...s.byId.values()].sort((a, b) => a.lane - b.lane).forEach((x, i) => { x.rank = i; });
    s.end = after ? tail + TAIL + (fusions.length || m.approved ? RESULT : 0) : WORK;
    const ends = [...s.byId.values()].map((x) => x.y[Math.max(0, Math.min(SAMPLES, Math.floor((Math.min(t, T) / T) * SAMPLES)))]); const half = 0.5 * LANE * Math.max(1, us.length - 1) * 0.6;
    s.top = Math.min(-half, ...ends); s.bottom = Math.max(half, ...ends);
    return s;
  }

  function yAt(s, b, x) {
    const n = s.byId.size; const own = (b.rank - (n - 1) / 2) * spread * 15 / (cam.k * cam.a);
    if (x <= 0) return 0;
    if (x <= s.WORK) { const f = (x / s.WORK) * SAMPLES; const k = Math.min(SAMPLES - 1, Math.floor(f)); return b.y[k] + (b.y[k + 1] - b.y[k]) * (f - k); }
    if (!b.inside) return b.y[SAMPLES];
    const into = smooth((x - s.WORK - s.flat) / MERGE); let y = b.y[SAMPLES] * (1 - into) + own * into;
    for (const e of s.eyes) { const d = Math.abs(x - e.x); if (d < EYE / 2) y += (e.y.get(b.u.id) ?? 0) * e.open * smooth((EYE / 2 - d) / 72); }
    return y;
  }
  function widthAt(s, b, x) {
    if (x <= 0) return 6;
    if (x >= s.WORK) return 7;
    const f = (x / s.WORK) * SAMPLES; const k = Math.min(SAMPLES - 1, Math.floor(f)); let w = b.w[k] + (b.w[k + 1] - b.w[k]) * (f - k);
    for (const c of b.cuts) { const d = Math.abs(x - c * s.per) * cam.k; if (d < 5) w = 0; }
    return w;
  }

  // ---------------------------------------------------------------- the camera

  const origin = () => (narrow() ? 100 : 60);
  const area = () => { const top = narrow() ? 232 : 60; return { x: 0, y: top, w: innerWidth - (beside() && !narrow() ? 460 : 0), h: innerHeight - top - 58 }; };
  const put = (x, y) => { const r = area(); const [u, v] = [(x - cam.x) * cam.k, (y - cam.y) * cam.k * cam.a]; return narrow() ? [r.x + r.w / 2 + v, r.y + r.h / 2 + u] : [r.x + r.w / 2 + u, r.y + r.h / 2 + v]; };
  const unput = (sx, sy) => { const r = area(); const [u, v] = narrow() ? [sy - r.y - r.h / 2, sx - r.x - r.w / 2] : [sx - r.x - r.w / 2, sy - r.y - r.h / 2]; return [u / cam.k + cam.x, v / (cam.k * cam.a) + cam.y]; };
  function framing(s) {
    const r = area(); const small = narrow(); const long = small ? r.h : r.w; const across = small ? r.w : r.h;
    // Leave room for the words above, and for the names at the right end while the work goes on.
    const right = small ? 60 : s.after ? 44 : 262; const left = small ? 118 : 44;
    let k = (long - left - right) / (s.end + LEAD); let x = (s.end - LEAD) / 2 + (right - left) / 2 / k;
    if (small && k < 0.36) { k = 0.36; x = s.after ? Math.max(s.x0 + 120, s.end - long / k / 2 + 70) : s.end / 2 - 60 / k; }
    const [above, below] = small ? [40, 40] : [176, 74]; const ky = Math.min(1.7, (across - above - below) / (s.bottom - s.top));
    return { x, y: (s.top + s.bottom) / 2 - (above - below) / 2 / ky, k, a: ky / k };
  }
  function fit() { free = false; print.wake(); }
  /** Zoom mostly along time, so that the lines stay together while their details appear. */
  function zoomAt(f, sx, sy) { const [x, y] = unput(sx, sy); free = true; const k = Math.max(0.12, Math.min(14, cam.k * f)); cam.a *= (k / cam.k) ** -0.72; cam.k = k; const [x2, y2] = unput(sx, sy); cam.x += x - x2; cam.y += y - y2; aim = { ...cam }; print.wake(); }
  const zoomBy = (f) => { const r = area(); zoomAt(f, r.x + r.w / 2, r.y + r.h / 2); };
  let moving = false;
  let lastDraw = 0;
  function track(s) {
    const time = performance.now(); const dt = Math.min(0.05, (time - lastDraw) / 1000); lastDraw = time;
    if (!free) aim = framing(s);
    const jump = !placed || print.calm.matches; const g = jump ? 1 : 1 - Math.exp(-dt * 7);
    moving = false;
    for (const k of ['x', 'y', 'k', 'a']) { const d = aim[k] - cam[k]; cam[k] += d * g; if (Math.abs(d) > (k === 'x' || k === 'y' ? 0.3 : 0.0006)) moving = true; }
    placed = true;
  }

  // ---------------------------------------------------------------- drawing

  function lines() {
    if (!state.mission) return [];
    const s = scene = build(); track(s);
    const focus = hover ?? state.selected; const out = [];
    const [ax] = narrow() ? [unput(0, -60)[0]] : unput(-60, 0); const [bx] = narrow() ? [unput(0, innerHeight + 60)[0]] : unput(innerWidth + 60, 0);
    const n = s.byId.size;
    const lay = (id, from, to, y, w, extra) => {
      const a = Math.max(from, ax); const b = Math.max(a, Math.min(to, bx)); const path = new Float32Array(N * 2); const width = new Float32Array(N); const off = b - a < 0.01;
      for (let i = 0; i < N; i++) { const x = a + ((b - a) * i) / (N - 1); const [sx, sy] = put(x, y(x)); path[2 * i] = sx; path[2 * i + 1] = sy; width[i] = off ? 0 : w(x); }
      out.push({ id, path, width, ...extra });
    };
    for (const b of s.byId.values()) {
      if (!s.live && b.born > s.t && !b.u.parent) continue;
      lay(b.u.id, b.start, b.stop, (x) => yAt(s, b, x), (x) => widthAt(s, b, x), { ink: inkOf(b.u), alpha: focus && focus !== b.u.id && s.byId.has(focus) ? 0.22 : 1, slip: slip(b.i, n, 0.8), instant: true });
    }
    s.fusions.forEach((u, i) => { const y = s.fusions.length > 1 ? (i - (s.fusions.length - 1) / 2) * GAP : 0; lay(u.id, s.tail + TAIL - 60, s.tail + TAIL + RESULT, (x) => y * smooth((x - s.tail - TAIL + 60) / 120), () => 9, { ink: BLACK }); });
    place(s);
    return out;
  }

  const seat = (node, x, y) => { node.style.transform = `translate(${x.toFixed(1)}px, ${(y - origin()).toFixed(1)}px)`; };
  function place(s) {
    const small = narrow(); const zoomed = cam.k * cam.a * LANE; const beyond = !s.after && !small; let floor = -1e9; const seats = [];
    for (const b of [...s.byId.values(), ...s.fusions.map((u, i) => ({ u, fusion: true, x: s.tail + TAIL + RESULT, y: s.fusions.length > 1 ? (i - (s.fusions.length - 1) / 2) * GAP : 0 }))]) {
      const node = tagOf.get(b.u.id); if (!node) continue;
      const x = b.fusion ? b.x : Math.max(b.start, Math.min(b.stop, s.WORK + (b.inside ? s.flat : 0))); const [sx, sy] = put(x, b.fusion ? b.y : yAt(s, b, x));
      node.hidden = !s.live && b.born > s.t;
      node.classList.toggle('tight', !beyond && zoomed < 230); node.classList.toggle('beyond', beyond);
      if (small) seat(node, sx - 13, sy - 34); else if (beyond) seats.push([node, sx + 10, sy - 22]); else node.style.transform = `translate(${sx.toFixed(1)}px, ${(sy - origin() + (!b.fusion && b.lane > 0 ? 10 : zoomed < 230 ? -37 : -56)).toFixed(1)}px) translateX(-100%)`;
      const peek = peekOf.get(b.u.id); const url = state.universes.get(b.u.id)?.preview?.status === 'live' && s.live ? state.universes.get(b.u.id).preview.url : null;
      if (url && zoomed > 240 && !small) { if (!peek) { const p = h('div', { class: 'peek' }, h('iframe', { src: url, title: `${b.u.name} running`, tabindex: '-1', sandbox: 'allow-scripts allow-same-origin allow-forms' })); peekOf.set(b.u.id, p); peeks.append(p); } seat(peekOf.get(b.u.id), sx - 306, sy + 18); } else if (peek) { peek.remove(); peekOf.delete(b.u.id); }
    }
    for (const [node, x, y] of seats.sort((a, b) => a[2] - b[2])) { floor = Math.max(y, floor + 44); seat(node, x, floor); }
    for (const e of s.eyes) {
      const node = eyeOf.get(e.q.id); if (!node) continue;
      const w = EYE * cam.k; const [sx, sy] = put(e.x, 0); const reach = Math.max(9, 118 * cam.k * cam.a * (e.q.answer ? 0.2 : 0.86));
      node.style.width = small ? '128px' : `${Math.max(66, w - 6)}px`;
      node.style.textAlign = small && !e.left ? 'right' : small ? 'left' : ''; if (small) seat(node, e.left ? 10 : innerWidth - 138, sy - 24); else { node.style.height = '92px'; seat(node, sx - Math.max(66, w - 6) / 2, sy - reach - 112); }
    }
    { const [sx, sy] = put(-LEAD, 0); if (small) seat(start, sx + 14, sy - 8); else seat(start, Math.max(sx, 20), sy + 12); start.style.maxWidth = small ? '150px' : `${Math.max(120, (LEAD + 90) * cam.k)}px`; }
    cable.hidden = !s.after;
    if (s.after) { const [sx, sy] = put(s.WORK + s.flat + MERGE, 0); cable.style.width = small ? '118px' : `${Math.max(104, (s.x0 - s.WORK - s.flat - MERGE) * cam.k + 40)}px`; if (small) seat(cable, 14, sy + 6); else seat(cable, sx - 20, sy + 18 + spread * 42); }
  }

  function over(ctx) {
    const s = scene; if (!s) return;
    marks = [];
    const line = (x1, y1, x2, y2) => { ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke(); };
    ctx.lineWidth = 1.5;
    for (const b of s.byId.values()) {
      const faded = (hover ?? state.selected) && (hover ?? state.selected) !== b.u.id && s.byId.has(hover ?? state.selected);
      ctx.globalAlpha = faded ? 0.25 : 1;
      const rows = [-1e9, -1e9, -1e9]; const kept = b.marks.filter((x) => x.t <= s.t || s.after);
      for (let i = 0; i < kept.length; i++) {
        const k = kept[i]; const x = Math.min(k.t * s.per, s.WORK); const [sx, sy] = put(x, yAt(s, b, x));
        if (sx < -40 || sx > innerWidth + 40 || sy < 0 || sy > innerHeight + 40) continue;
        marks.push({ x: sx, y: sy, b, k });
        ctx.fillStyle = BLACK; ctx.strokeStyle = BLACK;
        if (k.kind === 'checkpoint') { ctx.beginPath(); ctx.arc(sx, sy, 5.5, 0, 7); ctx.fillStyle = k.full ? BLACK : '#f6f9fb'; ctx.fill(); ctx.stroke(); } else if (k.kind === 'edit') { ctx.beginPath(); ctx.arc(sx, sy, 1.4 + Math.min(3.4, Math.sqrt(k.size) / 4), 0, 7); ctx.fill(); } else if (k.kind === 'crash') { ctx.lineWidth = 2.6; line(sx - 5, sy - 6, sx + 5, sy + 6); line(sx - 5, sy + 6, sx + 5, sy - 6); ctx.lineWidth = 1.5; } else if (k.kind === 'fact' || k.kind === 'you') {
          if (k.kind === 'fact') { ctx.globalAlpha = faded ? 0.08 : 0.3; ctx.lineWidth = 1; const [p, q] = [put(x, s.top - 14), put(x, s.bottom + 14)]; line(...p, ...q); ctx.lineWidth = 1.5; ctx.globalAlpha = faded ? 0.25 : 1; }
          ctx.beginPath(); ctx.moveTo(sx, sy - 7); ctx.lineTo(sx + 7, sy); ctx.lineTo(sx, sy + 7); ctx.lineTo(sx - 7, sy); ctx.closePath(); ctx.fillStyle = k.kind === 'you' ? '#fff' : '#ffe95c'; ctx.fill(); ctx.stroke();
        }
        // Come close enough and the line tells you what was said at each point.
        if (narrow() || !free || cam.k < 1.3 || k.kind === 'edit') continue;
        const row = rows.findIndex((end) => end + 12 < sx); if (row < 0) continue;
        const text = k.text.length > 74 ? `${k.text.slice(0, 72)}…` : k.text; ctx.font = '13px "Atkinson Next"'; const wide = ctx.measureText(text).width;
        ctx.strokeStyle = '#e3e9ee'; ctx.lineWidth = 4; ctx.strokeText(text, sx, sy + 24 + row * 17); ctx.fillStyle = k.kind === 'crash' ? '#b3261a' : '#2f3640'; ctx.fillText(text, sx, sy + 24 + row * 17); ctx.lineWidth = 1.5; rows[row] = sx + wide;
      }
    }
    ctx.globalAlpha = 1;
    // Say who stands apart, next to their line.
    if (cam.k > 0.3) for (const e of s.eyes) {
      const groups = new Map(); for (const [id, y] of e.y) groups.set(y, [...(groups.get(y) ?? []), id]);
      const sizes = [...groups.values()].map((g) => g.length); const most = Math.max(...sizes);
      if (e.q.answer) continue;
      for (const [y, ids] of groups) { if (ids.length === most && sizes.filter((n) => n === most).length === 1) continue; const text = ids.map((id) => state.universes.get(id)?.letter).join(''); const [sx, sy] = put(e.x, yAt(s, s.byId.get(ids[0]), e.x)); ctx.font = '700 15px "Atkinson Next"'; ctx.fillStyle = BLACK; ctx.textAlign = 'center'; if (narrow()) ctx.fillText(text, sx + (y > 0 ? 16 : -16), sy + 5); else ctx.fillText(text, sx, sy + (y > 0 ? 21 : -10)); ctx.textAlign = 'start'; }
    }
    if (!s.live && !s.after) { const [p, q] = [put(s.t * s.per, s.top - 46), put(s.t * s.per, s.bottom + 46)]; ctx.fillStyle = BLACK; ctx.strokeStyle = BLACK; ctx.lineWidth = 2; line(...p, ...q); }
  }

  // ---------------------------------------------------------------- hands

  const pointers = new Map(); let moved = 0; let pinch = 0;
  const close = (sx, sy) => {
    let best = null; let d = 13; for (const k of marks) { const e = Math.hypot(k.x - sx, k.y - sy); if (e < d && (k.k.kind !== 'log' || e < 8)) { d = e; best = k; } }
    if (best) return best;
    if (!scene) return null; const [x, y] = unput(sx, sy); d = 11 / (cam.k * cam.a);
    for (const b of scene.byId.values()) if (x >= b.start && x <= b.stop) { const e = Math.abs(yAt(scene, b, x) - y); if (e < d) { d = e; best = { b }; } }
    return best && !(best.b.inside && x > scene.WORK + scene.flat + MERGE && spread < 0.2) ? best : null;
  };
  map.addEventListener('pointerdown', (e) => { if (e.target.closest('button')) return; map.setPointerCapture(e.pointerId); pointers.set(e.pointerId, [e.clientX, e.clientY]); moved = 0; pinch = 0; });
  map.addEventListener('pointermove', (e) => {
    const was = pointers.get(e.pointerId);
    if (!was) {
      const hit = e.target.closest('button') ? null : close(e.clientX, e.clientY); const id = hit?.b.u.id ?? null;
      map.classList.toggle('point', !!hit); tip.hidden = !hit?.k;
      if (hit?.k) { tip.textContent = hit.k.text; seat(tip, Math.min(e.clientX + 14, area().w - 310), e.clientY + 16); }
      if (id !== hover) { hover = id; print.wake(); }
      return;
    }
    const [dx, dy] = [e.clientX - was[0], e.clientY - was[1]]; moved += Math.abs(dx) + Math.abs(dy);
    pointers.set(e.pointerId, [e.clientX, e.clientY]);
    if (moved < 5) return;
    map.classList.add('drag'); tip.hidden = true; free = true;
    if (pointers.size === 2) { const [p, q] = [...pointers.values()]; const d = Math.hypot(p[0] - q[0], p[1] - q[1]); if (pinch) zoomAt(d / pinch, (p[0] + q[0]) / 2, (p[1] + q[1]) / 2); pinch = d; return; }
    if (narrow()) { cam.x -= dy / cam.k; cam.y -= dx / (cam.k * cam.a); } else { cam.x -= dx / cam.k; cam.y -= dy / (cam.k * cam.a); }
    aim = { ...cam }; print.wake();
  });
  const up = (e) => { if (pointers.delete(e.pointerId) && moved < 5 && e.type === 'pointerup') { const hit = close(e.clientX, e.clientY); if (hit) onSelect(hit.b.u.id, hit.k?.kind === 'checkpoint' ? hit.k.n : null); else if (state.selected) onSelect(null); } map.classList.remove('drag'); pinch = 0; };
  map.addEventListener('pointerup', up); map.addEventListener('pointercancel', up);
  map.addEventListener('pointerleave', () => { if (hover) { hover = null; print.wake(); } tip.hidden = true; });
  map.addEventListener('dblclick', (e) => { if (!e.target.closest('button')) zoomAt(2, e.clientX, e.clientY); });
  map.addEventListener('wheel', (e) => {
    e.preventDefault(); const wheel = !e.deltaX && Math.abs(e.deltaY) >= 90 && Number.isInteger(e.deltaY);
    if (e.ctrlKey || e.metaKey || wheel) { zoomAt(Math.exp(-e.deltaY * (wheel ? 0.0022 : 0.011)), e.clientX, e.clientY); return; }
    free = true; if (narrow()) { cam.x += e.deltaY / cam.k; cam.y += e.deltaX / (cam.k * cam.a); } else { cam.x += e.deltaX / cam.k; cam.y += e.deltaY / (cam.k * cam.a); } aim = { ...cam }; print.wake();
  }, { passive: false });

  // ---------------------------------------------------------------- words

  function legend() {
    const pic = (...d) => { const box = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); box.setAttribute('viewBox', '0 0 62 26'); for (const [path, ink, w, fillIt] of d) { const p = document.createElementNS('http://www.w3.org/2000/svg', 'path'); p.setAttribute('d', path); p.setAttribute('stroke', fillIt ? BLACK : ink); p.setAttribute('stroke-width', w); p.setAttribute('fill', fillIt ?? 'none'); p.setAttribute('stroke-linecap', 'round'); p.style.mixBlendMode = 'multiply'; box.append(p); } return box; };
    const [a, b, c] = ['#12a5e8', '#ff7a1f', '#ff5497'];
    return h('details', { class: 'over' }, h('summary', { class: 'btn quiet' }, 'How to read this'), h('div', { class: 'key' },
      pic(['M2 13H60', BLACK, 6]), h('span', {}, 'Black: every solution does the same thing here.'),
      pic(['M2 13C20 13 14 4 31 4S42 13 60 13', a, 5], ['M2 13C20 13 14 20 31 20S42 13 60 13', b, 5]), h('span', {}, 'The line opens: they gave different answers to the same input. Only you can say which is right.'),
      pic(['M2 22C20 22 24 5 60 5', c, 5]), h('span', {}, 'Distance from the middle: how many lines of your code it has changed.'),
      pic(['M2 13H26', a, 2.5], ['M30 13H60', a, 8]), h('span', {}, 'Thickness: the share of checks that pass.'),
      pic(['M2 13H22M40 13H60', a, 5], ['M26 7L36 19M26 19L36 7', BLACK, 2.6]), h('span', {}, 'A break: it crashed and restarted from its last checkpoint.'),
      pic(['M2 13H60', a, 5], ['M15 13a5 5 0 1 0 10 0a5 5 0 1 0-10 0', BLACK, 1.5, '#f6f9fb'], ['M38 13a5 5 0 1 0 10 0a5 5 0 1 0-10 0', BLACK, 1.5, BLACK]), h('span', {}, 'A checkpoint. Filled when every check passed. Click it to see the changes.'),
      pic(['M2 13H60', a, 5], ['M31 5L39 13L31 21L23 13Z', BLACK, 1.5, '#ffe95c']), h('span', {}, 'Something it learned and told all the others.'),
      h('span', { class: 'dim' }, 'Moving'), h('span', { class: 'dim' }, 'Drag to move. Pinch, or hold Ctrl and scroll, to zoom until you can read what was said. Press J and K to walk through the universes.')));
  }

  function headline(m, s) {
    const go = (stage) => () => { state.stage = stage; changed(); };
    const button = (label, fn, main = true) => h('button', { class: `btn${main ? ' main' : ''}`, onclick: fn }, label);
    if (!s.live) return ['Looking at the past', 'Drag the slider, or go back to now.'];
    const open = s.questions.filter((q) => !q.answer).length; const n = s.us.length;
    const hint = m.suggestions.find((x) => !x.answered && !isOver(state.universes.get(x.universe) ?? { status: 'done' }));
    if (m.status === 'held') return ['Paused', m.reason, button('Resume', () => act(() => api(`/missions/${m.id}/release`, {})))];
    if (m.status === 'failed') return ['This mission could not start', m.reason];
    if (hint && m.status === 'running') { const u = state.universes.get(hint.universe); const say = (accept) => () => act(() => api(`/missions/${m.id}/suggestion`, { suggestion: hint.id, accept })); return [`Stop ${u.letter} to save turns?`, `${hint.why}.`, button(`Stop ${u.letter}`, say(true)), button('Keep going', say(false), false)]; }
    if (m.status === 'running' || m.status === 'preparing') return [`${plural(n, 'universe')} working on it`, m.goal];
    if (m.status === 'examining') return s.shrinking ? ['Finding the simplest example', `${s.tried.toLocaleString()} inputs tried. Shrinking difference ${s.shrinking.at} of ${s.shrinking.of} until nothing can be left out.`] : ['Looking for places where they disagree', s.tried ? `${s.tried.toLocaleString()} inputs tried on every solution. ${plural(s.found, 'kind')} of difference so far.` : 'Running each universe\'s tests on all the others, and learning how your code is called.'];
    if (m.status === 'approved' && m.approved) return ['It is in your project', `On branch ${m.approved.branch}.`, button('See the result', go('combine'))];
    if (open) return [`${open === 1 ? 'One question needs' : `${open} questions need`} you`, s.tried ? `${s.tried.toLocaleString()} inputs came down to ${open === 1 ? 'one difference' : 'a few differences'} that only you can settle.` : 'The solutions pass each other\'s tests everywhere else.', button(open === 1 ? 'Answer it' : 'Answer them', go('decide'))];
    if (s.fusions.some((u) => u.fusion?.verified?.ok)) return ['The combined result holds together', 'It passes every check and respects your answers.', button('See the result', go('combine'))];
    if (s.exam) return [s.questions.length ? 'Every question is answered' : 'They agree on everything that was tried', 'Take one solution as it is, or combine the best parts of several.', button('Combine', go('combine')), button('Compare', go('compare'), false)];
    return ['The work is done', 'Pick a winner or combine the best parts.', button('Combine', go('combine')), button('Compare', go('compare'), false)];
  }

  function update() {
    const m = state.mission; if (!m) return;
    const s = build();
    for (const u of [...s.us.map((x) => x.u), ...s.fusions]) {
      const doc = state.universes.get(u.id); const v = universeAt(doc); const r = s.live && m.ranking.find((x) => x.id === u.id);
      let node = tagOf.get(u.id);
      const key = JSON.stringify([v.status, v.reason, v.held, v.turn, v.checks.map((c) => c.passed), r?.score, state.selected === u.id]);
      if (!node) { node = h('button', { class: 'tag', onclick: () => onSelect(u.id) }); tagOf.set(u.id, node); tags.append(node); }
      if (node.dataset.key !== key) { node.dataset.key = key; node.setAttribute('aria-pressed', String(state.selected === u.id)); fill(node, badge(doc, { off: ['stopped', 'failed'].includes(v.status) }), h('strong', { class: 'clip' }, u.kind === 'fusion' ? u.letter : u.name), h('span', { class: 'num small' }, r ? percent(r.score) : v.scores.length ? percent(v.scores.at(-1)) : ''), h('span', { class: `why${v.status === 'failed' ? ' fail' : ''}` }, describe(v))); }
    }
    for (const [id, node] of tagOf) if (!s.byId.has(id) && !s.fusions.some((f) => f.id === id)) { node.remove(); tagOf.delete(id); }
    const ids = new Set(s.questions.map((q) => q.id));
    for (const [id, node] of eyeOf) if (!ids.has(id)) { node.remove(); eyeOf.delete(id); }
    for (const q of s.questions) { let node = eyeOf.get(q.id); if (!node) { node = h('button', { class: 'eye', title: titleOf(q), onclick: () => { state.question = q.id; state.stage = 'decide'; changed(); } }); eyeOf.set(q.id, node); eyes.append(node); } if (node.dataset.answer !== String(q.answer)) { node.dataset.answer = String(q.answer); fill(node, h('span', {}, briefOf(q)), q.answer && h('small', {}, 'Answered')); } }
    fill(start, h('strong', {}, 'Your project'), m.project.root.split('/').at(-1).replace(/-\w{6}$/, ''));
    fill(cable, s.tried ? [h('strong', {}, `${s.tried.toLocaleString()} inputs`), s.exam ? `given to all ${s.exam.universes.length}${s.minor && innerWidth > 1100 ? `, ${plural(s.minor, 'small difference')} set aside` : ''}` : 'and counting'] : h('strong', {}, s.after ? 'Testing each other' : ''));
    const words = headline(m, s); const nk = JSON.stringify(words.map((w) => (typeof w === 'string' ? w : w?.textContent))); if (nk !== nowKey) { nowKey = nk; fill(now, h('h1', {}, words[0]), words[1] && h('p', {}, words[1]), ...words.slice(2)); }
    const known = m.discoveries.filter((d) => s.live || d.ts <= state.at); const fk = `${known.length}`; if (fk !== factKey) { factKey = fk; facts.hidden = !known.length; fill(facts, h('summary', { class: 'btn quiet' }, plural(known.length, 'shared fact')), h('div', {}, h('p', { class: 'dim small' }, 'What one universe learned was told to all the others.'), h('ul', {}, known.map((d) => h('li', {}, badge(state.universes.get(d.universe) ?? { kind: 'explorer', index: 0, letter: '?', name: '' }), h('span', {}, d.text)))))); }
    replay.update();
    const shape = JSON.stringify([s.WORK, !!s.after, s.questions.map((q) => [q.id, q.answer]), s.fusions.length, s.us.map((x) => [x.u.id, Math.round(x.lane)]), m.approved?.universe]);
    if (shape !== shapeKey) { const first = !shapeKey; shapeKey = shape; if (!first && state.at == null) print.settle(5); }
    print.wake();
  }
  const outside = (e) => { for (const d of el.querySelectorAll('details.over[open]')) if (!d.contains(e.target)) d.open = false; };
  addEventListener('pointerdown', outside);

  return {
    el, lines: () => lines(), over, update, fit, zoomBy, pace: 6,
    live: () => moving || (state.at == null && ['running', 'preparing', 'examining'].includes(state.mission?.status)),
    focus(id) { const b = scene?.byId.get(id); if (!b || !free) { print.wake(); return; } const x = Math.min(b.stop, scene.WORK); aim = { ...aim, x: x - 200 / cam.k, y: yAt(scene, b, x) }; print.wake(); },
    destroy() { removeEventListener('pointerdown', outside); },
  };
}
