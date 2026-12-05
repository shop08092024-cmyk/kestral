import { db, kvGet, kvSet } from '../db.js';
import type { PlaceOrderRequest, Product } from '../providers/types.js';

export interface SafetyLimits {
  /** max contracts per order (0 = no limit) */
  maxOrderSize: number;
  /** max notional (quote currency, e.g. USD) per order (0 = no limit) */
  maxOrderNotional: number;
  /** block new risk-increasing orders once equity drawdown since day start reaches this (0 = no limit) */
  maxDailyLoss: number;
}

export const DEFAULT_LIMITS: SafetyLimits = { maxOrderSize: 10, maxOrderNotional: 1000, maxDailyLoss: 100 };

export function getLimits(): SafetyLimits {
  return { ...DEFAULT_LIMITS, ...kvGet<Partial<SafetyLimits>>('safety', {}) };
}

export function setLimits(input: Partial<SafetyLimits>): SafetyLimits {
  const cur = getLimits();
  const clean = (v: unknown, d: number) => {
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 ? n : d;
  };
  const next: SafetyLimits = {
    maxOrderSize: clean(input.maxOrderSize, cur.maxOrderSize),
    maxOrderNotional: clean(input.maxOrderNotional, cur.maxOrderNotional),
    maxDailyLoss: clean(input.maxDailyLoss, cur.maxDailyLoss),
  };
  kvSet('safety', next);
  return next;
}

/** Trading day in IST (Delta India). */
export function tradingDay(now = Date.now()): string {
  return new Date(now + 5.5 * 3_600_000).toISOString().slice(0, 10);
}

/** Records the first equity seen today and returns today's P&L (equity - start). */
export function trackDailyEquity(accountId: number, equity: number | null): { day: string; startEquity: number | null; pnl: number | null } {
  const day = tradingDay();
  if (equity === null) {
    const row = db.prepare('SELECT start_equity FROM daily_equity WHERE day = ? AND account_id = ?').get(day, accountId) as
      | { start_equity: number }
      | undefined;
    return { day, startEquity: row?.start_equity ?? null, pnl: null };
  }
  db.prepare('INSERT OR IGNORE INTO daily_equity (day, account_id, start_equity) VALUES (?, ?, ?)').run(day, accountId, equity);
  const row = db.prepare('SELECT start_equity FROM daily_equity WHERE day = ? AND account_id = ?').get(day, accountId) as { start_equity: number };
  return { day, startEquity: row.start_equity, pnl: equity - row.start_equity };
}

export interface SafetyCheck {
  ok: boolean;
  reasons: string[];
  notional: number | null;
}

export function checkOrder(req: PlaceOrderRequest, product: Product | undefined, refPrice: number | null, dailyPnl: number | null): SafetyCheck {
  const L = getLimits();
  const reasons: string[] = [];
  if (!Number.isFinite(req.size) || req.size <= 0 || Math.floor(req.size) !== req.size) reasons.push('Size must be a positive whole number of contracts');
  if (L.maxOrderSize > 0 && req.size > L.maxOrderSize) reasons.push(`Size ${req.size} exceeds max order size ${L.maxOrderSize}`);
  const price = req.type === 'limit' || req.type === 'stop_limit' ? req.limitPrice ?? refPrice : req.stopPrice ?? refPrice;
  let notional: number | null = null;
  if (product && price && Number.isFinite(price)) {
    // linear contracts: contract_value is in underlying units, so notional = contracts * value * price
    notional = req.size * product.contractValue * price;
    if (L.maxOrderNotional > 0 && notional > L.maxOrderNotional)
      reasons.push(`Notional ≈ ${notional.toFixed(2)} exceeds max order notional ${L.maxOrderNotional}`);
  } else if (L.maxOrderNotional > 0) {
    reasons.push('Cannot verify order notional (no reference price) - order blocked by safety limits');
  }
  if (L.maxDailyLoss > 0 && !req.reduceOnly) {
    if (dailyPnl === null) reasons.push('Cannot verify daily loss (equity unavailable) - order blocked by safety limits');
    else if (-dailyPnl >= L.maxDailyLoss) reasons.push(`Daily loss ${(-dailyPnl).toFixed(2)} reached max daily loss ${L.maxDailyLoss} - only reduce-only orders allowed`);
  }
  if ((req.type === 'limit' || req.type === 'stop_limit') && !(Number(req.limitPrice) > 0)) reasons.push('Limit price is required');
  if ((req.type === 'stop_market' || req.type === 'stop_limit') && !(Number(req.stopPrice) > 0)) reasons.push('Stop price is required');
  return { ok: reasons.length === 0, reasons, notional };
}
