import { config } from '../../config.js';
import { dedupeSort, tfToMs } from '../../lib/timeframe.js';
import type {
  AccountSnapshot,
  Candle,
  Credentials,
  MarketDataProvider,
  OpenOrder,
  OrderBook,
  PlaceOrderRequest,
  Position,
  Product,
  SeriesPoint,
  Ticker,
  TradingProvider,
} from '../types.js';
import { ProviderError } from '../types.js';
import { mapBalance, mapOrder, mapPosition, mapProduct, mapTicker } from './mappers.js';
import { deltaRequest } from './rest.js';
import { DeltaStream, toMs } from './stream.js';

const NATIVE_TFS = ['1m', '3m', '5m', '15m', '30m', '1h', '2h', '4h', '6h', '1d', '1w'];
const MAX_PER_REQ = 2000;

export class DeltaMarketData implements MarketDataProvider {
  readonly id = 'delta';
  readonly name = 'Delta Exchange India';
  readonly nativeTimeframes = NATIVE_TFS;
  readonly maxCandlesPerRequest = MAX_PER_REQ;
  readonly stream = new DeltaStream(config.deltaWsUrl);

  private productsCache: { at: number; data: Product[] } | null = null;
  private productsInflight: Promise<Product[]> | null = null;
  private tickersCache: { at: number; data: Ticker[] } | null = null;

  async getProducts(): Promise<Product[]> {
    if (this.productsCache && Date.now() - this.productsCache.at < 10 * 60_000) return this.productsCache.data;
    if (this.productsInflight) return this.productsInflight;
    this.productsInflight = (async () => {
      const all: Product[] = [];
      let after: string | undefined;
      for (let page = 0; page < 30; page++) {
        const { result, meta } = await deltaRequest<any[]>('GET', '/products', {
          query: { page_size: 1000, after },
        });
        for (const p of result ?? []) if (p?.symbol) all.push(mapProduct(p));
        after = (meta?.after as string | undefined) ?? undefined;
        if (!after || !result?.length) break;
      }
      const live = all.filter((p) => !p.state || p.state === 'live');
      this.productsCache = { at: Date.now(), data: live };
      return live;
    })().finally(() => {
      this.productsInflight = null;
    });
    return this.productsInflight;
  }

  async getTickers(): Promise<Ticker[]> {
    if (this.tickersCache && Date.now() - this.tickersCache.at < 3000) return this.tickersCache.data;
    const { result } = await deltaRequest<any[]>('GET', '/tickers');
    const data = (result ?? []).map(mapTicker).filter((t): t is Ticker => t !== null);
    this.tickersCache = { at: Date.now(), data };
    return data;
  }

  private async candleChunk(symbol: string, tf: string, fromMs: number, toMsV: number): Promise<Candle[]> {
    const { result } = await deltaRequest<any[]>('GET', '/history/candles', {
      query: {
        resolution: tf,
        symbol,
        start: Math.floor(fromMs / 1000),
        end: Math.floor(toMsV / 1000),
      },
    });
    return (result ?? [])
      .map((c: any) => ({
        time: toMs(Number(c.time)),
        open: Number(c.open),
        high: Number(c.high),
        low: Number(c.low),
        close: Number(c.close),
        volume: Number(c.volume ?? 0),
      }))
      .filter((c) => Number.isFinite(c.time) && Number.isFinite(c.close));
  }

  async getCandles(symbol: string, tf: string, fromMs: number, toMsV: number): Promise<Candle[]> {
    const step = tfToMs(tf) * MAX_PER_REQ;
    const chunks: [number, number][] = [];
    for (let end = toMsV; end > fromMs; end -= step) chunks.push([Math.max(fromMs, end - step + 1), end]);
    const out: Candle[] = [];
    // Fetch up to 4 chunks concurrently (newest first)
    for (let i = 0; i < chunks.length; i += 4) {
      const parts = await Promise.all(chunks.slice(i, i + 4).map(([a, b]) => this.candleChunk(symbol, tf, a, b)));
      for (const p of parts) out.push(...p);
      // stop when history is exhausted (empty oldest chunk)
      if (parts[parts.length - 1].length === 0 && i > 0) break;
    }
    return dedupeSort(out).filter((c) => c.time >= fromMs - tfToMs(tf) && c.time <= toMsV);
  }

