/**
 * Pure quantitative helpers shared by the backtester, the opportunity scanner and
 * tests: causal indicators (value at i only uses bars <= i), market regime
 * classification and trade-list performance metrics. No network, no AI.
 */

export interface Bar {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export function ema(values: number[], n: number): number[] {
  const out = new Array<number>(values.length).fill(NaN);
  const k = 2 / (n + 1);
  let prev = NaN;
  for (let i = 0; i < values.length; i++) {
    if (i === n - 1) prev = values.slice(0, n).reduce((s, v) => s + v, 0) / n;
    else if (i >= n) prev = values[i] * k + prev * (1 - k);
    out[i] = prev;
  }
  return out;
}

/** Wilder ATR */
export function atr(bars: Bar[], n = 14): number[] {
  const out = new Array<number>(bars.length).fill(NaN);
  let prev = NaN;
  let sum = 0;
  for (let i = 0; i < bars.length; i++) {
    const b = bars[i];
    const tr = i === 0 ? b.high - b.low : Math.max(b.high - b.low, Math.abs(b.high - bars[i - 1].close), Math.abs(b.low - bars[i - 1].close));
    if (i < n) {
      sum += tr;
      if (i === n - 1) prev = sum / n;
    } else prev = (prev * (n - 1) + tr) / n;
    out[i] = prev;
  }
  return out;
}

/** Kaufman efficiency ratio: 1 = straight line, 0 = pure noise */
export function efficiency(closes: number[], i: number, n = 20): number {
  if (i < n) return NaN;
  let path = 0;
  for (let k = i - n + 1; k <= i; k++) path += Math.abs(closes[k] - closes[k - 1]);
  return path === 0 ? 0 : Math.abs(closes[i] - closes[i - n]) / path;
}

export type Regime = 'trending' | 'ranging' | 'accumulation' | 'distribution' | 'uncertain';
export type Volatility = 'high' | 'normal' | 'low';

export interface RegimeInfo {
  regime: Regime;
  volatility: Volatility;
  direction: 1 | -1 | 0;
  /** efficiency ratio over 20 bars */
  er: number;
  /** where today's ATR sits among the last 200 ATR values, 0..100 */
  atrPercentile: number;
  /** close position inside the last 50-bar range, 0 = low, 1 = high */
  rangePos: number;
  explain: string;
}

/**
 * Rule-based regime. Thresholds are conventional, not fitted:
 * ER >= 0.35 with EMA20/EMA50 agreeing = trending; ER < 0.2 = ranging, which is
 * called accumulation / distribution when the range follows a prior fall / rise
 * of more than 3 ATR. Volatility is the ATR percentile (>= 85 high, <= 15 low).
 */
export function classifyRegime(bars: Bar[]): RegimeInfo {
  const i = bars.length - 1;
  const closes = bars.map((b) => b.close);
  const a = atr(bars);
  const e20 = ema(closes, 20);
  const e50 = ema(closes, 50);
  const er = efficiency(closes, i);
  const hist = a.slice(Math.max(0, i - 199), i + 1).filter(Number.isFinite);
  const atrPercentile = hist.length ? (100 * hist.filter((v) => v <= a[i]).length) / hist.length : 50;
  const recent = bars.slice(-50);
  const hi = Math.max(...recent.map((b) => b.high));
  const lo = Math.min(...recent.map((b) => b.low));
  const rangePos = hi > lo ? (closes[i] - lo) / (hi - lo) : 0.5;
  const volatility: Volatility = atrPercentile >= 85 ? 'high' : atrPercentile <= 15 ? 'low' : 'normal';
  const emaDir = e20[i] > e50[i] && closes[i] > e50[i] ? 1 : e20[i] < e50[i] && closes[i] < e50[i] ? -1 : 0;

  let regime: Regime = 'uncertain';
  let direction: 1 | -1 | 0 = 0;
  let why = '';
  if (!Number.isFinite(er) || !Number.isFinite(e50[i])) {
    why = 'not enough history';
  } else if (er >= 0.35 && emaDir !== 0) {
    regime = 'trending';
    direction = emaDir;
    why = `efficiency ${er.toFixed(2)} >= 0.35 and EMA20 ${emaDir > 0 ? 'above' : 'below'} EMA50`;
  } else if (er < 0.2) {
    const before = bars.slice(-100, -50);
    const move = before.length ? closes[i - 50] - before[0].close : 0;
    if (Number.isFinite(a[i]) && move < -3 * a[i]) {
      regime = 'accumulation';
      why = `range (efficiency ${er.toFixed(2)}) after a fall of ${(move / a[i]).toFixed(1)} ATR`;
    } else if (Number.isFinite(a[i]) && move > 3 * a[i]) {
      regime = 'distribution';
      why = `range (efficiency ${er.toFixed(2)}) after a rise of ${(move / a[i]).toFixed(1)} ATR`;
    } else {
      regime = 'ranging';
      why = `efficiency ${er.toFixed(2)} < 0.2`;
    }
  } else {
    why = `efficiency ${er.toFixed(2)} between range and trend${emaDir === 0 ? ', EMAs mixed' : ''}`;
    direction = emaDir;
  }
  return { regime, volatility, direction, er, atrPercentile, rangePos, explain: `${why}; ATR at ${atrPercentile.toFixed(0)}th percentile` };
}

// ------------------------------------------------------------------ metrics

export interface ClosedTrade {
  entryTime: number;
  exitTime: number;
  side: 1 | -1;
  /** net result in USD, after fees, slippage and funding */
  pnl: number;
  /** net result in multiples of the planned risk */
  r: number;
  fees: number;
  /** fees, slippage and funding as a multiple of the planned risk */
  costR?: number;
}

export interface PerfMetrics {
  trades: number;
  winRate: number | null;
  profitFactor: number | null;
  /** average R per trade */
  expectancyR: number | null;
  avgWinR: number | null;
  avgLossR: number | null;
  netPnl: number;
  fees: number;
  /** average trading cost per trade in R: how much of the stop distance fees and slippage eat */
  avgCostR: number | null;
  /** largest peak-to-trough fall of the equity curve, USD and fraction of peak */
  maxDrawdown: number;
  maxDrawdownPct: number;
  /** annualised, from daily equity changes (0 on flat days) */
  sharpe: number | null;
  maxWinStreak: number;
  maxLossStreak: number;
}

export function performance(trades: ClosedTrade[], startEquity: number): PerfMetrics {
  const wins = trades.filter((t) => t.pnl > 0);
  const losses = trades.filter((t) => t.pnl <= 0);
  const grossWin = wins.reduce((s, t) => s + t.pnl, 0);
  const grossLoss = -losses.reduce((s, t) => s + t.pnl, 0);
  const avg = (xs: number[]) => (xs.length ? xs.reduce((s, v) => s + v, 0) / xs.length : null);

  let equity = startEquity;
  let peak = startEquity;
  let maxDrawdown = 0;
  let maxDrawdownPct = 0;
  let streak = 0;
  let maxWinStreak = 0;
  let maxLossStreak = 0;
  const daily = new Map<number, number>();
  for (const t of [...trades].sort((a, b) => a.exitTime - b.exitTime)) {
    equity += t.pnl;
    peak = Math.max(peak, equity);
    if (peak - equity > maxDrawdown) {
      maxDrawdown = peak - equity;
      maxDrawdownPct = (peak - equity) / peak;
    }
    streak = t.pnl > 0 ? Math.max(1, streak + 1) : Math.min(-1, streak - 1);
    maxWinStreak = Math.max(maxWinStreak, streak);
    maxLossStreak = Math.max(maxLossStreak, -streak);
    const day = Math.floor(t.exitTime / 86_400_000);
    daily.set(day, (daily.get(day) ?? 0) + t.pnl);
  }

  let sharpe: number | null = null;
  if (trades.length >= 2) {
    const first = Math.floor(Math.min(...trades.map((t) => t.exitTime)) / 86_400_000);
    const last = Math.floor(Math.max(...trades.map((t) => t.exitTime)) / 86_400_000);
    const rets: number[] = [];
    let eq = startEquity;
    for (let d = first; d <= last; d++) {
      const p = daily.get(d) ?? 0;
      rets.push(p / eq);
      eq += p;
    }
    const m = rets.reduce((s, v) => s + v, 0) / rets.length;
    const sd = Math.sqrt(rets.reduce((s, v) => s + (v - m) ** 2, 0) / Math.max(1, rets.length - 1));
    if (sd > 0) sharpe = (m / sd) * Math.sqrt(365); // crypto trades every day
  }

  return {
    trades: trades.length,
    winRate: trades.length ? wins.length / trades.length : null,
    profitFactor: grossLoss > 0 ? grossWin / grossLoss : wins.length ? Infinity : null,
    expectancyR: avg(trades.map((t) => t.r)),
    avgWinR: avg(wins.map((t) => t.r)),
    avgLossR: avg(losses.map((t) => t.r)),
    netPnl: trades.reduce((s, t) => s + t.pnl, 0),
    fees: trades.reduce((s, t) => s + t.fees, 0),
    avgCostR: avg(trades.filter((t) => t.costR !== undefined).map((t) => t.costR!)),
    maxDrawdown,
    maxDrawdownPct,
    sharpe,
    maxWinStreak,
    maxLossStreak,
  };
}

/** Small deterministic PRNG so random baselines are reproducible. */
export function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
