import zlib from 'node:zlib';
import { db } from '../db.js';
import { getMarket } from '../providers/registry.js';
import type { MarketTrade } from '../providers/types.js';
import type { StreamHub } from './stream.js';

/** how long recorded columns are kept on disk (they survive restarts) */
const STORE_MS = 24 * 3_600_000;
/** older history is merged into at most this many columns when sent to the browser */
const MAX_OLD_COLUMNS = 2400;

db.exec(`
CREATE TABLE IF NOT EXISTS flow_columns (
  symbol TEXT NOT NULL,
  t INTEGER NOT NULL,
  bid REAL NOT NULL,
  ask REAL NOT NULL,
  lo INTEGER NOT NULL,
  book BLOB NOT NULL,   -- deflated JSON array of resting sizes
  trades TEXT NOT NULL, -- JSON [bucket, buy, sell][]
  PRIMARY KEY (symbol, t)
) WITHOUT ROWID;
`);

interface StoredRow {
  t: number;
  bid: number;
  ask: number;
  lo: number;
  book?: Uint8Array;
  trades: string;
}

const unpack = (book: Uint8Array) => JSON.parse(zlib.inflateRawSync(book).toString()) as number[];

/**
 * Order-flow recorder behind the liquidity heatmap. Delta has no historical
 * depth, so the server samples the live book into fixed time columns and keeps
 * the last few hours in memory (history starts when the server starts).
 */

export const FLOW_COLUMN_MS = 2000;
const KEEP_MS = 3 * 3_600_000;
const BAND = 0.012; // keep levels within ±1.2% of mid
const STALE_BOOK_MS = 15_000;

/** price height of one heatmap cell */
export const FLOW_SYMBOLS: Record<string, number> = { XAUTUSD: 0.25, ETHUSD: 0.25 };

export interface FlowColumn {
  /** column start (ms) */
  t: number;
  bid: number;
  ask: number;
  /** bucket index (price = index * step) of sizes[0] */
  lo: number;
  /** resting contracts per price bucket, bids and asks together */
  sizes: number[];
  /** traded contracts per bucket: [bucketIndex, buyVolume, sellVolume] */
  trades: [number, number, number][];
  /** duration in ms when several stored columns were merged (older history); absent = FLOW_COLUMN_MS */
  d?: number;
}

interface Wall {
  price: number;
  avgSize: number;
  timesMedian: number;
  presentPct: number;
}

export interface FlowSummary {
  bookLadder: { price: number; size: number }[];
  volumeNodes: { price: number; buy: number; sell: number }[];
  recordedMinutes: number;
  wallsAbove: Wall[];
  wallsBelow: Wall[];
  bidDepth: number;
  askDepth: number;
  last15m: { buy: number; sell: number; priceChange: number };
  last60m: { buy: number; sell: number; priceChange: number };
}

interface SymbolState {
  step: number;
  bids: [number, number][];
  asks: [number, number][];
  bookAt: number;
  pending: Map<number, [number, number]>;
  columns: FlowColumn[];
}

export class OrderFlowRecorder {
  private state = new Map<string, SymbolState>();
  private unsaved: { symbol: string; col: FlowColumn }[] = [];

  constructor(private hub: StreamHub) {
    this.restore();
    setInterval(() => this.flush(), 10_000).unref();
    setInterval(() => this.prune(), 30 * 60_000).unref();
    this.prune();
    const stream = getMarket('delta').stream;
    if (!stream.subscribeOrderFlow) return;
    stream.on('depth', (symbol: string, bids: [number, number][], asks: [number, number][]) => {
      const s = this.state.get(symbol);
      if (!s) return;
      s.bids = bids;
      s.asks = asks;
      s.bookAt = Date.now();
    });
    stream.on('trade', (symbol: string, t: MarketTrade) => {
      const s = this.state.get(symbol);
      if (!s) return;
      const idx = Math.round(t.price / s.step);
      const v = s.pending.get(idx) ?? [0, 0];
      v[t.side === 'buy' ? 0 : 1] += t.size;
      s.pending.set(idx, v);
    });
    for (const symbol of Object.keys(FLOW_SYMBOLS)) stream.subscribeOrderFlow(symbol);
    setInterval(() => this.sample(), FLOW_COLUMN_MS).unref();
  }

  // ---------------------------------------------------------------- storage

  /** Load the last few hours from disk, so the heatmap does not start empty after a restart. */
  private restore() {
    const get = db.prepare('SELECT t, bid, ask, lo, book, trades FROM flow_columns WHERE symbol = ? AND t >= ? ORDER BY t');
    for (const [symbol, step] of Object.entries(FLOW_SYMBOLS)) {
      const columns: FlowColumn[] = [];
      try {
        for (const r of get.all(symbol, Date.now() - KEEP_MS) as unknown as StoredRow[]) {
          columns.push({ t: r.t, bid: r.bid, ask: r.ask, lo: r.lo, sizes: unpack(r.book!), trades: JSON.parse(r.trades) });
        }
      } catch (e) {
        console.warn('[orderflow] could not load saved history:', (e as Error).message);
      }
      this.state.set(symbol, { step, bids: [], asks: [], bookAt: 0, pending: new Map(), columns });
      if (columns.length) console.log(`[orderflow] ${symbol}: restored ${Math.round((Date.now() - columns[0].t) / 60_000)} min of heatmap history`);
    }
  }

