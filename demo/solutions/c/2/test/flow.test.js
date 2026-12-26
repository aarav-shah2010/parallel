import assert from 'node:assert/strict';
import test from 'node:test';
import { settle } from '../src/settle.js';

const all = ['Ana', 'Ben', 'Chloe', 'Dev'];
const paid = settle(all, [
  { payer: 'Ana', cents: 8000, among: all }, { payer: 'Dev', cents: 4400, among: ['Ben', 'Dev'] }, { payer: 'Ben', cents: 1200, among: all },
]);

test('nobody pays themself', () => assert.ok(paid.every((p) => p.from !== p.to)));
test('every payment is a positive number of whole cents', () => assert.ok(paid.every((p) => Number.isInteger(p.cents) && p.cents > 0)));
