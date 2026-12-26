import { fill, h } from './ui.js';

/** Type what you want. Commands are matched word by word; anything after "tell B" is sent as written. */
export function openPalette(commands, free) {
  const list = h('ul', { role: 'listbox', id: 'commands' }); let at = 0; let found = [];
  const input = h('input', { placeholder: 'Type a command, or: tell B to use the fewest payments', role: 'combobox', 'aria-expanded': 'true', 'aria-controls': 'commands', 'aria-label': 'Command', oninput: () => { at = 0; draw(); } });
  const run = (c) => { d.close(); c?.run(); };
  function draw() {
    const words = input.value.toLowerCase().split(/\s+/).filter(Boolean); const own = free(input.value.trim());
    const score = (c) => { const text = `${c.label} ${c.more ?? ''}`.toLowerCase(); return words.every((w) => text.includes(w)) ? (text.startsWith(words[0] ?? '') ? 0 : 1) : 9; };
    found = [...(own ? [own] : []), ...commands.map((c) => [score(c), c]).filter(([n]) => n < 9).sort((a, b) => a[0] - b[0]).map(([, c]) => c)].slice(0, 30);
    fill(list, found.length ? found.map((c, i) => h('li', { role: 'option', id: `c${i}`, 'aria-selected': String(i === at), onclick: () => run(c), onpointermove: () => { if (at !== i) { at = i; mark(); } } }, h('span', { class: 'grow' }, c.label), c.hint && h('span', { class: 'dim small' }, c.hint))) : h('li', {}, h('span', { class: 'dim' }, 'No command matches.')));
    mark();
  }
  function mark() { [...list.children].forEach((li, i) => { li.setAttribute('aria-selected', String(i === at)); if (i === at) li.scrollIntoView({ block: 'nearest' }); }); input.setAttribute('aria-activedescendant', `c${at}`); }
  const d = h('dialog', { class: 'palette', 'aria-label': 'Commands', onclose: () => d.remove(), onclick: (e) => { if (e.target === d) d.close(); }, onkeydown: (e) => { const go = { ArrowDown: 1, ArrowUp: -1 }[e.key]; if (go && found.length) { e.preventDefault(); at = (at + go + found.length) % found.length; mark(); } else if (e.key === 'Enter') { e.preventDefault(); run(found[at]); } } }, input, list);
  document.body.append(d); d.showModal(); draw();
}
