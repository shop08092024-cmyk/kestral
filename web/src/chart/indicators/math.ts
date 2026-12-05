/** Series helpers shared by built-in and custom indicators. All return arrays aligned with input. */
export type Series = (number | null)[];

export function sma(values: number[], n: number): Series {
  const out: Series = new Array(values.length).fill(null);
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    sum += values[i];
    if (i >= n) sum -= values[i - n];
    if (i >= n - 1) out[i] = sum / n;
  }
  return out;
}

export function ema(values: number[], n: number): Series {
  const out: Series = new Array(values.length).fill(null);
  const k = 2 / (n + 1);
  let prev: number | null = null;
  let seed = 0;
  for (let i = 0; i < values.length; i++) {
    if (prev === null) {
      seed += values[i];
      if (i === n - 1) {
        prev = seed / n;
        out[i] = prev;
      }
    } else {
      prev = values[i] * k + prev * (1 - k);
      out[i] = prev;
    }
  }
  return out;
}

/** Wilder's smoothing (RMA) */
export function rma(values: number[], n: number): Series {
  const out: Series = new Array(values.length).fill(null);
  let prev: number | null = null;
  let seed = 0;
  for (let i = 0; i < values.length; i++) {
    if (prev === null) {
      seed += values[i];
      if (i === n - 1) {
        prev = seed / n;
        out[i] = prev;
      }
    } else {
      prev = (prev * (n - 1) + values[i]) / n;
      out[i] = prev;
    }
  }
  return out;
}

export function stdev(values: number[], n: number): Series {
  const out: Series = new Array(values.length).fill(null);
  for (let i = n - 1; i < values.length; i++) {
    let s = 0;
    for (let j = i - n + 1; j <= i; j++) s += values[j];
    const m = s / n;
    let v = 0;
    for (let j = i - n + 1; j <= i; j++) v += (values[j] - m) ** 2;
    out[i] = Math.sqrt(v / n);
  }
  return out;
}

export function trueRange(high: number[], low: number[], close: number[]): number[] {
  return high.map((h, i) => (i === 0 ? h - low[i] : Math.max(h - low[i], Math.abs(h - close[i - 1]), Math.abs(low[i] - close[i - 1]))));
}

export function highest(values: number[], n: number): Series {
  return values.map((_, i) => (i < n - 1 ? null : Math.max(...values.slice(i - n + 1, i + 1))));
}

export function lowest(values: number[], n: number): Series {
  return values.map((_, i) => (i < n - 1 ? null : Math.min(...values.slice(i - n + 1, i + 1))));
}

/** apply fn on a series that may contain nulls (nulls are skipped for the seed) */
export function onNonNull(series: Series, fn: (v: number[]) => Series): Series {
  const start = series.findIndex((v) => v !== null);
  if (start < 0) return series.map(() => null);
  const inner = fn(series.slice(start) as number[]);
  return [...new Array(start).fill(null), ...inner];
}

export const helpers = { sma, ema, rma, stdev, trueRange, highest, lowest };
