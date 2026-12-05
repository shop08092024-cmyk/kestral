import { aggregateCandles, bucketStart, normalizeTf, pickBaseTimeframe, tfToMs } from '../lib/timeframe.js';
import type { Candle, MarketDataProvider } from '../providers/types.js';

export function isNative(p: MarketDataProvider, tf: string) {
  return p.nativeTimeframes.includes(normalizeTf(tf));
}

/** Candles for any timeframe; non-native ones are aggregated from the best base resolution. */
export async function getCandlesAnyTf(p: MarketDataProvider, symbol: string, tfRaw: string, fromMs: number, toMs: number): Promise<Candle[]> {
  const tf = normalizeTf(tfRaw);
  if (isNative(p, tf)) return p.getCandles(symbol, tf, fromMs, toMs);
  const base = pickBaseTimeframe(tf, p.nativeTimeframes);
  const start = bucketStart(fromMs, tf);
  const baseCandles = await p.getCandles(symbol, base, start, toMs);
  return aggregateCandles(baseCandles, tf);
}

/** Default history window for `limit` bars ending at `toMs`. */
export function rangeForLimit(tf: string, limit: number, toMs: number) {
  return { from: toMs - tfToMs(tf) * limit, to: toMs };
}
