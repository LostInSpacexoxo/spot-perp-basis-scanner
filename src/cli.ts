#!/usr/bin/env node
import { readFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { baseSymbol, createAdapters } from './adapters/index.js';
import { D, nonnegative, planHedgedCarry } from './math.js';
import { fetchMarket, scanMarkets, type Sort } from './scan.js';
import { cancelHedge, executeHedge } from './execution.js';
import { HedgeJournal } from './journal.js';
import {
  check,
  exchanges,
  safeMessage,
  ScannerError,
  type Adapter,
  type Adapters,
  type Exchange,
  type PlanOptions,
  type Snapshot,
} from './types.js';

const help = `spot-perp-basis-scanner 0.1.0

scan     [--exchanges bybit,okx] [--symbols BTC,ETH] [--sort net-apr|funding-apr|entry-basis]
plan     --exchange NAME --symbol BASE (--notional USD | --base-qty QTY) [--unwind]
execute  plan options + --hedge-id ID [--live] [--journal FILE]
status   [--journal FILE] [--live] [--max-daily-notional USD]
cancel   --hedge-id ID [--journal FILE] [--live]

Market commands accept --fixture FILE. All commands accept --format table|json.
Carry estimates: --holding-days 30 --spot-fee-bps BPS --perp-fee-bps BPS
Scan fees also accept venue=BPS,venue=BPS.
Planner: --protection-bps 10 --max-delta-mismatch-bps 50 --min-apr PCT --min-basis-bps BPS
Execution caps: --max-notional 100 --max-daily-notional 500 --max-open-hedges 3
                --allow-exchanges LIST --allow-symbols LIST
Execution and cancellation default to dry-run. Default journal: ./hedges.jsonl`;

const fees = ['holding-days', 'spot-fee-bps', 'perp-fee-bps'];
const sizing = [
  'exchange',
  'symbol',
  'notional',
  'base-qty',
  'unwind',
  'protection-bps',
  'max-delta-mismatch-bps',
  'min-apr',
  'min-basis-bps',
  'fixture',
  ...fees,
];
const commands: Record<string, string[]> = {
  scan: ['exchanges', 'symbols', 'exchange', 'symbol', 'sort', 'fixture', ...fees],
  plan: sizing,
  execute: [
    ...sizing,
    'hedge-id',
    'journal',
    'live',
    'max-notional',
    'max-daily-notional',
    'max-open-hedges',
    'allow-exchanges',
    'allow-symbols',
  ],
  status: ['live', 'journal', 'max-daily-notional'],
  cancel: ['live', 'journal', 'hedge-id'],
};
function exchange(value: string) {
  check(exchanges.includes(value as Exchange), 'Unknown exchange');
  return value as Exchange;
}
function list(value: string) {
  const values = value.split(',').map((s) => s.trim());
  check(values.every(Boolean), 'Empty list item');
  return values;
}
async function fixtureAdapters(path: string) {
  const snapshots: Snapshot[] = JSON.parse(await readFile(path, 'utf8'));
  check(Array.isArray(snapshots), 'Fixture must contain a snapshot array');
  return Object.fromEntries(
    exchanges.map((id): [Exchange, Adapter] => [
      id,
      {
        exchange: id,
        async fetch(symbol: string) {
          const row = snapshots.find((s) => s.exchange === id && s.symbol === symbol);
          check(row, 'Pair absent from fixture');
          return row;
        },
        broker() {
          throw new ScannerError('Fixture cannot submit orders');
        },
      },
    ]),
  ) as Adapters;
}
function table(rows: (string | number)[][]) {
  const strings = rows.map((r) => r.map(String));
  const widths = strings[0]!.map((_, i) => Math.max(...strings.map((r) => r[i]?.length ?? 0)));
  return strings
    .map((r) =>
      r
        .map((s, i) => s.padEnd(widths[i]!))
        .join('  ')
        .trimEnd(),
    )
    .join('\n');
}
async function main(args: string[]) {
  if (args.length === 0 || args.includes('--help') || args.includes('-h')) {
    console.log(help);
    return;
  }
  const [command, ...argv] = args;
  check(command && Object.hasOwn(commands, command), 'Unknown command. Use --help');
  const spec = Object.fromEntries(
    [...commands[command]!, 'format'].map((k) => [
      k,
      { type: ['unwind', 'live'].includes(k) ? ('boolean' as const) : ('string' as const) },
    ]),
  );
  let values;
  try {
    values = parseArgs({ args: argv, options: spec, strict: true, allowPositionals: false }).values;
  } catch {
    throw new ScannerError('Invalid command arguments. Use --help');
  }
  const arg = (key: string) => (typeof values[key] === 'string' ? (values[key] as string) : undefined);
  const need = (key: string) => {
    const v = arg(key);
    check(v, 'Missing --' + key);
    return v;
  };
  const live = values.live === true,
    format = arg('format') ?? 'table';
  check(format === 'table' || format === 'json', 'Unknown output format');
  check(!(live && arg('fixture')), 'Live execution cannot use fixtures');
  const adapters = arg('fixture') ? await fixtureAdapters(need('fixture')) : createAdapters();
  const journal = new HedgeJournal(arg('journal'));
  const emit = (value: unknown, render: () => string) =>
    console.log(format === 'json' ? JSON.stringify(value, null, 2) : render());
  if (command === 'scan') {
    const venueFees: Partial<Record<Exchange, PlanOptions>> = {};
    const defaults: PlanOptions = { holdingDays: arg('holding-days') };
    for (const [key, flag] of [
      ['spotFeeBps', 'spot-fee-bps'],
      ['perpFeeBps', 'perp-fee-bps'],
    ] as const) {
      const raw = arg(flag);
      if (raw?.includes('='))
        for (const item of list(raw)) {
          const [id, bps, ...extra] = item.split('=');
          check(id && bps && !extra.length, 'Expected venue=BPS fee list');
          const venue = exchange(id);
          (venueFees[venue] ??= {})[key] = nonnegative(bps).toFixed();
        }
      else if (raw !== undefined) defaults[key] = nonnegative(raw).toFixed();
    }
    const result = await scanMarkets({
      adapters,
      ...defaults,
      fees: venueFees,
      sort: arg('sort') as Sort | undefined,
      exchanges:
        arg('exchanges') || arg('exchange')
          ? list((arg('exchanges') ?? arg('exchange'))!).map(exchange)
          : exchanges,
      symbols: list(arg('symbols') ?? arg('symbol') ?? 'BTC'),
    });
    const fixed = (s: string) => new D(s).toFixed(2);
    emit(result, () =>
      [
        table([
          ['Exchange', 'Base', 'Entry bps', 'Funding APR %', 'Net APR %', 'Break-even days'],
          ...result.opportunities.map((r) => [
            r.exchange,
            r.symbol,
            fixed(r.entryBasisBps),
            fixed(r.fundingApr),
            fixed(r.netCarryApr),
            r.breakevenDays ? fixed(r.breakevenDays) : 'never',
          ]),
        ]),
        ...result.skipped.map((r) => 'Skipped ' + r.exchange + '/' + r.symbol + ' — ' + r.reason),
      ].join('\n'),
    );
    if (!result.opportunities.length) process.exitCode = 2;
    return;
  }
  if (command === 'status') {
    const s = await journal.status(live, arg('max-daily-notional'));
    emit(s, () =>
      [
        s.mode +
          ' | ' +
          s.utcDay +
          ' UTC | remaining ' +
          s.remainingDailyNotional +
          ' USD | open ' +
          s.openHedges,
        table([
          ['Hedge ID', 'Exchange', 'Base', 'State', 'Spot', 'Perp', 'Filled delta bps'],
          ...s.hedges.map((r) => [
            r.hedgeId,
            r.plan.exchange,
            r.plan.symbol,
            r.state === 'hedged' && !r.open ? 'closed' : r.state,
            r.spot.state,
            r.perp.state,
            r.filledDeltaMismatchBps ?? 'unknown',
          ]),
        ]),
      ].join('\n'),
    );
    return;
  }
  if (command === 'cancel') {
    const r = await cancelHedge({ journal, live, adapters, hedgeId: need('hedge-id') });
    emit(
      r,
      () =>
        r.mode +
        ' ' +
        r.hedge.hedgeId +
        ' | cancel targets ' +
        (r.targets.map((m) => m + ' ' + (r.hedge[m].cancellation ?? 'preview')).join(', ') || 'none'),
    );
    if (r.targets.some((m) => r.hedge[m].cancellation === 'uncertain')) process.exitCode = 2;
    return;
  }
  const id = exchange(need('exchange')),
    symbol = baseSymbol(need('symbol'));
  const options = {
    targetNotional: arg('notional'),
    baseQuantity: arg('base-qty'),
    unwind: values.unwind === true,
    minApr: arg('min-apr'),
    minBasisBps: arg('min-basis-bps'),
    maxDeltaMismatchBps: arg('max-delta-mismatch-bps'),
    protectionBps: arg('protection-bps'),
    spotFeeBps: arg('spot-fee-bps'),
    perpFeeBps: arg('perp-fee-bps'),
    holdingDays: arg('holding-days'),
  };
  if (command === 'execute') {
    const r = await executeHedge({
      journal,
      adapter: adapters[id],
      symbol,
      live,
      hedgeId: need('hedge-id'),
      ...options,
      maxNotional: arg('max-notional'),
      maxDailyNotional: arg('max-daily-notional'),
      maxOpenHedges: arg('max-open-hedges') === undefined ? undefined : Number(need('max-open-hedges')),
      allowSymbols: arg('allow-symbols')?.split(',').map(baseSymbol),
      allowExchanges: arg('allow-exchanges')?.split(',').map(exchange),
    });
    emit(r, () =>
      [r.live ? 'live' : 'dry-run', r.hedgeId, r.state, 'spot ' + r.spot.state, 'perp ' + r.perp.state].join(
        ' | ',
      ),
    );
    if (r.state === 'reconciliation-required') process.exitCode = 2;
    return;
  }
  const p = planHedgedCarry(await fetchMarket(id, symbol, adapters), options);
  emit(p, () =>
    [
      id +
        ' ' +
        symbol +
        ' | delta ' +
        p.deltaMismatchBps +
        ' bps | net APR ' +
        new D(p.netCarryApr).toFixed(2) +
        '%',
      table([
        ['Leg', 'Side', 'Instrument', 'Quantity', 'Base', 'IOC limit', 'Reduce only'],
        ...[p.spot, p.perp].map((l) => [
          l.market,
          l.side,
          l.instrument,
          l.quantity,
          l.baseQuantity,
          l.price,
          String(l.reduceOnly),
        ]),
      ]),
      'Fees ' +
        p.estimatedFees +
        ' | funding/day ' +
        p.expectedFundingPerDay +
        ' | break-even days ' +
        (p.breakevenDays === null ? 'never' : new D(p.breakevenDays).toFixed(2)),
    ].join('\n'),
  );
}
main(process.argv.slice(2)).catch((e) => {
  console.error(safeMessage(e, 'Command failed. Check inputs and journal access'));
  process.exitCode = 1;
});
