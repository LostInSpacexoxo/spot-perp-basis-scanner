import { open } from 'node:fs/promises';
import { dirname } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import locks from 'fs-native-extensions';
import { D, nonnegative, positive, type HedgePlan } from './math.js';
import { check, exchanges, ScannerError, type Market } from './types.js';

export const markets = ['spot', 'perp'] as const;
export type LegState = 'planned' | 'submitting' | 'filled' | 'partial' | 'unknown';
export interface JournalLeg {
  clientId: string;
  state: LegState;
  day: string;
  orderId?: string;
  filledQuantity?: string;
  cancellation?: 'requested' | 'acknowledged' | 'uncertain';
}
export interface HedgeRecord {
  hedgeId: string;
  live: boolean;
  createdAt: string;
  request: string;
  plan: HedgePlan;
  closes?: string;
  spot: JournalLeg;
  perp: JournalLeg;
}
type Event =
  | { type: 'intent'; record: HedgeRecord }
  | { type: 'sending'; id: string; market: Market; day: string }
  | { type: 'receipt'; id: string; market: Market; orderId: string; filledQuantity?: string }
  | { type: 'unknown'; id: string; market: Market }
  | { type: 'cancel'; id: string; market: Market; outcome: NonNullable<JournalLeg['cancellation']> };
const validId = (id: unknown) => typeof id === 'string' && /^[a-zA-Z0-9_-]{1,80}$/.test(id);
export function validHedgeId(id: string) {
  check(validId(id), 'Invalid hedge ID');
}
function replay(records: Map<string, HedgeRecord>, event: Event) {
  if (event.type === 'intent') {
    const r = event.record;
    check(
      validId(r.hedgeId) &&
        !records.has(r.hedgeId) &&
        typeof r.live === 'boolean' &&
        exchanges.includes(r.plan.exchange) &&
        typeof r.plan.unwind === 'boolean' &&
        typeof r.request === 'string',
      'Invalid journal intent',
    );
    for (const m of markets) {
      check(
        r[m].state === 'planned' && validId(r[m].clientId) && /^\d{4}-\d{2}-\d{2}$/.test(r[m].day),
        'Invalid journal leg',
      );
      positive(r.plan[m].riskNotional);
      positive(r.plan[m].quantity);
    }
    records.set(r.hedgeId, r);
    return;
  }
  const r = records.get(event.id);
  check(r && markets.includes(event.market), 'Unknown journal leg');
  const leg = r[event.market];
  switch (event.type) {
    case 'sending':
      check(
        leg.state === 'planned' && /^\d{4}-\d{2}-\d{2}$/.test(event.day),
        'Invalid submission transition',
      );
      leg.state = 'submitting';
      leg.day = event.day;
      break;
    case 'receipt': {
      check(leg.state === 'submitting' && validId(event.orderId), 'Invalid journal receipt');
      const fill = event.filledQuantity === undefined ? undefined : nonnegative(event.filledQuantity);
      check(!fill || fill.lte(r.plan[event.market].quantity), 'Invalid exchange fill quantity');
      leg.state = !fill ? 'unknown' : fill.eq(r.plan[event.market].quantity) ? 'filled' : 'partial';
      leg.orderId = event.orderId;
      leg.filledQuantity = fill?.toFixed();
      break;
    }
    case 'unknown':
      check(leg.state === 'submitting', 'Invalid uncertain submission');
      leg.state = 'unknown';
      break;
    case 'cancel':
      check(
        leg.state !== 'planned' &&
          leg.state !== 'filled' &&
          ['requested', 'acknowledged', 'uncertain'].includes(event.outcome),
        'Invalid cancellation transition',
      );
      leg.cancellation = event.outcome;
      break;
    default:
      throw new ScannerError('Unknown journal event');
  }
}
export function complete(r: HedgeRecord) {
  return markets.every((m) => r[m].state === 'filled');
}
export function openHedges(records: HedgeRecord[]) {
  const closed = new Set(records.filter((r) => complete(r) && r.closes).map((r) => r.closes));
  return records.filter((r) => !closed.has(r.hedgeId) && (!r.plan.unwind || (!r.closes && !complete(r))));
}
export function dailyUsage(records: HedgeRecord[], day: string) {
  return records.reduce(
    (sum, r) => markets.reduce((n, m) => (r[m].day === day ? n.plus(r.plan[m].riskNotional) : n), sum),
    new D(0),
  );
}
export function describe(r: HedgeRecord) {
  const state = complete(r)
    ? r.plan.unwind
      ? 'unwound'
      : 'hedged'
    : markets.some((m) => r[m].state !== 'planned')
      ? 'reconciliation-required'
      : 'planned';
  const base = (m: Market) => {
    if (r[m].state === 'planned') return new D(0);
    if (r[m].filledQuantity == null) return undefined;
    return new D(r[m].filledQuantity).times(r.plan[m].baseQuantity).div(r.plan[m].quantity);
  };
  const s = base('spot'),
    p = base('perp');
  const filledDeltaMismatchBps =
    s && p ? (D.max(s, p).isZero() ? '0' : s.minus(p).abs().times(10000).div(D.max(s, p)).toFixed()) : null;
  const { request: _request, ...rest } = r;
  return { ...rest, state, filledDeltaMismatchBps };
}
export interface Transaction {
  records: Map<string, HedgeRecord>;
  append(event: Event): Promise<void>;
}
export class HedgeJournal {
  constructor(readonly path = 'hedges.jsonl') {}
  async transaction<T>(work: (tx: Transaction) => Promise<T>): Promise<T> {
    const file = await open(this.path, 'a+', 0o600);
    let locked = false;
    try {
      const until = Date.now() + 60000;
      while (!(locked = locks.tryLock(file.fd))) {
        check(Date.now() < until, 'Journal lock timed out');
        await delay(25);
      }
      // An fsynced intent must survive loss of both file data and directory cache.
      if (process.platform !== 'win32') {
        const dir = await open(dirname(this.path), 'r');
        try {
          await dir.sync();
        } finally {
          await dir.close();
        }
      }
      const buf = await file.readFile(),
        end = buf.lastIndexOf(10) + 1;
      const records = new Map<string, HedgeRecord>();
      try {
        for (const line of buf.subarray(0, end).toString().split('\n').slice(0, -1)) {
          const row = JSON.parse(line);
          check(row.v === 1, 'Unknown journal version');
          replay(records, row.event);
        }
      } catch {
        throw new ScannerError('Journal contains a corrupt complete record');
      }
      // Every durable event includes its newline. No side effect can precede its sync.
      if (end < buf.length) {
        await file.truncate(end);
        await file.sync();
      }
      return await work({
        records,
        async append(event) {
          const line = JSON.stringify({ v: 1, at: new Date().toISOString(), event }) + '\n';
          replay(records, event);
          await file.appendFile(line);
          await file.sync();
        },
      });
    } finally {
      try {
        if (locked) locks.unlock(file.fd);
      } finally {
        await file.close();
      }
    }
  }
  status(live = false, maxDailyNotional = '500') {
    return this.transaction(async ({ records }) => {
      const rows = [...records.values()].filter((r) => r.live === live);
      const utcDay = new Date().toISOString().slice(0, 10),
        used = dailyUsage(rows, utcDay);
      const open = openHedges(rows);
      return {
        mode: live ? 'live' : 'dry-run',
        utcDay,
        dailyNotional: used.toFixed(),
        remainingDailyNotional: D.max(0, nonnegative(maxDailyNotional).minus(used)).toFixed(),
        openHedges: open.length,
        hedges: rows.map((r) => ({ ...describe(r), open: open.includes(r) })),
      };
    });
  }
}
