import assert from 'node:assert/strict';
import test from 'node:test';
import { settle } from '../src/settle.js';

/** Build expenses that leave each person with exactly the given balance. */
const from = (balance) => {
  const owed = Object.entries(balance).filter(([, c]) => c > 0);
  const owes = Object.entries(balance).filter(([, c]) => c < 0).map(([n, c]) => [n, -c]);
  const out = [];
  for (const [payer, c] of owed) {
    let left = c;
    while (left) { const d = owes.find(([, x]) => x > 0); const cents = Math.min(left, d[1]); out.push({ payer, cents, among: [d[0]] }); d[1] -= cents; left -= cents; }
  }
  return [Object.keys(balance), out];
};

test('uses the fewest payments that settle everyone', () => {
  // Ana+Ben and Chloe+Dev+Emi each cancel out, so three payments are enough.
  assert.equal(settle(...from({ Ana: 500, Ben: -500, Chloe: 700, Dev: -300, Emi: -400 })).length, 3);
  // Matching the largest debt to the largest credit needs five here. Four are enough.
  assert.equal(settle(...from({ A: 900, B: 600, C: 200, D: -800, E: -500, F: -400 })).length, 4);
});
test('hundreds of random trips settle to the cent', () => {
  let seed = 7;
  const next = (n) => (seed = (seed * 48271) % 2147483647) % n;
  const people = ['A', 'B', 'C', 'D', 'E'];
  for (let i = 0; i < 300; i++) {
    const expenses = Array.from({ length: 1 + next(6) }, () => ({ payer: people[next(5)], cents: 1 + next(9999), among: people.slice(0, 2 + next(4)) }));
    const paid = settle(people, expenses);
    const spent = Object.fromEntries(people.map((p) => [p, 0]));
    for (const e of expenses) { spent[e.payer] += e.cents; for (const p of e.among) spent[p] -= e.cents / e.among.length; }
    for (const p of paid) { spent[p.from] += p.cents; spent[p.to] -= p.cents; }
    for (const p of people) assert.ok(Math.abs(spent[p]) < expenses.length, `${p} is off by ${spent[p]} cents`);
    assert.ok(Math.abs(people.reduce((s, p) => s + spent[p], 0)) < 1e-6);
  }
});
