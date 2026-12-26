import assert from 'node:assert/strict';
import test from 'node:test';
import { settle } from '../src/settle.js';

const people = ['Ana', 'Ben', 'Chloe', 'Dev'];
const repaid = (cents) => settle(people, [{ payer: 'Ana', cents, among: ['Ben', 'Chloe', 'Dev'] }]).reduce((sum, p) => sum + p.cents, 0);

test('a three way split of 25.00 loses nothing', () => assert.equal(repaid(2500), 2500));
test('a three way split of 40.00 loses nothing', () => assert.equal(repaid(4000), 4000));
