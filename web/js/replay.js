import { changed, state } from './state.js';
import { clock, h } from './ui.js';

const GAP = 1500;
let map = []; let mapKey = '';
/** Time without the waiting: silences longer than 1.5 s count as 1.5 s. */
export function timeline() {
  const key = `${state.mission?.id}:${state.events.length}`;
  if (key === mapKey) return map;
  let t = 0; let prev = null;
  map = state.events.map((e) => { if (prev != null) t += Math.max(0, Math.min(GAP, e.ts - prev)); prev = e.ts; return { ts: e.ts, t, e }; });
  mapKey = key;
  return map;
}
export const total = () => timeline().at(-1)?.t || 1;
const find = (m, key, v) => { let lo = 0; let hi = m.length - 1; while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (m[mid][key] <= v) lo = mid; else hi = mid - 1; } return m[lo]; };
export const toTs = (t) => { const p = find(timeline(), 't', t); return p ? p.ts + Math.max(0, Math.min(GAP, t - p.t)) : 0; };
export const toT = (ts) => { const p = find(timeline(), 'ts', ts); return !p || ts < p.ts ? 0 : p.t + Math.min(GAP, ts - p.ts); };

/** Scrub through everything that happened, on the same line it happened on. */
export function createReplay({ onScrub }) {
  let last = 0;
  const play = h('button', { class: 'btn', title: 'Replay the mission (R)', onclick: () => toggle() }, 'Replay');
  const time = h('span', { class: 'num time', style: { 'min-width': '88px' } });
  const track = h('input', { type: 'range', min: 0, max: 1000, step: 1, value: 1000, 'aria-label': 'Moment in the mission', oninput: () => { state.playing = false; const f = +track.value / 1000; state.at = f >= 0.998 ? null : toTs(f * total()); onScrub(); changed('replay'); } });
  const live = h('button', { class: 'btn quiet', onclick: () => { state.playing = false; state.at = null; onScrub(); changed(); } }, 'Back to now');
  function toggle() {
    if (state.playing) { state.playing = false; changed(); return; }
    if (state.at == null || toT(state.at) >= total() - 10) state.at = state.events[0]?.ts ?? null;
    state.playing = true; last = performance.now(); onScrub(); changed(); requestAnimationFrame(step);
  }
  function step(now) {
    if (!state.playing || state.at == null) return;
    const t = toT(state.at) + (now - last) * Math.max(2, total() / 20000); last = now;
    if (t >= total()) { state.playing = false; state.at = null; changed(); return; }
    state.at = toTs(t); changed('replay'); requestAnimationFrame(step);
  }
  return {
    parts: [play, time, track, live], toggle,
    update() {
      const T = total(); const here = state.at == null ? T : toT(state.at);
      play.textContent = state.playing ? 'Pause' : 'Replay'; play.disabled = !state.events.length;
      time.textContent = state.at == null ? 'Now' : `${clock(here)} of ${clock(T)}`;
      live.hidden = state.at == null;
      if (document.activeElement !== track || state.at == null || state.playing) track.value = String(Math.round((here / T) * 1000));
      track.setAttribute('aria-valuetext', time.textContent);
    },
  };
}
