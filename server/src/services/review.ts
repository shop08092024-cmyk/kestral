import { db } from '../db.js';
import { getMarket } from '../providers/registry.js';
import type { Candle } from '../providers/types.js';

/**
 * Counterfactual review of closed paper trades, from Delta 1m candles (5m for trades over 3 days): how price
 * moved during the trade and in the 6 hours after it, whether the entry was early,
 * the stop sensible and the target realistic. Measured facts only; it does not
 * claim what Claude "learned". A review is stored once the 6h follow-up is over.
 */

db.exec(`
CREATE TABLE IF NOT EXISTS trade_reviews (
  trade_id INTEGER PRIMARY KEY,
  review TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
`);

const AFTER_MS = 6 * 3_600_000;
/** 1m candles keep pre-entry prices out of the excursion figures; long trades fall back to 5m */
const MAX_1M_SPAN = 3 * 86_400_000;

interface TradeRow {
  id: number;
  symbol: string;
  side: 'long' | 'short';
  qty: number;
  entry: number;
  exit: number;
  pnl: number;
  fees: number;
  reason: string;
  source: string;
  opened_at: number;
  closed_at: number;
  signal_id: number | null;
  init_sl: number | null;
  setup: string | null;
  confidence: number | null;
  target: number | null;
  reasoning: string | null;
}

export interface TradeReview {
  final: boolean;
  riskPrice: number | null;
  mfe: number;
  mae: number;
  mfeR: number | null;
  maeR: number | null;
  /** best / worst move from entry in the 6h after the exit, in the trade's direction */
  afterBest: number;
  afterWorst: number;
  afterBestR: number | null;
  tags: string[];
  findings: string[];
  alternative: string;
}

export class TradeReviewer {
  private busy = false;

  /** Last trades with their signal context and reviews (computes up to `budget` missing reviews). */
  async journal(limit = 60, budget = 6) {
    const rows = db
      .prepare(
        `SELECT t.id, t.symbol, t.side, t.qty, t.entry, t.exit, t.pnl, t.fees, t.reason, t.source, t.opened_at, t.closed_at, t.signal_id, t.init_sl,
                s.setup, s.confidence, s.target, s.reasoning
         FROM paper_trades t LEFT JOIN signals s ON s.id = t.signal_id ORDER BY t.id DESC LIMIT ?`,
      )
      .all(limit) as unknown as TradeRow[];
    const stored = new Map(
      (db.prepare(`SELECT trade_id, review FROM trade_reviews WHERE trade_id IN (${rows.map(() => '?').join(',') || 'NULL'})`).all(...rows.map((r) => r.id)) as {
        trade_id: number;
        review: string;
      }[]).map((r) => [r.trade_id, JSON.parse(r.review) as TradeReview]),
    );
    const out = [];
    let left = this.busy ? 0 : budget;
    this.busy = true;
    try {
      for (const r of rows) {
        let review = stored.get(r.id) ?? null;
        if (!review && left > 0) {
          left--;
          try {
            review = await this.review(r);
            if (review.final) db.prepare('INSERT OR REPLACE INTO trade_reviews (trade_id, review, created_at) VALUES (?, ?, ?)').run(r.id, JSON.stringify(review), Date.now());
          } catch (e) {
            console.warn(`[review] trade ${r.id}: ${(e as Error).message}`);
          }
        }
        out.push({
          id: r.id, symbol: r.symbol, side: r.side, qty: r.qty, entry: r.entry, exit: r.exit, pnl: r.pnl, fees: r.fees, reason: r.reason, source: r.source,
          openedAt: r.opened_at, closedAt: r.closed_at, signalId: r.signal_id, initSl: r.init_sl, setup: r.setup, confidence: r.confidence, target: r.target,
          reasoning: r.reasoning, review,
        });
      }
    } finally {
      this.busy = false;
    }
    return out;
  }

  async review(t: TradeRow): Promise<TradeReview> {
    const now = Date.now();
    const end = Math.min(now, t.closed_at + AFTER_MS);
    const fine = end - t.opened_at <= MAX_1M_SPAN;
    const step = fine ? 60_000 : 5 * 60_000;
    const bars = await getMarket('delta').getCandles(t.symbol, fine ? '1m' : '5m', Math.floor(t.opened_at / step) * step, end);
    return analyse(t, bars, end >= t.closed_at + AFTER_MS, step);
  }
}

