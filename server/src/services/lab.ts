import { db } from '../db.js';
import { httpError } from '../lib/http.js';
import { tfToMs } from '../lib/timeframe.js';
import {
  DEFAULT_COSTS,
  DEFAULT_SIZING,
  RR_GRID,
  STRATEGIES,
  generateSetups,
  makeContext,
  simulate,
  validate,
  verdict,
  type Costs,
  type SimTrade,
  type StrategyReport,
} from '../lib/backtest.js';
import { getMarket } from '../providers/registry.js';
import { getCandlesAnyTf } from './market.js';

/**
 * Strategy Lab: runs every rule-based strategy and the baselines over real Delta
 * candles, with costs, and keeps the reports so the scanner and Claude can quote
 * measured (not assumed) setup performance.
 */

db.exec(`
CREATE TABLE IF NOT EXISTS backtests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  symbol TEXT NOT NULL,
  tf TEXT NOT NULL,
  days INTEGER NOT NULL,
  params TEXT NOT NULL,
  result TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
`);

const LIMITS: Record<string, number> = { '5m': 30, '15m': 120, '1h': 365, '4h': 730 };
const RANDOM_RUNS = 30;

export interface LabRequest {
  symbol: string;
  tf: string;
  days: number;
  costs: Costs;
}

export interface LabResult {
  symbol: string;
  tf: string;
  days: number;
  bars: number;
  from: number;
  to: number;
  costs: Costs;
  sizing: typeof DEFAULT_SIZING;
  strategies: StrategyReport[];
  random: { runs: number; meanR: number; p95R: number };
  durationMs: number;
  notes: string[];
}

function parse(body: any): LabRequest {
  const symbol = String(body?.symbol ?? '').trim().toUpperCase();
  if (!/^[A-Z0-9]{2,20}$/.test(symbol)) throw httpError(400, 'symbol is required');
  const tf = String(body?.tf ?? '15m');
  if (!(tf in LIMITS)) throw httpError(400, `timeframe must be one of ${Object.keys(LIMITS).join(', ')}`);
  const days = Math.round(Number(body?.days ?? 60));
  if (!(days >= 7 && days <= LIMITS[tf])) throw httpError(400, `days must be 7 to ${LIMITS[tf]} for ${tf}`);
  const num = (v: unknown, d: number, lo: number, hi: number, name: string) => {
    if (v === undefined || v === null || v === '') return d;
    const n = Number(v);
    if (!Number.isFinite(n) || n < lo || n > hi) throw httpError(400, `${name} must be between ${lo} and ${hi}`);
    return n;
  };
  return {
    symbol,
    tf,
    days,
    costs: {
      ...DEFAULT_COSTS,
      slippageBps: num(body?.slippageBps, DEFAULT_COSTS.slippageBps, 0, 50, 'slippage (bps)'),
      fundingPer8hPct: num(body?.fundingPer8hPct, DEFAULT_COSTS.fundingPer8hPct, -0.5, 0.5, 'funding per 8h (%)'),
    },
  };
}

export class StrategyLab {
  private running: string | null = null;

  status() {
    return { running: this.running, strategies: STRATEGIES, limits: LIMITS };
  }

