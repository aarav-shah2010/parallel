import assert from 'node:assert/strict';
import test from 'node:test';
import { settle } from '../src/settle.js';

const people = ['Ana', 'Ben', 'Chloe', 'Dev'];
const repaid = (cents) => settle(people, [{ payer: 'Ana', cents, among: ['Ben', 'Chloe', 'Dev'] }]).reduce((sum, p) => sum + p.cents, 0);

test('a 10.00 taxi split three ways is repaid in full', () => assert.equal(repaid(1000), 1000));
test('an odd bill is repaid to the last cent', () => assert.equal(repaid(2503), 2503));
