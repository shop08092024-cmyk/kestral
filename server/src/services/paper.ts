import { db, kvGet, kvSet } from '../db.js';
import { httpError } from '../lib/http.js';
import { getMarket } from '../providers/registry.js';
import type { Product, Ticker } from '../providers/types.js';
import type { StreamHub } from './stream.js';

/**
 * Paper trading: a simulated account filled against live Delta prices.
 *
 * This module deliberately has no access to the trading provider or to saved
 * API keys, so nothing here can reach the real exchange account.
 *
 * Model: one net position per symbol, linear USD contracts
 * (P&L = price move x contracts x contract value). Fees include GST (Delta India
 * charges 18% GST on trading fees). Market orders and stops pay the taker fee;
 * limit orders and take-profits (resting limit orders) pay the maker fee.
 * Funding and order-book slippage beyond best bid/ask are not simulated. Orders
 * and stop-loss / take-profit are only evaluated while the server is running.
 */

db.exec(`
CREATE TABLE IF NOT EXISTS paper_positions (
  symbol TEXT PRIMARY KEY,
  qty REAL NOT NULL,             -- signed contracts (+ long, - short)
  entry REAL NOT NULL,
  contract_value REAL NOT NULL,
  sl REAL,
  tp REAL,
  entry_fees REAL NOT NULL,
  source TEXT NOT NULL,
  opened_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS paper_orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  symbol TEXT NOT NULL,
  side TEXT NOT NULL,            -- 'buy' | 'sell'
  type TEXT NOT NULL,            -- 'limit' | 'stop'
  qty REAL NOT NULL,
  price REAL NOT NULL,
  sl REAL,
  tp REAL,
  reduce_only INTEGER NOT NULL,
  source TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS paper_trades (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  symbol TEXT NOT NULL,
  side TEXT NOT NULL,            -- 'long' | 'short'
  qty REAL NOT NULL,
  entry REAL NOT NULL,
  exit REAL NOT NULL,
  pnl REAL NOT NULL,             -- net of entry and exit fees
  fees REAL NOT NULL,
  reason TEXT NOT NULL,          -- 'manual' | 'limit' | 'stop' | 'sl' | 'tp' | 'liquidation'
  source TEXT NOT NULL,          -- 'manual' | 'ai'
  opened_at INTEGER NOT NULL,
  closed_at INTEGER NOT NULL
);
`);

type Side = 'buy' | 'sell';
export type PaperOrderType = 'market' | 'limit' | 'stop';

interface Account {
  startBalance: number;
  /** cash: start balance + realised P&L - fees */
  balance: number;
  leverage: number;
  /** percent of notional */
  takerFeePct: number;
  makerFeePct: number;
  /** tax charged on top of every fee, percent */
  gstPct: number;
}

const DEFAULT_ACCOUNT: Account = { startBalance: 10_000, balance: 10_000, leverage: 10, takerFeePct: 0.05, makerFeePct: 0.02, gstPct: 18 };
const MAINTENANCE_RATE = 0.005;
const QUOTE_MAX_AGE_MS = 10_000;

interface PositionRow {
  trail: number | null;
  tp1: number | null;
  tp1_frac: number | null;
  /** AI trades: price at which the stop moves to break-even */
  protect_at: number | null;
  /** AI signal that opened it */
  signal_id: number | null;
  /** stop when opened, for R multiples */
  init_sl: number | null;
  /** best and worst price excursion so far, in price units (both >= 0) */
  mfe: number | null;
  mae: number | null;
  symbol: string;
  qty: number;
  entry: number;
  contract_value: number;
  sl: number | null;
  tp: number | null;
  entry_fees: number;
  source: string;
  opened_at: number;
}

interface OrderRow {
  id: number;
  symbol: string;
  side: Side;
  type: 'limit' | 'stop';
  qty: number;
  price: number;
  sl: number | null;
  tp: number | null;
  reduce_only: number;
  source: string;
  created_at: number;
}

interface Quote {
  bid: number;
  ask: number;
  last: number;
  at: number;
}

interface Fill {
  symbol: string;
  side: Side;
  qty: number;
  price: number;
  feePct: number;
  contractValue: number;
  sl: number | null;
  tp: number | null;
  reduceOnly: boolean;
  reason: string;
  source: string;
  signalId?: number | null;
}

