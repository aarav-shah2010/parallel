import fs from 'node:fs';
export const mean = (xs) => xs.reduce((a, b) => a + b, 0) / (xs.length || 1);
/** Mean of paired differences with a 95% interval. Both arms saw exactly the same random cases. */
export function paired(a, b) {
  const d = a.map((x, i) => x - b[i]); const m = mean(d);
  const half = 1.96 * Math.sqrt(mean(d.map((x) => (x - m) ** 2)) / d.length);
  return { diff: m, low: m - half, high: m + half, verdict: m - half > 0 ? 'better' : m + half < 0 ? 'worse' : 'no clear difference' };
}
export const pct = (x) => `${(100 * x).toFixed(1)}%`;
export const points = (p) => `${p.diff >= 0 ? '+' : ''}${(100 * p.diff).toFixed(1)} points (${(100 * p.low).toFixed(1)} to ${(100 * p.high).toFixed(1)}), ${p.verdict}`;
export function table(head, rows) {
  const all = [head, ...rows].map((r) => r.map(String)); const w = head.map((_, i) => Math.max(...all.map((r) => r[i].length)));
  const line = (r) => `| ${r.map((c, i) => c.padEnd(w[i])).join(' | ')} |`;
  return [line(all[0]), `| ${w.map((n) => '-'.repeat(n)).join(' | ')} |`, ...all.slice(1).map(line)].join('\n');
}
export const save = (name, data) => fs.writeFileSync(new URL(`results/${name}.json`, import.meta.url), `${JSON.stringify(data, null, 1)}\n`);
