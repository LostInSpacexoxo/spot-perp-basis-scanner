import { SpotClient, FuturesClient } from 'kucoin-api';
import { check } from '../types.js';
import { funding, market, hours, numeric, receipt, rules, timeout, venue } from './shared.js';

export const kucoin = venue({
  env: ['KUCOIN_API_KEY', 'KUCOIN_API_SECRET', 'KUCOIN_API_PASSPHRASE'],
  connect(e) {
    const auth = {
      apiKey: e.KUCOIN_API_KEY,
      apiSecret: e.KUCOIN_API_SECRET,
      apiPassphrase: e.KUCOIN_API_PASSPHRASE,
    };
    return { spot: new SpotClient(auth, timeout), perp: new FuturesClient(auth, timeout) };
  },
  async fetch(c, symbol) {
    const s = { symbol: symbol + '-USDT' },
      p = { symbol: (symbol === 'BTC' ? 'XBT' : symbol) + 'USDTM' };
    // The pinned getFundingRate wrapper routes this public resource through getPrivate.
    const current: Promise<Awaited<ReturnType<typeof c.perp.getFundingRate>>> = c.perp.get(
      'api/v1/funding-rate/' + p.symbol + '/current',
    );
    const [si, pi, sb, pb, fr] = await Promise.all([
      c.spot.getSymbol(s),
      c.perp.getSymbol(p),
      c.spot.getOrderBookLevel20(s),
      c.perp.getPartOrderBookLevel2Depth20(p),
      current,
    ]);
    const a = si.data,
      b = pi.data;
    check(
      a.symbol === s.symbol &&
        a.enableTrading &&
        b.symbol === p.symbol &&
        b.status === 'Open' &&
        !b.isInverse &&
        b.expireDate == null,
      'Spot or linear perpetual unavailable',
    );
    return {
      exchange: 'kucoin',
      symbol,
      quote: 'USDT',
      spot: market(sb.data, rules(s.symbol, a.priceIncrement, a.baseIncrement, a.baseMinSize, a.minFunds)),
      perp: market(pb.data, rules(p.symbol, b.tickSize, b.lotSize, b.lotSize, 0, b.multiplier)),
      ...funding(b.markPrice, b.indexPrice, fr.data.value, hours(fr.data.granularity), fr.data.fundingTime),
    };
  },
  broker: (c) => ({
    async validate() {
      await Promise.all([c.spot.getBalances(), c.perp.getBalance({ currency: 'USDT' })]);
    },
    async submit(l, clientOid) {
      const params = {
        symbol: l.instrument,
        clientOid,
        price: l.price,
        side: l.side,
        timeInForce: 'IOC' as const,
        type: 'limit' as const,
      };
      if (l.market === 'spot') {
        const { data } = await c.spot.submitHFOrderSync({ ...params, size: l.quantity });
        return receipt(data.orderId, data.dealSize);
      }
      const { data } = await c.perp.submitOrder({
        ...params,
        size: numeric(l.quantity),
        leverage: 1,
        reduceOnly: l.reduceOnly,
      });
      const orderId = receipt(data.orderId).orderId;
      const order = await c.perp.getOrderByOrderId({ orderId });
      return receipt(orderId, order.data.dealSize);
    },
    async cancel(l, clientOid) {
      const args = { clientOid, symbol: l.instrument };
      if (l.market === 'spot') await c.spot.cancelHFOrderByClientOId(args);
      else await c.perp.cancelOrderByClientOid(args);
    },
  }),
});
