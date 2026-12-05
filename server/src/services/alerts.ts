import { db } from '../db.js';
import { getMarket } from '../providers/registry.js';
import type { Ticker } from '../providers/types.js';
import { notifyExternal } from './notify.js';
import type { StreamHub } from './stream.js';

export type AlertCondition = 'crossing' | 'crossing_up' | 'crossing_down' | 'above' | 'below';

export interface AlertRow {
  id: number;
  provider: string;
  symbol: string;
  kind: 'price' | 'drawing';
  condition: AlertCondition;
  price: number | null;
  line: string | null;
  drawing_id: string | null;
  message: string | null;
  trigger_mode: 'once' | 'every';
  notify_telegram: number;
  active: number;
  created_at: number;
  last_triggered_at: number | null;
}

export interface Alert {
  id: number;
  provider: string;
  symbol: string;
  kind: 'price' | 'drawing';
  condition: AlertCondition;
  price: number | null;
  line: { timestamp: number; value: number }[] | null;
  drawingId: string | null;
  message: string;
  triggerMode: 'once' | 'every';
  notifyTelegram: boolean;
  active: boolean;
  createdAt: number;
  lastTriggeredAt: number | null;
}

const CONDITIONS: AlertCondition[] = ['crossing', 'crossing_up', 'crossing_down', 'above', 'below'];
const REARM_MS = 60_000; // 'every' alerts fire at most once a minute

export function toAlert(r: AlertRow): Alert {
  return {
    id: r.id,
    provider: r.provider,
    symbol: r.symbol,
    kind: r.kind,
    condition: r.condition,
    price: r.price,
    line: r.line ? JSON.parse(r.line) : null,
    drawingId: r.drawing_id,
    message: r.message ?? '',
    triggerMode: r.trigger_mode,
    notifyTelegram: r.notify_telegram === 1,
    active: r.active === 1,
    createdAt: r.created_at,
    lastTriggeredAt: r.last_triggered_at,
  };
}

/** Level of an alert at time t. Trend lines are treated as infinitely extended. */
export function levelAt(a: Alert, t: number): number | null {
  if (a.line && a.line.length >= 2) {
    const [p1, p2] = a.line;
    if (p2.timestamp === p1.timestamp) return p2.value;
    return p1.value + ((p2.value - p1.value) * (t - p1.timestamp)) / (p2.timestamp - p1.timestamp);
  }
  return a.price;
}

export function validateAlertInput(body: any): Omit<Alert, 'id' | 'createdAt' | 'lastTriggeredAt'> {
  const symbol = String(body.symbol ?? '').trim();
  if (!symbol) throw new Error('symbol is required');
  const condition = (body.condition ?? 'crossing') as AlertCondition;
  if (!CONDITIONS.includes(condition)) throw new Error(`condition must be one of ${CONDITIONS.join(', ')}`);
  const kind = body.kind === 'drawing' ? 'drawing' : 'price';
  const price = body.price === undefined || body.price === null || body.price === '' ? null : Number(body.price);
  let line: Alert['line'] = null;
  if (Array.isArray(body.line) && body.line.length >= 2) {
    line = body.line.slice(0, 2).map((p: any) => ({ timestamp: Number(p.timestamp), value: Number(p.value) }));
    if (line!.some((p) => !Number.isFinite(p.timestamp) || !Number.isFinite(p.value))) throw new Error('invalid line points');
  }
  if (line === null && (price === null || !Number.isFinite(price))) throw new Error('price (or line) is required');
  return {
    provider: String(body.provider ?? 'delta'),
    symbol,
    kind,
    condition,
    price,
    line,
    drawingId: body.drawingId ? String(body.drawingId) : null,
    message: String(body.message ?? ''),
    triggerMode: body.triggerMode === 'every' ? 'every' : 'once',
    notifyTelegram: body.notifyTelegram !== false,
    active: body.active !== false,
  };
}

/**
 * Server-side alert engine: subscribes to tickers of every symbol with an
 * active alert and evaluates conditions on each tick, so alerts (and Telegram /
 * webhooks) fire even when no browser tab is open.
 */
