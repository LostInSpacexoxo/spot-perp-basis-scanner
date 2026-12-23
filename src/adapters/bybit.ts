import { RestClientV5 } from 'bybit-api';
import { check } from '../types.js';
import { funding, listed, market, receipt, rules, timeout, venue } from './shared.js';

function ok<T>(r: { retCode: number; result: T }) {
  check(r.retCode === 0, 'Bybit rejected request');
  return r.result;
}
export const bybit = venue({
  env: ['BYBIT_API_KEY', 'BYBIT_API_SECRET'],
  connect: (e) => new RestClientV5({ key: e.BYBIT_API_KEY, secret: e.BYBIT_API_SECRET }, timeout),
  async fetch(c, symbol) {
    const name = symbol + 'USDT',
      spot = { symbol: name, category: 'spot' as const },
      perp = { symbol: name, category: 'linear' as const };
    const [si, pi, sb, pb, t] = await Promise.all([
      c.getInstrumentsInfo(spot),
      c.getInstrumentsInfo(perp),
      c.getOrderbook({ ...spot, limit: 50 }),
      c.getOrderbook({ ...perp, limit: 50 }),
      c.getTickers(perp),
    ]);
    const s = listed(ok(si).list.find((x) => x.symbol === name)),
      p = listed(ok(pi).list.find((x) => x.symbol === name));
    check(
      s.status === 'Trading' &&
        p.status === 'Trading' &&
        p.contractType === 'LinearPerpetual' &&
        p.settleCoin === 'USDT',
      'Spot or linear perpetual unavailable',
    );
    const f = listed(ok(t).list[0]),
      a = ok(sb),
      b = ok(pb);
    return {
      exchange: 'bybit',
      symbol,
      quote: 'USDT',
      spot: market(
        { bids: a.b, asks: a.a },
        rules(
          name,
          s.priceFilter.tickSize,
          s.lotSizeFilter.basePrecision,
          s.lotSizeFilter.minOrderQty,
          s.lotSizeFilter.minOrderAmt,
        ),
      ),
      perp: market(
        { bids: b.b, asks: b.a },
        rules(
          name,
          p.priceFilter.tickSize,
          p.lotSizeFilter.qtyStep,
          p.lotSizeFilter.minOrderQty,
          p.lotSizeFilter.minNotionalValue,
        ),
      ),
      ...funding(f.markPrice, f.indexPrice, f.fundingRate, p.fundingInterval / 60, f.nextFundingTime),
    };
  },
  broker: (c) => ({
    async validate() {
      ok(await c.getWalletBalance({ accountType: 'UNIFIED' }));
    },
    async submit(l, orderLinkId) {
      const category = l.market === 'spot' ? 'spot' : 'linear';
      const params = { category, symbol: l.instrument, orderLinkId } as const;
      const r = ok(
        await c.submitOrder({
          ...params,
          orderType: 'Limit',
          timeInForce: 'IOC',
          qty: l.quantity,
          price: l.price,
          side: l.side === 'buy' ? 'Buy' : 'Sell',
          ...(l.market === 'perp' && { reduceOnly: l.reduceOnly }),
        }),
      );
      const row = ok(await c.getHistoricOrders({ ...params, orderId: r.orderId })).list.find(
        (x) => x.orderId === r.orderId,
      );
      return receipt(r.orderId, row?.cumExecQty);
    },
    async cancel(l, orderLinkId) {
      ok(
        await c.cancelOrder({
          category: l.market === 'spot' ? 'spot' : 'linear',
          symbol: l.instrument,
          orderLinkId,
        }),
      );
    },
  }),
});
