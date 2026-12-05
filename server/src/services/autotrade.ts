import { db, kvGet, kvSet } from '../db.js';
import { httpError } from '../lib/http.js';
import type { NewsService } from './news.js';
import type { HeldPosition, PaperEngine } from './paper.js';

/**
 * Turns AI signals into PAPER trades, with hard rules that Claude cannot override.
 * It only talks to the PaperEngine, which has no access to the real exchange account.
 */

export interface AutoTradeSettings {
  enabled: boolean;
  minConfidence: number;
  /** rupees lost (including fees) if the stop is hit; an upper limit */
  riskInr: number;
  /** the risk per trade is also capped at this percent of current equity, so it shrinks after losses */
  maxRiskPctEquity: number;
  /** stop opening AI trades once today's AI losses reach this percent of equity */
  dailyLossPct: number;
  maxTradesPerDay: number;
  /** fixed exits: every trade uses marginInr as margin and exits at a fixed price distance (10 pips = 1 USD) */
  fixedMode: boolean;
  marginInr: number;
  targetPips: number;
  stopPips: number;
  /** when above 0, the take-profit is set to earn this many rupees after fees (targetPips is then ignored) */
  targetInr: number;
  /** fixed mode only: place no stop-loss. A losing trade stays open until its take-profit, a manual close or liquidation */
  noStop: boolean;
  /** with noStop: still exit when the trade would lose this many rupees after fees (0 = no safety exit) */
  maxLossInr: number;
  /** Claude analyses the heatmap and depth map only: no candles, and no candle-based hourly levels */
  orderFlowOnly: boolean;
}

export const PIPS_PER_USD = 10;

const DEFAULTS: AutoTradeSettings = { enabled: false, minConfidence: 60, riskInr: 50, maxRiskPctEquity: 50, dailyLossPct: 50, maxTradesPerDay: 8, fixedMode: false, marginInr: 100, targetPips: 70, stopPips: 35, targetInr: 0, noStop: false, orderFlowOnly: false, maxLossInr: 0 };

type View = Awaited<ReturnType<PaperEngine['tradingView']>>;

export interface FixedExit {
  stop: number | null;
  target: number;
}

/** Contracts that fit the margin, the fixed-distance exits, and the rupee result of each after fees and GST. */
export function fixedPlan(view: View, s: AutoTradeSettings, long: boolean, entry: number): { qty: number; winRs: number; lossRs: number | null } & FixedExit {
  const tax = 1 + view.gstPct / 100;
  const t = (view.takerFeePct / 100) * tax;
  const m = (view.makerFeePct / 100) * tax;
  const marginUsd = Math.min(s.marginInr / INR_PER_USD, view.available * 0.95);
  const qty = Math.floor(marginUsd / ((entry * view.contractValue) / view.leverage + entry * t * view.contractValue));
  if (qty < 1) throw new Error(`Rs ${s.marginInr} margin is not enough for one contract`);
  const size = qty * view.contractValue;
  const dir = long ? 1 : -1;
  let exact = entry + (dir * s.targetPips) / PIPS_PER_USD;
  if (s.targetInr > 0) {
    // solve for the exit price that leaves targetInr after the entry (taker) and take-profit (maker) fees
    const win = s.targetInr / INR_PER_USD / size;
    exact = long ? (win + entry * (1 + t)) / (1 - m) : (entry * (1 - t) - win) / (1 + m);
  }
  const target = Number(exact.toFixed(2));
  const tpMove = Math.abs(target - entry);
  const winRs = size * (tpMove - entry * t - target * m) * INR_PER_USD;
  if (winRs <= 0) throw new Error('the take-profit would not cover the fees');
  if (s.noStop) {
    if (s.maxLossInr <= 0) return { qty, stop: null, target, winRs, lossRs: null };
    // safety exit: the price at which the loss after both taker fees reaches maxLossInr
    const loss = s.maxLossInr / INR_PER_USD / size;
    const safety = Number((long ? (entry * (1 + t) - loss) / (1 - t) : (entry * (1 - t) + loss) / (1 + t)).toFixed(2));
    if (long ? safety >= view.bid : safety <= view.ask) throw new Error(`fees and spread already use up the Rs ${s.maxLossInr} safety limit`);
    return { qty, stop: safety, target, winRs, lossRs: s.maxLossInr };
  }
  const slMove = s.stopPips / PIPS_PER_USD;
  const stop = Number((entry - dir * slMove).toFixed(2));
  // the stop must be clear of the bid/ask spread, or it would trigger at once
  if (long ? stop >= view.bid : stop <= view.ask) throw new Error(`the ${s.stopPips} pip stop is inside the bid/ask spread`);
  const lossRs = size * (slMove + entry * t * 2) * INR_PER_USD;
  return { qty, stop, target, winRs, lossRs };
}
/** Delta Exchange India's fixed conversion rate */
export const INR_PER_USD = 85;
/** the take-profit is placed this many USD before Claude's predicted price */
export const TP_BUFFER_USD = 2.5;
const MAINTENANCE_RATE = 0.005;
const NEWS_BEFORE_MS = 30 * 60_000;
const NEWS_AFTER_MS = 15 * 60_000;

