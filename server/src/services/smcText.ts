import type { Candle } from '../providers/types.js';
import { computeSmc, DEFAULT_SMC } from '../lib/smc.js';

/** The same Smart Money Concepts drawn on the chart, described in text for Claude. */
export function smcText(cs: Candle[], label: string): string {
  const r = computeSmc(
    cs.slice(-300).map((c) => ({ timestamp: c.time, open: c.open, high: c.high, low: c.low, close: c.close })),
    DEFAULT_SMC,
  );
  const at = (t: number) => new Date(t).toISOString().slice(5, 16).replace('T', ' ');
  const lines = [...r.lines]
    .sort((a, b) => a.to - b.to)
    .map((l) => `- ${l.label}${l.kind === 'equilibrium' ? '' : ` (${l.bull ? 'bullish' : 'bearish'}, ${at(l.to)})`} at ${l.price.toFixed(2)}`);
  const zones = r.zones.map((z) => `- ${z.bull ? 'bullish' : 'bearish'} ${z.label === 'IFVG' ? 'inverse fair value gap (filled gap that flipped role)' : z.kind === 'fvg' ? 'unfilled fair value gap' : 'unbroken order block'} ${z.bottom.toFixed(2)} to ${z.top.toFixed(2)} (from ${at(z.from)})`);
  return `${label}: structure ${r.trend ?? 'unclear'}.\n${[...lines, ...zones].join('\n') || '- nothing detected'}`;
}
