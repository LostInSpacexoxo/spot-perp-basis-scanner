# spot-perp-basis-scanner

## Install from GitHub

Use GitHub to install v0.1.0 while npm publishing is rate-limited. With Node.js 20 or newer, installing from a checkout builds the CLI and the typed ESM library.

```sh
git clone https://github.com/LostInSpacexoxo/spot-perp-basis-scanner.git
cd spot-perp-basis-scanner
npm install
node dist/cli.js --help
```

To install the package in another project, run these commands there.

```sh
npm install git+https://github.com/LostInSpacexoxo/spot-perp-basis-scanner.git
npx spot-perp-basis-scanner --help
```

Compare spot and linear perpetual books on the same exchange, rank estimated cash-and-carry yields, and size a spot buy against a perpetual short. Execution defaults to a journaled simulation. The library uses the Siebly SDKs because their request signing, typed models, and consistent exchange wrappers are easy to use. It has no telemetry.

## Reproduce a scan and plan offline

These commands and their captured output use the bundled synthetic ETH market. The spot ask is 2000, the perp bid is 2004, and the short earns an estimated 0.01% per eight hours.

```console
$ node dist/cli.js scan --fixture fixtures/market.json --exchanges binance --symbols ETH
Exchange  Base  Entry bps  Funding APR %  Net APR %  Break-even days
binance   ETH   20.00      10.95          9.73       3.33

$ node dist/cli.js plan --fixture fixtures/market.json --exchange binance --symbol ETH --notional 100
binance ETH | delta 0 bps | net APR 9.73%
Leg   Side  Instrument  Quantity  Base   IOC limit  Reduce only
spot  buy   ETHUSDT     0.049     0.049  2002       false
perp  sell  ETHUSDT     0.049     0.049  2002       false
Fees 0.147098 | funding/day 0.02946027 | break-even days 3.33
```

Execute the plan in dry-run mode, inspect its journal, then unwind the matched quantity. Repeating an execute command with the same hedge ID returns the recorded outcome.

```sh
node dist/cli.js execute --fixture fixtures/market.json --exchange binance --symbol ETH --notional 100 --hedge-id eth-entry --journal carry.jsonl
node dist/cli.js status --journal carry.jsonl --format json
node dist/cli.js cancel --hedge-id eth-entry --journal carry.jsonl
node dist/cli.js execute --fixture fixtures/market.json --exchange binance --symbol ETH --base-qty 0.049 --unwind --hedge-id eth-exit --journal carry.jsonl
```

## Public market data

Omit the fixture to query public endpoints. A scan defaults to BTC across all nine venues. The second example selects a listed Hyperliquid spot pair. Discovery matches the base token and USDC quote to the spot market index and requires a corresponding perpetual. [Hyperliquid market identifiers](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/info-endpoint)

```sh
node dist/cli.js scan --exchanges gateio,kucoin,bybit --symbols BTC,ETH,SOL --sort net-apr
node dist/cli.js scan --exchanges hyperliquid --symbols HYPE --format json
node dist/cli.js scan --exchanges binance,kraken --symbols BTC --holding-days 14 --spot-fee-bps binance=8,kraken=25 --perp-fee-bps 5
node dist/cli.js plan --exchange okx --symbol ETH --notional 80 --protection-bps 5 --min-apr 2 --min-basis-bps 1
```

JSON scan results contain ranked `opportunities` and `skipped` pairs with reasons. Each opportunity includes both sorted L2 books in base units, instrument IDs, venue quantity steps and minimums, base units per contract, mark and index prices, native funding interval in hours and the next funding timestamp in Unix milliseconds. Decimal values are strings. An empty scan or an execution needing reconciliation exits with status 2. Invalid commands and guard rejections exit with status 1.

### Exchanges and credentials

Public market data and dry runs need no credentials. For live execution, supply the listed environment variables through your shell or secret manager. The two fee columns are configurable taker estimates in bps per side.

