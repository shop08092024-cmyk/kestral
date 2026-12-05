/**
 * Smart Money Concepts detected from closed candles: market structure (BOS /
 * CHoCH), order blocks, fair value gaps, equal highs / lows, liquidity sweeps,
 * inverse FVGs, previous-day high / low and the premium / discount range. Pure calculation, no network or AI calls.
 */

export interface SmcBar {
  timestamp: number;
  open: number;
  high: number;
  low: number;
  close: number;
}

export interface SmcOptions {
  enabled: boolean;
  structure: boolean;
  orderBlocks: boolean;
  fvg: boolean;
  liquidity: boolean;
  premiumDiscount: boolean;
  /** redraw every N minutes; 0 = after every closed candle */
  refreshMinutes: number;
}

export const DEFAULT_SMC: SmcOptions = {
  enabled: true,
  structure: true,
  orderBlocks: true,
  fvg: true,
  liquidity: true,
  premiumDiscount: true,
  refreshMinutes: 0,
};

/** a horizontal segment between two candles, e.g. a break of structure */
export interface SmcLine {
  kind: 'structure' | 'liquidity' | 'equilibrium';
  from: number;
  to: number;
  price: number;
  label: string;
  bull: boolean;
}

/** a price box starting at a candle and running to the right edge */
export interface SmcZone {
  kind: 'orderBlock' | 'fvg';
  from: number;
  top: number;
  bottom: number;
  label: string;
  bull: boolean;
}

export interface SmcResult {
  lines: SmcLine[];
  zones: SmcZone[];
  trend: 'bullish' | 'bearish' | null;
}

/** candles needed on each side to confirm a swing point */
const SWING = 5;
const KEEP = { structure: 6, orderBlocks: 3, fvg: 3, equal: 2, sweeps: 3 };

interface Swing {
  i: number;
  price: number;
}

function averageRange(bars: SmcBar[]) {
  const recent = bars.slice(-100);
  return recent.reduce((s, b) => s + (b.high - b.low), 0) / Math.max(1, recent.length);
}

