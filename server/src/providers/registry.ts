import { DeltaMarketData, DeltaTrading } from './delta/provider.js';
import type { MarketDataProvider, TradingProvider } from './types.js';

/**
 * Provider registry. Add new brokers here, e.g.
 *   marketProviders.set('kite', new KiteMarketData());
 *   tradingProviders.set('kite', new KiteTrading());
 * and add the id to EXCHANGES so the Settings page offers it.
 */
export const marketProviders = new Map<string, MarketDataProvider>();
export const tradingProviders = new Map<string, TradingProvider>();

marketProviders.set('delta', new DeltaMarketData());
tradingProviders.set('delta', new DeltaTrading());

export const EXCHANGES = [{ id: 'delta', name: 'Delta Exchange India' }];

export const DEFAULT_PROVIDER = 'delta';

export function getMarket(id?: string): MarketDataProvider {
  const p = marketProviders.get(id || DEFAULT_PROVIDER);
  if (!p) throw new Error(`Unknown market data provider "${id}"`);
  return p;
}

export function getTrading(id?: string): TradingProvider {
  const p = tradingProviders.get(id || DEFAULT_PROVIDER);
  if (!p) throw new Error(`Unknown trading provider "${id}"`);
  return p;
}