  async run(body: any): Promise<{ id: number; result: LabResult }> {
    const req = parse(body);
    if (this.running) throw httpError(409, `a backtest is already running (${this.running})`);
    this.running = `${req.symbol} ${req.tf} ${req.days}d`;
    const t0 = Date.now();
    try {
      const p = getMarket('delta');
      const product = (await p.getProducts()).find((x) => x.symbol === req.symbol);
      if (!product) throw httpError(400, `Unknown symbol ${req.symbol}`);
      const step = tfToMs(req.tf);
      const to = Math.floor(Date.now() / step) * step - 1; // closed bars only
      const raw = await getCandlesAnyTf(p, req.symbol, req.tf, to - req.days * 86_400_000, to);
      const bars = raw.filter((c) => c.time + step <= Date.now());
      if (bars.length < 300) throw httpError(400, `only ${bars.length} candles available; need at least 300`);
      const ctx = makeContext(bars);
      const sizing = DEFAULT_SIZING;

      // random baseline distribution at the default 2R over the walk-forward test windows
      const randomR: number[] = [];
      for (let seed = 1; seed <= RANDOM_RUNS; seed++) {
        const trades = simulate(bars, await generateSetups('random', ctx, seed), 2, req.costs, sizing);
        const v = validate(bars, new Map(RR_GRID.map((rr) => [rr, trades])), sizing);
        const oos = trades.filter((t) => t.entryTime >= v.oosWindow[0]);
        if (oos.length) randomR.push(oos.reduce((s, t) => s + t.r, 0) / oos.length);
      }
      randomR.sort((a, b) => a - b);
      const p95 = randomR.length ? randomR[Math.min(randomR.length - 1, Math.floor(randomR.length * 0.95))] : null;
      const meanR = randomR.length ? randomR.reduce((s, v) => s + v, 0) / randomR.length : 0;

      const strategies: StrategyReport[] = [];
      for (const def of STRATEGIES) {
        const setups = await generateSetups(def.id, ctx, 1);
        const byRr = new Map<number, SimTrade[]>(RR_GRID.map((rr) => [rr, simulate(bars, setups, rr, req.costs, sizing)]));
        const v = validate(bars, byRr, sizing);
        strategies.push({
          id: def.id,
          name: def.name,
          description: def.description,
          baseline: def.baseline === true,
          full: v.full,
          inSample: v.inSample,
          outOfSample: v.outOfSample,
          walkForward: v.walkForward,
          verdict: def.id === 'random' ? { label: 'no-edge', reasons: ['reference only'] } : verdict(v.walkForward.oos, p95),
        });
      }

      const result: LabResult = {
        symbol: req.symbol,
        tf: req.tf,
        days: req.days,
        bars: bars.length,
        from: bars[0].time,
        to: bars[bars.length - 1].time,
        costs: req.costs,
        sizing,
        strategies,
        random: { runs: randomR.length, meanR, p95R: p95 ?? 0 },
        durationMs: Date.now() - t0,
        notes: [
          'Fills: market at next open + slippage (taker), limits when traded through (maker), stops taker + slippage, targets maker. Stop and target in one bar = stop.',
          `Funding is an assumed constant ${req.costs.fundingPer8hPct}% per 8h, not historical.`,
          'Order-book depth is not simulated: sizes are assumed small enough to fill at the quoted price.',
          'Walk-forward: 5 equal windows; reward:risk (1.5, 2 or 3) is chosen on each window and measured on the next, unseen one.',
        ],
      };
      const info = db
        .prepare('INSERT INTO backtests (symbol, tf, days, params, result, created_at) VALUES (?, ?, ?, ?, ?, ?)')
        .run(req.symbol, req.tf, req.days, JSON.stringify(req), JSON.stringify(result), Date.now());
      db.prepare('DELETE FROM backtests WHERE id NOT IN (SELECT id FROM backtests ORDER BY id DESC LIMIT 50)').run();
      console.log(`[lab] ${this.running} done in ${result.durationMs}ms`);
      return { id: Number(info.lastInsertRowid), result };
    } finally {
      this.running = null;
    }
  }

  list() {
    const rows = db.prepare('SELECT id, symbol, tf, days, result, created_at FROM backtests ORDER BY id DESC LIMIT 20').all() as {
      id: number; symbol: string; tf: string; days: number; result: string; created_at: number;
    }[];
    return rows.map((r) => {
      const res = JSON.parse(r.result) as LabResult;
      return {
        id: r.id,
        symbol: r.symbol,
        tf: r.tf,
        days: r.days,
        createdAt: r.created_at,
        edges: res.strategies.filter((s) => s.verdict.label === 'edge').map((s) => s.name),
      };
    });
  }

  get(id: number): LabResult {
    const row = db.prepare('SELECT result FROM backtests WHERE id = ?').get(id) as { result: string } | undefined;
    if (!row) throw httpError(404, 'backtest not found');
    return JSON.parse(row.result);
  }

  /** Latest measured walk-forward result of a strategy on a symbol, for the scanner and Claude. */
  measured(symbol: string, strategyId: string): { tf: string; days: number; trades: number; expectancyR: number | null; verdict: string; at: number } | null {
    const row = db.prepare('SELECT tf, days, result, created_at FROM backtests WHERE symbol = ? ORDER BY id DESC LIMIT 1').get(symbol) as
      | { tf: string; days: number; result: string; created_at: number }
      | undefined;
    if (!row) return null;
    const s = (JSON.parse(row.result) as LabResult).strategies.find((x) => x.id === strategyId);
    if (!s) return null;
    return { tf: row.tf, days: row.days, trades: s.walkForward.oos.trades, expectancyR: s.walkForward.oos.expectancyR, verdict: s.verdict.label, at: row.created_at };
  }
}

