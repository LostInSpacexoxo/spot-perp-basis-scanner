import { RestClient } from '@siebly/hyperliquid-api';
import { check } from '../types.js';
import { funding, listed, market, receipt, rules, timeout, unit, venue } from './shared.js';

export const hyperliquid = venue({
  env: ['HYPERLIQUID_PRIVATE_KEY', 'HYPERLIQUID_ACCOUNT_ADDRESS'],
  // Leave accountAddress unset so getAccountAddress derives the actual signer.
  connect: (e) => new RestClient({ privateKey: e.HYPERLIQUID_PRIVATE_KEY }, timeout),
  async fetch(c, symbol) {
    const [spot, [perp, contexts]] = await Promise.all([c.getSpotMetadata(), c.getPerpAssetContexts()]);
    const token = listed(spot.tokens.find((x) => x.name === symbol)),
      usd = listed(spot.tokens.find((x) => x.name === 'USDC'));
    const pair = listed(spot.universe.find((x) => x.tokens[0] === token.index && x.tokens[1] === usd.index));
    const asset = perp.universe.findIndex((x) => x.name === symbol && !x.isDelisted);
    check(asset >= 0 && perp.collateralToken === usd.index, 'USDC perpetual unavailable');
    const [sb, pb] = await Promise.all([
      c.getOrderBook({ coin: pair.name }),
      c.getOrderBook({ coin: symbol }),
    ]);
    function instrument(book: typeof sb, name: string, id: number, decimals: number, maxDecimals: number) {
      const levels = (rows: (typeof sb.levels)[0]) => rows.map((x) => [x.px, x.sz]);
      const step = unit(decimals);
      return market(
        { bids: levels(book.levels[0]), asks: levels(book.levels[1]) },
        {
          ...rules(name, unit(maxDecimals - decimals), step, step, 10),
          assetId: id,
          significantFigures: 5,
        },
      );
    }
    const f = listed(contexts[asset]);
    return {
      exchange: 'hyperliquid',
      symbol,
      quote: 'USDC',
      spot: instrument(sb, pair.name, 10000 + pair.index, token.szDecimals, 8),
      perp: instrument(pb, symbol, asset, perp.universe[asset]!.szDecimals, 6),
      ...funding(f.markPx, f.oraclePx, f.funding, 1, (Math.floor(pb.time / 3600000) + 1) * 3600000),
    };
  },
  broker: (c, e) => ({
    async validate() {
      const signer = await c.getAccountAddress(),
        role = await c.getUserRole({ user: signer });
      const owner = role.role === 'agent' ? role.data.user : role.role === 'user' ? signer : undefined;
      check(
        owner && owner.toLowerCase() === e.HYPERLIQUID_ACCOUNT_ADDRESS?.toLowerCase(),
        'Hyperliquid signer is not authorized for account',
      );
    },
    async submit(l, clientOrderId) {
      const r = await c.submitLimitOrder({
        symbol: listed(l.assetId),
        size: l.quantity,
        side: l.side,
        price: l.price,
        reduceOnly: l.reduceOnly,
        clientOrderId,
        timeInForce: 'IOC',
      });
      check(r.status === 'ok', 'Hyperliquid rejected order');
      const status = listed(r.response.data.statuses[0]);
      if ('filled' in status) return receipt(status.filled.oid, status.filled.totalSz);
      check('resting' in status, 'Hyperliquid order unconfirmed');
      return receipt(status.resting.oid);
    },
    async cancel(l, cloid) {
      const r = await c.cancelOrdersByClientOrderId({ cancels: [{ asset: listed(l.assetId), cloid }] });
      check(
        r.status === 'ok' && r.response.data.statuses[0] === 'success',
        'Hyperliquid cancellation unconfirmed',
      );
    },
  }),
});