export class AlertEngine {
  private alerts = new Map<number, Alert>();
  private lastPrice = new Map<number, number>();
  private subscribed = new Set<string>(); // `${provider}|${symbol}`

  constructor(private hub: StreamHub) {
    for (const [, p] of [['delta', getMarket('delta')] as const]) {
      p.stream.on('ticker', (t: Ticker) => this.onTicker('delta', t));
    }
    this.reload();
  }

  reload() {
    const rows = db.prepare('SELECT * FROM alerts WHERE active = 1').all() as unknown as AlertRow[];
    this.alerts = new Map(rows.map((r) => [r.id, toAlert(r)]));
    for (const id of [...this.lastPrice.keys()]) if (!this.alerts.has(id)) this.lastPrice.delete(id);
    this.syncSubscriptions();
  }

  private syncSubscriptions() {
    const wanted = new Set([...this.alerts.values()].map((a) => `${a.provider}|${a.symbol}`));
    for (const key of wanted) {
      if (!this.subscribed.has(key)) {
        const [prov, sym] = key.split('|');
        getMarket(prov).stream.subscribeTicker(sym);
        this.subscribed.add(key);
      }
    }
    for (const key of [...this.subscribed]) {
      if (!wanted.has(key)) {
        const [prov, sym] = key.split('|');
        getMarket(prov).stream.unsubscribeTicker(sym);
        this.subscribed.delete(key);
      }
    }
  }

  private onTicker(provider: string, t: Ticker) {
    const now = Date.now();
    for (const a of this.alerts.values()) {
      if (a.provider !== provider || a.symbol !== t.symbol) continue;
      const level = levelAt(a, now);
      if (level === null || !Number.isFinite(level)) continue;
      const prev = this.lastPrice.get(a.id);
      this.lastPrice.set(a.id, t.last);
      const cur = t.last;
      let hit = false;
      switch (a.condition) {
        case 'above':
          hit = cur > level;
          break;
        case 'below':
          hit = cur < level;
          break;
        case 'crossing_up':
          hit = prev !== undefined && prev < level && cur >= level;
          break;
        case 'crossing_down':
          hit = prev !== undefined && prev > level && cur <= level;
          break;
        case 'crossing':
          hit = prev !== undefined && ((prev < level && cur >= level) || (prev > level && cur <= level));
          break;
      }
      if (!hit) continue;
      if (a.triggerMode === 'every' && a.lastTriggeredAt && now - a.lastTriggeredAt < REARM_MS) continue;
      this.fire(a, cur, level);
    }
  }

  private fire(a: Alert, price: number, level: number) {
    const now = Date.now();
    a.lastTriggeredAt = now;
    const condText = a.condition.replace('_', ' ');
    const what = a.kind === 'drawing' ? `${a.line ? 'trend line' : 'line'} @ ${level.toFixed(4)}` : level.toString();
    const message = a.message || `${a.symbol} ${condText} ${what} (last ${price})`;
    if (a.triggerMode === 'once') {
      a.active = false;
      this.alerts.delete(a.id);
      db.prepare('UPDATE alerts SET active = 0, last_triggered_at = ? WHERE id = ?').run(now, a.id);
      this.syncSubscriptions();
    } else {
      db.prepare('UPDATE alerts SET last_triggered_at = ? WHERE id = ?').run(now, a.id);
    }
    const res = db
      .prepare('INSERT INTO alert_events (alert_id, symbol, price, message, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(a.id, a.symbol, price, message, now);
    const event = { id: Number(res.lastInsertRowid), alertId: a.id, symbol: a.symbol, price, level, message, createdAt: now };
    console.log(`[alerts] fired #${a.id}: ${message}`);
    this.hub.broadcastAll({ type: 'alert', event, alert: a });
    void notifyExternal(`🔔 Kestrel alert\n${message}`, { type: 'alert', ...event }, { telegram: a.notifyTelegram });
  }
}
