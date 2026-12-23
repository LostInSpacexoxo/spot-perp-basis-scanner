import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, appendFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { HedgeJournal, executeHedge, cancelHedge } from '../dist/index.js';
const snapshot = JSON.parse(await readFile(new URL('../fixtures/market.json', import.meta.url)))[0];
async function setup(t) {
  const dir = await mkdtemp(join(tmpdir(), 'basis-journal-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const journal = new HedgeJournal(join(dir, 'journal'));
  const calls = [];
  const broker = {
    async validate() {
      calls.push('validate');
    },
    async submit(l, id) {
      calls.push(['submit', l, id]);
      return { orderId: id, filledQuantity: l.quantity };
    },
    async cancel(l, id) {
      calls.push(['cancel', l, id]);
    },
  };
  const adapter = { exchange: 'binance', fetch: async () => snapshot, broker: () => broker };
  const options = { adapter, journal, symbol: 'ETH', hedgeId: 'first', baseQuantity: '0.04' };
  return { journal, calls, broker, adapter, options };
}
test('dry execution, duplicate requests and exact unwind update the journal without private calls', async (t) => {
  const { options, journal, calls } = await setup(t);
  const a = await executeHedge(options);
  assert.equal(a.state, 'hedged');
  await executeHedge(options);
  assert.equal((await journal.status()).openHedges, 1);
  assert.equal((await journal.status()).dailyNotional, '160.24');
  assert.equal((await journal.status(true)).dailyNotional, '0');
  await assert.rejects(executeHedge({ ...options, baseQuantity: '1' }), /different request/);
  const u = await executeHedge({ ...options, hedgeId: 'close', unwind: true, maxOpenHedges: 1 });
  assert.equal(u.state, 'unwound');
  assert.equal(u.closes, 'first');
  assert.equal((await journal.status()).openHedges, 0);
  assert.deepEqual(calls, []);
});
test('all hard caps reject before submission, concurrent clients share reservations', async (t) => {
  const { options, journal, calls } = await setup(t);
  for (const flags of [
    { maxNotional: '50' },
    { maxDailyNotional: '150' },
    { maxOpenHedges: 0 },
    { allowExchanges: [] },
    { allowSymbols: ['BTC'] },
  ]) {
    await assert.rejects(executeHedge({ ...options, ...flags }), /cap|allowlist/);
  }
  const both = await Promise.allSettled(
    ['a', 'b'].map((hedgeId) => executeHedge({ ...options, hedgeId, maxDailyNotional: '200' })),
  );
  assert.equal(both.filter((x) => x.status === 'fulfilled').length, 1);
  assert.equal((await journal.status()).remainingDailyNotional, '339.76');
  assert.deepEqual(calls, []);
});
test('live preflight precedes dispatch, partial fills block the second leg', async (t) => {
  const { options, broker, calls, journal } = await setup(t);
  const opts = { ...options, live: true };
  broker.validate = async () => {
    throw new Error('private response body');
  };
  await assert.rejects(executeHedge(opts), /validation failed/);
  assert.equal((await journal.status(true)).hedges.length, 0);
  broker.validate = async () => calls.push('validate');
  options.adapter.fetch = async () => {
    calls.push('fetch');
    return snapshot;
  };
  broker.submit = async (leg, id) => {
    calls.push(leg.market);
    const lines = await readFile(journal.path, 'utf8');
    assert.ok(lines.includes(id));
    return { orderId: id, filledQuantity: '0.01' };
  };
  const r = await executeHedge(opts);
  assert.deepEqual(calls, ['validate', 'fetch', 'spot']);
  assert.equal(r.state, 'reconciliation-required');
  assert.equal(r.perp.state, 'planned');
  assert.equal(r.filledDeltaMismatchBps, '10000');
  await executeHedge(opts);
  assert.equal(calls.length, 3);
});
test('ambiguous perp is never resubmitted and cancellation is scoped to its recorded ID', async (t) => {
  const { options, adapter, broker, journal, calls } = await setup(t);
  broker.submit = async (l, id) => {
    calls.push(l.market);
    if (l.market === 'perp') throw new Error('private response body');
    return { orderId: id, filledQuantity: l.quantity };
  };
  const opts = { ...options, live: true };
  const r = await executeHedge(opts);
  assert.equal(r.spot.state, 'filled');
  assert.equal(r.perp.state, 'unknown');
  assert.equal(r.filledDeltaMismatchBps, null);
  await executeHedge(opts);
  assert.deepEqual(calls, ['validate', 'spot', 'perp']);
  assert.ok(!(await readFile(journal.path, 'utf8')).includes('private response body'));
  const cancel = { journal, adapters: { binance: adapter }, hedgeId: r.hedgeId };
  assert.deepEqual((await cancelHedge(cancel)).targets, ['perp']);
  await cancelHedge({ ...cancel, live: true });
  assert.deepEqual(
    calls.at(-1),
    ['cancel', r.plan.perp, r.perp.clientId].map((x, i) => (i === 1 ? JSON.parse(JSON.stringify(x)) : x)),
  );
  assert.deepEqual((await cancelHedge({ ...cancel, live: true })).targets, []);
  assert.equal((await journal.status(true)).openHedges, 1);
});
test('a process crash releases the kernel lock and a torn tail cannot replay a dispatched leg', async (t) => {
  const { options, journal, calls } = await setup(t);
  const child = spawn(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `
    import { HedgeJournal, executeHedge } from './dist/index.js';
    const market = JSON.parse(process.env.MARKET);
    await executeHedge({
      adapter:{exchange:'binance',fetch:async()=>market,broker:()=>({validate:async()=>{},submit:async()=>process.exit(77)})},
      journal:new HedgeJournal(process.env.JOURNAL),symbol:'ETH',hedgeId:'first',baseQuantity:'0.04',live:true
    });
  `,
    ],
    { env: { ...process.env, JOURNAL: journal.path, MARKET: JSON.stringify(snapshot) } },
  );
  assert.equal((await once(child, 'exit'))[0], 77);
  await appendFile(journal.path, '{"v":1');
  const r = await executeHedge({ ...options, live: true });
  assert.equal(r.state, 'reconciliation-required');
  assert.equal(r.spot.state, 'submitting');
  assert.equal(r.perp.state, 'planned');
  assert.deepEqual(calls, []);
  await appendFile(journal.path, 'bad record\n');
  await assert.rejects(journal.status(), /corrupt/);
});
test('processes serialize read-check-reserve and never exceed the open cap', async (t) => {
  const { journal } = await setup(t);
  const run = (id) =>
    new Promise((resolve) => {
      const child = spawn(process.execPath, [
        'dist/cli.js',
        'execute',
        '--fixture',
        'fixtures/market.json',
        '--journal',
        journal.path,
        '--exchange',
        'binance',
        '--symbol',
        'ETH',
        '--base-qty',
        '0.04',
        '--max-open-hedges',
        '1',
        '--hedge-id',
        id,
      ]);
      child.once('close', resolve);
    });
  assert.deepEqual((await Promise.all([run('one'), run('two')])).sort(), [0, 1]);
  assert.equal((await journal.status()).openHedges, 1);
});

test('resume rechecks rules and dispatches only a pristine second leg', async (t) => {
  const { options, adapter, calls, journal } = await setup(t);
  const opts = { ...options, live: true };
  const first = await executeHedge(opts);
  const lines = (await readFile(journal.path, 'utf8')).trimEnd().split('\n');
  // Simulate process death after the first confirmed receipt was fsynced.
  await writeFile(journal.path, lines.slice(0, 3).join('\n') + '\n');
  calls.length = 0;
  adapter.fetch = async () => {
    const s = structuredClone(snapshot);
    s.perp.rules.tick = '1';
    s.perp.rules.multiplier = '0.001';
    return s;
  };
  await assert.rejects(executeHedge(opts), /Market changed/);
  assert.deepEqual(calls, ['validate']);
  adapter.fetch = async () => snapshot;
  const resumed = await executeHedge(opts);
  assert.equal(resumed.state, 'hedged');
  const submitted = calls.filter(Array.isArray);
  assert.equal(submitted.length, 1);
  assert.equal(submitted[0][1].market, 'perp');
  assert.equal(submitted[0][2], first.perp.clientId);
});
test('resuming a prior UTC day reserves the whole remaining pair before dispatch', async (t) => {
  const { options, journal, calls } = await setup(t);
  const opts = { ...options, live: true };
  await executeHedge(opts);
  const intent = JSON.parse((await readFile(journal.path, 'utf8')).split('\n')[0]);
  intent.event.record.spot.day = '2000-01-01';
  intent.event.record.perp.day = '2000-01-01';
  await writeFile(journal.path, JSON.stringify(intent) + '\n');
  calls.length = 0;
  await assert.rejects(executeHedge({ ...opts, maxDailyNotional: '100' }), /Daily notional/);
  assert.equal((await journal.status(true)).dailyNotional, '0');
  assert.deepEqual(calls, ['validate']);
});
