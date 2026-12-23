import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
function cli(...args) {
  return spawnSync(process.execPath, ['dist/cli.js', ...args], { encoding: 'utf8' });
}
function json(...args) {
  const r = cli(...args, '--format', 'json');
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
}
const fixture = ['--fixture', 'fixtures/market.json'];
const pair = ['--exchange', 'binance', '--symbol', 'ETH', '--base-qty', '0.04', ...fixture];
test('all five commands run offline and status and cancel target the journal', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'basis-cli-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const journal = ['--journal', join(dir, 'journal')];
  assert.match(cli('--help').stdout, /dry-run/);
  const r = json(
    'scan',
    ...fixture,
    '--exchanges',
    'binance,htx',
    '--symbols',
    'ETH',
    '--sort',
    'funding-apr',
    '--spot-fee-bps',
    'binance=3',
  );
  assert.equal(r.opportunities[0].roundTripFeeBps, '16');
  assert.equal(r.skipped[0].exchange, 'htx');
  assert.equal(json('plan', ...pair, '--unwind').perp.reduceOnly, true);
  assert.equal(json('execute', ...pair, ...journal, '--hedge-id', 'demo').live, false);
  assert.equal(json('status', ...journal).hedges[0].state, 'hedged');
  assert.deepEqual(json('cancel', ...journal, '--hedge-id', 'demo').targets, []);
  assert.equal(cli('execute', ...pair, ...journal, '--hedge-id', 'demo', '--live').status, 1);
  assert.equal(cli('plan', ...pair, '--max-delta-mismatch-bp', '1').status, 1);
  assert.equal(cli('scan', ...fixture, '--exchange', 'htx').status, 2);
});