  private flush() {
    if (!this.unsaved.length) return;
    const batch = this.unsaved;
    this.unsaved = [];
    const put = db.prepare('INSERT OR REPLACE INTO flow_columns (symbol, t, bid, ask, lo, book, trades) VALUES (?, ?, ?, ?, ?, ?, ?)');
    try {
      db.exec('BEGIN');
      for (const { symbol, col } of batch) {
        const book = zlib.deflateRawSync(JSON.stringify(col.sizes.map((q) => Math.round(q * 100) / 100)));
        put.run(symbol, col.t, col.bid, col.ask, col.lo, book, JSON.stringify(col.trades));
      }
      db.exec('COMMIT');
    } catch (e) {
      try {
        db.exec('ROLLBACK');
      } catch {
        /* no transaction open */
      }
      console.warn('[orderflow] could not save history:', (e as Error).message);
    }
  }

  private prune() {
    try {
      db.prepare('DELETE FROM flow_columns WHERE t < ?').run(Date.now() - STORE_MS);
    } catch (e) {
      console.warn('[orderflow] prune failed:', (e as Error).message);
    }
  }

  /** Stored columns in [from, to), merged into at most MAX_OLD_COLUMNS (book = last snapshot of the group, trades summed). */
  private stored(symbol: string, from: number, to: number): FlowColumn[] {
    const rows = db.prepare('SELECT t, bid, ask, lo, trades FROM flow_columns WHERE symbol = ? AND t >= ? AND t < ? ORDER BY t').all(symbol, from, to) as unknown as StoredRow[];
    if (!rows.length) return [];
    const group = Math.max(1, Math.ceil(rows.length / MAX_OLD_COLUMNS));
    const book = db.prepare('SELECT book FROM flow_columns WHERE symbol = ? AND t = ?');
    const out: FlowColumn[] = [];
    for (let i = 0; i < rows.length; i += group) {
      const part = rows.slice(i, i + group);
      const last = part[part.length - 1];
      const traded = new Map<number, [number, number]>();
      for (const r of part) for (const [idx, b, s] of JSON.parse(r.trades) as [number, number, number][]) {
        const v = traded.get(idx) ?? [0, 0];
        v[0] += b;
        v[1] += s;
        traded.set(idx, v);
      }
      const end = rows[i + group]?.t ?? last.t + FLOW_COLUMN_MS;
      const b = book.get(symbol, last.t) as { book: Uint8Array } | undefined;
      if (!b) continue;
      out.push({
        t: part[0].t,
        bid: last.bid,
        ask: last.ask,
        lo: last.lo,
        sizes: unpack(b.book),
        trades: [...traded].map(([idx, [bb, ss]]) => [idx, bb, ss] as [number, number, number]),
        // a merged column never stretches across a recording gap
        ...(group > 1 ? { d: Math.min(end - part[0].t, group * FLOW_COLUMN_MS * 2) } : {}),
      });
    }
    return out;
  }

  private sample() {
    const now = Date.now();
    const t = Math.floor(now / FLOW_COLUMN_MS) * FLOW_COLUMN_MS;
    for (const [symbol, s] of this.state) {
      if (!s.bids.length || !s.asks.length || now - s.bookAt > STALE_BOOK_MS) continue;
      let bid = -Infinity;
      let ask = Infinity;
      for (const [p, q] of s.bids) if (q > 0 && p > bid) bid = p;
      for (const [p, q] of s.asks) if (q > 0 && p < ask) ask = p;
      if (!Number.isFinite(bid) || !Number.isFinite(ask)) continue;
      const mid = (bid + ask) / 2;
      const lo = Math.round((mid * (1 - BAND)) / s.step);
      const hi = Math.round((mid * (1 + BAND)) / s.step);
      const sizes = new Array<number>(hi - lo + 1).fill(0);
      for (const side of [s.bids, s.asks]) {
        for (const [p, q] of side) {
          const i = Math.round(p / s.step) - lo;
          if (i >= 0 && i < sizes.length) sizes[i] += q;
        }
      }
      const trades = [...s.pending].map(([i, [b, sell]]) => [i, b, sell] as [number, number, number]);
      s.pending.clear();
      const col: FlowColumn = { t, bid, ask, lo, sizes, trades };
      s.columns.push(col);
      this.unsaved.push({ symbol, col });
      while (s.columns.length && s.columns[0].t < now - KEEP_MS) s.columns.shift();
      this.hub.broadcastFlow(symbol, { type: 'flow', symbol, column: col });
    }
  }

