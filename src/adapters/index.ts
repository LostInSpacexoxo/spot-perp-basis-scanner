import { binance } from './binance.js';
import { bitget } from './bitget.js';
import { bybit } from './bybit.js';
import { gateio } from './gateio.js';
import { htx } from './htx.js';
import { hyperliquid } from './hyperliquid.js';
import { kraken } from './kraken.js';
import { kucoin } from './kucoin.js';
import { okx } from './okx.js';
import { check, safeMessage, ScannerError, type Adapter, type Adapters, type Exchange } from '../types.js';
import type { Env, Venue } from './shared.js';

const venues = { binance, bitget, bybit, gateio, htx, hyperliquid, kraken, kucoin, okx };
type ClientStub<T> = {
  [K in keyof T]?: T[K] extends (...args: never[]) => unknown ? T[K] : ClientStub<T[K]>;
};
export type SDKClients = { [K in Exchange]?: ClientStub<ReturnType<(typeof venues)[K]['connect']>> };
const tracing = () =>
  ['BITGETTRACE', 'GATETRACE', 'HTXTRACE', 'KRAKENTRACE', 'KUCOINTRACE', 'BYBITTRACE'].some(
    (k) => process.env[k],
  );
const traceInterceptorsInstalled = tracing();
function publicError(e: unknown) {
  const err = e as { status?: number; statusCode?: number; response?: { status?: number } } | null;
  switch (err?.status ?? err?.statusCode ?? err?.response?.status) {
    case 429:
      return 'Exchange rate limit reached';
    case 403:
    case 451:
      return 'Exchange denied public access';
    case 404:
      return 'Market or endpoint unavailable';
    default:
      return safeMessage(e, 'Market data request failed or market not listed');
  }
}
export function baseSymbol(value: string) {
  check(typeof value === 'string' && /^[a-z0-9]{1,24}$/i.test(value), 'Invalid base symbol');
  return value.toUpperCase();
}
function adapter<C>(exchange: Exchange, v: Venue<C>, stub: ClientStub<C> | undefined, env: Env): Adapter {
  // A test stub need only implement the SDK calls exercised by its caller.
  const client = stub as C | undefined;
  let publicClient = client;
  return {
    exchange,
    async fetch(input) {
      try {
        publicClient ??= v.connect({});
        return await v.fetch(publicClient, baseSymbol(input));
      } catch (e) {
        throw new ScannerError(publicError(e));
      }
    },
    broker() {
      check(!traceInterceptorsInstalled && !tracing(), 'Disable SDK request tracing before live use');
      check(
        v.env.every((k) => env[k]?.trim()),
        'Missing live credentials for ' + exchange,
      );
      try {
        const raw = v.broker(client ?? v.connect(env), env);
        return {
          async validate() {
            try {
              await raw.validate();
            } catch {
              throw new ScannerError('Credential validation failed');
            }
          },
          async submit(leg, id) {
            try {
              return await raw.submit(leg, id);
            } catch {
              throw new ScannerError('Order submission unconfirmed');
            }
          },
          async cancel(leg, id, orderId) {
            try {
              await raw.cancel(leg, id, orderId);
            } catch {
              throw new ScannerError('Cancellation unconfirmed');
            }
          },
        };
      } catch {
        throw new ScannerError('Invalid exchange credentials');
      }
    },
  };
}
export function createAdapters({
  clients = {},
  env = process.env,
}: { clients?: SDKClients; env?: Env } = {}): Adapters {
  return {
    binance: adapter('binance', binance, clients.binance, env),
    bitget: adapter('bitget', bitget, clients.bitget, env),
    bybit: adapter('bybit', bybit, clients.bybit, env),
    gateio: adapter('gateio', gateio, clients.gateio, env),
    htx: adapter('htx', htx, clients.htx, env),
    hyperliquid: adapter('hyperliquid', hyperliquid, clients.hyperliquid, env),
    kraken: adapter('kraken', kraken, clients.kraken, env),
    kucoin: adapter('kucoin', kucoin, clients.kucoin, env),
    okx: adapter('okx', okx, clients.okx, env),
  };
}