export interface TradeSignal {
  symbol: string;
  /** the saved signal, linked to the paper trade for statistics */
  signalId: number;
  side: 'long' | 'short' | 'none';
  confidence: number;
  stop: number | null;
  target: number | null;
  /** Claude's choice: share (10-100) of the user's maximum rupee risk */
  riskPercent: number;
  /** price at which the stop moves to break-even, chosen by Claude */
  protectAt: number | null;
}

export type ManageAction = 'none' | 'hold' | 'close' | 'tighten';

export class AutoTrader {
  constructor(
    private paper: PaperEngine,
    private news: NewsService,
  ) {}

  settings(): AutoTradeSettings {
    return { ...DEFAULTS, ...kvGet<Partial<AutoTradeSettings>>('autoTrade', {}) };
  }

  update(body: any): AutoTradeSettings {
    const s = this.settings();
    const within = (v: unknown, lo: number, hi: number, name: string) => {
      const n = Number(v);
      if (!Number.isFinite(n) || n < lo || n > hi) throw httpError(400, `${name} must be between ${lo} and ${hi}`);
      return n;
    };
    if (body?.enabled !== undefined) s.enabled = body.enabled === true;
    if (body?.minConfidence !== undefined) s.minConfidence = within(body.minConfidence, 0, 100, 'minimum confidence');
    if (body?.riskInr !== undefined) s.riskInr = within(body.riskInr, 1, 1_000_000, 'risk per trade (rupees)');
    if (body?.maxRiskPctEquity !== undefined) s.maxRiskPctEquity = within(body.maxRiskPctEquity, 0.5, 100, 'max risk % of equity');
    if (body?.dailyLossPct !== undefined) s.dailyLossPct = within(body.dailyLossPct, 0.5, 100, 'daily loss limit %');
    if (body?.maxTradesPerDay !== undefined) s.maxTradesPerDay = Math.round(within(body.maxTradesPerDay, 1, 50, 'max trades per day'));
    if (body?.fixedMode !== undefined) s.fixedMode = body.fixedMode === true;
    if (body?.marginInr !== undefined) s.marginInr = within(body.marginInr, 1, 1_000_000, 'margin per trade (rupees)');
    if (body?.targetPips !== undefined) s.targetPips = within(body.targetPips, 1, 100_000, 'profit pips');
    if (body?.stopPips !== undefined) s.stopPips = within(body.stopPips, 1, 100_000, 'loss pips');
    if (body?.targetInr !== undefined) s.targetInr = within(body.targetInr, 0, 1_000_000, 'profit per trade (rupees)');
    if (body?.noStop !== undefined) s.noStop = body.noStop === true;
    if (body?.maxLossInr !== undefined) s.maxLossInr = within(body.maxLossInr, 0, 1_000_000, 'safety exit (rupees)');
    if (body?.orderFlowOnly !== undefined) s.orderFlowOnly = body.orderFlowOnly === true;
    kvSet('autoTrade', s);
    return s;
  }

  /** True when no new AI trade could be opened today (trade count or daily loss limit). */
  entryBlocked(): boolean {
    const s = this.settings();
    if (!s.enabled) return false;
    const dayStart = new Date().setHours(0, 0, 0, 0);
    if (kvGet<number[]>('autoTradeTimes', []).filter((t) => t >= dayStart).length >= s.maxTradesPerDay) return true;
    const today = db.prepare("SELECT COALESCE(SUM(pnl), 0) AS pnl FROM paper_trades WHERE source = 'ai' AND closed_at >= ?").get(dayStart) as { pnl: number };
    return today.pnl <= -(this.paper.snapshot().equity * s.dailyLossPct) / 100;
  }

