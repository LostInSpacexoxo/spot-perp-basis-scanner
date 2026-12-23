import { RestClient } from 'gateio-api';
import { D } from '../math.js';
import { check } from '../types.js';
import { funding, market, receipt, rules, timeout, unit, venue } from './shared.js';

export const gateio = venue({
  env: ['GATEIO_API_KEY', 'GATEIO_API_SECRET'],
  connect: (e) =>
    new RestClient(
      {
        apiKey: e.GATEIO_API_KEY,
        apiSecret: e.GATEIO_API_SECRET,
        customFetchFn: (url, init) =>
          fetch(url, { ...init, headers: { ...init.headers, 'X-Gate-Size-Decimal': '1' } }),
      },
      timeout,
    ),
  async fetch(c, symbol) {
    const name = symbol + '_USDT';
    const spot = { currency_pair: name },
      perp = { settle: 'usdt' as const, contract: name };
    const [s, p, sb, pb] = await Promise.all([
      c.getSpotCurrencyPair(spot),
      c.getFuturesContract(perp),
      c.getSpotOrderBook({ ...spot, limit: 50 }),
      c.getFuturesOrderBook({ ...perp, limit: 50 }),
    ]);
    check(
      s.id === name &&
        s.trade_status === 'tradable' &&
        p.name === name &&
        p.type === 'direct' &&
        (p.status == null || p.status === 'trading') &&
        !p.in_delisting,
      'Spot or linear contract unavailable',
    );
    const levels = (rows: typeof pb.bids) => rows.map((r) => [r.p, r.s]);
    return {
      exchange: 'gateio',
      symbol,
      quote: 'USDT',
      spot: market(
        sb,
        rules(name, unit(s.precision), unit(s.amount_precision), s.min_base_amount, s.min_quote_amount),
      ),
      perp: market(
        { bids: levels(pb.bids), asks: levels(pb.asks) },
        rules(
          name,
          p.order_price_round,
          p.enable_decimal ? p.order_size_min : 1,
          p.order_size_min,
          0,
          p.quanto_multiplier,
        ),
      ),
      ...funding(
        p.mark_price,
        p.index_price,
        p.funding_rate,
        Number(p.funding_interval) / 3600,
        Number(p.funding_next_apply) * 1000,
      ),
    };
  },
  broker: (c) => ({
    async validate() {
      await Promise.all([c.getSpotAccounts(), c.getFuturesAccount({ settle: 'usdt' })]);
    },
    async submit(l, text) {
      if (l.market === 'spot') {
        const r = await c.submitSpotOrder({
          text,
          currency_pair: l.instrument,
          type: 'limit',
          account: 'spot',
          side: l.side,
          amount: l.quantity,
          price: l.price,
          time_in_force: 'ioc',
          action_mode: 'FULL',
        });
        return receipt(r.id, r.filled_amount);
      }
      const r = await c.submitFuturesOrder({
        settle: 'usdt',
        contract: l.instrument,
        text,
        // @ts-expect-error Gate's decimal-size protocol accepts a string. The 1.8.0 SDK types the legacy integer format.
        size: (l.side === 'sell' ? '-' : '') + l.quantity,
        price: l.price,
        tif: 'ioc',
        reduce_only: l.reduceOnly,
        action_mode: 'FULL',
      });
      return receipt(
        r.id,
        r.left == null ? undefined : new D(r.size).abs().minus(new D(r.left).abs()).toFixed(),
      );
    },
    async cancel(l, id) {
      if (l.market === 'spot') await c.cancelSpotOrder({ currency_pair: l.instrument, order_id: id });
      else await c.cancelFuturesOrder({ settle: 'usdt', order_id: id });
    },
  }),
});