/** Pure analysis, exported for tests. */
export function analyse(t: Pick<TradeRow, 'side' | 'entry' | 'exit' | 'reason' | 'opened_at' | 'closed_at' | 'init_sl' | 'target' | 'pnl'>, bars: Candle[], final: boolean, step = 60_000): TradeReview {
  const dir = t.side === 'long' ? 1 : -1;
  const risk = t.init_sl !== null ? Math.abs(t.entry - t.init_sl) : null;
  const R = (v: number) => (risk ? v / risk : null);
  const fav = (b: Candle) => dir * ((dir > 0 ? b.high : b.low) - t.entry);
  const adv = (b: Candle) => -dir * ((dir > 0 ? b.low : b.high) - t.entry);
  // a bar that contains the entry or exit counts for both sides of it
  const during = bars.filter((b) => b.time + step > t.opened_at && b.time <= t.closed_at);
  const after = bars.filter((b) => b.time > t.closed_at);

  let mfe = 0;
  let mae = 0;
  let firstFav = -1;
  let firstAdv = -1;
  const half = risk ? risk / 2 : null;
  during.forEach((b, k) => {
    mfe = Math.max(mfe, fav(b));
    mae = Math.max(mae, adv(b));
    if (half !== null && firstFav < 0 && fav(b) >= half) firstFav = k;
    if (half !== null && firstAdv < 0 && adv(b) >= half) firstAdv = k;
  });
  const afterBest = after.length ? Math.max(...after.map(fav)) : 0;
  const afterWorst = after.length ? Math.max(...after.map(adv)) : 0;

  const tags: string[] = [];
  const findings: string[] = [];
  const f2 = (v: number | null) => (v === null ? 'n/a' : `${v.toFixed(2)}R`);
  const stopped = t.reason === 'sl' || t.reason === 'stop';
  const won = t.pnl > 0;

  if (risk === null) {
    findings.push(`No stop-loss: the worst move against the trade was ${mae.toFixed(2)} (price), unbounded risk.`);
    tags.push('no stop');
  } else {
    findings.push(`During the trade price went up to ${f2(R(mfe))} in favour and ${f2(R(mae))} against.`);
  }

  // entry timing
  if (risk !== null && firstAdv >= 0 && (firstFav < 0 || firstAdv < firstFav)) {
    const better = mae;
    findings.push(`Entry was early: price moved ${f2(R(mae))} against before it moved 0.5R in favour. Waiting for confirmation could have improved the entry by up to ${better.toFixed(2)}.`);
    tags.push('early entry');
  } else if (risk !== null && firstFav >= 0) {
    findings.push('Entry timing was fine: price moved 0.5R in favour before 0.5R against.');
  }

  // stop placement
  if (stopped && risk !== null) {
    if (R(afterBest)! >= 1) {
      findings.push(`Stopped out, then price moved ${f2(R(afterBest))} from entry in the original direction within 6h: the stop sat inside the noise or a liquidity pool.`);
      tags.push('stop too tight');
    } else if (R(afterWorst)! >= 1) {
      findings.push(`The stop did its job: after the exit price went a further ${f2(R(afterWorst - risk))} against.`);
      tags.push('stop correct');
    }
    if (R(mfe)! >= 1) {
      findings.push(`It was ${f2(R(mfe))} in profit before reversing to the stop; a break-even stop at +1R would have saved the loss.`);
      tags.push('gave back profit');
    }
  }

  // target realism
  if (t.target !== null && risk !== null) {
    const targetMove = dir * (t.target - t.entry);
    if (won && t.reason === 'tp' && afterBest - targetMove >= risk) {
      findings.push(`Target was conservative: price ran a further ${f2(R(afterBest - targetMove))} beyond it within 6h.`);
      tags.push('target too close');
    }
    if (!won && mfe >= 0.8 * targetMove && mfe < targetMove) {
      findings.push(`Price got within ${f2(R(targetMove - mfe))} of the target and turned; a partial exit would have locked in part of it.`);
      tags.push('near miss');
    }
    if (!won && mfe < 0.3 * targetMove && afterBest < targetMove) findings.push('The target was never close, during or after the trade.');
  }

  let alternative = 'No better simple alternative found.';
  if (tags.includes('gave back profit')) alternative = 'Move the stop to break-even (plus fees) once the trade is +1R.';
  else if (tags.includes('stop too tight')) alternative = 'Place the stop beyond the nearest liquidity (swing point / zone edge) with an ATR buffer, and size down to keep the same risk.';
  else if (tags.includes('early entry')) alternative = 'Wait for a 15m close back in the trade direction at the zone before entering.';
  else if (tags.includes('target too close')) alternative = 'Take half at the target and trail the rest.';
  else if (tags.includes('no stop')) alternative = 'Use a stop; an open-ended loss is the largest risk in the account.';

  return { final, riskPrice: risk, mfe, mae, mfeR: R(mfe), maeR: R(mae), afterBest, afterWorst, afterBestR: R(afterBest), tags, findings, alternative };
}
