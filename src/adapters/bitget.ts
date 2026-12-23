import { RestClientV2 } from 'bitget-api';
import { D } from '../math.js';
import { check } from '../types.js';
import { funding, listed, market, receipt, rules, timeout, unit, venue } from './shared.js';

const productType = 'USDT-FUTURES' as const;
function data<T>(r: { code: string; data: T }) {
  check(r.code === '00000', 'Bitget rejected request');
  return r.data;
}
export const bitget = venue({
  env: ['BITGET_API_KEY', 'BITGET_API_SECRET', 'BITGET_API_PASSPHRASE'],
  connect: (e) =>
    new RestClientV2(
      { apiKey: e.BITGET_API_KEY, apiSecret: e.BITGET_API_SECRET, apiPass: e.BITGET_API_PASSPHRASE },
      timeout,
    ),
  async fetch(c, symbol) {
    const name = symbol + 'USDT',
      spot = { symbol: name },
      perp = { ...spot, productType };
    const [si, pi, sb, pb, fr, t] = await Promise.all([
      c.getSpotSymbolInfo(spot),
      c.getFuturesContractConfig(perp),
      c.getSpotOrderBookDepth({ ...spot, type: 'step0', limit: '50' }),
      c.getFuturesMergeDepth({ ...perp, precision: 'scale0', limit: '50' }),
      c.getFuturesCurrentFundingRate(perp),
      c.getFuturesTicker(perp),
    ]);
    const s = listed(data(si).find((x) => x.symbol === name)),
      p = listed(data(pi).find((x) => x.symbol === name));
    check(
      s.status === 'online' && p.symbolStatus === 'normal' && p.symbolType === 'perpetual',
      'Spot or perpetual unavailable',
    );
    const f = listed(data(fr)[0]),
      ticker = listed(data(t)[0]);
    return {
      exchange: 'bitget',
      symbol,
      quote: 'USDT',
      spot: market(
        data(sb),
        rules(name, unit(s.pricePrecision), unit(s.quantityPrecision), s.minTradeAmount, s.minTradeUSDT),
      ),
      perp: market(
        data(pb),
        rules(
          name,
          new D(unit(p.pricePlace)).times(p.priceEndStep).toFixed(),
          p.sizeMultiplier,
          p.minTradeNum,
          p.minTradeUSDT,
        ),
      ),
      ...funding(ticker.markPrice, ticker.indexPrice, f.fundingRate, f.fundingRateInterval, f.nextUpdate),
    };
  },
  broker: (c) => ({
    async validate() {
      data(await c.getSpotAccountAssets());
      data(await c.getFuturesAccountAssets({ productType }));
    },
    async submit(l, clientOid) {
      const args = {
        symbol: l.instrument,
        clientOid,
        side: l.side,
        orderType: 'limit' as const,
        force: 'ioc' as const,
        price: l.price,
        size: l.quantity,
      };
      if (l.market === 'spot') {
        const { orderId } = data(await c.spotSubmitOrder(args));
        return receipt(
          orderId,
          data(await c.getSpotOrder({ orderId })).find((x) => x.orderId === orderId)?.baseVolume,
        );
      }
      const { orderId } = data(
        await c.futuresSubmitOrder({
          ...args,
          productType,
          marginCoin: 'USDT',
          marginMode: 'crossed',
          reduceOnly: l.reduceOnly ? 'YES' : 'NO',
        }),
      );
      return receipt(
        orderId,
        data(await c.getFuturesOrder({ symbol: l.instrument, productType, orderId })).baseVolume,
      );
    },
    async cancel(l, clientOid) {
      const args = { symbol: l.instrument, clientOid };
      if (l.market === 'spot') data(await c.spotCancelOrder(args));
      else data(await c.futuresCancelOrder({ ...args, productType, marginCoin: 'USDT' }));
    },
  }),
});