export function computeSmc(bars: SmcBar[], opt: SmcOptions): SmcResult {
  const empty: SmcResult = { lines: [], zones: [], trend: null };
  if (bars.length < SWING * 4) return empty;
  const atr = averageRange(bars);
  const last = bars.length - 1;

  const isPivot = (i: number, high: boolean) => {
    for (let k = i - SWING; k <= i + SWING; k++) {
      if (k === i) continue;
      if (high ? bars[k].high > bars[i].high : bars[k].low < bars[i].low) return false;
      // ties: only the first of equal extremes counts
      if (k < i && (high ? bars[k].high === bars[i].high : bars[k].low === bars[i].low)) return false;
    }
    return true;
  };

  const highs: Swing[] = [];
  const lows: Swing[] = [];
  const structure: SmcLine[] = [];
  const sweeps: SmcLine[] = [];
  const blocks: (SmcZone & { born: number })[] = [];
  let trend: SmcResult['trend'] = null;
  let activeHigh: (Swing & { swept?: boolean }) | null = null;
  let activeLow: (Swing & { swept?: boolean }) | null = null;

  /** the extreme candle of the pull-back that started the breaking move */
  const orderBlock = (from: number, to: number, bull: boolean) => {
    let best = from;
    for (let k = from; k < to; k++) if (bull ? bars[k].low < bars[best].low : bars[k].high > bars[best].high) best = k;
    blocks.push({ kind: 'orderBlock', from: bars[best].timestamp, top: bars[best].high, bottom: bars[best].low, bull, label: bull ? 'Bull OB' : 'Bear OB', born: to });
  };

  // walk forward so nothing uses information from the future
  for (let i = 0; i <= last; i++) {
    const p = i - SWING; // the pivot that becomes confirmed on this candle
    if (p >= SWING) {
      if (isPivot(p, true)) {
        highs.push({ i: p, price: bars[p].high });
        activeHigh = { i: p, price: bars[p].high };
      }
      if (isPivot(p, false)) {
        lows.push({ i: p, price: bars[p].low });
        activeLow = { i: p, price: bars[p].low };
      }
    }
    const b = bars[i];
    if (activeHigh) {
      if (b.close > activeHigh.price) {
        structure.push({ kind: 'structure', from: bars[activeHigh.i].timestamp, to: b.timestamp, price: activeHigh.price, label: trend === 'bearish' ? 'CHoCH' : 'BOS', bull: true });
        trend = 'bullish';
        orderBlock(activeHigh.i, i, true);
        activeHigh = null;
      } else if (b.high > activeHigh.price && !activeHigh.swept) {
        sweeps.push({ kind: 'liquidity', from: bars[activeHigh.i].timestamp, to: b.timestamp, price: activeHigh.price, label: 'Sweep', bull: false });
        activeHigh.swept = true;
      }
    }
    if (activeLow) {
      if (b.close < activeLow.price) {
        structure.push({ kind: 'structure', from: bars[activeLow.i].timestamp, to: b.timestamp, price: activeLow.price, label: trend === 'bullish' ? 'CHoCH' : 'BOS', bull: false });
        trend = 'bearish';
        orderBlock(activeLow.i, i, false);
        activeLow = null;
      } else if (b.low < activeLow.price && !activeLow.swept) {
        sweeps.push({ kind: 'liquidity', from: bars[activeLow.i].timestamp, to: b.timestamp, price: activeLow.price, label: 'Sweep', bull: true });
        activeLow.swept = true;
      }
    }
  }

  const lines: SmcLine[] = [];
  const zones: SmcZone[] = [];

  if (opt.structure) lines.push(...structure.slice(-KEEP.structure));

  if (opt.orderBlocks) {
    // an order block is finished once a candle closes through it
    const alive = blocks.filter((z) => !bars.slice(z.born + 1).some((b) => (z.bull ? b.close < z.bottom : b.close > z.top)));
    for (const bull of [true, false]) zones.push(...alive.filter((z) => z.bull === bull).slice(-KEEP.orderBlocks));
  }

  if (opt.fvg) {
    const gaps: SmcZone[] = [];
    const inverse: SmcZone[] = [];
    for (let i = 2; i <= last; i++) {
      for (const bull of [true, false]) {
        let bottom = bull ? bars[i - 2].high : bars[i].high;
        let top = bull ? bars[i].low : bars[i - 2].low;
        if (top - bottom < atr * 0.25) continue;
        // price coming back shrinks the gap; fully filled gaps disappear
        for (let k = i + 1; k <= last && top > bottom; k++) {
          if (bull) top = Math.min(top, bars[k].low);
          else bottom = Math.max(bottom, bars[k].high);
        }
        if (top > bottom) {
          gaps.push({ kind: 'fvg', from: bars[i - 1].timestamp, top, bottom, bull, label: 'FVG' });
          continue;
        }
        // inverse FVG: a filled gap that price then closes through flips role (support <-> resistance)
        const lo = bull ? bars[i - 2].high : bars[i].high;
        const hi = bull ? bars[i].low : bars[i - 2].low;
        let flipped = -1;
        for (let k = i + 1; k <= last; k++) {
          if (flipped < 0 && (bull ? bars[k].close < lo : bars[k].close > hi)) flipped = k;
          else if (flipped >= 0 && (bull ? bars[k].close > hi : bars[k].close < lo)) {
            flipped = -2; // closed back through: no longer valid
            break;
          }
        }
        if (flipped >= 0) inverse.push({ kind: 'fvg', from: bars[flipped].timestamp, top: hi, bottom: lo, bull: !bull, label: 'IFVG' });
      }
    }
    for (const bull of [true, false]) zones.push(...gaps.filter((z) => z.bull === bull).slice(-KEEP.fvg));
    for (const bull of [true, false]) zones.push(...inverse.filter((z) => z.bull === bull).slice(-1));
  }

  if (opt.liquidity) {
    // previous UTC day high / low, a common liquidity target
    const DAY = 86_400_000;
    const today = Math.floor(bars[last].timestamp / DAY) * DAY;
    const prev = bars.filter((b) => b.timestamp >= today - DAY && b.timestamp < today);
    if (prev.length && bars[0].timestamp <= today - DAY + DAY / 4) {
      const from = prev[0].timestamp;
      lines.push(
        { kind: 'liquidity', from, to: bars[last].timestamp, price: Math.max(...prev.map((b) => b.high)), label: 'PDH', bull: false },
        { kind: 'liquidity', from, to: bars[last].timestamp, price: Math.min(...prev.map((b) => b.low)), label: 'PDL', bull: true },
      );
    }
  }

  if (opt.liquidity) {
    lines.push(...sweeps.slice(-KEEP.sweeps));
    for (const high of [true, false]) {
      const points = high ? highs : lows;
      const found: SmcLine[] = [];
      for (let k = 1; k < points.length; k++) {
        const a = points[k - 1];
        const b = points[k];
        if (Math.abs(a.price - b.price) > atr * 0.15) continue;
        const price = high ? Math.max(a.price, b.price) : Math.min(a.price, b.price);
        // only liquidity that has not been taken yet
        if (bars.slice(b.i + 1).some((x) => (high ? x.high > price : x.low < price))) continue;
        found.push({ kind: 'liquidity', from: bars[a.i].timestamp, to: bars[last].timestamp, price, label: high ? 'EQH $$$' : 'EQL $$$', bull: !high });
      }
      lines.push(...found.slice(-KEEP.equal));
    }
  }

  if (opt.premiumDiscount && highs.length && lows.length) {
    const hi = highs[highs.length - 1];
    const lo = lows[lows.length - 1];
    const start = Math.min(hi.i, lo.i);
    const after = bars.slice(start);
    const top = Math.max(...after.map((b) => b.high));
    const bottom = Math.min(...after.map((b) => b.low));
    const line = (price: number, label: string, bull: boolean): SmcLine => ({ kind: 'equilibrium', from: bars[start].timestamp, to: bars[last].timestamp, price, label, bull });
    lines.push(line(top, 'Premium (range high)', false), line((top + bottom) / 2, 'Equilibrium 50%', true), line(bottom, 'Discount (range low)', true));
  }

  return { lines, zones, trend };
}