  /**
   * Text-friendly digest of the heatmap for the AI: persistent liquidity walls,
   * near-price book imbalance and aggressive buy/sell volume.
   */
  summary(symbol: string): FlowSummary | null {
    const s = this.state.get(symbol);
    const last = s?.columns[s.columns.length - 1];
    if (!s || !last || Date.now() - last.t > 60_000) return null;
    const now = Date.now();
    const recent = s.columns.filter((c) => c.t >= now - 15 * 60_000);
    const mid = (last.bid + last.ask) / 2;

    // average resting size per price bucket over the window (spoofed / flickering orders average out)
    const totals = new Map<number, number>();
    for (const c of recent) c.sizes.forEach((q, i) => q > 0 && totals.set(c.lo + i, (totals.get(c.lo + i) ?? 0) + q));
    const avg = [...totals].map(([idx, sum]) => ({ idx, size: sum / recent.length }));
    const sorted = avg.map((a) => a.size).sort((a, b) => a - b);
    const median = sorted[Math.floor(sorted.length / 2)] || 0;

    const walls = (above: boolean) => {
      const picked: { price: number; avgSize: number; timesMedian: number; presentPct: number }[] = [];
      for (const a of avg.filter((x) => (above ? x.idx * s.step > mid : x.idx * s.step < mid)).sort((x, y) => y.size - x.size)) {
        const price = a.idx * s.step;
        if (picked.length >= 5 || a.size < median * 2) break;
        if (picked.some((w) => Math.abs(w.price - price) < mid * 0.0004)) continue; // neighbouring cells = same wall
        const present = recent.filter((c) => (c.sizes[a.idx - c.lo] ?? 0) >= a.size * 0.5).length;
        picked.push({ price, avgSize: Math.round(a.size), timesMedian: Number((a.size / median).toFixed(1)), presentPct: Math.round((present / recent.length) * 100) });
      }
      return picked.sort((x, y) => x.price - y.price);
    };

    let bidDepth = 0;
    let askDepth = 0;
    last.sizes.forEach((q, i) => {
      const price = (last.lo + i) * s.step;
      if (Math.abs(price - mid) > mid * 0.0025) return;
      if (price <= last.bid) bidDepth += q;
      else if (price >= last.ask) askDepth += q;
    });

    const flow = (minutes: number) => {
      let buy = 0;
      let sell = 0;
      const cols = s.columns.filter((c) => c.t >= now - minutes * 60_000);
      for (const c of cols) for (const [, b, a] of c.trades) {
        buy += b;
        sell += a;
      }
      const first = cols[0];
      return { buy: Math.round(buy), sell: Math.round(sell), priceChange: first ? Number((mid - (first.bid + first.ask) / 2).toFixed(2)) : 0 };
    };

    // depth map ladder: $1 rows of the current book, and the volume traded at each price
    const row = (price: number) => Math.round(price);
    const book = new Map<number, number>();
    last.sizes.forEach((q, i) => {
      const price = (last.lo + i) * s.step;
      if (q > 0 && Math.abs(price - mid) <= mid * 0.006) book.set(row(price), (book.get(row(price)) ?? 0) + q);
    });
    const traded = new Map<number, { buy: number; sell: number }>();
    for (const c of s.columns) for (const [idx, buy, sell] of c.trades) {
      const key = row(idx * s.step);
      const v = traded.get(key) ?? { buy: 0, sell: 0 };
      v.buy += buy;
      v.sell += sell;
      traded.set(key, v);
    }

    return {
      bookLadder: [...book].sort((a, b) => b[0] - a[0]).map(([price, size]) => ({ price, size: Math.round(size) })),
      volumeNodes: [...traded]
        .map(([price, v]) => ({ price, buy: Math.round(v.buy), sell: Math.round(v.sell) }))
        .sort((a, b) => b.buy + b.sell - (a.buy + a.sell))
        .slice(0, 8),
      recordedMinutes: Math.round((now - s.columns[0].t) / 60_000),
      wallsAbove: walls(true),
      wallsBelow: walls(false),
      bidDepth: Math.round(bidDepth),
      askDepth: Math.round(askDepth),
      last15m: flow(15),
      last60m: flow(60),
    };
  }

  history(symbol: string, minutes: number) {
    const s = this.state.get(symbol);
    if (!s) return null;
    const from = Date.now() - minutes * 60_000;
    const recent = s.columns.filter((c) => c.t >= from);
    // anything older than what is in memory comes from disk, merged to keep the response small
    const memoryStart = s.columns[0]?.t ?? Date.now();
    const older = from < memoryStart ? this.stored(symbol, from, memoryStart) : [];
    return { symbol, step: s.step, columnMs: FLOW_COLUMN_MS, columns: [...older, ...recent] };
  }
}
