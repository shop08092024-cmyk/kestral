import type { FlowColumn } from '../types';

/**
 * Display-only clean-up of the heatmap. Large orders on Delta are re-placed a few
 * cents away every few seconds, which breaks walls into pieces. Merging buckets
 * into wider price rows and averaging each row over a short time window turns
 * them back into steady bands. Recorded data and the AI input are not changed.
 */
export function smoothColumns(columns: FlowColumn[], group: number, smoothMs: number): FlowColumn[] {
  if (group <= 1 && smoothMs <= 0) return columns;
  const grouped = columns.map((c) => {
    const lo = Math.round(c.lo / group);
    const sizes = new Array<number>(Math.round((c.lo + c.sizes.length - 1) / group) - lo + 1).fill(0);
    c.sizes.forEach((q, i) => (sizes[Math.round((c.lo + i) / group) - lo] += q));
    const traded = new Map<number, [number, number, number]>();
    for (const [idx, buy, sell] of c.trades) {
      const key = Math.round(idx / group);
      const v = traded.get(key) ?? [key, 0, 0];
      v[1] += buy;
      v[2] += sell;
      traded.set(key, v);
    }
    return { ...c, lo, sizes, trades: [...traded.values()] };
  });
  if (smoothMs <= 0) return grouped;

  const sum = new Map<number, number>();
  const add = (c: FlowColumn, sign: 1 | -1) => c.sizes.forEach((q, i) => q && sum.set(c.lo + i, (sum.get(c.lo + i) ?? 0) + sign * q));
  let first = 0;
  return grouped.map((c, i) => {
    add(c, 1);
    while (first < i && grouped[first].t <= c.t - smoothMs) add(grouped[first++], -1);
    const count = i - first + 1;
    const sizes = c.sizes.map((_, k) => {
      const v = (sum.get(c.lo + k) ?? 0) / count;
      return v >= 0.5 ? v : 0;
    });
    return { ...c, sizes };
  });
}
