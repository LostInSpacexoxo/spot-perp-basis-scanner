import { RestClient } from 'okx-api';
import { D } from '../math.js';
import { check } from '../types.js';
import { funding, hours, listed, market, receipt, rules, timeout, venue } from './shared.js';

export const okx = venue({
  env: ['OKX_API_KEY', 'OKX_API_SECRET', 'OKX_API_PASSPHRASE'],
  connect: (e) =>
    new RestClient(
      { apiKey: e.OKX_API_KEY, apiSecret: e.OKX_API_SECRET, apiPass: e.OKX_API_PASSPHRASE },
      timeout,
    ),
  async fetch(c, symbol) {
    const name = symbol + '-USDT',
      swap = name + '-SWAP';
    const spot = { instId: name, instType: 'SPOT' as const },
      perp = { instId: swap, instType: 'SWAP' as const };
    const [si, pi, sb, pb, fr, mark, index] = await Promise.all([
      c.getInstruments(spot),
      c.getInstruments(perp),
      c.getOrderBook({ instId: name, sz: '50' }),
      c.getOrderBook({ instId: swap, sz: '50' }),
      c.getFundingRate({ instId: swap }),
      c.getMarkPrice(perp),
      c.getIndexTickers({ instId: name }),
    ]);
    const s = listed(si.find((x) => x.instId === name)),
      p = listed(pi.find((x) => x.instId === swap)),
      f = listed(fr[0]);
    check(
      s.state === 'live' && p.state === 'live' && p.ctType === 'linear' && p.ctValCcy === symbol,
      'Spot or base-valued linear swap unavailable',
    );
    return {
      exchange: 'okx',
      symbol,
      quote: 'USDT',
      spot: market(listed(sb[0]), rules(name, s.tickSz, s.lotSz, s.minSz, 0)),
      perp: market(
        listed(pb[0]),
        rules(swap, p.tickSz, p.lotSz, p.minSz, 0, new D(p.ctVal).times(p.ctMult || '1').toFixed()),
      ),
      ...funding(
        listed(mark[0]).markPx,
        listed(index[0]).idxPx,
        f.fundingRate,
        hours(Number(f.nextFundingTime) - Number(f.fundingTime)),
        f.fundingTime,
      ),
    };
  },
  broker: (c) => ({
    async validate() {
      await c.getBalance();
    },
    async submit(l, clOrdId) {
      const key = { instId: l.instrument, clOrdId };
      const row = listed(
        (
          await c.submitOrder({
            ...key,
            tdMode: l.market === 'spot' ? 'cash' : 'cross',
            ordType: 'ioc',
            side: l.side,
            sz: l.quantity,
            px: l.price,
            ...(l.market === 'perp' && { reduceOnly: l.reduceOnly }),
          })
        )[0],
      );
      check(row.sCode === '0', 'OKX rejected order');
      const detail = (await c.getOrderDetails(key)).find((o) => o.ordId === row.ordId);
      return receipt(row.ordId, detail?.accFillSz);
    },
    async cancel(l, clOrdId) {
      check(
        (await c.cancelOrder({ instId: l.instrument, clOrdId }))[0]?.sCode === '0',
        'OKX rejected cancellation',
      );
    },
  }),
});
