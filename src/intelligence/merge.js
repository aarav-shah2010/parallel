import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { git, showFile } from '../git.js';

/** Parse `git diff` text into files and hunks. */
export function parseDiff(text) {
  const files = [];
  let file = null;
  let hunk = null;
  for (const line of text.split('\n')) {
    if (line.startsWith('diff --git ')) {
      file = { path: line.match(/ b\/(.*)$/)?.[1] ?? '', status: 'modified', binary: false, hunks: [] };
      files.push(file); hunk = null;
    } else if (!file) continue;
    else if (hunk && /^[ +\-\\]/.test(line)) hunk.lines.push(line);
    else if (line.startsWith('new file')) file.status = 'added';
    else if (line.startsWith('deleted file')) file.status = 'deleted';
    else if (line.startsWith('Binary files') || line.startsWith('GIT binary')) file.binary = true;
    else {
      const h = line.match(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$/);
      if (h) {
        hunk = { oldStart: +h[1], oldLines: +(h[2] ?? 1), newStart: +h[3], newLines: +(h[4] ?? 1), title: h[5].trim(), lines: [] };
        file.hunks.push(hunk);
      }
    }
  }
  return files;
}

export async function diffFiles(repo, from, to, paths = [], context = 3) {
  const args = ['diff', '--no-color', '--no-ext-diff', '--no-textconv', '--no-renames', `-U${context}`, from, ...(to ? [to] : []), '--', ...paths];
  return parseDiff(await git(repo, args));
}

/** The base lines a hunk really touches, leaving out its context. */
export function changedSpan(h) {
  let line = h.oldLines === 0 ? h.oldStart + 1 : h.oldStart;
  let from = Infinity;
  let to = -Infinity;
  for (const l of h.lines) {
    if (l[0] === '\\') continue;
    if (l[0] === '-') { from = Math.min(from, line); to = Math.max(to, line); }
    if (l[0] === '+') { from = Math.min(from, line); to = Math.max(to, line - 1); }
    if (l[0] !== '+') line++;
  }
  return [from, to];
}

/** Apply only the chosen hunks of a diff to the base text. */
export function applyHunks(baseText, hunks) {
  const endsWithNewline = baseText === '' || baseText.endsWith('\n');
  const base = baseText === '' ? [] : (endsWithNewline ? baseText.slice(0, -1) : baseText).split('\n');
  const out = [];
  let at = 0;
  let newline = endsWithNewline;
  for (const h of [...hunks].sort((a, b) => a.oldStart - b.oldStart)) {
    const start = h.oldLines === 0 ? h.oldStart : h.oldStart - 1;
    out.push(...base.slice(at, start));
    let previous = '';
    for (const l of h.lines) {
      if (l[0] === '\\') { if (previous !== '-') newline = false; else newline = true; continue; }
      if (l[0] !== '-') out.push(l.slice(1));
      previous = l[0];
    }
    at = start + h.oldLines;
  }
  out.push(...base.slice(at));
  return out.length ? out.join('\n') + (newline ? '\n' : '') : '';
}

/**
 * Build the final content of every picked file.
 * One source per file is copied exactly. Several sources are combined with a three-way merge
 * against the common base; overlapping edits come back as conflicts, never as a silent choice.
 *
 * @param picks {{path:string, sources:{universe:string, sha:string, name:string, hunks:'all'|number[]}[], resolution?:string}[]}
 */
export async function compose(hub, base, picks, scratch) {
  const files = [];
  for (const pick of picks) {
    if (typeof pick.resolution === 'string') { files.push({ path: pick.path, status: 'resolved', content: Buffer.from(pick.resolution) }); continue; }
    const baseBuf = await showFile(hub, base, pick.path);
    const versions = [];
    for (const s of pick.sources) {
      if (s.hunks === 'all') versions.push({ ...s, content: await showFile(hub, s.sha, pick.path) });
      else {
        const [f] = await diffFiles(hub, base, s.sha, [pick.path]);
        const chosen = (f?.hunks ?? []).filter((_, i) => s.hunks.includes(i));
        versions.push({ ...s, content: Buffer.from(applyHunks(baseBuf?.toString() ?? '', chosen)) });
      }
    }
    const distinct = versions.filter((v, i) => versions.findIndex((w) => (w.content ?? 'gone').toString() === (v.content ?? 'gone').toString()) === i);
    if (distinct.length === 1) { files.push({ path: pick.path, status: distinct[0].content ? 'clean' : 'deleted', content: distinct[0].content }); continue; }
    if (distinct.some((v) => !v.content || v.content.includes(0))) {
      files.push({ path: pick.path, status: 'conflict', content: null, reason: 'These versions delete the file or are binary, so they cannot be combined. Keep one source.' });
      continue;
    }
    const dir = mkdtempSync(path.join(scratch, 'merge-'));
    try {
      let merged = distinct[0].content;
      let conflicts = 0;
      for (const next of distinct.slice(1)) {
        writeFileSync(path.join(dir, 'ours'), merged);
        writeFileSync(path.join(dir, 'base'), baseBuf ?? '');
        writeFileSync(path.join(dir, 'theirs'), next.content);
        const r = await git(dir, ['merge-file', '-p', '-L', distinct[0].name, '-L', 'base', '-L', next.name, 'ours', 'base', 'theirs'], { allowFail: true, raw: true });
        if (r.code < 0 || r.code > 127) throw new Error(r.stderr);
        conflicts += r.code;
        merged = r.stdout;
      }
      files.push({ path: pick.path, status: conflicts ? 'conflict' : 'merged', conflicts, content: merged, reason: conflicts ? 'Two sources changed the same lines.' : undefined });
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }
  return files;
}
