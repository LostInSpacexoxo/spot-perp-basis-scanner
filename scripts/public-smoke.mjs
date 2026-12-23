import { createAdapters, exchanges, scanMarkets } from '../dist/index.js';
const adapters = createAdapters({ env: {} });
const results = await Promise.all(
  exchanges.map((exchange) =>
    scanMarkets({
      adapters,
      exchanges: [exchange],
      symbols: exchange === 'hyperliquid' ? ['HYPE'] : ['BTC'],
    }),
  ),
);
for (const { opportunities, skipped } of results) {
  for (const r of opportunities)
    console.log(
      r.exchange,
      r.symbol,
      'entry bps',
      r.entryBasisBps,
      'funding',
      r.fundingRate,
      'interval hours',
      r.intervalHours,
    );
  for (const r of skipped) console.error(r.exchange, r.symbol, r.reason);
  if (!opportunities.length) process.exitCode = 1;
}