| Exchange | Quote | Spot fee | Perp fee | Live environment variables | Pinned Siebly SDK |
| --- | --- | ---: | ---: | --- | --- |
| Gate.io | USDT | 10 | 5 | `GATEIO_API_KEY`, `GATEIO_API_SECRET` | [gateio-api 1.8.0](https://www.npmjs.com/package/gateio-api/v/1.8.0) · [GitHub](https://github.com/sieblyio/gateio-api) |
| KuCoin | USDT | 10 | 6 | `KUCOIN_API_KEY`, `KUCOIN_API_SECRET`, `KUCOIN_API_PASSPHRASE` | [kucoin-api 2.8.0](https://www.npmjs.com/package/kucoin-api/v/2.8.0) · [GitHub](https://github.com/sieblyio/kucoin-api) |
| Kraken | USD | 40 | 5 | `KRAKEN_SPOT_API_KEY`, `KRAKEN_SPOT_API_SECRET`, `KRAKEN_FUTURES_API_KEY`, `KRAKEN_FUTURES_API_SECRET` | [@siebly/kraken-api 1.3.0](https://www.npmjs.com/package/@siebly/kraken-api/v/1.3.0) · [GitHub](https://github.com/sieblyio/kraken-api) |
| HTX | USDT | 20 | 5 | `HTX_API_KEY`, `HTX_API_SECRET` | [@siebly/htx-api 1.2.0](https://www.npmjs.com/package/@siebly/htx-api/v/1.2.0) · [GitHub](https://github.com/sieblyio/htx-api) |
| Hyperliquid | USDC | 7 | 4.5 | `HYPERLIQUID_PRIVATE_KEY`, `HYPERLIQUID_ACCOUNT_ADDRESS` | [@siebly/hyperliquid-api 1.1.0](https://www.npmjs.com/package/@siebly/hyperliquid-api/v/1.1.0) · [GitHub](https://github.com/sieblyio/hyperliquid-api) |
| Binance | USDT | 10 | 5 | `BINANCE_API_KEY`, `BINANCE_API_SECRET` | [binance 3.8.0](https://www.npmjs.com/package/binance/v/3.8.0) · [GitHub](https://github.com/sieblyio/binance) |
| Bybit | USDT | 10 | 5.5 | `BYBIT_API_KEY`, `BYBIT_API_SECRET` | [bybit-api 4.10.1](https://www.npmjs.com/package/bybit-api/v/4.10.1) · [GitHub](https://github.com/sieblyio/bybit-api) |
| OKX | USDT | 10 | 5 | `OKX_API_KEY`, `OKX_API_SECRET`, `OKX_API_PASSPHRASE` | [okx-api 3.3.1](https://www.npmjs.com/package/okx-api/v/3.3.1) · [GitHub](https://github.com/sieblyio/okx-api) |
| Bitget | USDT | 10 | 6 | `BITGET_API_KEY`, `BITGET_API_SECRET`, `BITGET_API_PASSPHRASE` | [bitget-api 3.4.0](https://www.npmjs.com/package/bitget-api/v/3.4.0) · [GitHub](https://github.com/sieblyio/bitget-api) |

## Reading the estimates

Let `r` be the native interval funding rate as a fraction, `h` the interval in hours, and `H` the holding horizon in days (default 30). For the long-spot, short-perp trade, positive funding contributes income.

| Metric | Calculation |
| --- | --- |
| Mid basis, bps | `10000 × (perpMid − spotMid) / spotMid` |
| Entry basis, bps | `10000 × (perpBid − spotAsk) / spotAsk` |
| Normalized 8h rate | `r × 8 / h` |
| Daily funding fraction, d | `r × 24 / h` |
| Funding APR, % | `36500 × d` |
| Round-trip fees, bps | `2 × (spotFeeBps + perpFeeBps)` |
| Upfront deficit fraction, c | `(roundTripFeeBps − entryBasisBps) / 10000` |
| Break-even days | Zero when the basis covers fees, otherwise `c / d` for positive daily funding, otherwise `null` |
| Net carry APR, % | `36500 × (d − c / H)` |

The model assumes flat funding, basis convergence by exit, and USD parity for stablecoin quotes. APR is simple annualization on one leg’s notional. Funding changes, collateral requirements, borrowing, spot fees charged in base, and exit slippage can change the realized return or delta. Sort by `net-apr`, `funding-apr`, or `entry-basis`.

## Sizing and execution

A notional target bounds each planned leg. The planner finds lot counts that minimize `10000 × |spotBase − perpBase| / max(spotBase, perpBase)`, favoring larger quantities on a tie. A contract quantity of 3 with a multiplier of 0.1 hedges 0.3 base. IOC limits round inward to valid ticks. Both legs must meet their minimums and have sufficient visible depth inside protection. Estimated fees and execution basis use the depth-weighted fill prices. The daily funding estimate uses matched perp base quantity and its mark price.

Entry guards use the protected limit prices. On unwind, `executionBasisBps` measures spot sale proceeds minus the perp repurchase price relative to the spot sale price. `--min-basis-bps` bounds that directional spread at the limits. The funding and carry metrics on unwind describe the carry being relinquished.

| Control | Default | Scope |
| --- | ---: | --- |
| `--protection-bps` | 10 | Maximum price concession from best ask or bid |
| `--max-delta-mismatch-bps` | 50 | Planned base-quantity mismatch |
| `--max-notional` | 100 USD | Per-leg reservation at the higher of touch and limit |
| `--max-daily-notional` | 500 USD | Sum of both legs’ reserved notionals across the UTC day |
| `--max-open-hedges` | 3 | Open or unresolved journaled hedges |
| `--allow-exchanges`, `--allow-symbols` | All | Comma-separated execution allowlists |

`execute --live` requires live credentials and a fresh public snapshot. It validates account access, replans with current rules, checks the caps and persists the intent before submitting the spot IOC. Only a confirmed full-size spot fill permits the perp IOC. An unwind sells spot and buys the perp with reduce-only protection. The order mappings use ordinary spot trading and net/one-way perp positions where the venue distinguishes position modes. HTX and Bitget use cross margin. Configure the account and trading permissions before opting in.

### Journal and recovery

Use a persistent local filesystem that supports kernel locks and keep one journal per account set. The default is `./hedges.jsonl`. All processes sharing a budget must use the same file. A kernel lock covers risk checks, ID allocation, dispatch and receipt recording. Every transition is appended and synced. Dry and live activity have separate budgets. Supply `status --live` to inspect live records without contacting an exchange.

- Retry with the same hedge ID and original plan options. A completed hedge returns its existing record. A pristine leg can resume after revalidation. Changed order terms stop the resume.
- A dispatch marker without a receipt, a partial fill, or a request with an unknown outcome leaves the hedge reserved for reconciliation. Inspect `status --live --format json` for client IDs, confirmed fills and the outstanding delta. Check those IDs and balances at the venue before taking further action. A null filled-delta value means the fill is unknown.
- `cancel --hedge-id ID` previews eligible journaled orders. Add `--live` to request cancellation at that hedge’s exchange. Cancellation cannot reverse a fill or release an uncertain hedge reservation.
- An exact, fully filled unwind closes the matching journal entry’s open slot. Use its recorded base quantity to unwind. Notional reservations cover order placement for the entire UTC day, including unwinds. Positions and orders created elsewhere are outside this journal’s accounting.

## Library

```js
import {
  createAdapters, fetchMarket, scanMarkets, computeBasisMetrics,
  planHedgedCarry, HedgeJournal, executeHedge, cancelHedge,
} from 'spot-perp-basis-scanner';

const adapters = createAdapters();
const market = await fetchMarket('bybit', 'ETH', adapters);
const metrics = computeBasisMetrics(market, { holdingDays: '14' });
const options = { baseQuantity: '0.02', protectionBps: '5' };
const plan = planHedgedCarry(market, options);
const journal = new HedgeJournal('carry.jsonl');
const hedge = await executeHedge({
  adapter: adapters.bybit, symbol: 'ETH', ...options, journal, hedgeId: 'eth-demo',
});
console.log(metrics.netCarryApr, plan.deltaMismatchBps, hedge.state);
```

`scanMarkets({ exchanges, symbols, fees, sort, adapters })` returns the ranked report. `cancelHedge({ journal, hedgeId, adapters })` previews cancellation. Inject SDK-shaped clients with `createAdapters({ clients })`. KuCoin, Kraken, HTX and Binance take a `{ spot, perp }` client pair. Each other venue takes one SDK client.

## Verification

```sh
npm run typecheck
npm run build
npm test
npm run verify:package
```

The test suite blocks external TCP and uses SDK-shaped fixtures. Package verification installs both a tarball and the local Git commit in temporary consumer projects. For an opt-in public endpoint check across all nine venues, run `npm run test:live`. That script uses an empty credential environment and only requests market data.

[MIT license](LICENSE)
