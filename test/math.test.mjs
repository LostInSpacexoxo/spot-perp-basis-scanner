import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { computeBasisMetrics, planHedgedCarry } from '../dist/math.js';
const snapshot = () => JSON.parse(readFileSync(new URL('../fixtures/market.json', import.meta.url)))[0];

test('carry uses native intervals, round-trip fees and a finite convergence horizon', () => {
  const s = snapshot();
  const m = computeBasisMetrics(s, { holdingDays: '10' });
  assert.equal(m.entryBasisBps, '20');
  assert.equal(m.roundTripFeeBps, '30');
  assert.equal(m.fundingApr, '10.95');
  assert.equal(m.netCarryApr, '7.3');
  assert.match(m.breakevenDays, /^3\.33/);
  s.intervalHours = '4';
  assert.equal(computeBasisMetrics(s).fundingRate8h, '0.0002');
  s.fundingRate = '-0.0001';
  assert.equal(computeBasisMetrics(s).breakevenDays, null);
  assert.equal(computeBasisMetrics(s, { spotFeeBps: '0', perpFeeBps: '0' }).breakevenDays, '0');
});
test('both legs round down on a common base grid and stay inside protection', () => {
  const s = snapshot();
  Object.assign(s.perp.rules, { step: '1', multiplier: '0.003', minSize: '1' });
  const p = planHedgedCarry(s, { targetNotional: '100' });
  assert.equal(p.spot.baseQuantity, '0.048');
  assert.equal(p.perp.quantity, '16');
  assert.equal(p.deltaMismatchBps, '0');
  assert.equal(p.spot.price, '2002');
  assert.equal(p.perp.price, '2002');
  const u = planHedgedCarry(s, { baseQuantity: '0.048', unwind: true });
  assert.equal(u.spot.side, 'sell');
  assert.equal(u.perp.reduceOnly, true);
  for (const options of [{ minBasisBps: '21' }, { minApr: '100' }, { protectionBps: '10000' }])
    assert.throws(() => planHedgedCarry(s, { targetNotional: '100', ...options }));
  assert.throws(() => planHedgedCarry(s, { baseQuantity: '0.0001' }), /minimum/);
  assert.throws(() => planHedgedCarry(s, { baseQuantity: '10' }), /depth/);
});
test('non-divisible grids accept only a mismatch inside cap', () => {
  const s = snapshot();
  s.spot.rules.step = '0.013';
  s.perp.rules.step = '0.012';
  assert.throws(() => planHedgedCarry(s, { baseQuantity: '0.025' }), /mismatch/);
  assert.equal(
    planHedgedCarry(s, { baseQuantity: '0.025', maxDeltaMismatchBps: '800' }).perp.quantity,
    '0.012',
  );
});

test('lot matching minimizes relative delta across both bounded grids', () => {
  const s = snapshot();
  const cap = 35;
  for (let a = 1; a <= 9; a++)
    for (let b = 1; b <= 9; b++) {
      s.spot.rules.step = String(a);
      s.perp.rules.step = String(b);
      for (const m of ['spot', 'perp']) for (const side of ['bids', 'asks']) s[m].book[side][0][1] = '100';
      const p = planHedgedCarry(s, { baseQuantity: String(cap), maxDeltaMismatchBps: '10000' });
      let best = 1;
      for (let i = a; i <= cap; i += a)
        for (let j = b; j <= cap; j += b) best = Math.min(best, Math.abs(i - j) / Math.max(i, j));
      assert.ok(Math.abs(Number(p.deltaMismatchBps) - best * 10000) < 1e-10);
    }
});
test('entry guards use worst executable prices and unwind reports the direction of cash flow', () => {
  const s = snapshot();
  assert.throws(() => planHedgedCarry(s, { baseQuantity: '0.04', minBasisBps: '1' }), /protected/);
  const p = planHedgedCarry(s, { baseQuantity: '0.04', unwind: true });
  assert.ok(Number(p.executionBasisBps) < 0);
  assert.equal(p.entryBasisBps, '20');
});
