import type { Candle } from '../providers/types.js';

const UNIT_MS: Record<string, number> = {
  m: 60_000,
  h: 3_600_000,
  d: 86_400_000,
  w: 7 * 86_400_000,
};

/** Normalize '1D' -> '1d', '1W' -> '1w', '60' -> '1h'. Throws on invalid. */
export function normalizeTf(tf: string): string {
  const s = String(tf).trim();
  if (/^\d+$/.test(s)) {
    const mins = Number(s);
    if (mins % 1440 === 0) return `${mins / 1440}d`;
    if (mins % 60 === 0) return `${mins / 60}h`;
    return `${mins}m`;
  }
  const m = /^(\d+)\s*([mhdwMHDW])$/.exec(s);
  if (!m) throw new Error(`Invalid timeframe "${tf}"`);
  const n = Number(m[1]);
  if (n <= 0 || n > 1000) throw new Error(`Invalid timeframe "${tf}"`);
  // 'M' (month) is not supported; treat upper-case M as minutes only if lower-case
  const unit = m[2] === 'M' ? 'm' : m[2].toLowerCase();
  return `${n}${unit}`;
}

export function tfToMs(tf: string): number {
  const n = normalizeTf(tf);
  return Number(n.slice(0, -1)) * UNIT_MS[n.slice(-1)];
}

/** Weekly buckets start on Monday 00:00 UTC (epoch was a Thursday). */
export function tfOffsetMs(tf: string): number {
  return normalizeTf(tf).endsWith('w') ? 4 * 86_400_000 : 0;
}

export function bucketStart(timeMs: number, tf: string): number {
  const size = tfToMs(tf);
  const off = tfOffsetMs(tf);
  return Math.floor((timeMs - off) / size) * size + off;
}

/** Largest native timeframe that evenly divides `tf` (and shares its alignment). */
export function pickBaseTimeframe(tf: string, native: string[]): string {
  const target = tfToMs(tf);
  const candidates = native
    .map((n) => ({ n, ms: tfToMs(n) }))
    .filter((c) => c.ms <= target && target % c.ms === 0)
    .sort((a, b) => b.ms - a.ms);
  if (!candidates.length) throw new Error(`Timeframe ${tf} cannot be built from provider timeframes`);
  return candidates[0].n;
}

/** Aggregate ascending base candles into `tf` buckets. */
export function aggregateCandles(base: Candle[], tf: string): Candle[] {
  const out: Candle[] = [];
  let cur: Candle | null = null;
  for (const c of base) {
    const b = bucketStart(c.time, tf);
    if (!cur || cur.time !== b) {
      if (cur) out.push(cur);
      cur = { time: b, open: c.open, high: c.high, low: c.low, close: c.close, volume: c.volume };
    } else {
      cur.high = Math.max(cur.high, c.high);
      cur.low = Math.min(cur.low, c.low);
      cur.close = c.close;
      cur.volume += c.volume;
    }
  }
  if (cur) out.push(cur);
  return out;
}

/** Sort ascending and drop duplicate timestamps (last write wins). */
export function dedupeSort(candles: Candle[]): Candle[] {
  const map = new Map<number, Candle>();
  for (const c of candles) map.set(c.time, c);
  return [...map.values()].sort((a, b) => a.time - b.time);
}
