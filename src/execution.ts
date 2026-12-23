import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { generateNewOrderId } from 'binance';
import { baseSymbol } from './adapters/index.js';
import {
  complete,
  dailyUsage,
  describe,
  HedgeJournal,
  markets,
  openHedges,
  validHedgeId,
  type HedgeRecord,
} from './journal.js';
import { D, nonnegative, planHedgedCarry, type HedgePlan } from './math.js';
import {
  check,
  ScannerError,
  type Adapter,
  type Broker,
  type Exchange,
  type Market,
  type PlanOptions,
  type Receipt,
} from './types.js';

export interface RiskCaps {
  maxNotional?: string;
  maxDailyNotional?: string;
  maxOpenHedges?: number;
  allowExchanges?: readonly Exchange[];
  allowSymbols?: readonly string[];
}
export interface ExecutionOptions extends RiskCaps, PlanOptions {
  adapter: Adapter;
  symbol: string;
  hedgeId: string;
  live?: boolean;
  journal: HedgeJournal;
}
function clientId(exchange: Exchange, market: Market) {
  if (exchange === 'binance') return generateNewOrderId(market === 'spot' ? 'spot1' : 'usdm');
  if (exchange === 'kraken') return randomUUID();
  if (exchange === 'htx' && market === 'perp') return String(randomBytes(6).readUIntBE(0, 6) + 1);
  const hex = randomBytes(16).toString('hex');
  if (exchange === 'hyperliquid') return '0x' + hex;
  if (exchange === 'gateio') return 't-' + hex.slice(0, 24);
  return hex;
}
const day = () => new Date().toISOString().slice(0, 10);
async function authenticated(adapter: Adapter) {
  const broker = adapter.broker();
  try {
    await broker.validate();
  } catch {
    throw new ScannerError('Live credential or account validation failed');
  }
  return broker;
}
function matchingEntry(open: HedgeRecord[], plan: HedgePlan) {
  if (!plan.unwind) return;
  return open.find(
    (r) =>
      !r.plan.unwind &&
      complete(r) &&
      r.plan.exchange === plan.exchange &&
      r.plan.symbol === plan.symbol &&
      markets.every(
        (m) => r.plan[m].instrument === plan[m].instrument && r.plan[m].baseQuantity === plan[m].baseQuantity,
      ),
  );
}
function requestKey(o: ExecutionOptions, symbol: string) {
  const fields: (keyof PlanOptions)[] = [
    'targetNotional',
    'baseQuantity',
    'unwind',
    'protectionBps',
    'holdingDays',
    'spotFeeBps',
    'perpFeeBps',
    'minApr',
    'minBasisBps',
    'maxDeltaMismatchBps',
  ];
  return createHash('sha256')
    .update(JSON.stringify([o.adapter.exchange, symbol, ...fields.map((k) => o[k])]))
    .digest('hex');
}
export async function executeHedge(o: ExecutionOptions) {
  validHedgeId(o.hedgeId);
  check(o.live === undefined || typeof o.live === 'boolean', 'Invalid execution mode');
  const symbol = baseSymbol(o.symbol),
    live = o.live === true,
    key = requestKey(o, symbol);
  check(!o.allowExchanges || o.allowExchanges.includes(o.adapter.exchange), 'Exchange outside allowlist');
  check(!o.allowSymbols || o.allowSymbols.map(baseSymbol).includes(symbol), 'Symbol outside allowlist');
  return o.journal.transaction(async (tx) => {
    let r = tx.records.get(o.hedgeId);
    if (r) {
      check(r.live === live && r.request === key, 'Hedge ID belongs to a different request');
      if (complete(r) || markets.some((m) => ['submitting', 'unknown', 'partial'].includes(r![m].state)))
        return describe(r);
    }
    const broker = live ? await authenticated(o.adapter) : undefined;
    const snapshot = await o.adapter.fetch(symbol);
    check(snapshot.exchange === o.adapter.exchange && snapshot.symbol === symbol, 'Market identity changed');
    const plan = planHedgedCarry(snapshot, o);
    const perLeg = nonnegative(o.maxNotional ?? '100'),
      daily = nonnegative(o.maxDailyNotional ?? '500');
    const count = o.maxOpenHedges ?? 3;
    check(Number.isSafeInteger(count) && count >= 0, 'Invalid open hedge cap');
    check(
      markets.every((m) => perLeg.gte(plan[m].riskNotional)),
      'Per-leg notional exceeds cap',
    );
    const rows = [...tx.records.values()].filter((x) => x.live === live);
    const open = openHedges(rows);
    if (!r) {
      const closes = matchingEntry(open, plan)?.hedgeId;
      check(!closes || !rows.some((x) => x.closes === closes), 'Existing unwind requires reconciliation');
      check(closes || open.length < count, 'Open hedge cap exceeded');
      const today = day();
      check(
        dailyUsage(rows, today).plus(plan.spot.riskNotional).plus(plan.perp.riskNotional).lte(daily),
        'Daily notional cap exceeded',
      );
      const leg = (m: Market) => ({
        day: today,
        state: 'planned' as const,
        clientId: clientId(plan.exchange, m),
      });
      r = {
        hedgeId: o.hedgeId,
        live,
        createdAt: new Date().toISOString(),
        request: key,
        plan,
        closes,
        spot: leg('spot'),
        perp: leg('perp'),
      };
      await tx.append({ type: 'intent', record: r });
      rows.push(r);
    } else {
      check(r.closes || open.length <= count, 'Open hedge cap exceeded');
      // Only a leg without a durable dispatch marker can be resumed. Revalidate its entire order.
      for (const m of markets) {
        if (r[m].state === 'planned')
          check(
            JSON.stringify(plan[m]) === JSON.stringify(r.plan[m]),
            'Market changed since intent. Reconciliation required',
          );
      }
    }
    for (const market of markets) {
      if (r[market].state === 'filled') continue;
      const id = r.hedgeId,
        today = day(),
        l = r.plan[market];
      let required = dailyUsage(rows, today);
      for (const m of markets) {
        if (r[m].state === 'planned' && r[m].day !== today) required = required.plus(r.plan[m].riskNotional);
      }
      check(required.lte(daily), 'Daily notional cap exceeded');
      await tx.append({ type: 'sending', id, market, day: today });
      let result: Receipt;
      try {
        result = broker
          ? await broker.submit(l, r[market].clientId)
          : { orderId: r[market].clientId, filledQuantity: l.quantity };
        check(
          typeof result.orderId === 'string' && /^[a-zA-Z0-9_-]{1,80}$/.test(result.orderId),
          'Invalid receipt',
        );
        if (result.filledQuantity !== undefined)
          check(nonnegative(result.filledQuantity).lte(l.quantity), 'Invalid fill quantity');
      } catch {
        await tx.append({ type: 'unknown', id, market });
        break;
      }
      await tx.append({
        type: 'receipt',
        id,
        market,
        orderId: result.orderId,
        filledQuantity: result.filledQuantity,
      });
      if (result.filledQuantity === undefined || !new D(result.filledQuantity).eq(l.quantity)) break;
    }
    return describe(r);
  });
}
export async function cancelHedge(o: {
  journal: HedgeJournal;
  hedgeId: string;
  live?: boolean;
  adapters: Partial<Record<Exchange, Adapter>>;
}) {
  validHedgeId(o.hedgeId);
  return o.journal.transaction(async (tx) => {
    const r = tx.records.get(o.hedgeId);
    check(r, 'Unknown hedge ID');
    const live = o.live === true;
    check(!live || r.live, 'Dry-run hedge has no live orders');
    const targets = markets.filter(
      (m) => !['planned', 'filled'].includes(r[m].state) && r[m].cancellation !== 'acknowledged',
    );
    let broker: Broker | undefined;
    if (live && targets.length) {
      const adapter = o.adapters[r.plan.exchange];
      check(adapter?.exchange === r.plan.exchange, 'Journal exchange unavailable');
      broker = await authenticated(adapter);
    }
    if (broker)
      for (const market of targets) {
        const id = r.hedgeId;
        await tx.append({ type: 'cancel', id, market, outcome: 'requested' });
        let outcome: 'acknowledged' | 'uncertain' = 'acknowledged';
        try {
          await broker.cancel(r.plan[market], r[market].clientId, r[market].orderId);
        } catch {
          outcome = 'uncertain';
        }
        await tx.append({ type: 'cancel', id, market, outcome });
      }
    return { mode: live ? 'live' : 'dry-run', hedge: describe(r), targets };
  });
}
