import { EventEmitter } from 'node:events';
import WebSocket from 'ws';
import type { Candle, MarketStream, StreamStatus, Ticker } from '../types.js';
import { mapTicker } from './mappers.js';

const HEARTBEAT_TIMEOUT_MS = 40_000; // Delta sends a heartbeat every ~30s once enabled
const MAX_BACKOFF_MS = 30_000;

/** Convert Delta timestamps (µs / ms / s) to ms. */
export function toMs(t: number): number {
  if (t > 1e15) return Math.floor(t / 1000);
  if (t > 1e12) return Math.floor(t);
  return Math.floor(t * 1000);
}

/**
 * Single upstream connection to the Delta public socket, multiplexing every
 * channel the app needs. Ref-counted subscriptions survive reconnects.
 */
export class DeltaStream extends EventEmitter implements MarketStream {
  private ws: WebSocket | null = null;
  private refs = new Map<string, number>(); // `${channel}|${symbol}` -> count
  private backoff = 1000;
  private lastMsgAt = 0;
  private watchdog: NodeJS.Timeout | null = null;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private everConnected = false;
  private _status: StreamStatus = 'disconnected';

  constructor(private url: string) {
    super();
    this.setMaxListeners(100);
  }

  get status(): StreamStatus {
    return this._status;
  }

  private setStatus(s: StreamStatus) {
    if (s !== this._status) {
      this._status = s;
      this.emit('status', s);
    }
  }

  /** Connect lazily on first subscription. */
  private ensureConnected() {
    if (this.ws || this.reconnectTimer) return;
    this.connect();
  }

  private connect() {
    this.reconnectTimer = null;
    this.setStatus('connecting');
    const ws = new WebSocket(this.url, { headers: { 'User-Agent': 'kestrel-terminal/1.0' } });
    this.ws = ws;

    ws.on('open', () => {
      this.backoff = 1000;
      this.lastMsgAt = Date.now();
      this.send({ type: 'enable_heartbeat' });
      this.resubscribeAll();
      this.setStatus('connected');
      if (this.everConnected) this.emit('reconnected');
      this.everConnected = true;
      console.log('[delta-ws] connected');
    });

    ws.on('message', (raw) => {
      this.lastMsgAt = Date.now();
      let msg: any;
      try {
        msg = JSON.parse(raw.toString());
      } catch {
        return;
      }
      this.handleMessage(msg);
    });

    ws.on('close', (code) => {
      console.warn(`[delta-ws] closed (${code})`);
      this.cleanupSocket();
      this.scheduleReconnect();
    });
    ws.on('error', (err) => {
      console.warn('[delta-ws] error:', err.message);
      // 'close' follows
    });

    if (!this.watchdog) {
      this.watchdog = setInterval(() => {
        if (this.ws && this._status === 'connected' && Date.now() - this.lastMsgAt > HEARTBEAT_TIMEOUT_MS) {
          console.warn('[delta-ws] heartbeat timeout - reconnecting');
          this.ws.terminate();
        }
      }, 5000);
    }
  }

  private cleanupSocket() {
    if (this.ws) {
      this.ws.removeAllListeners();
      this.ws.on('error', () => {});
    }
    this.ws = null;
    this.setStatus('disconnected');
  }

  private scheduleReconnect() {
    if (this.reconnectTimer) return;
    if (this.refs.size === 0) return; // nothing to stream
    const delay = Math.min(this.backoff, MAX_BACKOFF_MS) * (0.75 + Math.random() * 0.5);
    this.backoff = Math.min(this.backoff * 2, MAX_BACKOFF_MS);
    this.reconnectTimer = setTimeout(() => this.connect(), delay);
  }

  private send(obj: unknown) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(obj));
  }

  private resubscribeAll() {
    const byChannel = new Map<string, string[]>();
    for (const key of this.refs.keys()) {
      const [ch, sym] = key.split('|');
      if (!byChannel.has(ch)) byChannel.set(ch, []);
      byChannel.get(ch)!.push(sym);
    }
    if (byChannel.size === 0) return;
    this.send({
      type: 'subscribe',
      payload: { channels: [...byChannel.entries()].map(([name, symbols]) => ({ name, symbols })) },
    });
  }

  private addRef(channel: string, symbol: string) {
    const key = `${channel}|${symbol}`;
    const n = this.refs.get(key) ?? 0;
    this.refs.set(key, n + 1);
    if (n === 0) {
      this.ensureConnected();
      this.send({ type: 'subscribe', payload: { channels: [{ name: channel, symbols: [symbol] }] } });
    }
  }

  private removeRef(channel: string, symbol: string) {
    const key = `${channel}|${symbol}`;
    const n = this.refs.get(key) ?? 0;
    if (n <= 1) {
      this.refs.delete(key);
      if (n === 1) this.send({ type: 'unsubscribe', payload: { channels: [{ name: channel, symbols: [symbol] }] } });
    } else {
      this.refs.set(key, n - 1);
    }
  }

  subscribeCandles(symbol: string, timeframe: string) {
    this.addRef(`candlestick_${timeframe}`, symbol);
  }
  unsubscribeCandles(symbol: string, timeframe: string) {
    this.removeRef(`candlestick_${timeframe}`, symbol);
  }
  subscribeTicker(symbol: string) {
    this.addRef('v2/ticker', symbol);
  }
  unsubscribeTicker(symbol: string) {
    this.removeRef('v2/ticker', symbol);
  }

  subscribeOrderFlow(symbol: string) {
    this.addRef('l2_orderbook', symbol);
    this.addRef('all_trades', symbol);
  }

  private handleMessage(msg: any) {
    const type: string = msg?.type ?? '';
    if (type === 'l2_orderbook') {
      const side = (rows: any[]): [number, number][] => (rows ?? []).map((r) => [Number(r.limit_price), Number(r.size)]);
      if (msg.symbol) this.emit('depth', msg.symbol as string, side(msg.buy), side(msg.sell));
    } else if (type === 'all_trades') {
      // 'all_trades_snapshot' is ignored on purpose: it would double-count after reconnects
      const trade = {
        time: toMs(Number(msg.timestamp)),
        price: Number(msg.price),
        size: Number(msg.size),
        side: msg.buyer_role === 'taker' ? ('buy' as const) : ('sell' as const),
      };
      if (msg.symbol && Number.isFinite(trade.price) && trade.size > 0) this.emit('trade', msg.symbol as string, trade);
    } else if (type.startsWith('candlestick_')) {
      const tf = type.slice('candlestick_'.length); // channel name is authoritative
      const start = msg.candle_start_time ?? msg.start_time ?? msg.time;
      if (start === undefined || msg.symbol === undefined) return;
      const candle: Candle = {
        time: toMs(Number(start)),
        open: Number(msg.open),
        high: Number(msg.high),
        low: Number(msg.low),
        close: Number(msg.close),
        volume: Number(msg.volume ?? 0),
      };
      if (![candle.open, candle.high, candle.low, candle.close].every(Number.isFinite)) return;
      this.emit('candle', msg.symbol as string, String(tf), candle);
    } else if (type === 'v2/ticker' || type === 'ticker') {
      const t: Ticker | null = mapTicker(msg);
      if (t) this.emit('ticker', t);
    } else if (type === 'error' || msg?.error) {
      console.warn('[delta-ws] server error:', JSON.stringify(msg).slice(0, 300));
    }
  }
}
