import { createHash } from 'node:crypto';
import path from 'node:path';
import { literal } from '../probe/wire.js';
import { compare, lookAt } from './disagreement.js';

/**
 * Turn everything that splits the solutions into questions for a person. A question comes from an
 * example that PARALLEL found by itself, from tests the universes wrote, or from both when they
 * split the solutions the same way.
 */
const sign = (level, o) => createHash('sha1').update(`${level}:${lookAt(level, o)}`).digest('hex').slice(0, 10);

/** Give findings names that depend on what they say, so an answer survives a second exam. */
export const label = (found) => found.map((q) => ({
  ...q, id: `q${createHash('sha1').update(JSON.stringify([q.call, q.level, q.input])).digest('hex').slice(0, 10)}`,
  options: q.options.map((o) => ({ ...o, key: sign(q.level, o.outcome) })),
}));

export const functionName = (call) => { const [file, name] = call.split('#'); return !name || name === 'default' ? path.basename(file).replace(/\.[^.]+$/, '') : name; };
export function says(q, outcome) {
  const fn = functionName(q.call);
  if (!('value' in outcome)) return outcome.threw ? `${fn} refuses this input` : `${fn} never finishes on this input`;
  if (q.level === 'refuse') return `${fn} accepts this input`;
  if (q.level === 'count') { const n = (outcome.value.v ?? outcome.value).length; return `${fn} returns ${n} ${n === 1 ? 'item' : 'items'}`; }
  return `${fn} returns ${literal(outcome.value)}`.slice(0, 120);
}

/** One claim per answer, so rulings, grafting and verification treat examples and tests alike. */
export function claimsOf(questions, universes) {
  return questions.flatMap((q) => {
    const present = new Set(q.options.flatMap((o) => o.universes));
    const results = (yes) => Object.fromEntries(universes.map((u) => [u, present.has(u) ? yes.includes(u) : null]));
    return [
      ...q.options.map((o) => ({ id: `${q.id}:${o.key}`, author: null, question: q.id, key: o.key, name: says(q, o.outcome), results: results(o.universes) })),
      { id: `${q.id}:none`, author: null, question: q.id, key: 'none', name: `${functionName(q.call)} does something else here`, results: results([]) },
    ];
  });
}
/** Does this outcome satisfy the answer a person gave? */
export const satisfies = (q, key, outcome) => {
  if (!outcome || outcome.missing) return false;
  const got = sign(q.level, outcome);
  return key === 'none' ? !q.options.some((o) => o.key === got) : got === key;
};

export function buildQuestions(contested, found, answers, universes) {
  const yes = (g) => universes.filter((u) => g.results[u] === true).join();
  const left = new Set(contested);
  const out = found.map((q) => {
    // Tests that split the solutions into the same camps are about the same behavior.
    const options = q.options.map((o) => { const g = [...left].find((x) => yes(x) === universes.filter((u) => o.universes.includes(u)).join()); if (g) left.delete(g); return { ...o, tests: g?.claims.map(({ id, name, author, file }) => ({ id, name, author, file })) ?? [] }; });
    // The smallest camp is the one that noticed something, so its test names the question best.
    const title = [...options].sort((a, b) => a.universes.length - b.universes.length).flatMap((o) => o.tests)[0]?.name ?? null;
    return { ...q, options, title, answer: answers[q.id] ?? null };
  });
  for (const g of left) {
    const id = `t${createHash('sha1').update(g.ids.join()).digest('hex').slice(0, 10)}`;
    out.push({ id, title: g.claims[0].name, minor: false, tests: g.claims.map(({ id: i, name, author, file }) => ({ id: i, name, author, file })), results: g.results, answer: g.ruling });
  }
  const order = ['refuse', 'count', 'value', 'order', undefined];
  const weight = (q) => { const sizes = q.options ? q.options.map((o) => o.universes.length) : [Object.values(q.results).filter((r) => r === true).length, Object.values(q.results).filter((r) => r === false).length]; const n = sizes.reduce((a, b) => a + b, 0) || 1; return 1 - sizes.reduce((s, x) => s + (x / n) ** 2, 0); };
  return out.map((q) => ({ ...q, tells: +weight(q).toFixed(3) })).sort((a, b) => a.minor - b.minor || b.tells - a.tells || order.indexOf(a.level) - order.indexOf(b.level));
}

/** The solutions that break none of the requirements a person has set so far. */
export const standing = (claims, rulings, universes) => universes.filter((u) => !claims.some((c) => rulings[c.id] === 'required' && c.results[u] === false));

/** What to ask next: the open question that best divides the solutions still standing. */
export function nextQuestion(questions, alive) {
  const divides = (q) => {
    const camps = (q.options ? q.options.map((o) => o.universes) : [true, false].map((v) => Object.keys(q.results).filter((u) => q.results[u] === v))).map((c) => c.filter((u) => alive.includes(u)).length);
    const n = camps.reduce((a, b) => a + b, 0) || 1;
    return 1 - camps.reduce((s, x) => s + (x / n) ** 2, 0);
  };
  return questions.filter((q) => !q.minor && !q.answer).map((q) => [q, divides(q)]).sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
}

