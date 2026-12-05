import { computeSmc, DEFAULT_SMC, type SmcBar, type SmcResult } from './smc.js';
import { atr, ema, mulberry32, performance, type Bar, type ClosedTrade, type PerfMetrics } from './quant.js';

/**
 * Event-driven bar-by-bar backtester. Pure: no network, no database.
 *
 * No look-ahead: a setup is decided from bars 0..i only (indicators are causal,
 * SMC is recomputed on a trailing window ending at i) and can be filled from bar
 * i+1 onward. Fill model:
 *  - market entry: next bar's open plus slippage, taker fee
 *  - limit entry: filled when the bar trades through the price (at the open if it
 *    gaps through), maker fee; on the fill bar only the stop is checked, because
 *    the order of high and low inside a bar is unknown
 *  - stop: taker fee plus slippage, at the open if price gaps through it
 *  - target: resting limit, maker fee, filled at the target
 *  - stop and target inside the same bar: counted as a stop (pessimistic)
 *  - time exit after `maxHoldBars` at the close, taker fee plus slippage
 *  - funding: a constant assumed rate per 8h on notional; longs pay when positive
 * Fees include GST (Delta India). One position at a time per strategy.
 */

export interface Costs {
  takerPct: number;
  makerPct: number;
  gstPct: number;
  slippageBps: number;
  /** assumed funding rate per 8 hours, percent; historical funding is not fetched */
  fundingPer8hPct: number;
}

export const DEFAULT_COSTS: Costs = { takerPct: 0.05, makerPct: 0.02, gstPct: 18, slippageBps: 2, fundingPer8hPct: 0.01 };

export interface Sizing {
  capital: number;
  /** fraction of capital risked per trade (distance entry -> stop) */
  riskFrac: number;
  maxLeverage: number;
}

export const DEFAULT_SIZING: Sizing = { capital: 1000, riskFrac: 0.01, maxLeverage: 20 };

export interface Setup {
  /** bar the decision was made on (its close is known) */
  i: number;
  side: 1 | -1;
  type: 'market' | 'limit';
  /** limit price; ignored for market */
  price: number;
  stop: number;
  /** a pending limit is cancelled after this many bars */
  validBars: number;
  /** zone identity: the same zone is only traded once */
  key: string;
}

export interface StrategyDef {
  id: string;
  name: string;
  description: string;
  baseline?: boolean;
}

export const STRATEGIES: StrategyDef[] = [
  { id: 'ob_retest', name: 'Order block retest', description: 'In the SMC trend, a limit at the newest unbroken order block edge; stop beyond the block.' },
  { id: 'fvg_continuation', name: 'FVG continuation', description: 'In the SMC trend, a limit at the newest unfilled fair value gap; stop beyond the gap.' },
  { id: 'sweep_reversal', name: 'Liquidity sweep reversal', description: 'A swing high/low is swept and the candle closes back inside; market entry, stop beyond the sweep wick.' },
  { id: 'ema_trend', name: 'EMA 20/50 cross', description: 'Baseline: market entry on an EMA20/EMA50 cross, stop 1.5 ATR.', baseline: true },
  { id: 'random', name: 'Random entries', description: 'Baseline: random side at random times, stop 1.5 ATR, same exits and costs.', baseline: true },
];

export interface Context {
  bars: Bar[];
  atr: number[];
  e20: number[];
  e50: number[];
  smcBars: SmcBar[];
  smcCache: Map<number, SmcResult>;
}

export function makeContext(bars: Bar[]): Context {
  const closes = bars.map((b) => b.close);
  return {
    bars,
    atr: atr(bars),
    e20: ema(closes, 20),
    e50: ema(closes, 50),
    smcBars: bars.map((b) => ({ timestamp: b.time, open: b.open, high: b.high, low: b.low, close: b.close })),
    smcCache: new Map(),
  };
}

const SMC_WINDOW = 200;

/** SMC as it looked at the close of bar i */
export function smcAt(ctx: Context, i: number): SmcResult {
  let r = ctx.smcCache.get(i);
  if (!r) {
    r = computeSmc(ctx.smcBars.slice(Math.max(0, i - SMC_WINDOW + 1), i + 1), DEFAULT_SMC);
    ctx.smcCache.set(i, r);
  }
  return r;
}