  async getOpenInterest(symbol: string, tf: string, fromMs: number, toMsV: number): Promise<SeriesPoint[]> {
    try {
      const candles = await this.getCandles(`OI:${symbol}`, tf, fromMs, toMsV);
      return candles.map((c) => ({ time: c.time, value: c.close }));
    } catch (e) {
      if (e instanceof ProviderError && e.kind === 'network') throw e;
      return [];
    }
  }

  async getOrderBook(symbol: string, depth = 20): Promise<OrderBook> {
    const { result } = await deltaRequest<any>('GET', `/l2orderbook/${encodeURIComponent(symbol)}`, { query: { depth } });
    const lvl = (l: any): [number, number] => [Number(l.price ?? l.limit_price), Number(l.size)];
    return {
      symbol,
      bids: (result?.buy ?? []).map(lvl),
      asks: (result?.sell ?? []).map(lvl),
      timestamp: result?.last_updated_at ? toMs(Number(result.last_updated_at)) : Date.now(),
    };
  }
}

const QUOTE_ASSETS = new Set(['USD', 'USDT', 'USDC']);

export class DeltaTrading implements TradingProvider {
  readonly id = 'delta';

  async getAccount(creds: Credentials): Promise<AccountSnapshot> {
    const { result, meta } = await deltaRequest<any[]>('GET', '/wallet/balances', { creds });
    const balances = (result ?? []).map(mapBalance);
    let equity: number | null = null;
    const net = Number((meta as any)?.net_equity);
    if (Number.isFinite(net) && net > 0) equity = net;
    else {
      const q = balances.filter((b) => QUOTE_ASSETS.has(b.asset));
      if (q.length) equity = q.reduce((s, b) => s + b.balance + (b.unrealizedPnl ?? 0), 0);
    }
    return { balances, equity };
  }

  testConnection(creds: Credentials) {
    return this.getAccount(creds);
  }

  async getPositions(creds: Credentials): Promise<Position[]> {
    const { result } = await deltaRequest<any[]>('GET', '/positions/margined', { creds });
    return (result ?? []).map(mapPosition).filter((p) => p.size !== 0);
  }

  async getOpenOrders(creds: Credentials): Promise<OpenOrder[]> {
    const { result } = await deltaRequest<any[]>('GET', '/orders', {
      creds,
      query: { states: 'open,pending', page_size: 100 },
    });
    return (result ?? []).map(mapOrder);
  }

  async placeOrder(creds: Credentials, req: PlaceOrderRequest) {
    const body: Record<string, unknown> = {
      product_id: Number(req.productId),
      product_symbol: req.symbol,
      size: Math.floor(req.size),
      side: req.side,
      reduce_only: Boolean(req.reduceOnly),
    };
    switch (req.type) {
      case 'market':
        body.order_type = 'market_order';
        break;
      case 'limit':
        body.order_type = 'limit_order';
        body.limit_price = String(req.limitPrice);
        body.time_in_force = req.timeInForce ?? 'gtc';
        if (req.postOnly) body.post_only = true;
        break;
      case 'stop_market':
        body.order_type = 'market_order';
        body.stop_order_type = 'stop_loss_order';
        body.stop_price = String(req.stopPrice);
        break;
      case 'stop_limit':
        body.order_type = 'limit_order';
        body.stop_order_type = 'stop_loss_order';
        body.stop_price = String(req.stopPrice);
        body.limit_price = String(req.limitPrice);
        body.time_in_force = req.timeInForce ?? 'gtc';
        break;
    }
    const { result } = await deltaRequest<any>('POST', '/orders', { creds, body });
    return result ? mapOrder(result) : {};
  }

  async cancelOrder(creds: Credentials, orderId: number | string, productId: number | string) {
    await deltaRequest('DELETE', '/orders', { creds, body: { id: Number(orderId), product_id: Number(productId) } });
  }
}
