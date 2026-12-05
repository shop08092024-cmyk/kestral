import type { KLineData } from 'klinecharts';

/** Heikin Ashi bar from a raw bar and the previous HA bar. */
export function haBar(raw: KLineData, prevHa: KLineData | null): KLineData {
  const close = (raw.open + raw.high + raw.low + raw.close) / 4;
  const open = prevHa ? (prevHa.open + prevHa.close) / 2 : (raw.open + raw.close) / 2;
  return {
    timestamp: raw.timestamp,
    open,
    close,
    high: Math.max(raw.high, open, close),
    low: Math.min(raw.low, open, close),
    volume: raw.volume,
    raw,
  };
}

export function toHeikinAshi(list: KLineData[], seed: KLineData | null = null): KLineData[] {
  const out: KLineData[] = new Array(list.length);
  let prev = seed;
  for (let i = 0; i < list.length; i++) {
    prev = haBar(list[i], prev);
    out[i] = prev;
  }
  return out;
}