/** The setup a strategy sees at the close of bar i, or null. */
export function setupAt(id: string, ctx: Context, i: number, rand?: () => number): Setup | null {
  const { bars } = ctx;
  const a = ctx.atr[i];
  const b = bars[i];
  if (!Number.isFinite(a) || a <= 0 || i < 60) return null;

  if (id === 'ob_retest' || id === 'fvg_continuation') {
    const s = smcAt(ctx, i);
    if (!s.trend) return null;
    const bull = s.trend === 'bullish';
    const ob = id === 'ob_retest';
    const zones = s.zones.filter((z) => z.bull === bull && (ob ? z.kind === 'orderBlock' : z.kind === 'fvg' && z.label === 'FVG'));
    const z = zones[zones.length - 1];
    if (!z) return null;
    const height = z.top - z.bottom;
    if (height <= 0 || height > 2.5 * a) return null;
    // price must be away from the zone (waiting for a retest) but not far
    const dist = bull ? b.close - z.top : z.bottom - b.close;
    if (dist <= 0 || dist > 3 * a) return null;
    const pad = (ob ? 0.1 : 0.25) * a;
    return {
      i,
      side: bull ? 1 : -1,
      type: 'limit',
      price: bull ? z.top : z.bottom,
      stop: bull ? z.bottom - pad : z.top + pad,
      validBars: 16,
      key: `${id}:${z.from}:${z.bull}`,
    };
  }

  if (id === 'sweep_reversal') {
    const s = smcAt(ctx, i);
    const sw = s.lines.find((l) => l.label === 'Sweep' && l.to === b.time);
    if (!sw) return null;
    const long = sw.bull; // a swept low is bullish
    if (long ? b.close <= sw.price : b.close >= sw.price) return null;
    const stop = long ? b.low - 0.1 * a : b.high + 0.1 * a;
    if (Math.abs(b.close - stop) > 2.5 * a) return null;
    return { i, side: long ? 1 : -1, type: 'market', price: NaN, stop, validBars: 1, key: `sweep:${sw.from}:${sw.to}` };
  }

  if (id === 'ema_trend') {
    const { e20, e50 } = ctx;
    const up = e20[i] > e50[i] && e20[i - 1] <= e50[i - 1];
    const down = e20[i] < e50[i] && e20[i - 1] >= e50[i - 1];
    if (!up && !down) return null;
    return { i, side: up ? 1 : -1, type: 'market', price: NaN, stop: up ? b.close - 1.5 * a : b.close + 1.5 * a, validBars: 1, key: `ema:${i}` };
  }

  if (id === 'random' && rand) {
    if (rand() > 0.03) return null;
    const long = rand() < 0.5;
    return { i, side: long ? 1 : -1, type: 'market', price: NaN, stop: long ? b.close - 1.5 * a : b.close + 1.5 * a, validBars: 1, key: `rnd:${i}` };
  }
  return null;
}

/** All setups of a strategy over the history. Async so long runs do not block the server. */
export async function generateSetups(id: string, ctx: Context, seed = 1): Promise<(Setup | null)[]> {
  const rand = id === 'random' ? mulberry32(seed) : undefined;
  const out: (Setup | null)[] = [];
  for (let i = 0; i < ctx.bars.length; i++) {
    out.push(setupAt(id, ctx, i, rand));
    if (i % 25 === 24) await new Promise((r) => setImmediate(r));
  }
  return out;
}

export interface SimTrade extends ClosedTrade {
  entry: number;
  exit: number;
  stop: number;
  target: number;
  reason: 'target' | 'stop' | 'time';
  key: string;
}

