/**
 * Parse TAP (nested subtests included) into leaf results. Falls back to common summary lines so
 * other runners still produce counts, and to the exit code when nothing is recognized.
 */
export function parseTap(output) {
  const open = [];
  const results = [];
  const childCount = new Map();
  for (const line of output.split('\n')) {
    const sub = line.match(/^(\s*)# Subtest: (.*)$/);
    if (sub) {
      const depth = sub[1].length / 4;
      open.length = depth;
      open[depth] = sub[2];
      childCount.set(depth, 0);
      continue;
    }
    const m = line.match(/^(\s*)(not ok|ok)\b\s*\d*\s*(?:- )?(.*?)(?:\s+#\s*(SKIP|TODO|time).*)?$/i);
    if (!m) continue;
    const depth = m[1].length / 4;
    const hasChildren = results.some((r) => r.depth === depth + 1 && r.parentOpen);
    results.forEach((r) => { if (r.depth === depth + 1) r.parentOpen = false; });
    if (hasChildren) { results.push({ depth, parentOpen: true, group: true }); continue; }
    if (/SKIP|TODO/i.test(m[4] ?? '')) { results.push({ depth, parentOpen: true, group: true }); continue; }
    results.push({ depth, parentOpen: true, name: [...open.slice(0, depth), m[3]].filter(Boolean).join(' > '), ok: m[2] === 'ok' });
  }
  return results.filter((r) => !r.group).map(({ name, ok }) => ({ name, ok }));
}

export function summarize(output, exitCode) {
  const tests = /^TAP version/m.test(output) || /^\s*(not )?ok \d+/m.test(output) ? parseTap(output) : [];
  if (tests.length) return { passed: tests.filter((t) => t.ok).length, total: tests.length, tests };
  const num = (re) => Number(output.match(re)?.[1] ?? 0);
  const passed = num(/(\d+) pass(?:ed|ing)/i);
  const failed = num(/(\d+) fail(?:ed|ing|ures?)/i);
  if (passed + failed) return { passed, total: passed + failed, tests: [] };
  return { passed: exitCode === 0 ? 1 : 0, total: 1, tests: [] };
}
