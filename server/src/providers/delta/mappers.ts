import type { Balance, ContractKind, OpenOrder, Position, Product, Ticker } from '../types.js';

const num = (v: unknown, d = 0): number => {
  const n = typeof v === 'number' ? v : parseFloat(String(v ?? ''));
  return Number.isFinite(n) ? n : d;
};
const optNum = (v: unknown): number | undefined => {
  if (v === null || v === undefined || v === '') return undefined;
  const n = num(v, NaN);
  return Number.isFinite(n) ? n : undefined;
};

function toMs(t: number): number {
  if (t > 1e15) return Math.floor(t / 1000);
  if (t > 1e12) return Math.floor(t);
  return Math.floor(t * 1000);
}

export function mapKind(ct: string): ContractKind {
  switch (ct) {
    case 'perpetual_futures':
      return 'perpetual';
    case 'futures':
      return 'future';
    case 'call_options':
      return 'call_option';
    case 'put_options':
      return 'put_option';
    case 'move_options':
    case 'options':
      return 'option';
    case 'spot':
      return 'spot';
    default:
      return 'other';
  }
}

export function mapProduct(p: any): Product {
  return {
    id: p.id,
    symbol: p.symbol,
    description: p.description ?? p.symbol,
    kind: mapKind(p.contract_type),
    underlying: p.underlying_asset?.symbol ?? '',
    quote: p.quoting_asset?.symbol ?? p.settling_asset?.symbol ?? '',
    tickSize: num(p.tick_size, 0.01),
    contractValue: num(p.contract_value, 1),
    strike: optNum(p.strike_price),
    expiry: p.settlement_time ?? undefined,
    state: p.state ?? 'live',
  };
}

export function mapTicker(t: any): Ticker | null {
  if (!t?.symbol) return null;
  const last = num(t.close ?? t.mark_price, NaN);
  if (!Number.isFinite(last)) return null;
  const open = num(t.open, last);
  return {
    symbol: t.symbol,
    last,
    open24h: open,
    high24h: num(t.high, last),
    low24h: num(t.low, last),
    volume24h: num(t.volume),
    turnover24h: num(t.turnover_usd ?? t.turnover),
    changePct24h: open ? ((last - open) / open) * 100 : 0,
    markPrice: optNum(t.mark_price),
    oi: optNum(t.oi ?? t.oi_contracts),
    bid: optNum(t.quotes?.best_bid),
    ask: optNum(t.quotes?.best_ask),
    timestamp: t.timestamp ? toMs(num(t.timestamp)) : Date.now(),
  };
}

export function mapBalance(b: any): Balance {
  return {
    asset: b.asset_symbol ?? b.asset?.symbol ?? String(b.asset_id ?? '?'),
    balance: num(b.balance),
    available: num(b.available_balance ?? b.balance),
    unrealizedPnl: optNum(b.unrealized_pnl),
    raw: b,
  };
}

export function mapPosition(p: any): Position {
  return {
    symbol: p.product_symbol ?? p.product?.symbol ?? String(p.product_id),
    productId: p.product_id,
    size: num(p.size),
    entryPrice: num(p.entry_price),
    markPrice: optNum(p.mark_price),
    liquidationPrice: optNum(p.liquidation_price),
    margin: optNum(p.margin),
    unrealizedPnl: optNum(p.unrealized_pnl),
    realizedPnl: optNum(p.realized_pnl),
  };
}

export function mapOrder(o: any): OpenOrder {
  return {
    id: o.id,
    symbol: o.product_symbol ?? o.product?.symbol ?? String(o.product_id),
    productId: o.product_id,
    side: o.side,
    type: o.stop_order_type ? `${o.order_type} (${o.stop_order_type})` : o.order_type,
    size: num(o.size),
    unfilled: num(o.unfilled_size ?? o.size),
    limitPrice: optNum(o.limit_price),
    stopPrice: optNum(o.stop_price),
    state: o.state,
    reduceOnly: Boolean(o.reduce_only),
    createdAt: o.created_at,
  };
}
