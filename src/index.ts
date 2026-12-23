export { createAdapters, type SDKClients } from './adapters/index.js';
export { computeBasisMetrics, defaultFees, planHedgedCarry, type HedgePlan } from './math.js';
export { fetchMarket, scanMarkets, type ScanOptions, type Sort } from './scan.js';
export { HedgeJournal, type HedgeRecord, type JournalLeg } from './journal.js';
export { cancelHedge, executeHedge, type ExecutionOptions, type RiskCaps } from './execution.js';
export { exchanges, ScannerError } from './types.js';
export type {
  Adapter,
  Adapters,
  Book,
  Broker,
  Exchange,
  FeeOptions,
  Leg,
  Level,
  Market,
  PlanOptions,
  Receipt,
  Rules,
  Snapshot,
} from './types.js';