  /** In fixed mode the exits never move, so there is nothing to ask Claude while a position is open. */
  fixedBusy(symbol: string): boolean {
    const s = this.settings();
    return s.enabled && s.fixedMode && this.paper.positionInfo(symbol) !== null;
  }

  /** Fixed mode: the exit prices a new trade would get at the current price, for both directions. */
  async fixedExits(symbol: string): Promise<{ long: FixedExit; short: FixedExit; qty: number; winRs: number; lossRs: number | null; settings: AutoTradeSettings } | null> {
    const s = this.settings();
    if (!s.fixedMode) return null;
    const view = await this.paper.tradingView(symbol);
    const long = fixedPlan(view, s, true, view.ask);
    const short = fixedPlan(view, s, false, view.bid);
    return {
      qty: long.qty,
      winRs: long.winRs,
      lossRs: long.lossRs,
      settings: s,
      long: { stop: long.stop === null ? null : long.stop - view.ask, target: long.target - view.ask },
      short: { stop: short.stop === null ? null : short.stop - view.bid, target: short.target - view.bid },
    };
  }

  /** The AI's open paper position on a symbol, when auto trading is on (Claude then manages it). */
  aiPosition(symbol: string): HeldPosition | null {
    const s = this.settings();
    if (!s.enabled || s.fixedMode) return null;
    const p = this.paper.positionInfo(symbol);
    return p && p.source === 'ai' ? p : null;
  }

  /** Apply Claude's decision about the open AI position. Returns a note, or null when nothing changed. */
  async manage(symbol: string, action: ManageAction, newStop: number | null): Promise<string | null> {
    if (!this.aiPosition(symbol) || action === 'none' || action === 'hold') return null;
    try {
      if (action === 'close') {
        const r = await this.paper.closePosition(symbol, 'ai-exit');
        return `Managed: Claude closed the open trade early (${r.message.replace(/^Paper: /, '')})`;
      }
      if (newStop === null) return 'Managed: Claude asked to tighten the stop but gave no price, stop kept';
      await this.paper.tightenStop(symbol, newStop);
      return `Managed: stop tightened to ${newStop}`;
    } catch (e) {
      return `Managed: ${action} failed (${(e as Error).message})`;
    }
  }

  /** Returns a short note describing what happened; null when there is nothing to report. */
  async handle(sig: TradeSignal): Promise<string | null> {
    const s = this.settings();
    if (sig.side === 'none') return null;
    if (!s.enabled) return null;
    try {
      return await this.trade(sig, s);
    } catch (e) {
      return `Not traded: ${(e as Error).message}`;
    }
  }

