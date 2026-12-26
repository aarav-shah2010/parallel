const KINDS = [
  ['fix', /\b(fix|bug|broken|crash|error|regression|fail)/i],
  ['performance', /\b(fast|slow|speed|perf|optimi[sz]|latency|memory)/i],
  ['refactor', /\b(refactor|clean|restructure|migrate|rename|simplify)/i],
  ['interface', /\b(ui|page|design|button|layout|screen|interface|visual)\b/i],
];
export const goalKind = (goal) => KINDS.find(([, re]) => re.test(goal))?.[0] ?? 'feature';

/**
 * What past missions taught us. Each stance has a Beta posterior over "its work ended up in the
 * approved result", per kind of goal, shrunk toward its record on all goals. With little data it
 * stays close to neutral, so one lucky mission cannot take over future ones.
 */
export function createMemory(store) {
  const posterior = (stance, kind) => {
    const rows = store.outcomes().filter((o) => o.stance === stance);
    const sum = (rs) => rs.reduce((s, r) => ({ a: s.a + r.reward, b: s.b + 1 - r.reward }), { a: 0, b: 0 });
    const all = sum(rows);
    const here = sum(rows.filter((r) => r.kind === kind));
    const a = 2 + 0.3 * all.a + 0.7 * here.a;
    const b = 2 + 0.3 * all.b + 0.7 * here.b;
    return { mean: a / (a + b), sd: Math.sqrt((a * b) / ((a + b) ** 2 * (a + b + 1))), n: rows.length };
  };
  return {
    posterior,
    prior: (goal) => (stance) => posterior(stance, goalKind(goal)),
    /** `share` maps each stance to the share of approved lines that came from it. */
    learn({ mission, goal, universes }) {
      const top = Math.max(...universes.map((u) => u.share), 1e-9);
      for (const u of universes) {
        if (!u.stance) continue;
        const reward = u.share > 0 ? 0.5 + 0.5 * (u.share / top) : 0;
        store.q.addOutcome.run(Date.now(), mission, goal, goalKind(goal), u.stance, reward, u.note ?? '');
      }
    },
    /** Past missions with similar wording, best match first. */
    recall(goal, missions, limit = 5) {
      const words = (s) => new Set((s.toLowerCase().match(/[a-z]{4,}/g) ?? []));
      const g = words(goal);
      return missions.map((m) => {
        const w = words(m.goal);
        const hit = [...g].filter((x) => w.has(x)).length;
        return { mission: m, similarity: hit / Math.max(1, new Set([...g, ...w]).size) };
      }).filter((x) => x.similarity > 0.12).sort((a, b) => b.similarity - a.similarity).slice(0, limit);
    },
  };
}
