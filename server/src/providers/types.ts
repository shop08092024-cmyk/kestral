import type { EventEmitter } from 'node:events';

/**
 * Broker / data-provider abstraction.
 *
 * To plug in a new broker (Zerodha Kite, Upstox, OANDA, ...) implement
 * `MarketDataProvider` (public data + live stream) and optionally `TradingProvider`
 * (authenticated account endpoints), then register it in `providers/registry.ts`.
 * Everything above this layer (routes, stream hub, alert engine, UI) only speaks
 * these normalized types.
 */

export type ContractKind = 'perpetual' | 'future' | 'call_option' | 'put_option' | 'option' | 'spot' | 'other';

export interface Product {
  id: number | string;
  symbol: string;
  description: string;
  kind: ContractKind;
  underlying: string;
  quote: string;
  tickSize: number;
  contractValue: number;
  strike?: number;
  expiry?: string;
  state: string;
}

/** time = bucket start in epoch milliseconds */
export interface Candle {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface Ticker {
  symbol: string;
  last: number;
  open24h: number;
  high24h: number;
  low24h: number;
  volume24h: number;
  turnover24h: number;
  changePct24h: number;
  markPrice?: number;
  oi?: number;
  bid?: number;
  ask?: number;
  timestamp: number;
}

export interface OrderBook {
  symbol: string;
  bids: [price: number, size: number][];
  asks: [price: number, size: number][];
  timestamp: number;
}

export interface SeriesPoint {
  time: number;
  value: number;
}

export type StreamStatus = 'connecting' | 'connected' | 'disconnected';

/**
 * Live market stream. Implementations must ref-count subscriptions, reconnect
 * automatically, and emit:
 *  - 'candle'  (symbol: string, timeframe: string, candle: Candle)
 *  - 'ticker'  (ticker: Ticker)
 *  - 'status'  (status: StreamStatus)
 *  - 'reconnected' ()   after a successful re-connect (consumers re-sync gaps)
 */
export interface MarketStream extends EventEmitter {
  readonly status: StreamStatus;
  subscribeCandles(symbol: string, timeframe: string): void;
  unsubscribeCandles(symbol: string, timeframe: string): void;
  subscribeTicker(symbol: string): void;
  unsubscribeTicker(symbol: string): void;
  /** optional order-flow feed; emits 'depth' (symbol, bids, asks) and 'trade' (symbol, MarketTrade) */
  subscribeOrderFlow?(symbol: string): void;
}

/** One executed trade; `side` is the aggressor (taker). */
export interface MarketTrade {
  time: number;
  price: number;
  size: number;
  side: 'buy' | 'sell';
}

export interface MarketDataProvider {
  readonly id: string;
  readonly name: string;
  /** timeframes the provider serves natively (REST + stream), e.g. ['1m','5m','1h','1d'] */
  readonly nativeTimeframes: string[];
  /** max candles per REST request (used for paging) */
  readonly maxCandlesPerRequest: number;
  readonly stream: MarketStream;
  getProducts(): Promise<Product[]>;
  getTickers(): Promise<Ticker[]>;
  /** native timeframe only; [fromMs, toMs] inclusive range */
  getCandles(symbol: string, timeframe: string, fromMs: number, toMs: number): Promise<Candle[]>;
  getOpenInterest?(symbol: string, timeframe: string, fromMs: number, toMs: number): Promise<SeriesPoint[]>;
  getOrderBook(symbol: string, depth?: number): Promise<OrderBook>;
}

export interface Credentials {
  apiKey: string;
  apiSecret: string;
}

export interface Balance {
  asset: string;
  balance: number;
  available: number;
  unrealizedPnl?: number;
  raw?: unknown;
}

export interface Position {
  symbol: string;
  productId: number | string;
  size: number;
  entryPrice: number;
  markPrice?: number;
  liquidationPrice?: number;
  margin?: number;
  unrealizedPnl?: number;
  realizedPnl?: number;
}

export type OrderSide = 'buy' | 'sell';
export type OrderType = 'market' | 'limit' | 'stop_market' | 'stop_limit';

export interface OpenOrder {
  id: number | string;
  symbol: string;
  productId: number | string;
  side: OrderSide;
  type: string;
  size: number;
  unfilled: number;
  limitPrice?: number;
  stopPrice?: number;
  state: string;
  reduceOnly: boolean;
  createdAt?: string;
}

export interface PlaceOrderRequest {
  symbol: string;
  productId: number | string;
  side: OrderSide;
  type: OrderType;
  size: number;
  limitPrice?: number;
  stopPrice?: number;
  reduceOnly?: boolean;
  postOnly?: boolean;
  timeInForce?: 'gtc' | 'ioc' | 'fok';
}

export interface AccountSnapshot {
  balances: Balance[];
  /** best-effort total equity in quote currency (USD on Delta) */
  equity: number | null;
}

export interface TradingProvider {
  readonly id: string;
  /** throws a ProviderError with the exchange's exact message on failure */
  testConnection(creds: Credentials): Promise<AccountSnapshot>;
  getAccount(creds: Credentials): Promise<AccountSnapshot>;
  getPositions(creds: Credentials): Promise<Position[]>;
  getOpenOrders(creds: Credentials): Promise<OpenOrder[]>;
  placeOrder(creds: Credentials, req: PlaceOrderRequest): Promise<OpenOrder | Record<string, unknown>>;
  cancelOrder(creds: Credentials, orderId: number | string, productId: number | string): Promise<void>;
}

/** Error raised by providers. `kind` lets the UI distinguish bad keys from network trouble. */
export class ProviderError extends Error {
  constructor(
    message: string,
    public kind: 'auth' | 'network' | 'request' = 'request',
    public status = 0,
    public code?: string,
  ) {
    super(message);
  }
}
