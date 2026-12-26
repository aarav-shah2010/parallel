import assert from 'node:assert/strict';
import test from 'node:test';
import { settle } from '../src/settle.js';

const two = ['Ana', 'Ben'];

test('rejects a payer who is not on the trip', () => {
  assert.throws(() => settle(two, [{ what: 'Taxi', payer: 'Zoe', cents: 900, among: two }]), /Zoe/);
});
test('rejects an expense with a negative amount', () => {
  assert.throws(() => settle(two, [{ what: 'Taxi', payer: 'Ana', cents: -900, among: two }]), TypeError);
});