  private async trade(sig: TradeSignal, s: AutoTradeSettings): Promise<string> {
    const long = sig.side === 'long';
    if (sig.confidence < s.minConfidence) return `Not traded: confidence ${sig.confidence}% is below your ${s.minConfidence}% minimum`;

    const now = Date.now();
    const blocking = this.news.window(NEWS_AFTER_MS, NEWS_BEFORE_MS, now).find((n) => n.impact === 'High' && n.country === 'USD');
    if (blocking) return `Not traded: high-impact USD news window (${blocking.title})`;

    const dayStart = new Date(now).setHours(0, 0, 0, 0);
    const today = db
      .prepare("SELECT COALESCE(SUM(pnl), 0) AS pnl FROM paper_trades WHERE source = 'ai' AND closed_at >= ?")
      .get(dayStart) as { pnl: number };
    const opened = kvGet<number[]>('autoTradeTimes', []).filter((t) => t >= dayStart);
    if (opened.length >= s.maxTradesPerDay) return `Not traded: daily limit of ${s.maxTradesPerDay} AI trades reached`;

    const view = await this.paper.tradingView(sig.symbol);
    if (today.pnl <= -(view.equity * s.dailyLossPct) / 100) return `Not traded: AI daily loss limit (${s.dailyLossPct}%) reached`;
    if (view.hasPendingOrder) return 'Not traded: a paper order is already waiting on this symbol';

    // never touch a position the user opened or added to
    if (view.position) {
      if (view.position.source !== 'ai') return 'Not traded: you have your own paper position on this symbol';
      return 'Not traded: the AI trade on this symbol is still open (Claude manages it until it closes)';
    }

    if (s.fixedMode) {
      // size and exits come from the user's settings; Claude only chose the direction
      const price = long ? view.ask : view.bid;
      const plan = fixedPlan(view, s, long, price);
      await this.paper.placeOrder({ symbol: sig.symbol, side: long ? 'buy' : 'sell', type: 'market', qty: plan.qty, sl: plan.stop, tp: plan.target, source: 'ai', signalId: sig.signalId });
      kvSet('autoTradeTimes', [...opened, now]);
      return `Paper ${long ? 'bought' : 'sold'} ${plan.qty} contracts at about ${price}, SL ${plan.stop ?? 'none'}, TP ${plan.target}. After fees: win about Rs ${plan.winRs.toFixed(0)}, ${plan.lossRs === null ? 'loss not limited (no stop-loss)' : `lose about Rs ${plan.lossRs.toFixed(0)} (more if the price jumps past the stop)`}`;
    }

    // Claude's own stop and (buffered) target, checked against the price we would actually get
    if (sig.stop === null || sig.target === null) return 'Not traded: the signal has no stop or target';
    const entry = long ? view.ask : view.bid;
    const stop = sig.stop;
    const target = sig.target;
    const slDistance = long ? entry - stop : stop - entry;
    const tpDistance = long ? target - entry : entry - target;
    if (slDistance <= 0 || tpDistance <= 0) return 'Not traded: price has already moved past the stop or target';

    // fees incl. GST: market entry (taker); take-profit exit is a limit order (maker), stop exit is taker
    const tax = 1 + view.gstPct / 100;
    const taker = (view.takerFeePct / 100) * tax;
    const maker = (view.makerFeePct / 100) * tax;
    const winFeePerUnit = entry * (taker + maker);
    const lossFeePerUnit = entry * taker * 2;
    if (tpDistance <= winFeePerUnit) return 'Not traded: reaching the take-profit would not cover the fees';

    const cv = view.contractValue;
    const lossPerContract = (slDistance + lossFeePerUnit) * cv;
    // risk cap: the rupee maximum, but never more than a share of current equity (shrinks after losses)
    const capInr = Math.min(s.riskInr, (view.equity * INR_PER_USD * s.maxRiskPctEquity) / 100);
    // Claude picks how much of the cap to use; it can never exceed it
    const riskBudgetInr = (capInr * Math.max(10, Math.min(100, sig.riskPercent))) / 100;
    const byRisk = Math.floor(riskBudgetInr / INR_PER_USD / lossPerContract);
    const notionalPerContract = entry * cv;
    const byMargin = Math.floor((view.available * 0.95) / (notionalPerContract / view.leverage + entry * taker * cv));
    // the stop must be reached before the account would be liquidated
    const byLiquidation = Math.floor((view.equity * 0.95) / (lossPerContract + notionalPerContract * MAINTENANCE_RATE));
    const qty = Math.min(byRisk, byMargin, byLiquidation);
    if (qty < 1) {
      const why = byRisk < 1 ? `one contract would risk more than the Rs ${riskBudgetInr.toFixed(0)} allowed for this trade` : 'the balance is too small for one contract at this leverage and stop';
      return `Not traded: ${why}`;
    }

    await this.paper.placeOrder({ symbol: sig.symbol, side: long ? 'buy' : 'sell', type: 'market', qty, sl: stop, tp: target, source: 'ai', signalId: sig.signalId });
    if (sig.protectAt !== null) this.paper.setProtectAt(sig.symbol, sig.protectAt);
    kvSet('autoTradeTimes', [...opened, now]);
    const lossRs = qty * lossPerContract * INR_PER_USD;
    const winRs = qty * cv * (tpDistance - winFeePerUnit) * INR_PER_USD;
    const limited = qty < byRisk ? ', size limited by balance' : '';
    return `Paper ${long ? 'bought' : 'sold'} ${qty} contracts at about ${entry}, SL ${stop}, TP ${target}. After fees: win about Rs ${winRs.toFixed(0)}, lose about Rs ${lossRs.toFixed(0)}${limited}`;
  }
}
