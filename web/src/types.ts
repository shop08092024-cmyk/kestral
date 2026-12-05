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

export type ConnStatus = 'connected' | 'invalid' | 'offline' | 'checking' | 'none';

export interface AccountStatus {
  status: ConnStatus;
  message: string;
  checkedAt: number;
}

export interface Account {
  id: number;
  label: string;
  exchange: string;
  keyMask: string;
  isActive: boolean;
  createdAt: number;
  updatedAt: number;
  status: AccountStatus;
}

export interface Balance {
  asset: string;
  balance: number;
  available: number;
  unrealizedPnl?: number;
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

export interface OpenOrder {
  id: number | string;
  symbol: string;
  productId: number | string;
  side: 'buy' | 'sell';
  type: string;
  size: number;
  unfilled: number;
  limitPrice?: number;
  stopPrice?: number;
  state: string;
  reduceOnly: boolean;
  createdAt?: string;
}

export type OrderType = 'market' | 'limit' | 'stop_market' | 'stop_limit';

export interface OrderRequest {
  symbol: string;
  productId: number | string;
  side: 'buy' | 'sell';
  type: OrderType;
  size: number;
  limitPrice?: number;
  stopPrice?: number;
  reduceOnly?: boolean;
  postOnly?: boolean;
}

export interface SafetyLimits {
  maxOrderSize: number;
  maxOrderNotional: number;
  maxDailyLoss: number;
}

export type AlertCondition = 'crossing' | 'crossing_up' | 'crossing_down' | 'above' | 'below';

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

export interface AlertEvent {
  id: number;
  alertId: number;
  symbol: string;
  price: number;
  level?: number;
  message: string;
  createdAt: number;
}

export interface Signal {
  id: number;
  symbol: string;
  tf: string;
  barTime: number;
  side: 'long' | 'short' | 'none';
  confidence: number;
  entry: number | null;
  stop: number | null;
  target: number | null;
  setup: string;
  reasoning: string;
  barHigh: number;
  barLow: number;
  status: 'open' | 'target' | 'stop' | 'expired' | 'none';
  closedAt: number | null;
  model: string;
  durationMs: number;
  createdAt: number;
  /** what the paper auto-trader did with this signal */
  tradeNote: string | null;
}

export interface Level {
  price: number;
  type: 'support' | 'resistance' | 'pivot';
  strength: number;
  label: string;
  reason: string;
}

/** hourly AI market map */
export interface MarketMap {
  symbol: string;
  createdAt: number;
  bias: 'bullish' | 'bearish' | 'neutral';
  summary: string;
  sessions: { tokyo: string; london: string; newyork: string };
  newsImpact: string;
  levels: Level[];
}

export interface AutoTradeSettings {
  enabled: boolean;
  minConfidence: number;
  riskInr: number;
  maxRiskPctEquity: number;
  dailyLossPct: number;
  maxTradesPerDay: number;
  fixedMode: boolean;
  marginInr: number;
  targetPips: number;
  stopPips: number;
  targetInr: number;
  noStop: boolean;
  maxLossInr: number;
  orderFlowOnly: boolean;
}

export interface SignalStatus {
  enabled: boolean;
  running: string | null;
  lastRunAt: number | null;
  lastError: string | null;
  asked: number;
  skipped: number;
  nextRunAt: number | null;
  continuous?: boolean;
  model: string;
  effort: string;
  symbols: string[];
  tf: string;
  feeds?: { name: string; ok: boolean; at: number; error: string | null }[];
}

export interface NewsEvent {
  id: string;
  title: string;
  country: string;
  time: number;
  impact: string;
  forecast: string;
  previous: string;
}

/** one heatmap time column (see server/src/services/orderflow.ts) */
export interface FlowColumn {
  t: number;
  bid: number;
  ask: number;
  lo: number;
  sizes: number[];
  trades: [number, number, number][];
  /** duration (ms) of a merged older column; absent = one recording step */
  d?: number;
}

export interface PaperPosition {
  symbol: string;
  qty: number;
  entry: number;
  contractValue: number;
  sl: number | null;
  tp: number | null;
  source: string;
  openedAt: number;
  mark: number | null;
  pnl: number | null;
  /** trailing stop distance in price */
  trail?: number | null;
  /** first take-profit and the part closed there (0..1) */
  tp1?: number | null;
  tp1Frac?: number | null;
  /** estimated cross-margin liquidation price */
  liqPrice?: number | null;
}

export interface PaperOrder {
  id: number;
  symbol: string;
  side: 'buy' | 'sell';
  type: 'limit' | 'stop';
  qty: number;
  price: number;
  sl: number | null;
  tp: number | null;
  reduceOnly: boolean;
  source: string;
  createdAt: number;
}

export interface PaperTrade {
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
  openedAt: number;
  closedAt: number;
}

export interface PaperState {
  account: { startBalance: number; balance: number; leverage: number; takerFeePct: number; makerFeePct: number };
  equity: number;
  unrealized: number;
  usedMargin: number;
  available: number;
  positions: PaperPosition[];
  orders: PaperOrder[];
  trades: PaperTrade[];
  stats: { trades: number; wins: number; netPnl: number; fees: number; aiPnl: number; aiTrades: number };
}

export type ChartType = 'candle' | 'hollow' | 'heikin' | 'bar' | 'line' | 'area';
export type ScaleMode = 'normal' | 'log' | 'percentage';
export type LayoutMode = '1' | '2h' | '2v' | '4';

export interface IndicatorConfig {
  /** registered klinecharts indicator name */
  name: string;
  params: number[];
  /** line colors by figure index */
  colors?: string[];
  /** true = drawn on the price pane */
  overlay: boolean;
  visible?: boolean;
}

export interface ChartConfig {
  symbol: string;
  tf: string;
  chartType: ChartType;
  scale: ScaleMode;
  indicators: IndicatorConfig[];
}

/** Serialized drawing (persisted per symbol+timeframe) */
export interface DrawingData {
  id: string;
  name: string;
  points: { timestamp: number; value: number }[];
  styles?: Record<string, any>;
  lock?: boolean;
  visible?: boolean;
  extendData?: any;
}

export interface CustomIndicatorDef {
  id: string;
  name: string;
  code: string;
  overlay: boolean;
  params: number[];
}
