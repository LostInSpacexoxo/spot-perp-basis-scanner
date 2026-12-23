import { MainClient, USDMClient } from 'binance';
import { check } from '../types.js';
import { funding, listed, market, numeric, receipt, rules, timeout, venue } from './shared.js';

interface Filter {
  filterType: string;
  stepSize?: string | number;
  minQty?: string | number;
  tickSize?: string | number;
  minNotional?: string | number;
  notional?: string | number;
}
function filters(name: string, values: Filter[]) {
  const lot = listed(values.find((f) => f.filterType === 'LOT_SIZE'));
  const minimum = listed(values.find((f) => f.filterType === 'MIN_NOTIONAL' || f.filterType === 'NOTIONAL'));
  return rules(
    name,
    listed(values.find((f) => f.filterType === 'PRICE_FILTER')).tickSize,
    lot.stepSize,
    lot.minQty,
    minimum.minNotional ?? minimum.notional,
  );
}
export const binance = venue({
  env: ['BINANCE_API_KEY', 'BINANCE_API_SECRET'],
  connect(e) {
    const auth = { api_key: e.BINANCE_API_KEY, api_secret: e.BINANCE_API_SECRET, disableTimeSync: true };
    return { spot: new MainClient(auth, timeout), perp: new USDMClient(auth, timeout) };
  },
  async fetch(c, symbol) {
    const name = symbol + 'USDT',
      pair = { symbol: name };
    const [si, pi, sb, pb, f, intervals] = await Promise.all([
      c.spot.getExchangeInfo(pair),
      c.perp.getExchangeInfo(),
      c.spot.getOrderBook({ ...pair, limit: 50 }),
      c.perp.getOrderBook({ ...pair, limit: 50 }),
      c.perp.getMarkPrice(pair),
      c.perp.getFundingRates(),
    ]);
    const s = listed(si.symbols.find((x) => x.symbol === name)),
      p = listed(pi.symbols.find((x) => x.symbol === name));
    check(
      s.status === 'TRADING' &&
        p.status === 'TRADING' &&
        p.contractType === 'PERPETUAL' &&
        p.marginAsset === 'USDT',
      'Spot or USDT perpetual unavailable',
    );
    return {
      exchange: 'binance',
      symbol,
      quote: 'USDT',
      spot: market(sb, filters(name, s.filters)),
      perp: market(pb, filters(name, p.filters)),
      ...funding(
        f.markPrice,
        f.indexPrice,
        f.lastFundingRate,
        intervals.find((x) => x.symbol === name)?.fundingIntervalHours ?? 8,
        f.nextFundingTime,
      ),
    };
  },
  broker: (c) => ({
    async validate() {
      await Promise.all([c.spot.getAccountInformation(), c.perp.getAccountInformationV3()]);
    },
    async submit(l, newClientOrderId) {
      const params = {
        symbol: l.instrument,
        side: l.side === 'buy' ? ('BUY' as const) : ('SELL' as const),
        type: 'LIMIT' as const,
        timeInForce: 'IOC' as const,
        price: numeric(l.price),
        quantity: numeric(l.quantity),
        newClientOrderId,
        newOrderRespType: 'RESULT' as const,
      };
      const r =
        l.market === 'spot'
          ? await c.spot.submitNewOrder(params)
          : await c.perp.submitNewOrder({ ...params, reduceOnly: l.reduceOnly ? 'true' : undefined });
      return receipt(r.orderId, r.executedQty);
    },
    async cancel(l, origClientOrderId) {
      await c[l.market].cancelOrder({ symbol: l.instrument, origClientOrderId });
    },
  }),
});