export interface HeldPosition {
  symbol: string;
  qty: number;
  entry: number;
  sl: number | null;
  tp: number | null;
  initSl: number | null;
  protectAt: number | null;
  source: string;
  openedAt: number;
  mfe: number;
  mae: number;
}

const optPrice = (v: unknown, name: string): number | null => {
  if (v === undefined || v === null || v === '') return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) throw httpError(400, `${name} must be a positive number`);
  return n;
};

/** Stop-loss and take-profit must sit on the correct sides of the reference price. */
function checkProtection(long: boolean, ref: number, sl: number | null, tp: number | null) {
  if (sl !== null && (long ? sl >= ref : sl <= ref)) throw httpError(400, `Stop-loss must be ${long ? 'below' : 'above'} ${ref} for a ${long ? 'long' : 'short'}`);
  if (tp !== null && (long ? tp <= ref : tp >= ref)) throw httpError(400, `Take-profit must be ${long ? 'above' : 'below'} ${ref} for a ${long ? 'long' : 'short'}`);
}

function addColumn(table: string, name: string, type: string) {
  if (!(db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).some((c) => c.name === name)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${type}`);
  }
}
addColumn('paper_positions', 'protect_at', 'REAL');
// trailing stop distance (price units), first take-profit level and the fraction closed there
addColumn('paper_positions', 'trail', 'REAL');
addColumn('paper_positions', 'tp1', 'REAL');
addColumn('paper_positions', 'tp1_frac', 'REAL');
for (const table of ['paper_positions', 'paper_trades']) {
  addColumn(table, 'signal_id', 'INTEGER');
  addColumn(table, 'init_sl', 'REAL');
  addColumn(table, 'mfe', 'REAL');
  addColumn(table, 'mae', 'REAL');
}

export class PaperEngine {
  private quotes = new Map<string, Quote>();
  private subscribed = new Set<string>();

  constructor(private hub: StreamHub) {
    getMarket('delta').stream.on('ticker', (t: Ticker) => this.onTicker(t));
    this.syncSubscriptions();
  }

  // ---------------------------------------------------------------- state

  private account(): Account {
    return { ...DEFAULT_ACCOUNT, ...kvGet<Partial<Account>>('paperAccount', {}) };
  }

  private saveAccount(a: Account) {
    kvSet('paperAccount', a);
  }

  private positions(): PositionRow[] {
    return db.prepare('SELECT * FROM paper_positions ORDER BY opened_at').all() as unknown as PositionRow[];
  }

  private position(symbol: string): PositionRow | undefined {
    return db.prepare('SELECT * FROM paper_positions WHERE symbol = ?').get(symbol) as unknown as PositionRow | undefined;
  }

  private orders(): OrderRow[] {
    return db.prepare('SELECT * FROM paper_orders ORDER BY id DESC').all() as unknown as OrderRow[];
  }

  /** price a position would be closed at right now */
  private exitPrice(p: PositionRow): number | null {
    const q = this.quotes.get(p.symbol);
    return q ? (p.qty > 0 ? q.bid : q.ask) : null;
  }

  private totals() {
    const a = this.account();
    let unrealized = 0;
    let usedMargin = 0;
    let maintenance = 0;
    for (const p of this.positions()) {
      const px = this.exitPrice(p) ?? p.entry;
      unrealized += (px - p.entry) * p.qty * p.contract_value;
      const notional = Math.abs(p.qty) * p.contract_value * px;
      usedMargin += notional / a.leverage;
      maintenance += notional * MAINTENANCE_RATE;
    }
    const equity = a.balance + unrealized;
    return { account: a, unrealized, equity, usedMargin, maintenance, available: equity - usedMargin };
  }

  /**
   * Estimated cross-margin liquidation price of one position, holding the other
   * positions at their current marks: where equity falls to maintenance margin.
   */
  private liqPrice(p: PositionRow, t: ReturnType<PaperEngine['totals']>): number | null {
    const mark = this.exitPrice(p) ?? p.entry;
    const cv = p.contract_value;
    const own = Math.abs(p.qty) * cv * mark * MAINTENANCE_RATE;
    const denom = cv * (p.qty - Math.abs(p.qty) * MAINTENANCE_RATE);
    if (!denom) return null;
    const price = (t.maintenance - own - t.equity + p.qty * cv * mark) / denom;
    return price > 0 && Number.isFinite(price) ? price : null;
  }

  snapshot() {
    const t = this.totals();
    const stats = db
      .prepare(
        `SELECT COUNT(*) AS trades, COALESCE(SUM(pnl > 0), 0) AS wins, COALESCE(SUM(pnl), 0) AS netPnl, COALESCE(SUM(fees), 0) AS fees,
                COALESCE(SUM(CASE WHEN source = 'ai' THEN pnl ELSE 0 END), 0) AS aiPnl, COALESCE(SUM(source = 'ai'), 0) AS aiTrades
         FROM paper_trades`,
      )
      .get() as unknown as { trades: number; wins: number; netPnl: number; fees: number; aiPnl: number; aiTrades: number };
    return {
      account: t.account,
      equity: t.equity,
      unrealized: t.unrealized,
      usedMargin: t.usedMargin,
      available: t.available,
      positions: this.positions().map((p) => {
        const mark = this.exitPrice(p);
        return {
          symbol: p.symbol,
          qty: p.qty,
          entry: p.entry,
          contractValue: p.contract_value,
          sl: p.sl,
          tp: p.tp,
          source: p.source,
          openedAt: p.opened_at,
          initSl: p.init_sl,
          protectAt: p.protect_at,
          signalId: p.signal_id,
          trail: p.trail,
          tp1: p.tp1,
          tp1Frac: p.tp1_frac,
          liqPrice: this.liqPrice(p, t),
          mark,
          pnl: mark === null ? null : (mark - p.entry) * p.qty * p.contract_value,
        };
      }),
      orders: this.orders().map((o) => ({
        id: o.id,
        symbol: o.symbol,
        side: o.side,
        type: o.type,
        qty: o.qty,
        price: o.price,
        sl: o.sl,
        tp: o.tp,
        reduceOnly: o.reduce_only === 1,
        source: o.source,
        createdAt: o.created_at,
      })),
      trades: db
        .prepare(
          'SELECT id, symbol, side, qty, entry, exit, pnl, fees, reason, source, opened_at AS openedAt, closed_at AS closedAt, signal_id AS signalId, init_sl AS initSl, mfe, mae FROM paper_trades ORDER BY id DESC LIMIT 100',
        )
        .all(),
      stats,
    };
  }

  /** What the auto-trader needs to know before acting on a symbol. */
  async tradingView(symbol: string) {
    const [product, q] = await Promise.all([this.product(symbol), this.freshQuote(symbol)]);
    const t = this.totals();
    const pos = this.position(symbol);
    return {
      bid: q.bid,
      ask: q.ask,
      contractValue: product.contractValue,
      equity: t.equity,
      available: t.available,
      leverage: t.account.leverage,
      takerFeePct: t.account.takerFeePct,
      makerFeePct: t.account.makerFeePct,
      gstPct: t.account.gstPct,
      position: pos ? { qty: pos.qty, source: pos.source } : null,
      hasPendingOrder: this.orders().some((o) => o.symbol === symbol),
    };
  }

  /** The open position on a symbol, if any (no network). */
  positionInfo(symbol: string): HeldPosition | null {
    const p = this.position(symbol);
    if (!p) return null;
    return {
      symbol,
      qty: p.qty,
      entry: p.entry,
      sl: p.sl,
      tp: p.tp,
      initSl: p.init_sl,
      protectAt: p.protect_at,
      source: p.source,
      openedAt: p.opened_at,
      mfe: p.mfe ?? 0,
      mae: p.mae ?? 0,
    };
  }

  /** Fee rates the account pays, including GST, as fractions of notional. */
  feeRates() {
    const a = this.account();
    const tax = 1 + a.gstPct / 100;
    return { taker: (a.takerFeePct / 100) * tax, maker: (a.makerFeePct / 100) * tax };
  }

  setProtectAt(symbol: string, price: number) {
    db.prepare("UPDATE paper_positions SET protect_at = ? WHERE symbol = ? AND source = 'ai'").run(price, symbol);
  }

  /** Claude's trade management: move an AI position's stop closer to price (never wider). */
  async tightenStop(symbol: string, sl: number) {
    const q = await this.freshQuote(symbol);
    const p = this.position(symbol);
    if (!p || p.source !== 'ai') throw httpError(409, 'there is no AI position on this symbol');
    const long = p.qty > 0;
    const px = long ? q.bid : q.ask;
    if (long ? sl >= px : sl <= px) throw httpError(400, `the new stop ${sl} is on the wrong side of the price ${px}`);
    if (p.sl !== null && (long ? sl <= p.sl : sl >= p.sl)) throw httpError(400, `the new stop ${sl} is not tighter than the current stop ${p.sl}`);
    db.prepare('UPDATE paper_positions SET sl = ? WHERE symbol = ?').run(sl, symbol);
    this.changed(`Paper: ${symbol} AI stop tightened to ${sl}`);
  }

  /** Record how far an open position has gone for and against it. */
  private track(symbol: string, q: Quote) {
    const p = this.position(symbol);
    if (!p) return;
    const fav = p.qty > 0 ? q.bid - p.entry : p.entry - q.ask;
    const mfe = Math.max(p.mfe ?? 0, fav);
    const mae = Math.max(p.mae ?? 0, -fav);
    if (mfe !== (p.mfe ?? 0) || mae !== (p.mae ?? 0)) db.prepare('UPDATE paper_positions SET mfe = ?, mae = ? WHERE symbol = ?').run(mfe, mae, symbol);
  }

  /** Once price reaches Claude's protection level, move the stop to entry plus round-trip fees (only ever tightens). */
  private protect(symbol: string, q: Quote) {
    const p = this.position(symbol);
    if (!p || p.source !== 'ai' || p.protect_at === null) return;
    const long = p.qty > 0;
    const px = long ? q.bid : q.ask;
    if (long ? px < p.protect_at : px > p.protect_at) return;
    // entry and a stop exit are both taker fills
    const fees = p.entry * this.feeRates().taker * 2;
    const breakEven = Number((long ? p.entry + fees : p.entry - fees).toFixed(2));
    if (long ? breakEven >= px : breakEven <= px) return; // not far enough in profit yet to cover fees
    if (p.sl !== null && (long ? p.sl >= breakEven : p.sl <= breakEven)) return;
    db.prepare('UPDATE paper_positions SET sl = ?, protect_at = NULL WHERE symbol = ?').run(breakEven, symbol);
    this.changed(`Paper: ${symbol} stop moved to break-even ${breakEven}`);
  }

  // ---------------------------------------------------------------- prices

  private syncSubscriptions() {
    const wanted = new Set([...this.positions().map((p) => p.symbol), ...this.orders().map((o) => o.symbol)]);
    const stream = getMarket('delta').stream;
    for (const s of wanted) {
      if (!this.subscribed.has(s)) {
        stream.subscribeTicker(s);
        this.subscribed.add(s);
      }
    }
    for (const s of [...this.subscribed]) {
      if (!wanted.has(s)) {
        stream.unsubscribeTicker(s);
        this.subscribed.delete(s);
      }
    }
  }

  private setQuote(t: Ticker): Quote {
    const q = { bid: t.bid ?? t.last, ask: t.ask ?? t.last, last: t.last, at: Date.now() };
    this.quotes.set(t.symbol, q);
    return q;
  }

  private async freshQuote(symbol: string): Promise<Quote> {
    const q = this.quotes.get(symbol);
    if (q && Date.now() - q.at < QUOTE_MAX_AGE_MS) return q;
    const t = (await getMarket('delta').getTickers()).find((x) => x.symbol === symbol);
    if (!t) throw httpError(503, `No live price for ${symbol} right now`);
    return this.setQuote(t);
  }

  private async product(symbol: string): Promise<Product> {
    const p = (await getMarket('delta').getProducts()).find((x) => x.symbol === symbol);
    if (!p) throw httpError(400, `Unknown symbol ${symbol}`);
    if (p.kind !== 'perpetual' && p.kind !== 'future') throw httpError(400, 'Paper trading supports futures and perpetuals only');
    return p;
  }

  private changed(message?: string) {
    this.syncSubscriptions();
    if (message) console.log(`[paper] ${message}`);
    this.hub.broadcastAll({ type: 'paper', message });
  }

  // ---------------------------------------------------------------- fills

  /** Apply one execution to the account. Throws (without changes) if margin is insufficient. */
  private fill(f: Fill): string {
    const pos = this.position(f.symbol);
    const dir = f.side === 'buy' ? 1 : -1;
    const closing = pos && Math.sign(pos.qty) !== dir ? Math.min(f.qty, Math.abs(pos.qty)) : 0;
    const opening = f.reduceOnly ? 0 : f.qty - closing;
    if (closing === 0 && opening === 0) throw httpError(400, 'Reduce-only order: there is no position to reduce');
    const tax = 1 + this.account().gstPct / 100;
    const feeFor = (qty: number) => ((qty * f.contractValue * f.price * f.feePct) / 100) * tax;

    const t = this.totals();
    if (opening > 0) {
      // margin freed by the closing part is available to the opening part
      const freed = closing && pos ? (closing * pos.contract_value * (this.exitPrice(pos) ?? pos.entry)) / t.account.leverage : 0;
      const need = (opening * f.contractValue * f.price) / t.account.leverage + feeFor(opening);
      if (need > t.available + freed) {
        throw httpError(400, `Not enough paper margin: needs $${need.toFixed(2)}, available $${Math.max(0, t.available + freed).toFixed(2)}`);
      }
    }

    const account = t.account;
    const now = Date.now();
    const parts: string[] = [];
    db.exec('BEGIN');
    try {
      let remaining = pos;
      if (closing > 0 && pos) {
        const sign = Math.sign(pos.qty);
        const gross = (f.price - pos.entry) * closing * sign * pos.contract_value;
        const exitFee = feeFor(closing);
        const entryFeeShare = pos.entry_fees * (closing / Math.abs(pos.qty));
        account.balance += gross - exitFee; // entry fee was already paid from the balance
        const net = gross - exitFee - entryFeeShare;
        db.prepare(
          'INSERT INTO paper_trades (symbol, side, qty, entry, exit, pnl, fees, reason, source, opened_at, closed_at, signal_id, init_sl, mfe, mae) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        ).run(
          pos.symbol, sign > 0 ? 'long' : 'short', closing, pos.entry, f.price, net, exitFee + entryFeeShare, f.reason, pos.source, pos.opened_at, now,
          pos.signal_id, pos.init_sl, pos.mfe, pos.mae,
        );
        const left = Math.abs(pos.qty) - closing;
        if (left <= 1e-9) {
          db.prepare('DELETE FROM paper_positions WHERE symbol = ?').run(pos.symbol);
          remaining = undefined;
        } else {
          db.prepare('UPDATE paper_positions SET qty = ?, entry_fees = ? WHERE symbol = ?').run(sign * left, pos.entry_fees - entryFeeShare, pos.symbol);
          remaining = { ...pos, qty: sign * left, entry_fees: pos.entry_fees - entryFeeShare };
        }
        parts.push(`closed ${closing} ${pos.symbol} @ ${f.price} (${net >= 0 ? '+' : ''}${net.toFixed(2)} USD, ${f.reason})`);
      }
      if (opening > 0) {
        const fee = feeFor(opening);
        account.balance -= fee;
        if (remaining) {
          const size = Math.abs(remaining.qty) + opening;
          const entry = (remaining.entry * Math.abs(remaining.qty) + f.price * opening) / size;
          // a manual add-on makes the position the user's: the auto-trader will no longer touch it
          if (f.source === 'manual') db.prepare("UPDATE paper_positions SET source = 'manual' WHERE symbol = ?").run(f.symbol);
          db.prepare('UPDATE paper_positions SET qty = ?, entry = ?, sl = ?, tp = ?, entry_fees = ? WHERE symbol = ?').run(
            dir * size,
            entry,
            f.sl ?? remaining.sl,
            f.tp ?? remaining.tp,
            remaining.entry_fees + fee,
            f.symbol,
          );
        } else {
          db.prepare(
            'INSERT INTO paper_positions (symbol, qty, entry, contract_value, sl, tp, entry_fees, source, opened_at, signal_id, init_sl, mfe, mae) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0)',
          ).run(f.symbol, dir * opening, f.price, f.contractValue, f.sl, f.tp, fee, f.source, now, f.signalId ?? null, f.sl);
        }
        parts.push(`${dir > 0 ? 'bought' : 'sold'} ${opening} ${f.symbol} @ ${f.price}`);
      }
      this.saveAccount(account);
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
    return `Paper: ${parts.join(', ')}`;
  }

  // ---------------------------------------------------------------- actions

  async placeOrder(body: any) {
    const symbol = String(body?.symbol ?? '').trim();
    const side = body?.side as Side;
    const type = body?.type as PaperOrderType;
    if (side !== 'buy' && side !== 'sell') throw httpError(400, 'side must be buy or sell');
    if (!['market', 'limit', 'stop'].includes(type)) throw httpError(400, 'type must be market, limit or stop');
    const qty = Number(body.qty);
    if (!Number.isInteger(qty) || qty <= 0) throw httpError(400, 'size must be a whole number of contracts');
    const price = optPrice(body.price, 'price');
    if (type !== 'market' && price === null) throw httpError(400, 'price is required for limit and stop orders');
    const sl = optPrice(body.sl, 'stop-loss');
    const tp = optPrice(body.tp, 'take-profit');
    const reduceOnly = body.reduceOnly === true;
    const source = body.source === 'ai' ? 'ai' : 'manual';
    const signalId = source === 'ai' && Number.isInteger(body.signalId) ? Number(body.signalId) : null;

    const product = await this.product(symbol);
    const q = await this.freshQuote(symbol);
    const a = this.account();
    const market = side === 'buy' ? q.ask : q.bid;
    const marketableLimit = type === 'limit' && (side === 'buy' ? price! >= q.ask : price! <= q.bid);

    if (type === 'stop' && (side === 'buy' ? price! <= q.ask : price! >= q.bid)) {
      throw httpError(400, `A ${side} stop must be ${side === 'buy' ? 'above' : 'below'} the current price (${market})`);
    }
    if (!reduceOnly) checkProtection(side === 'buy', type === 'market' || marketableLimit ? market : price!, sl, tp);

    if (type === 'market' || marketableLimit) {
      const message = this.fill({ symbol, side, qty, price: market, feePct: a.takerFeePct, contractValue: product.contractValue, sl, tp, reduceOnly, reason: 'manual', source, signalId });
      this.changed(message);
      return { filled: true, message };
    }
    db.prepare('INSERT INTO paper_orders (symbol, side, type, qty, price, sl, tp, reduce_only, source, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
      symbol, side, type, qty, price!, sl, tp, reduceOnly ? 1 : 0, source, Date.now(),
    );
    const message = `Paper: ${type} ${side} ${qty} ${symbol} @ ${price} is waiting`;
    this.changed(message);
    return { filled: false, message };
  }

  cancelOrder(id: number) {
    const res = db.prepare('DELETE FROM paper_orders WHERE id = ?').run(id);
    if (!res.changes) throw httpError(404, 'Order not found');
    this.changed();
  }

  /** reason 'ai-exit' = closed early by Claude's trade management */
  async closePosition(symbol: string, reason: 'manual' | 'ai-exit' = 'manual') {
    const pos = this.position(symbol);
    if (!pos) throw httpError(404, `No paper position in ${symbol}`);
    const q = await this.freshQuote(symbol);
    const current = this.position(symbol); // may have been stopped out while the price was fetched
    if (!current) throw httpError(409, 'Position was already closed');
    const message = this.fill({
      symbol,
      side: current.qty > 0 ? 'sell' : 'buy',
      qty: Math.abs(current.qty),
      price: current.qty > 0 ? q.bid : q.ask,
      feePct: this.account().takerFeePct,
      contractValue: current.contract_value,
      sl: null,
      tp: null,
      reduceOnly: true,
      reason,
      source: current.source,
    });
    this.changed(message);
    return { message };
  }

  async setProtection(symbol: string, body: any) {
    if (!this.position(symbol)) throw httpError(404, `No paper position in ${symbol}`);
    const sl = optPrice(body?.sl, 'stop-loss');
    const tp = optPrice(body?.tp, 'take-profit');
    const q = await this.freshQuote(symbol);
    const pos = this.position(symbol);
    if (!pos) throw httpError(409, 'Position was already closed');
    const long = pos.qty > 0;
    const ref = long ? q.bid : q.ask;
    checkProtection(long, ref, sl, tp);
    // trailing stop and partial take-profit are kept unless the request names them
    const trail = 'trail' in (body ?? {}) ? optPrice(body.trail, 'trailing distance') : pos.trail;
    if (trail !== null && trail >= ref) throw httpError(400, 'trailing distance must be smaller than the price');
    const tp1 = 'tp1' in (body ?? {}) ? optPrice(body.tp1, 'first take-profit') : pos.tp1;
    if (tp1 !== null) {
      checkProtection(long, ref, null, tp1);
      if (tp !== null && (long ? tp1 >= tp : tp1 <= tp)) throw httpError(400, 'the first take-profit must come before the final take-profit');
      if (Math.abs(pos.qty) < 2) throw httpError(400, 'a partial take-profit needs at least 2 contracts');
    }
    const frac = body?.tp1Frac === undefined || body?.tp1Frac === null || body?.tp1Frac === '' ? (pos.tp1_frac ?? 0.5) : Number(body.tp1Frac);
    if (!(frac >= 0.1 && frac <= 0.9)) throw httpError(400, 'the part closed at the first take-profit must be 10% to 90%');
    db.prepare('UPDATE paper_positions SET sl = ?, tp = ?, trail = ?, tp1 = ?, tp1_frac = ? WHERE symbol = ?').run(sl, tp, trail, tp1, frac, symbol);
    if (trail !== null) this.trailStop(symbol, q);
    this.changed();
  }

  setSettings(body: any) {
    const a = this.account();
    const within = (v: unknown, lo: number, hi: number, name: string) => {
      const n = Number(v);
      if (!Number.isFinite(n) || n < lo || n > hi) throw httpError(400, `${name} must be between ${lo} and ${hi}`);
      return n;
    };
    if (body?.leverage !== undefined) a.leverage = within(body.leverage, 1, 100, 'leverage');
    if (body?.takerFeePct !== undefined) a.takerFeePct = within(body.takerFeePct, 0, 1, 'taker fee %');
    if (body?.makerFeePct !== undefined) a.makerFeePct = within(body.makerFeePct, 0, 1, 'maker fee %');
    if (body?.gstPct !== undefined) a.gstPct = within(body.gstPct, 0, 50, 'GST on fees %');
    this.saveAccount(a);
    this.changed();
  }

  reset(startBalance: number) {
    if (!Number.isFinite(startBalance) || startBalance < 1 || startBalance > 100_000_000) throw httpError(400, 'starting balance is out of range');
    db.exec('DELETE FROM paper_positions; DELETE FROM paper_orders; DELETE FROM paper_trades;');
    this.saveAccount({ ...this.account(), startBalance, balance: startBalance });
    this.changed(`Paper account reset to $${startBalance}`);
  }

  // ---------------------------------------------------------------- live evaluation

  private onTicker(t: Ticker) {
    const q = this.setQuote(t);
    if (!this.subscribed.has(t.symbol)) return;
    try {
      this.matchOrders(t.symbol, q);
      this.track(t.symbol, q);
      this.protect(t.symbol, q);
      this.takePartial(t.symbol, q);
      this.trailStop(t.symbol, q);
      this.checkExits(t.symbol, q);
      this.checkLiquidation();
    } catch (e) {
      console.warn('[paper] tick evaluation failed:', (e as Error).message);
    }
  }

  private matchOrders(symbol: string, q: Quote) {
    const pending = this.orders().filter((o) => o.symbol === symbol).reverse(); // oldest first
    for (const o of pending) {
      const buy = o.side === 'buy';
      const hit = o.type === 'limit' ? (buy ? q.ask <= o.price : q.bid >= o.price) : buy ? q.ask >= o.price : q.bid <= o.price;
      if (!hit) continue;
      const a = this.account();
      const contractValue = this.position(symbol)?.contract_value;
      db.prepare('DELETE FROM paper_orders WHERE id = ?').run(o.id);
      void this.executePending(o, contractValue, o.type === 'limit' ? o.price : buy ? q.ask : q.bid, o.type === 'limit' ? a.makerFeePct : a.takerFeePct);
    }
  }

  private async executePending(o: OrderRow, knownContractValue: number | undefined, price: number, feePct: number) {
    try {
      const contractValue = knownContractValue ?? (await this.product(o.symbol)).contractValue;
      const message = this.fill({
        symbol: o.symbol, side: o.side, qty: o.qty, price, feePct, contractValue,
        sl: o.sl, tp: o.tp, reduceOnly: o.reduce_only === 1, reason: o.type, source: o.source,
      });
      this.changed(message);
    } catch (e) {
      this.changed(`Paper order #${o.id} (${o.side} ${o.qty} ${o.symbol}) was cancelled: ${(e as Error).message}`);
    }
  }

  /** First take-profit: close part of the position at TP1 (resting limit, maker) and move the stop to break-even. */
  private takePartial(symbol: string, q: Quote) {
    const p = this.position(symbol);
    if (!p || p.tp1 === null) return;
    const long = p.qty > 0;
    const px = long ? q.bid : q.ask;
    if (long ? px < p.tp1 : px > p.tp1) return;
    const size = Math.abs(p.qty);
    const part = Math.min(size - 1, Math.max(1, Math.floor(size * (p.tp1_frac ?? 0.5))));
    db.prepare('UPDATE paper_positions SET tp1 = NULL WHERE symbol = ?').run(symbol);
    if (part < 1) return;
    const message = this.fill({
      symbol, side: long ? 'sell' : 'buy', qty: part, price: p.tp1, feePct: this.account().makerFeePct, contractValue: p.contract_value,
      sl: null, tp: null, reduceOnly: true, reason: 'tp1', source: p.source,
    });
    const fees = p.entry * this.feeRates().taker * 2;
    const breakEven = Number((long ? p.entry + fees : p.entry - fees).toFixed(4));
    if ((long ? breakEven < px : breakEven > px) && (p.sl === null || (long ? breakEven > p.sl : breakEven < p.sl))) {
      db.prepare('UPDATE paper_positions SET sl = ? WHERE symbol = ?').run(breakEven, symbol);
    }
    this.changed(`${message}; stop moved to break-even`);
  }

  /** Trailing stop: keep the stop a fixed distance behind the best price (only ever tightens). */
  private trailStop(symbol: string, q: Quote) {
    const p = this.position(symbol);
    if (!p || p.trail === null) return;
    const long = p.qty > 0;
    const px = long ? q.bid : q.ask;
    const next = Number((long ? px - p.trail : px + p.trail).toFixed(4));
    if (p.sl !== null && (long ? next <= p.sl : next >= p.sl)) return;
    db.prepare('UPDATE paper_positions SET sl = ? WHERE symbol = ?').run(next, symbol);
    this.hub.broadcastAll({ type: 'paper' });
  }

  private checkExits(symbol: string, q: Quote) {
    const p = this.position(symbol);
    if (!p) return;
    const long = p.qty > 0;
    const px = long ? q.bid : q.ask;
    const hitSl = p.sl !== null && (long ? px <= p.sl : px >= p.sl);
    const hitTp = p.tp !== null && (long ? px >= p.tp : px <= p.tp);
    if (!hitSl && !hitTp) return;
    const message = this.fill({
      symbol,
      side: long ? 'sell' : 'buy',
      qty: Math.abs(p.qty),
      // a stop fills at the market (may slip); a take-profit fills at its level
      price: hitSl ? px : p.tp!,
      // the take-profit rests in the book as a limit order (maker); the stop is a market order (taker)
      feePct: hitSl ? this.account().takerFeePct : this.account().makerFeePct,
      contractValue: p.contract_value,
      sl: null,
      tp: null,
      reduceOnly: true,
      reason: hitSl ? 'sl' : 'tp',
      source: p.source,
    });
    this.changed(message);
  }

  private checkLiquidation() {
    const t = this.totals();
    if (!t.maintenance || t.equity > t.maintenance) return;
    for (const p of this.positions()) {
      this.fill({
        symbol: p.symbol,
        side: p.qty > 0 ? 'sell' : 'buy',
        qty: Math.abs(p.qty),
        price: this.exitPrice(p) ?? p.entry,
        feePct: t.account.takerFeePct,
        contractValue: p.contract_value,
        sl: null,
        tp: null,
        reduceOnly: true,
        reason: 'liquidation',
        source: p.source,
      });
    }
    db.exec('DELETE FROM paper_orders');
    this.changed('Paper account liquidated: all positions closed and orders cancelled');
  }
}
