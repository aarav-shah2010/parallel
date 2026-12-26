import { BLACK, inkAt, textOn } from './ink.js';

/** Build DOM without ever parsing strings as HTML: agent output is untrusted text. */
export function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props ?? {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'style') for (const [p, x] of Object.entries(v)) el.style.setProperty(p, x);
    else if (k in el && k !== 'list' && typeof v !== 'string') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...children.flat(Infinity).filter((c) => c != null && c !== false).map((c) => (c instanceof Node ? c : String(c))));
  return el;
}
/** Replace an element's content, skipping false and null like `h` does. */
export const fill = (el, ...children) => { el.replaceChildren(...children.flat(Infinity).filter((c) => c != null && c !== false)); return el; };
export const inkOf = (u) => (u.kind === 'fusion' ? BLACK : inkAt(u.index));
/** A universe is always its letter in its own ink, so color never has to be told apart alone. */
export const badge = (u, { off = false, title } = {}) => h('span', { class: `badge${off ? ' off' : ''}`, style: { '--c': inkOf(u), '--on': textOn(inkOf(u)) }, title: title ?? u.name }, u.kind === 'fusion' ? u.letter.replace('Fusion ', 'F') : u.letter);
export const compact = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(n >= 1e7 ? 0 : 1)}M` : n >= 1000 ? `${(n / 1000).toFixed(n >= 1e5 ? 0 : 1)}k` : String(Math.round(n)));
export const percent = (x) => (x == null ? 'n/a' : `${Math.round(x * 100)}%`);
export const clock = (ms) => { const s = Math.max(0, Math.round(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
export const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

let holder;
export function toast(text, bad = false) {
  holder ??= document.body.appendChild(h('div', { class: 'toasts', role: 'status' }));
  const t = h('div', { class: `toast${bad ? ' bad' : ''}` }, text);
  holder.append(t);
  setTimeout(() => t.remove(), bad ? 9000 : 4500);
}

/** A modal question. Resolves with form values, or null when it is dismissed. */
export function ask({ title, body, fields = [], confirm, danger }) {
  return new Promise((resolve) => {
    let answer = null;
    const form = h('form', { method: 'dialog', onsubmit: () => { answer = Object.fromEntries(new FormData(form)); } },
      h('h2', {}, title), body, ...fields,
      h('div', { class: 'row' }, h('button', { class: 'btn main', type: 'submit' }, confirm), h('button', { class: 'btn quiet', type: 'button', onclick: () => d.close() }, danger ? 'Keep it' : 'Cancel')));
    const d = h('dialog', { onclose: () => { d.remove(); resolve(answer); } }, form);
    document.body.append(d);
    d.showModal();
  });
}

export function diffView(files, { empty = 'No changes yet.' } = {}) {
  if (!files.length) return h('p', { class: 'empty pad' }, empty);
  return files.map((f) => h('div', { class: 'dfile' },
    h('h3', {}, h('span', { class: 'grow' }, f.path), f.status !== 'modified' && h('span', { class: 'dim' }, f.status)),
    f.binary ? h('p', { class: 'dim pad' }, 'Binary file.') : f.hunks.map(hunkView)));
}
export function hunkView(hunk) {
  return h('div', { class: 'hunk' }, h('div', { class: 'in' }, hunk.lines.filter((l) => l[0] !== '\\').map((l) => h('span', { class: `l${l[0] === '+' ? ' add' : l[0] === '-' ? ' del' : ''}` }, l || ' '))));
}

/** Read the state of the page as a plain path point: where a line should meet an element. */
export const box = (el) => el.getBoundingClientRect();
