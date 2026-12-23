export const exchanges = [
  'gateio',
  'kucoin',
  'kraken',
  'htx',
  'hyperliquid',
  'binance',
  'bybit',
  'okx',
  'bitget',
] as const;
export type Exchange = (typeof exchanges)[number];
export type Market = 'spot' | 'perp';
export type Level = [price: string, baseSize: string];
export interface Book {
  bids: Level[];
  asks: Level[];
}
export interface Rules {
  instrument: string;
  tick: string;
  step: string;
  multiplier: string;
  minSize: string;
  minNotional: string;
  significantFigures?: number;
  assetId?: number;
}
export interface Snapshot {
  exchange: Exchange;
  symbol: string;
  quote: string;
  spot: { book: Book; rules: Rules };
  perp: { book: Book; rules: Rules };
  markPrice: string;
  indexPrice: string;
  fundingRate: string;
  intervalHours: string;
  nextFundingTime: number;
}
export interface FeeOptions {
  holdingDays?: string;
  spotFeeBps?: string;
  perpFeeBps?: string;
}
export interface PlanOptions extends FeeOptions {
  targetNotional?: string;
  baseQuantity?: string;
  protectionBps?: string;
  maxDeltaMismatchBps?: string;
  minApr?: string;
  minBasisBps?: string;
  unwind?: boolean;
}
export interface Leg {
  market: Market;
  instrument: string;
  assetId?: number;
  side: 'buy' | 'sell';
  quantity: string;
  baseQuantity: string;
  price: string;
  estimatedPrice: string;
  riskNotional: string;
  timeInForce: 'IOC';
  reduceOnly: boolean;
}
export interface Receipt {
  orderId: string;
  filledQuantity?: string;
}
export interface Broker {
  validate(): Promise<void>;
  submit(leg: Leg, clientId: string): Promise<Receipt>;
  cancel(leg: Leg, clientId: string, orderId?: string): Promise<void>;
}
export interface Adapter {
  exchange: Exchange;
  fetch(symbol: string): Promise<Snapshot>;
  broker(): Broker;
}
export type Adapters = Record<Exchange, Adapter>;

/** Only errors constructed with fixed, public messages may cross an SDK boundary. */
export class ScannerError extends Error {}
export function check(value: unknown, message: string): asserts value {
  if (!value) throw new ScannerError(message);
}
export function safeMessage(error: unknown, fallback = 'Exchange request failed'): string {
  return error instanceof ScannerError ? error.message : fallback;
}
