import { Decimal } from 'decimal.js';
import {
  check,
  type Book,
  type Exchange,
  type FeeOptions,
  type Leg,
  type Market,
  type PlanOptions,
  type Rules,
  type Snapshot,
} from './types.js';

export const D = Decimal.clone({ precision: 60, rounding: Decimal.ROUND_HALF_EVEN });
type Num = Decimal.Value;
export function number(value: Num): Decimal {
  check(
    typeof value === 'number' || typeof value === 'string' || Decimal.isDecimal(value),
    'Missing numeric value',
  );
  check(
    Decimal.isDecimal(value) || /^-?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(String(value)),
    'Invalid numeric value',
  );
  const n = new D(value);
  check(n.isFinite() && Math.abs(n.e) <= 100 && n.sd() <= 50, 'Numeric value out of range');
  return n;
}
export function positive(value: Num) {
  const n = number(value);
  check(n.gt(0), 'Expected a positive value');
  return n;
}
export function nonnegative(value: Num) {
  const n = number(value);
  check(n.gte(0), 'Expected a nonnegative value');
  return n;
}
export const defaultFees: Record<Exchange, readonly [number, number]> = {
  gateio: [10, 5],
  kucoin: [10, 6],
  kraken: [40, 5],
  htx: [20, 5],
  hyperliquid: [7, 4.5],
  binance: [10, 5],
  bybit: [10, 5.5],
  okx: [10, 5],
  bitget: [10, 6],
};
function top(book: Book, side: 'bids' | 'asks') {
  check(book[side].length, 'Order book is empty');
  return positive(book[side][0]![0]);
}
function carry(s: Snapshot, options: FeeOptions, entryBasis: Decimal) {
  const [sf, pf] = defaultFees[s.exchange];
  const spotFeeBps = nonnegative(options.spotFeeBps ?? sf);
  const perpFeeBps = nonnegative(options.perpFeeBps ?? pf);
  const roundTripFeeBps = spotFeeBps.plus(perpFeeBps).times(2);
  const holdingDays = positive(options.holdingDays ?? '30');
  const rate = number(s.fundingRate);
  const daily = rate.times(24).div(positive(s.intervalHours));
  const deficit = roundTripFeeBps.minus(entryBasis).div(10000);
  return {
    entryBasisBps: entryBasis.toFixed(),
    fundingRate: rate.toFixed(),
    fundingRate8h: daily.div(3).toFixed(),
    fundingApr: daily.times(36500).toFixed(),
    spotFeeBps: spotFeeBps.toFixed(),
    perpFeeBps: perpFeeBps.toFixed(),
    roundTripFeeBps: roundTripFeeBps.toFixed(),
    breakevenDays: deficit.lte(0) ? '0' : daily.gt(0) ? deficit.div(daily).toFixed() : null,
    netCarryApr: daily.minus(deficit.div(holdingDays)).times(36500).toFixed(),
  };
}
const basis = (perp: Decimal, spot: Decimal) => perp.minus(spot).times(10000).div(spot);
export function computeBasisMetrics(s: Snapshot, options: FeeOptions = {}) {
  const sb = top(s.spot.book, 'bids'),
    sa = top(s.spot.book, 'asks');
  const pb = top(s.perp.book, 'bids'),
    pa = top(s.perp.book, 'asks');
  check(sb.lte(sa) && pb.lte(pa), 'Crossed order book');
  return { midBasisBps: basis(pb.plus(pa), sb.plus(sa)).toFixed(), ...carry(s, options, basis(pb, sa)) };
}
function limitPrice(ref: Decimal, rules: Rules, buy: boolean, protection: Decimal) {
  const bound = ref.times(new D(1).plus(protection.times(buy ? 1 : -1).div(10000)));
  let tick = positive(rules.tick);
  if (rules.significantFigures) {
    tick = D.max(tick, D.min(1, new D(10).pow(bound.e - rules.significantFigures + 1)));
  }
  const units = bound.div(tick);
  const price = (buy ? units.floor() : units.ceil()).times(tick);
  check(buy ? price.gte(ref) : price.lte(ref), 'Protection leaves no executable tick');
  return price;
}
function commonStep(a: Decimal, b: Decimal) {
  const scale = new D(10).pow(Math.max(a.dp(), b.dp()));
  const x = BigInt(a.times(scale).toFixed(0)),
    y = BigInt(b.times(scale).toFixed(0));
  let i = x,
    j = y;
  while (j) [i, j] = [j, i % j];
  return new D(String((x / i) * y)).div(scale);
}
function makeLeg(s: Snapshot, market: Market, base: Decimal, buy: boolean, price: Decimal): Leg {
  const { book, rules } = s[market];
  const quantity = base.div(positive(rules.multiplier));
  check(base.gt(0) && quantity.gte(nonnegative(rules.minSize)), 'Quantity below instrument minimum');
  let remaining = base,
    cost = new D(0);
  for (const [px, size] of book[buy ? 'asks' : 'bids']) {
    const p = positive(px);
    if (buy ? p.gt(price) : p.lt(price)) break;
    const take = D.min(remaining, positive(size));
    cost = cost.plus(take.times(p));
    remaining = remaining.minus(take);
    if (remaining.isZero()) break;
  }
  check(remaining.isZero(), 'Insufficient depth inside IOC protection');
  check(D.min(cost, base.times(price)).gte(nonnegative(rules.minNotional)), 'Order below minimum notional');
  return {
    market,
    instrument: rules.instrument,
    assetId: rules.assetId,
    side: buy ? 'buy' : 'sell',
    quantity: quantity.toFixed(),
    baseQuantity: base.toFixed(),
    price: price.toFixed(),
    estimatedPrice: cost.div(base).toFixed(),
    riskNotional: base.times(D.max(price, top(book, buy ? 'asks' : 'bids'))).toFixed(),
    timeInForce: 'IOC',
    reduceOnly: market === 'perp' && buy,
  };
}
export function planHedgedCarry(s: Snapshot, options: PlanOptions) {
  check(
    (options.targetNotional === undefined) !== (options.baseQuantity === undefined),
    'Specify exactly one notional or base quantity',
  );
  computeBasisMetrics(s, options);
  const unwind = options.unwind ?? false;
  const protection = nonnegative(options.protectionBps ?? '10');
  check(protection.lt(10000), 'Protection must be below 10000 bps');
  const spotRef = top(s.spot.book, unwind ? 'bids' : 'asks');
  const perpRef = top(s.perp.book, unwind ? 'asks' : 'bids');
  const sp = limitPrice(spotRef, s.spot.rules, !unwind, protection);
  const pp = limitPrice(perpRef, s.perp.rules, unwind, protection);
  const target =
    options.baseQuantity !== undefined
      ? positive(options.baseQuantity)
      : positive(options.targetNotional!).div(D.max(sp, pp, spotRef, perpRef));
  const step = (r: Rules) => positive(r.step).times(positive(r.multiplier));
  const ss = step(s.spot.rules),
    ps = step(s.perp.rules);
  const grid = commonStep(ss, ps);
  const exact = target.div(grid).floor().times(grid);
  let sq = exact,
    pq = exact;
  if (exact.isZero()) {
    // Match the closest feasible pair below target on non-divisible grids.
    const coarse = D.max(ss, ps),
      fine = D.min(ss, ps);
    const count = target.div(coarse).floor(),
      fineMax = target.div(fine).floor();
    check(count.lte(100000), 'No exact hedge on these grids within sizing search limit');
    let best = new D(1);
    for (let k = count.toNumber(); k > 0; --k) {
      const a = coarse.times(k);
      const units = a.div(fine);
      for (const n of [units.floor(), D.min(units.ceil(), fineMax)]) {
        const b = n.times(fine);
        const delta = a.minus(b).abs().div(D.max(a, b));
        if (delta.lt(best)) {
          best = delta;
          [sq, pq] = ss.gte(ps) ? [a, b] : [b, a];
        }
      }
    }
  }
  const spot = makeLeg(s, 'spot', sq, !unwind, sp);
  const perp = makeLeg(s, 'perp', pq, unwind, pp);
  const mismatch = sq.minus(pq).abs().times(10000).div(D.max(sq, pq));
  check(mismatch.lte(nonnegative(options.maxDeltaMismatchBps ?? '50')), 'Delta mismatch exceeds cap');
  const entryBasis = basis(new D(perp.estimatedPrice), new D(spot.estimatedPrice));
  const metrics = carry(s, options, entryBasis);
  if (options.minBasisBps !== undefined)
    check(entryBasis.gte(number(options.minBasisBps)), 'Basis below guard');
  if (options.minApr !== undefined)
    check(new D(metrics.netCarryApr).gte(number(options.minApr)), 'APR below guard');
  const entryFees = sq
    .times(spot.estimatedPrice)
    .times(metrics.spotFeeBps)
    .plus(pq.times(perp.estimatedPrice).times(metrics.perpFeeBps))
    .div(10000);
  return {
    exchange: s.exchange,
    symbol: s.symbol,
    unwind,
    spot,
    perp,
    deltaMismatchBps: mismatch.toFixed(),
    estimatedFees: entryFees.toFixed(),
    expectedFundingPerDay: pq
      .times(positive(s.markPrice))
      .times(s.fundingRate)
      .times(24)
      .div(s.intervalHours)
      .toFixed(),
    ...metrics,
  };
}
export type HedgePlan = ReturnType<typeof planHedgedCarry>;
