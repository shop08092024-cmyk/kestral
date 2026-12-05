import type { Server } from 'node:http';
import { WebSocket, WebSocketServer } from 'ws';
import { wsAllowed } from '../lib/auth.js';
import { aggregateCandles, bucketStart, normalizeTf, pickBaseTimeframe } from '../lib/timeframe.js';
import { getMarket, marketProviders } from '../providers/registry.js';
import type { Candle, MarketDataProvider, StreamStatus, Ticker } from '../providers/types.js';
import { isNative } from './market.js';

/**
 * Browser <-> server real-time hub.
 *
 * Client -> server:
 *   { op: 'sub' | 'unsub', channel: 'candles', provider?, symbol, tf }
 *   { op: 'sub' | 'unsub', channel: 'ticker',  provider?, symbol }
 *   { op: 'ping' }
 * Server -> client:
 *   { type: 'candle', provider, symbol, tf, candle }
 *   { type: 'ticker', provider, ticker }
 *   { type: 'status', provider, status, reconnected? }
 *   { type: 'alert', event }
 *   { type: 'pong', t }
 */

interface Client {
  ws: WebSocket;
  subs: Set<string>;
  alive: boolean;
}

/** Live aggregation of a non-native timeframe from a native base stream. */
class Aggregator {
  bases = new Map<number, Candle>();
  ready = false;
  constructor(
    public provider: MarketDataProvider,
    public symbol: string,
    public tf: string,
    public base: string,
  ) {}

  async init() {
    const now = Date.now();
    const start = bucketStart(now, this.tf);
    try {
      const cs = await this.provider.getCandles(this.symbol, this.base, start, now);
      for (const c of cs) if (c.time >= start) this.bases.set(c.time, c);
    } catch (e) {
      console.warn(`[stream] aggregator init failed for ${this.symbol} ${this.tf}:`, (e as Error).message);
    }
    this.ready = true;
  }

  push(c: Candle): Candle | null {
    const bucket = bucketStart(c.time, this.tf);
    // drop base candles from older buckets
    for (const t of this.bases.keys()) if (bucketStart(t, this.tf) !== bucket) this.bases.delete(t);
    this.bases.set(c.time, c);
    const agg = aggregateCandles([...this.bases.values()].sort((a, b) => a.time - b.time), this.tf);
    return agg[agg.length - 1] ?? null;
  }
}

export class StreamHub {
  private wss: WebSocketServer;
  private clients = new Set<Client>();
  private keyClients = new Map<string, Set<Client>>();
  private aggregators = new Map<string, Aggregator>();
  private statusListeners: ((providerId: string, s: StreamStatus) => void)[] = [];

  constructor(server: Server) {
    this.wss = new WebSocketServer({ server, path: '/ws', verifyClient: (info: { req: import('node:http').IncomingMessage }) => wsAllowed(info.req) });
    this.wss.on('connection', (ws) => this.onConnection(ws));

    for (const [id, p] of marketProviders) {
      p.stream.on('candle', (symbol: string, tf: string, candle: Candle) => this.onCandle(id, p, symbol, tf, candle));
      p.stream.on('ticker', (t: Ticker) => this.broadcastKey(`${id}:ticker:${t.symbol}`, { type: 'ticker', provider: id, ticker: t }));
      p.stream.on('status', (status: StreamStatus) => {
        this.broadcastAll({ type: 'status', provider: id, status });
        this.statusListeners.forEach((fn) => fn(id, status));
      });
      p.stream.on('reconnected', () => {
        this.broadcastAll({ type: 'status', provider: id, status: 'connected', reconnected: true });
        // re-seed aggregators so custom timeframes have correct partial buckets
        for (const a of this.aggregators.values()) if (a.provider === p) void a.init();
      });
    }

    // drop dead browser connections
    setInterval(() => {
      for (const c of this.clients) {
        if (!c.alive) {
          c.ws.terminate();
          continue;
        }
        c.alive = false;
        c.ws.ping();
      }
    }, 30_000).unref();
  }

  onStatus(fn: (providerId: string, s: StreamStatus) => void) {
    this.statusListeners.push(fn);
  }

