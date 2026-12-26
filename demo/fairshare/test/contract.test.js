import assert from 'node:assert/strict';
import test from 'node:test';
import { settle } from '../src/settle.js';

const owed = (people, expenses, paid) => {
  const b = Object.fromEntries(people.map((p) => [p, 0]));
  for (const e of expenses) { b[e.payer] += e.cents; for (const p of e.among) b[p] -= e.cents / e.among.length; }
  for (const p of paid) { b[p.from] += p.cents; b[p.to] -= p.cents; }
  return b;
};

test('two people split one bill', () => {
  assert.deepEqual(settle(['Ana', 'Ben'], [{ payer: 'Ana', cents: 5000, among: ['Ana', 'Ben'] }]), [{ from: 'Ben', to: 'Ana', cents: 2500 }]);
});
test('nobody pays when everyone is even', () => {
  const both = ['Ana', 'Ben'];
  assert.deepEqual(settle(both, [{ payer: 'Ana', cents: 900, among: both }, { payer: 'Ben', cents: 900, among: both }]), []);
});
test('people who took no part owe nothing', () => {
  const paid = settle(['Ana', 'Ben', 'Chloe'], [{ payer: 'Ana', cents: 4000, among: ['Ana', 'Ben'] }]);
  assert.ok(paid.length === 1 && paid.every((p) => p.from !== 'Chloe' && p.to !== 'Chloe'));
});
test('after the payments nobody owes anything', () => {
  const people = ['Ana', 'Ben', 'Chloe', 'Dev'];
  const expenses = [{ payer: 'Ana', cents: 12000, among: people }, { payer: 'Ben', cents: 6000, among: ['Ben', 'Chloe'] }];
  assert.deepEqual(owed(people, expenses, settle(people, expenses)), { Ana: 0, Ben: 0, Chloe: 0, Dev: 0 });
});
