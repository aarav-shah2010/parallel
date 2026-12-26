import { createHash } from 'node:crypto';

const K = 5;
const WINDOW = 4;

/** Winnowed fingerprints (Schleimer et al., 2003) of the lines a universe added. */
export function fingerprint(diffText) {
  const added = diffText.split('\n').filter((l) => l.startsWith('+') && !l.startsWith('+++')).map((l) => l.slice(1)).join('\n');
  const tokens = added.match(/[A-Za-z_$][\w$]*|\d+(?:\.\d+)?|[^\s\w]/g) ?? [];
  const hashes = [];
  for (let i = 0; i + K <= tokens.length; i++) {
    hashes.push(createHash('md5').update(tokens.slice(i, i + K).join(' ')).digest().readUInt32BE(0));
  }
  const prints = new Set();
  for (let i = 0; i < Math.max(1, hashes.length - WINDOW + 1); i++) {
    const w = hashes.slice(i, i + WINDOW);
    if (w.length) prints.add(Math.min(...w));
  }
  return { prints, tokens: tokens.length };
}

/** Share of the smaller change that also appears in the larger one, from 0 to 1. */
export function overlap(a, b) {
  const [s, l] = a.prints.size <= b.prints.size ? [a.prints, b.prints] : [b.prints, a.prints];
  if (s.size < 8) return 0; // too little code to say anything
  let hit = 0;
  for (const h of s) if (l.has(h)) hit++;
  return hit / s.size;
}

export function overlapMatrix(items) {
  return items.map((a) => items.map((b) => (a === b ? 1 : overlap(a, b))));
}

/** Pairs that look like the same work, most similar first. */
export function findDuplicates(ids, matrix, threshold = 0.8) {
  const out = [];
  for (let i = 0; i < ids.length; i++) for (let j = i + 1; j < ids.length; j++) if (matrix[i][j] >= threshold) out.push({ a: ids[i], b: ids[j], overlap: +matrix[i][j].toFixed(2) });
  return out.sort((x, y) => y.overlap - x.overlap);
}