  private onConnection(ws: WebSocket) {
    const client: Client = { ws, subs: new Set(), alive: true };
    this.clients.add(client);
    ws.on('pong', () => (client.alive = true));
    ws.on('message', (raw) => {
      client.alive = true;
      let msg: any;
      try {
        msg = JSON.parse(raw.toString());
      } catch {
        return;
      }
      this.handleClientMessage(client, msg);
    });
    ws.on('close', () => {
      for (const key of client.subs) this.removeClientFromKey(client, key);
      this.clients.delete(client);
    });
    ws.on('error', () => {});
    // initial status snapshot
    for (const [id, p] of marketProviders) this.send(client, { type: 'status', provider: id, status: p.stream.status });
  }

  private handleClientMessage(client: Client, msg: any) {
    if (msg?.op === 'ping') return this.send(client, { type: 'pong', t: Date.now() });
    if (msg?.op !== 'sub' && msg?.op !== 'unsub') return;
    let key: string;
    try {
      const providerId = String(msg.provider || 'delta');
      getMarket(providerId);
      const symbol = String(msg.symbol || '');
      if (!symbol) return;
      if (msg.channel === 'candles') key = `${providerId}:candles:${symbol}:${normalizeTf(String(msg.tf))}`;
      else if (msg.channel === 'ticker') key = `${providerId}:ticker:${symbol}`;
      else if (msg.channel === 'flow') key = `delta:flow:${symbol}`;
      else return;
    } catch (e) {
      return this.send(client, { type: 'error', message: (e as Error).message });
    }
    if (msg.op === 'sub') {
      if (client.subs.has(key)) return;
      client.subs.add(key);
      this.addClientToKey(client, key);
    } else {
      if (!client.subs.delete(key)) return;
      this.removeClientFromKey(client, key);
    }
  }

  private addClientToKey(client: Client, key: string) {
    let set = this.keyClients.get(key);
    if (!set) {
      set = new Set();
      this.keyClients.set(key, set);
      this.upstream(key, true);
    }
    set.add(client);
  }

  private removeClientFromKey(client: Client, key: string) {
    const set = this.keyClients.get(key);
    if (!set) return;
    set.delete(client);
    if (set.size === 0) {
      this.keyClients.delete(key);
      this.upstream(key, false);
    }
  }

  private upstream(key: string, on: boolean) {
    const [providerId, channel, symbol, tf] = key.split(':');
    const p = getMarket(providerId);
    if (channel === 'flow') return; // recorded permanently by OrderFlowRecorder
    if (channel === 'ticker') {
      on ? p.stream.subscribeTicker(symbol) : p.stream.unsubscribeTicker(symbol);
      return;
    }
    if (isNative(p, tf)) {
      on ? p.stream.subscribeCandles(symbol, tf) : p.stream.unsubscribeCandles(symbol, tf);
      return;
    }
    const base = pickBaseTimeframe(tf, p.nativeTimeframes);
    if (on) {
      const agg = new Aggregator(p, symbol, tf, base);
      this.aggregators.set(key, agg);
      void agg.init();
      p.stream.subscribeCandles(symbol, base);
    } else {
      this.aggregators.delete(key);
      p.stream.unsubscribeCandles(symbol, base);
    }
  }

  private onCandle(providerId: string, p: MarketDataProvider, symbol: string, tf: string, candle: Candle) {
    this.broadcastKey(`${providerId}:candles:${symbol}:${tf}`, { type: 'candle', provider: providerId, symbol, tf, candle });
    for (const [key, agg] of this.aggregators) {
      if (agg.provider !== p || agg.symbol !== symbol || agg.base !== tf || !agg.ready) continue;
      const out = agg.push(candle);
      if (out) this.broadcastKey(key, { type: 'candle', provider: providerId, symbol, tf: agg.tf, candle: out });
    }
  }

  private send(client: Client, obj: unknown) {
    if (client.ws.readyState === WebSocket.OPEN) client.ws.send(JSON.stringify(obj));
  }

  private broadcastKey(key: string, obj: unknown) {
    const set = this.keyClients.get(key);
    if (!set) return;
    const data = JSON.stringify(obj);
    for (const c of set) if (c.ws.readyState === WebSocket.OPEN) c.ws.send(data);
  }

  /** send a heatmap column to the browsers watching that symbol */
  broadcastFlow(symbol: string, obj: unknown) {
    this.broadcastKey(`delta:flow:${symbol}`, obj);
  }

  broadcastAll(obj: unknown) {
    const data = JSON.stringify(obj);
    for (const c of this.clients) if (c.ws.readyState === WebSocket.OPEN) c.ws.send(data);
  }
}
