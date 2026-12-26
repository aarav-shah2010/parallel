import assert from 'node:assert/strict';
import test from 'node:test';
import { settle } from '../src/settle.js';

test('skips payments under one euro', () => {
  assert.deepEqual(settle(['Ana', 'Ben'], [{ payer: 'Ana', cents: 90, among: ['Ana', 'Ben'] }]), []);
});
test('settles a normal dinner', () => {
  assert.deepEqual(settle(['Ana', 'Ben'], [{ payer: 'Ben', cents: 3200, among: ['Ana', 'Ben'] }]), [{ from: 'Ana', to: 'Ben', cents: 1600 }]);
});