/** Fill the setups against the bars with a given reward:risk. */
export function simulate(bars: Bar[], setups: (Setup | null)[], rr: number, costs: Costs = DEFAULT_COSTS, sizing: Sizing = DEFAULT_SIZING, maxHoldBars = 96): SimTrade[] {
  const tax = 1 + costs.gstPct / 100;
  const taker = (costs.takerPct / 100) * tax;
  const maker = (costs.makerPct / 100) * tax;
  const slip = costs.slippageBps / 10_000;
  const trades: SimTrade[] = [];
  const used = new Set<string>();

  let pending: Setup | null = null;
  let pendingUntil = 0;
  let pos: { side: 1 | -1; entry: number; stop: number; target: number; qty: number; fillBar: number; fees: number; riskUsd: number; key: string; entrySlip: number } | null = null;

  const open = (s: Setup, entry: number, feeRate: number, i: number): boolean => {
    const risk = Math.abs(entry - s.stop);
    if (!(risk > 0) || (s.side > 0 ? s.stop >= entry : s.stop <= entry)) return false;
    let qty = (sizing.capital * sizing.riskFrac) / risk;
    qty = Math.min(qty, (sizing.capital * sizing.maxLeverage) / entry);
    const target = entry + s.side * rr * risk;
    pos = { side: s.side, entry, stop: s.stop, target, qty, fillBar: i, fees: qty * entry * feeRate, riskUsd: qty * risk, key: s.key, entrySlip: s.type === 'market' ? qty * entry * slip : 0 };
    used.add(s.key);
    return true;
  };

  const close = (i: number, exit: number, feeRate: number, reason: SimTrade['reason']) => {
    const p = pos!;
    const fees = p.fees + p.qty * exit * feeRate;
    const hours = (bars[i].time - bars[p.fillBar].time) / 3_600_000;
    const funding = p.side * p.qty * p.entry * (costs.fundingPer8hPct / 100) * (hours / 8);
    const pnl = p.side * (exit - p.entry) * p.qty - fees - funding;
    // slippage is already inside the fill prices; measure it against the unslipped reference
    const slipCost = p.entrySlip + (reason === 'target' ? 0 : p.qty * exit * slip);
    trades.push({
      entryTime: bars[p.fillBar].time, exitTime: bars[i].time, side: p.side, pnl, r: pnl / p.riskUsd, fees, costR: (fees + funding + slipCost) / p.riskUsd,
      entry: p.entry, exit, stop: p.stop, target: p.target, reason, key: p.key,
    });
    pos = null;
  };

  /** exits on bar i; on a limit fill bar only the stop may be checked */
  const exits = (i: number, stopOnly: boolean) => {
    const p = pos!;
    const b = bars[i];
    const long = p.side > 0;
    const stopHit = long ? b.low <= p.stop : b.high >= p.stop;
    if (stopHit) {
      const px = long ? Math.min(b.open, p.stop) * (1 - slip) : Math.max(b.open, p.stop) * (1 + slip);
      return close(i, px, taker, 'stop');
    }
    if (!stopOnly && (long ? b.high >= p.target : b.low <= p.target)) {
      const px = long ? Math.max(b.open, p.target) : Math.min(b.open, p.target);
      return close(i, px, maker, 'target');
    }
    if (i - p.fillBar >= maxHoldBars) close(i, b.close * (1 - p.side * slip), taker, 'time');
  };

  for (let i = 0; i < bars.length; i++) {
    const b = bars[i];
    if (pos) {
      exits(i, false);
    } else if (pending) {
      const s: Setup = pending;
      if (i > pendingUntil) pending = null;
      else if (s.type === 'market') {
        pending = null;
        const entry = b.open * (1 + s.side * slip);
        if (open(s, entry, taker, i)) exits(i, false);
      } else if (s.side > 0 ? b.low <= s.price : b.high >= s.price) {
        pending = null;
        const entry = s.side > 0 ? Math.min(b.open, s.price) : Math.max(b.open, s.price);
        if (open(s, entry, maker, i)) exits(i, true);
      }
    }
    if (!pos && !pending) {
      const s = setups[i];
      if (s && !used.has(s.key)) {
        pending = s;
        pendingUntil = i + (s.type === 'market' ? 1 : s.validBars);
      }
    }
  }
  return trades;
}

// ------------------------------------------------------------------ validation

export const RR_GRID = [1.5, 2, 3];
const DEFAULT_RR = 2;

export interface Fold {
  from: number;
  to: number;
  chosenRr: number;
  trainExpectancyR: number | null;
  trainTrades: number;
  test: PerfMetrics;
}