/** The rulings that one answer implies, for the example and for every test tied to it. */
export function rulingsFor(q, choice) {
  const out = {};
  if (!q.options) { for (const t of q.tests) out[t.id] = choice === 'required' || choice === 'dismissed' ? choice : null; return out; }
  for (const o of q.options) {
    out[`${q.id}:${o.key}`] = choice == null ? null : o.key === choice ? 'required' : 'dismissed';
    for (const t of o.tests) out[t.id] = choice == null ? null : o.key === choice ? 'required' : 'dismissed';
  }
  out[`${q.id}:none`] = choice === 'none' ? 'required' : choice == null ? null : 'dismissed';
  return out;
}

/** Did combining code change what it does? Compares a result with what its sources did before. */
export function driftOf(corpus, outcomes) {
  const same = (a, b) => { const d = compare({ a, b }); return !d || d.level === 'order'; };
  const drift = { tried: 0, agreed: 0, changed: [], novel: [] };
  corpus.forEach((c, i) => {
    const got = outcomes[i]; const before = Object.values(c.outcomes).filter((o) => o && !o.missing);
    if (!got || got.missing || before.length < 2) return;
    drift.tried++;
    const unanimous = !compare(c.outcomes);
    if (unanimous) drift.agreed++;
    if (before.some((o) => same(o, got))) return;
    drift[unanimous ? 'changed' : 'novel'].push({ call: c.call, input: c.input, before: before[0], got });
  });
  const brief = (xs) => ({ count: xs.length, example: xs.sort((a, b) => JSON.stringify(a.input).length - JSON.stringify(b.input).length)[0] ?? null });
  return { tried: drift.tried, agreed: drift.agreed, changed: brief(drift.changed), novel: brief(drift.novel) };
}

/** Write the answers down as ordinary tests, so the project keeps them after PARALLEL is gone. */
export function decisionTests(questions, { file, esm, universes }) {
  const kept = questions.filter((q) => q.options && q.answer && !['either', 'none'].includes(q.answer) && q.call.includes('#') && !JSON.stringify(q.input).includes('"$":"object"'));
  if (!kept.length) return null;
  const names = new Map(); const imports = [];
  for (const call of new Set(kept.map((q) => q.call))) {
    const [mod, name] = call.split('#');
    let from = path.posix.relative(path.posix.dirname(file), mod); if (!from.startsWith('.')) from = `./${from}`;
    let as = functionName(call).replace(/[^\w$]/g, '_'); while ([...names.values()].includes(as)) as += '2';
    names.set(call, as);
    imports.push(esm ? `import ${name === 'default' ? as : `{ ${name}${as === name ? '' : ` as ${as}`} }`} from '${from}';` : name === 'default' ? `const ${as} = require('${from}');` : `const { ${name}${as === name ? '' : `: ${as}`} } = require('${from}');`);
  }
  let sorting = false; let count = 0;
  const body = kept.map((q) => {
    const o = q.options.find((x) => x.key === q.answer);
    if (!o) return null;
    const run = `${names.get(q.call)}(${q.input.map(literal).join(', ')})`;
    const title = `${says(q, o.outcome)} (example ${++count})`.replaceAll('\\', '\\\\').replaceAll("'", "\\'").replaceAll('\n', ' ');
    let check;
    if (!('value' in o.outcome)) { if (!o.outcome.threw) return null; check = `await assert.rejects(async () => ${run});`; } else if (q.level === 'refuse') check = `await assert.doesNotReject(async () => ${run});`;
    else if (q.level === 'count') check = `assert.equal([...await ${run}].length, ${(o.outcome.value.v ?? o.outcome.value).length});`;
    else if (q.level === 'order') check = `assert.deepEqual(await ${run}, ${literal(o.outcome.value)});`;
    else if (Array.isArray(o.outcome.value)) { sorting = true; check = `assert.deepEqual(sorted(await ${run}), sorted(${literal(o.outcome.value)}));`; } else check = `assert.deepEqual(await ${run}, ${literal(o.outcome.value)});`;
    return `test('${title}', async () => {\n  ${check}\n});`;
  }).filter(Boolean);
  if (!body.length) return null;
  return [
    `// Examples on which ${universes} independent solutions disagreed. A person chose the right answer to each.`,
    esm ? "import assert from 'node:assert/strict';\nimport test from 'node:test';" : "const assert = require('node:assert/strict');\nconst test = require('node:test');",
    ...imports, '',
    ...(sorting ? ['const text = (x) => JSON.stringify(x);\nconst sorted = (xs) => [...xs].sort((a, b) => (text(a) < text(b) ? -1 : 1)); // order does not matter\n'] : []),
    body.join('\n\n'), '',
  ].join('\n');
}
