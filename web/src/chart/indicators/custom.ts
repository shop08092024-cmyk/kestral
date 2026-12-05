import type { KLineData } from 'klinecharts';
import { registerWithAliases } from './index';
import type { CustomIndicatorDef } from '../../types';
import { helpers } from './math';

export const CUSTOM_PREFIX = 'CUSTOM_';

export const CUSTOM_TEMPLATE = `// Receives candles: [{ time, open, high, low, close, volume }]
// and params: number[] (editable in the indicator settings).
// Helpers: sma, ema, rma, stdev, trueRange, highest, lowest
// Return an object of named series (arrays aligned with candles, null = no value),
// or a single array.
const close = candles.map(c => c.close);
const fast = ema(close, params[0] ?? 9);
const slow = ema(close, params[1] ?? 21);
return { fast, slow };
`;

type Fn = (candles: any[], params: number[], h: typeof helpers) => unknown;

export function compileCustom(code: string): Fn {
  // eslint-disable-next-line no-new-func
  const f = new Function('candles', 'params', 'h', `"use strict"; const { sma, ema, rma, stdev, trueRange, highest, lowest } = h;\n${code}`);
  return f as Fn;
}

function normalizeOutput(out: unknown, n: number): Record<string, (number | null)[]> {
  if (Array.isArray(out)) return { value: out as (number | null)[] };
  if (out && typeof out === 'object') {
    const res: Record<string, (number | null)[]> = {};
    for (const [k, v] of Object.entries(out as Record<string, unknown>)) if (Array.isArray(v)) res[k] = v as (number | null)[];
    if (Object.keys(res).length) return res;
  }
  throw new Error(`Indicator must return an array or an object of arrays (length ${n})`);
}

function sampleCandles(n = 120) {
  let p = 100;
  return Array.from({ length: n }, (_, i) => {
    const o = p;
    p = Math.max(1, p + Math.sin(i / 5) * 2 + (i % 7) - 3);
    return { time: i * 60_000, open: o, high: Math.max(o, p) + 1, low: Math.min(o, p) - 1, close: p, volume: 100 + i };
  });
}

/** Validate code by running it on synthetic candles; returns the series keys. */
export function testCustom(code: string, params: number[]): string[] {
  const fn = compileCustom(code);
  const candles = sampleCandles();
  const out = normalizeOutput(fn(candles, params, helpers), candles.length);
  return Object.keys(out);
}

export function registerCustomIndicator(def: CustomIndicatorDef) {
  const keys = testCustom(def.code, def.params);
  const fn = compileCustom(def.code);
  registerWithAliases({
    name: CUSTOM_PREFIX + def.id,
    shortName: def.name,
    calcParams: def.params,
    precision: 4,
    figures: keys.map((k) => ({ key: k, title: `${k}: `, type: 'line' })),
    calc: (d: KLineData[], ind) => {
      try {
        const candles = d.map((k) => ({ time: k.timestamp, open: k.open, high: k.high, low: k.low, close: k.close, volume: k.volume ?? 0 }));
        const out = normalizeOutput(fn(candles, ind.calcParams as number[], helpers), d.length);
        return d.map((_, i) => {
          const row: Record<string, number | undefined> = {};
          for (const k of keys) {
            const v = out[k]?.[i];
            row[k] = typeof v === 'number' && Number.isFinite(v) ? v : undefined;
          }
          return row;
        });
      } catch (e) {
        console.error(`[custom indicator ${def.name}]`, e);
        return d.map(() => ({}));
      }
    },
  });
}