export interface StrategyReport {
  id: string;
  name: string;
  description: string;
  baseline: boolean;
  full: PerfMetrics;
  inSample: PerfMetrics;
  outOfSample: PerfMetrics;
  walkForward: { folds: Fold[]; oos: PerfMetrics; curve: { t: number; equity: number }[] };
  verdict: { label: 'edge' | 'no-edge' | 'insufficient'; reasons: string[] };
}

const within = (ts: SimTrade[], from: number, to: number) => ts.filter((t) => t.entryTime >= from && t.entryTime < to);

/**
 * Walk-forward: history is cut into `folds` equal windows. For each window after the
 * first, the reward:risk with the best total R on the previous window is chosen and
 * then measured, unseen, on this window. Only the measured windows count as
 * out-of-sample. A simple 70/30 split at the default 2R is reported as well.
 */
export function validate(bars: Bar[], byRr: Map<number, SimTrade[]>, sizing: Sizing, folds = 5) {
  const t0 = bars[0].time;
  const t1 = bars[bars.length - 1].time + 1;
  const edges = Array.from({ length: folds + 1 }, (_, k) => t0 + ((t1 - t0) * k) / folds);
  const out: Fold[] = [];
  const oosTrades: SimTrade[] = [];
  for (let f = 1; f < folds; f++) {
    let chosenRr = DEFAULT_RR;
    let best = -Infinity;
    let trainTrades = 0;
    for (const rr of RR_GRID) {
      const train = within(byRr.get(rr)!, edges[f - 1], edges[f]);
      const total = train.reduce((s, t) => s + t.r, 0);
      if (train.length >= 5 && total > best) {
        best = total;
        chosenRr = rr;
        trainTrades = train.length;
      }
    }
    const test = within(byRr.get(chosenRr)!, edges[f], edges[f + 1]);
    oosTrades.push(...test);
    const trainList = within(byRr.get(chosenRr)!, edges[f - 1], edges[f]);
    out.push({
      from: edges[f],
      to: edges[f + 1],
      chosenRr,
      trainTrades: trainTrades || trainList.length,
      trainExpectancyR: trainList.length ? trainList.reduce((s, t) => s + t.r, 0) / trainList.length : null,
      test: performance(test, sizing.capital),
    });
  }
  const split = t0 + (t1 - t0) * 0.7;
  const base = byRr.get(DEFAULT_RR)!;
  let eq = sizing.capital;
  const curve = [...oosTrades].sort((a, b) => a.exitTime - b.exitTime).map((t) => ({ t: t.exitTime, equity: (eq += t.pnl) }));
  return {
    full: performance(base, sizing.capital),
    inSample: performance(within(base, t0, split), sizing.capital),
    outOfSample: performance(within(base, split, t1), sizing.capital),
    walkForward: { folds: out, oos: performance(oosTrades, sizing.capital), curve },
    oosWindow: [edges[1], t1] as const,
  };
}

/** A strategy only counts as having an edge when it survives all of these. */
export function verdict(oos: PerfMetrics, randomP95: number | null): StrategyReport['verdict'] {
  const reasons: string[] = [];
  if (oos.trades < 30) return { label: 'insufficient', reasons: [`only ${oos.trades} out-of-sample trades; at least 30 are needed to judge`] };
  const e = oos.expectancyR ?? 0;
  if (e <= 0) reasons.push(`out-of-sample expectancy ${e.toFixed(2)}R is not positive after costs`);
  if ((oos.profitFactor ?? 0) < 1.1) reasons.push(`profit factor ${(oos.profitFactor ?? 0).toFixed(2)} is below 1.1`);
  if (randomP95 !== null && e <= randomP95) reasons.push(`does not beat 95% of random-entry runs (${randomP95.toFixed(2)}R)`);
  if (reasons.length) return { label: 'no-edge', reasons };
  return { label: 'edge', reasons: [`expectancy ${e.toFixed(2)}R over ${oos.trades} unseen trades, profit factor ${(oos.profitFactor ?? 0).toFixed(2)}, beats random entries`] };
}
