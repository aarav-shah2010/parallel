import { literal } from './wire.js';
import { h, plural } from './ui.js';

/** Show real inputs and results so that a person can read them without reading code. */
const flat = (v) => v && typeof v === 'object' && !Array.isArray(v) && !('$' in v) && Object.values(v).every((x) => x === null || typeof x !== 'object' || (Array.isArray(x) && x.length < 9 && x.every((y) => y === null || typeof y !== 'object')));
const plainText = (v) => (typeof v === 'string' && v && v === v.trim() ? v : Array.isArray(v) ? (v.length ? v.map(plainText).join(', ') : 'none') : literal(v));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** @param others  the values shown next to this one, so rows that only appear here can be marked */
export function valueView(v, others = []) {
  if (Array.isArray(v)) {
    if (!v.length) return h('p', { class: 'nothing' }, 'An empty list');
    if (v.length <= 40 && v.every(flat)) {
      const keys = [...new Set(v.flatMap(Object.keys))];
      if (keys.length && keys.length < 8) {
        const lists = others.filter(Array.isArray);
        const mark = v.map((row) => lists.length > 0 && lists.some((l) => l.length > 0) && !lists.some((l) => l.some((x) => same(x, row))));
        return h('table', { class: 'value' }, h('thead', {}, h('tr', {}, keys.map((k) => h('th', { scope: 'col' }, k)))),
          h('tbody', {}, v.map((row, i) => h('tr', { class: mark[i] && !mark.every(Boolean) ? 'only' : null }, keys.map((k) => h('td', { class: typeof row[k] === 'number' ? 'n' : null }, k in row ? plainText(row[k]) : ''))))));
      }
    }
    if (v.every((x) => x === null || typeof x !== 'object')) return h('p', { class: 'plain' }, plainText(v));
  }
  const text = literal(v);
  return h('code', { class: 'block' }, text.length > 1200 ? `${text.slice(0, 1200)} (${text.length - 1200} more characters)` : text);
}

const fnOf = (call) => { const [file, name] = call.split('#'); return !name || name === 'default' ? file.split('/').at(-1).replace(/\.[^.]+$/, '') : name; };
export const fileOf = (call) => call.split('#')[0];
export function titleOf(q) {
  if (!q.options) return q.title.replace(/^./, (c) => c.toUpperCase());
  const fn = fnOf(q.call);
  if (q.options.some((o) => o.outcome.hung) || q.level === 'refuse') return `Should ${fn} accept this?`;
  return { count: `How many items should ${fn} return?`, order: 'Does the order matter?' }[q.level] ?? `What should ${fn} return?`;
}
/** A question in a few words, for the places where many are shown at once. */
export function briefOf(q) {
  if (!q.options) return q.title.length > 46 ? `${q.title.slice(0, 44)}…` : q.title;
  const o = q.options.map((x) => x.outcome);
  if (o.some((x) => x.hung)) return 'Finish or hang?';
  if (q.level === 'refuse') return 'Accept or refuse it?';
  if (q.level === 'count') { const n = o.map((x) => (x.value.v ?? x.value).length).sort((a, b) => a - b); return `${n.slice(0, -1).map((x) => x || 'none').join(', ')} or ${n.at(-1)} ${n.at(-1) === 1 ? 'item' : 'items'}?`.replace(/^n/, 'N'); }
  return q.level === 'order' ? 'In which order?' : q.amounts ? 'Which amounts?' : 'Which result?';
}
export function answerOf(q, o) {
  if (o.outcome.hung) return 'Never finishes';
  if (o.outcome.threw) return 'Refuses it';
  if (q.level === 'refuse') return 'Accepts it';
  const v = o.outcome.value;
  if (q.level === 'count') return plural((v?.v ?? v).length, 'item');
  return Array.isArray(v) ? `Returns ${plural(v.length, 'item')}` : 'Returns this';
}
export function outcomeView(q, o) {
  if (o.outcome.hung) return h('p', { class: 'plain' }, 'It was still running when the time limit passed.');
  if (o.outcome.threw) return h('p', { class: 'plain' }, `“${o.outcome.threw.message || o.outcome.threw.name || 'An error'}”`);
  const view = valueView(o.outcome.value, q.options.filter((x) => x !== o && x.outcome.value !== undefined).map((x) => x.outcome.value));
  return q.level === 'refuse' ? h('div', {}, h('p', { class: 'dim small' }, 'and returns'), view) : view;
}
export const inputView = (q, params = []) => h('dl', { class: 'input' }, q.input.length ? q.input.flatMap((v, i) => [h('dt', {}, params[i] ?? (q.input.length > 1 ? `Input ${i + 1}` : 'Input')), h('dd', {}, valueView(v))]) : h('dd', {}, 'No input'));
