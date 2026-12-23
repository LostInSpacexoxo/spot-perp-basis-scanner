import { baseSymbol, createAdapters } from './adapters/index.js';
import { computeBasisMetrics, D, positive, nonnegative } from './math.js';
import {
  check,
  exchanges,
  safeMessage,
  type Adapters,
  type Exchange,
  type FeeOptions,
  type Snapshot,
} from './types.js';

export function fetchMarket(exchange: Exchange, symbol: string, adapters: Adapters = createAdapters()) {
  check(exchanges.includes(exchange), 'Unknown exchange');
  return adapters[exchange].fetch(baseSymbol(symbol));
}
export type Sort = 'net-apr' | 'funding-apr' | 'entry-basis';
export interface ScanOptions extends FeeOptions {
  exchanges?: readonly Exchange[];
  symbols: readonly string[];
  sort?: Sort;
  fees?: Partial<Record<Exchange, Pick<FeeOptions, 'spotFeeBps' | 'perpFeeBps'>>>;
  adapters?: Adapters;
}
export async function scanMarkets(options: ScanOptions) {
  const adapters = options.adapters ?? createAdapters();
  const opportunities: (Snapshot & ReturnType<typeof computeBasisMetrics>)[] = [];
  const skipped: { exchange: Exchange; symbol: string; reason: string }[] = [];
  const symbols = [...new Set(options.symbols.map(baseSymbol))];
  const selected = [...new Set(options.exchanges ?? exchanges)];
  check(
    symbols.length && selected.length && selected.every((e) => exchanges.includes(e)),
    'Select known exchanges and base symbols',
  );
  const fields = {
    'net-apr': 'netCarryApr',
    'funding-apr': 'fundingApr',
    'entry-basis': 'entryBasisBps',
  } as const;
  const sort = options.sort ?? 'net-apr';
  check(Object.hasOwn(fields, sort), 'Unknown sort metric');
  const key = fields[sort];
  positive(options.holdingDays ?? '30');
  for (const fees of [options, ...Object.values(options.fees ?? {})]) {
    if (fees.spotFeeBps !== undefined) nonnegative(fees.spotFeeBps);
    if (fees.perpFeeBps !== undefined) nonnegative(fees.perpFeeBps);
  }
  await Promise.all(
    selected.map(async (exchange) => {
      for (const symbol of symbols) {
        try {
          const s = await fetchMarket(exchange, symbol, adapters);
          opportunities.push({
            ...s,
            ...computeBasisMetrics(s, { ...options, ...options.fees?.[exchange] }),
          });
        } catch (error) {
          skipped.push({ exchange, symbol, reason: safeMessage(error) });
        }
      }
    }),
  );
  const tie = (a: { exchange: string; symbol: string }, b: typeof a) =>
    a.exchange.localeCompare(b.exchange) || a.symbol.localeCompare(b.symbol);
  opportunities.sort((a, b) => new D(b[key]).cmp(a[key]) || tie(a, b));
  return { opportunities, skipped: skipped.sort(tie) };
}
