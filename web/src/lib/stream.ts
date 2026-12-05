import type { AlertEvent, Candle, FlowColumn, MarketMap, NewsEvent,Signal, SignalStatus, Ticker } from '../types';

export type ServerEvent =
  | { type: 'signal'; signal: Signal }
  | { type: 'signalStatus'; status: SignalStatus }
  | { type: 'news'; event: NewsEvent; message: string }
  | { type: 'paper'; message?: string }
  | { type: 'levels'; map: MarketMap };

export type WsState = 'connecting' | 'open' | 'closed';
export type UpstreamState = 'connecting' | 'connected' | 'disconnected';

type CandleListener = (c: Candle) => void;
type TickerListener = (t: Ticker) => void;

/**
 * Browser-side WebSocket client for the backend hub.
 * - auto-reconnect with exponential backoff
 * - application heartbeat (ping every 15s, reconnect if no traffic for 35s)
 * - ref-counted subscriptions, re-sent after every reconnect
 * - emits `resync` after any reconnect (own socket or upstream) so charts can fill gaps
 */
class StreamClient {
  private ws: WebSocket | null = null;
  private backoff = 1000;
  private lastMsg = 0;
  private candleSubs = new Map<string, Set<CandleListener>>();
  private tickerSubs = new Map<string, Set<TickerListener>>();
  private stateListeners = new Set<(s: WsState, up: UpstreamState) => void>();
  private resyncListeners = new Set<() => void>();
  private alertListeners = new Set<(e: AlertEvent) => void>();
  private eventListeners = new Set<(e: ServerEvent) => void>();
  private flowSubs = new Map<string, Set<(c: FlowColumn) => void>>();
  private hadConnection = false;
  state: WsState = 'closed';
  upstream: UpstreamState = 'connecting';

  constructor() {
    this.connect();
    setInterval(() => {
      if (this.ws?.readyState === WebSocket.OPEN) {
        this.ws.send(JSON.stringify({ op: 'ping' }));
        if (Date.now() - this.lastMsg > 35_000) this.ws.close();
      }
    }, 15_000);
    window.addEventListener('online', () => {
      if (this.state === 'closed') this.connect();
    });
  }

  private url() {
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    return `${proto}://${location.host}/ws`;
  }

  private setState(s: WsState) {
    this.state = s;
    this.stateListeners.forEach((fn) => fn(this.state, this.upstream));
  }

  private connect() {
    this.setState('connecting');
    const ws = new WebSocket(this.url());
    this.ws = ws;
    ws.onopen = () => {
      this.backoff = 1000;
      this.lastMsg = Date.now();
      this.setState('open');
      for (const key of this.candleSubs.keys()) {
        const [symbol, tf] = key.split('|');
        this.send({ op: 'sub', channel: 'candles', symbol, tf });
      }
      for (const symbol of this.tickerSubs.keys()) this.send({ op: 'sub', channel: 'ticker', symbol });
      for (const symbol of this.flowSubs.keys()) this.send({ op: 'sub', channel: 'flow', symbol });
      if (this.hadConnection) this.resyncListeners.forEach((fn) => fn());
      this.hadConnection = true;
    };
    ws.onmessage = (e) => {
      this.lastMsg = Date.now();
      let m: any;
      try {
        m = JSON.parse(e.data);
      } catch {
        return;
      }
      switch (m.type) {
        case 'flow':
          this.flowSubs.get(m.symbol)?.forEach((fn) => fn(m.column));
          break;
        case 'candle':
          this.candleSubs.get(`${m.symbol}|${m.tf}`)?.forEach((fn) => fn(m.candle));
          break;
        case 'ticker':
          this.tickerSubs.get(m.ticker.symbol)?.forEach((fn) => fn(m.ticker));
          break;
        case 'status':
          this.upstream = m.status;
          this.stateListeners.forEach((fn) => fn(this.state, this.upstream));
          if (m.reconnected) this.resyncListeners.forEach((fn) => fn());
          break;
        case 'alert':
          this.alertListeners.forEach((fn) => fn(m.event));
          break;
        case 'signal':
        case 'signalStatus':
        case 'news':
        case 'paper':
        case 'levels':
          this.eventListeners.forEach((fn) => fn(m as ServerEvent));
          break;
      }
    };
    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.setState('closed');
      const delay = Math.min(this.backoff, 15_000) * (0.75 + Math.random() * 0.5);
      this.backoff = Math.min(this.backoff * 2, 15_000);
      setTimeout(() => this.connect(), delay);
    };
    ws.onerror = () => {
      /* onclose follows */
    };
  }

  private send(obj: unknown) {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(obj));
  }

  subscribeCandles(symbol: string, tf: string, fn: CandleListener): () => void {
    const key = `${symbol}|${tf}`;
    let set = this.candleSubs.get(key);
    if (!set) {
      set = new Set();
      this.candleSubs.set(key, set);
      this.send({ op: 'sub', channel: 'candles', symbol, tf });
    }
    set.add(fn);
    return () => {
      const s = this.candleSubs.get(key);
      if (!s) return;
      s.delete(fn);
      if (s.size === 0) {
        this.candleSubs.delete(key);
        this.send({ op: 'unsub', channel: 'candles', symbol, tf });
      }
    };
  }

  subscribeTicker(symbol: string, fn: TickerListener): () => void {
    let set = this.tickerSubs.get(symbol);
    if (!set) {
      set = new Set();
      this.tickerSubs.set(symbol, set);
      this.send({ op: 'sub', channel: 'ticker', symbol });
    }
    set.add(fn);
    return () => {
      const s = this.tickerSubs.get(symbol);
      if (!s) return;
      s.delete(fn);
      if (s.size === 0) {
        this.tickerSubs.delete(symbol);
        this.send({ op: 'unsub', channel: 'ticker', symbol });
      }
    };
  }

  /** order-flow heatmap columns for one symbol */
  subscribeFlow(symbol: string, fn: (c: FlowColumn) => void): () => void {
    let set = this.flowSubs.get(symbol);
    if (!set) {
      set = new Set();
      this.flowSubs.set(symbol, set);
      this.send({ op: 'sub', channel: 'flow', symbol });
    }
    set.add(fn);
    return () => {
      const s = this.flowSubs.get(symbol);
      if (!s) return;
      s.delete(fn);
      if (s.size === 0) {
        this.flowSubs.delete(symbol);
        this.send({ op: 'unsub', channel: 'flow', symbol });
      }
    };
  }

  onState(fn: (s: WsState, up: UpstreamState) => void) {
    this.stateListeners.add(fn);
    fn(this.state, this.upstream);
    return () => this.stateListeners.delete(fn);
  }
  onResync(fn: () => void) {
    this.resyncListeners.add(fn);
    return () => this.resyncListeners.delete(fn);
  }
  onAlert(fn: (e: AlertEvent) => void) {
    this.alertListeners.add(fn);
    return () => this.alertListeners.delete(fn);
  }
  onEvent(fn: (e: ServerEvent) => void) {
    this.eventListeners.add(fn);
    return () => this.eventListeners.delete(fn);
  }
}

export const stream = new StreamClient();
