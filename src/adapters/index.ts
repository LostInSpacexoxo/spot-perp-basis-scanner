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

const venues = { binance,bitget,bybit,gateio,htx,hyperliquid,kraken,kucoin,okx };
export type SDKClients = { [K in Exchange]?: ReturnType<typeof venues[K]['connect']> };
export function baseSymbol(value: string) {
  check(typeof value === 'string' && /^[a-z0-9]{1,24}$/i.test(value),'Invalid base symbol');
  return value.toUpperCase();
}
function adapter<C>(exchange: Exchange, v: Venue<C>, client: C | undefined, env: Env): Adapter {
  let publicClient = client;
  return { exchange,
    async fetch(input) {
      try {
        publicClient ??= v.connect({});
        return await v.fetch(publicClient,baseSymbol(input));
      } catch (e) { throw new ScannerError(safeMessage(e,'Market data request failed or market not listed')) }
    },
    broker() {
      check(v.env.every(k => env[k]?.trim()),'Missing live credentials for ' + exchange);
      try {
        return v.broker(client ?? v.connect(env),env);
      } catch { throw new ScannerError('Invalid exchange credentials') }
    },
  };
}
export function createAdapters({ clients = {}, env = process.env }: { clients?: SDKClients; env?: Env } = {}): Adapters {
  return {
    binance:adapter('binance',binance,clients.binance,env), bitget:adapter('bitget',bitget,clients.bitget,env),
    bybit:adapter('bybit',bybit,clients.bybit,env), gateio:adapter('gateio',gateio,clients.gateio,env),
    htx:adapter('htx',htx,clients.htx,env), hyperliquid:adapter('hyperliquid',hyperliquid,clients.hyperliquid,env),
    kraken:adapter('kraken',kraken,clients.kraken,env), kucoin:adapter('kucoin',kucoin,clients.kucoin,env), okx:adapter('okx',okx,clients.okx,env),
  };
}
