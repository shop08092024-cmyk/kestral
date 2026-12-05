import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULT_COSTS, makeContext, setupAt, simulate, type Setup } from '../src/lib/backtest.js';
import { atr, classifyRegime, ema, mulberry32, performance, type Bar } from '../src/lib/quant.js';
import { computeSmc, DEFAULT_SMC } from '../src/lib/smc.js';
import { analyse } from '../src/services/review.js';

const H = 3_600_000;
const bar = (i: number, o: number, h: number, l: number, c: number): Bar => ({ time: i * H, open: o, high: h, low: l, close: c, volume: 1 });

function randomWalk(n: number, seed = 7): Bar[] {
  const r = mulberry32(seed);
  const out: Bar[] = [];
  let p = 1000;
  for (let i = 0; i < n; i++) {
    const o = p;
    const c = o * (1 + (r() - 0.5) * 0.02);
    out.push(bar(i, o, Math.max(o, c) * (1 + r() * 0.004), Math.min(o, c) * (1 - r() * 0.004), c));
    p = c;
  }
  return out;
}

test('ema and atr', () => {
  const e = ema([1, 2, 3, 4, 5], 3);
  assert.ok(Number.isNaN(e[1]));
  assert.equal(e[2], 2); // seed = SMA of first 3
  assert.equal(e[3], 3); // 4*0.5 + 2*0.5
  const a = atr([bar(0, 10, 12, 9, 11), bar(1, 11, 13, 10, 12), bar(2, 12, 12, 8, 9)], 2);
  assert.equal(a[1], (3 + 3) / 2);
  assert.equal(a[2], (3 + 4) / 2); // TR = max(4, |12-12|, |8-12|) = 4
});

test('performance metrics', () => {
  const t = (day: number, pnl: number, r: number) => ({ entryTime: day * 86_400_000, exitTime: day * 86_400_000 + 1, side: 1 as const, pnl, r, fees: 1 });
  const m = performance([t(0, 20, 2), t(1, -10, -1), t(2, -10, -1), t(3, 30, 3)], 1000);
  assert.equal(m.trades, 4);
  assert.equal(m.winRate, 0.5);
  assert.equal(m.profitFactor, 50 / 20);
  assert.equal(m.expectancyR, 0.75);
  assert.equal(m.maxDrawdown, 20); // 1020 -> 1000
  assert.equal(m.maxLossStreak, 2);
  assert.equal(m.fees, 4);
  assert.ok(m.sharpe !== null);
});

test('regime classification: straight trend vs noise', () => {
  const up = Array.from({ length: 120 }, (_, i) => bar(i, 100 + i, 101.5 + i, 99.5 + i, 101 + i));
  assert.equal(classifyRegime(up).regime, 'trending');
  assert.equal(classifyRegime(up).direction, 1);
  const chop = Array.from({ length: 120 }, (_, i) => {
    const c = i % 2 ? 101 : 99;
    return bar(i, 100, 102, 98, c);
  });
  assert.equal(classifyRegime(chop).regime, 'ranging');
});

test('setups use no future data (prefix invariance)', () => {
  const bars = randomWalk(700);
  const full = makeContext(bars);
  for (const id of ['ob_retest', 'fvg_continuation', 'sweep_reversal', 'ema_trend']) {
    for (const i of [150, 299, 420, 555, 698]) {
      const partial = makeContext(bars.slice(0, i + 1));
      assert.deepEqual(setupAt(id, full, i), setupAt(id, partial, i), `${id} at bar ${i} changed when later bars were removed`);
    }
  }
});

test('simulate: limit fill, target, fees and same-bar ambiguity', () => {
  const costs = { ...DEFAULT_COSTS, slippageBps: 0, fundingPer8hPct: 0 };
  const sizing = { capital: 1000, riskFrac: 0.01, maxLeverage: 1000 };
  const s: Setup = { i: 0, side: 1, type: 'limit', price: 100, stop: 99, validBars: 5, key: 'a' };
  // bar1 trades down to 100 (fill), bar2 reaches 102 (2R target)
  const bars = [bar(0, 101, 101.5, 100.5, 101), bar(1, 101, 101.2, 99.8, 100.5), bar(2, 100.5, 102.5, 100.2, 102)];
  const [t] = simulate(bars, [s, null, null], 2, costs, sizing);
  assert.equal(t.reason, 'target');
  assert.equal(t.entry, 100);
  assert.equal(t.exit, 102);
  const qty = 10; // $10 risk / $1 stop distance
  const fees = qty * 100 * 0.0002 * 1.18 + qty * 102 * 0.0002 * 1.18;
  assert.ok(Math.abs(t.fees - fees) < 1e-9);
  assert.ok(Math.abs(t.pnl - (20 - fees)) < 1e-9);

  // a bar touching both stop and target counts as a stop
  const both = [bar(0, 101, 101.5, 100.5, 101), bar(1, 101, 101.2, 100, 100.5), bar(2, 100.5, 103, 98, 101)];
  assert.equal(simulate(both, [s, null, null], 2, costs, sizing)[0].reason, 'stop');

  // on the fill bar itself the target is not counted
  const fillBar = [bar(0, 101, 101.5, 100.5, 101), bar(1, 101, 103, 99.9, 102)];
  assert.equal(simulate(fillBar, [s, null], 2, costs, sizing).length, 0);
});

test('inverse FVG is detected after a gap is filled and closed through', () => {
  const bars = [
    ...Array.from({ length: 20 }, (_, i) => ({ timestamp: i * H, open: 100, high: 101, low: 99, close: 100 })),
    { timestamp: 20 * H, open: 100, high: 101, low: 99, close: 100.5 },
    { timestamp: 21 * H, open: 101, high: 108, low: 100.8, close: 107.5 },
    { timestamp: 22 * H, open: 107.5, high: 109, low: 104, close: 108 }, // gap 101..104
    { timestamp: 23 * H, open: 108, high: 108, low: 99, close: 100 }, // fills and closes below 101
    { timestamp: 24 * H, open: 100, high: 100.5, low: 98, close: 99 },
  ];
  const z = computeSmc(bars, DEFAULT_SMC).zones.find((x) => x.label === 'IFVG');
  assert.ok(z, 'IFVG expected');
  assert.equal(z!.bull, false);
  assert.equal(z!.bottom, 101);
  assert.equal(z!.top, 104);
});

test('trade review flags a stop hunt', () => {
  const t = { side: 'long' as const, entry: 100, exit: 99, reason: 'sl', opened_at: 0, closed_at: 10 * 60_000, init_sl: 99, target: 102, pnl: -1 };
  const m5 = 5 * 60_000;
  const c = (k: number, h: number, l: number) => ({ time: k * m5, open: l, high: h, low: l, close: h, volume: 1 });
  const bars = [c(0, 100.2, 99.8), c(1, 100.1, 98.9), c(2, 100, 99.2), c(3, 101.5, 99.8), c(4, 102.4, 101)];
  const r = analyse(t, bars, true, m5);
  assert.ok(r.tags.includes('stop too tight'), r.findings.join(' | '));
  assert.ok((r.afterBestR ?? 0) >= 2);
});
