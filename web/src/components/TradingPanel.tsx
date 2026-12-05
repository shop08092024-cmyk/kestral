import { useCallback, useEffect, useState } from 'react';
import { api, ApiError } from '../lib/api';
import { decimalsFromTick, fmtNum, fmtPrice } from '../lib/format';
import { useApp } from '../store/app';
import type { Balance, OpenOrder, OrderRequest, OrderType, Position, SafetyLimits } from '../types';
import { Modal, Spinner } from './ui/Modal';

interface AccountResp {
  balances: Balance[];
  equity: number | null;
  daily: { day: string; startEquity: number | null; pnl: number | null };
  limits: SafetyLimits;
}

interface Preview {
  order: OrderRequest;
  check: { ok: boolean; reasons: string[]; notional: number | null };
  daily: { pnl: number | null };
  refPrice: number | null;
  contractValue: number;
  limits: SafetyLimits;
}

function usePoll<T>(url: string | null, ms: number) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const load = useCallback(async () => {
    if (!url) return;
    setLoading(true);
    try {
      setData(await api.get<T>(url));
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, [url]);
  useEffect(() => {
    if (!url) return;
    void load();
    const t = setInterval(() => {
      if (document.visibilityState === 'visible') void load();
    }, ms);
    return () => clearInterval(t);
  }, [url, ms, load]);
  return { data, error, loading, reload: load };
}

export function SafetyLimitsForm() {
  const [limits, setLimits] = useState<SafetyLimits | null>(null);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api.get<SafetyLimits>('/api/trading/limits').then(setLimits).catch((e) => setError(e.message));
  }, []);
  if (!limits) return <div className="p-4 text-muted">{error ?? <Spinner />}</div>;
  const field = (k: keyof SafetyLimits, label: string, hint: string) => (
    <label className="block">
      <span className="label">{label}</span>
      <input
        className="input"
        type="number"
        min={0}
        step="any"
        value={limits[k]}
        onChange={(e) => {
          setSaved(false);
          setLimits({ ...limits, [k]: Number(e.target.value) });
        }}
      />
      <span className="mt-0.5 block text-[11px] text-muted">{hint}</span>
    </label>
  );
  return (
    <form
      className="space-y-3"
      onSubmit={async (e) => {
        e.preventDefault();
        try {
          setLimits(await api.put<SafetyLimits>('/api/trading/limits', limits));
          setSaved(true);
        } catch (err) {
          setError((err as Error).message);
        }
      }}
    >
      <p className="text-[12px] text-muted">Enforced by the backend before any order reaches the exchange. Set a value to 0 to disable that limit.</p>
      {field('maxOrderSize', 'Max order size (contracts)', 'Orders larger than this are blocked.')}
      {field('maxOrderNotional', 'Max order notional (USD)', 'contracts × contract value × price.')}
      {field('maxDailyLoss', 'Max daily loss (USD)', 'Measured as equity drop since the first reading of the day (IST). Once hit, only reduce-only orders are allowed.')}
      {error && <div className="text-[12px] text-down">{error}</div>}
      <div className="flex items-center gap-2">
        <button className="btn-primary">Save limits</button>
        {saved && <span className="text-[12px] text-up">Saved</span>}
      </div>
    </form>
  );
}

function OrderConfirm({ preview, onClose, onPlaced }: { preview: Preview; onClose: () => void; onPlaced: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const o = preview.order;
  const product = useApp((s) => s.productMap[o.symbol]);
  const dec = decimalsFromTick(product?.tickSize ?? 0.01);
  const place = async () => {
    setBusy(true);
    setError(null);
    try {
      await api.post('/api/trading/orders', { ...o, confirmed: true });
      useApp.getState().toast('success', `Order placed: ${o.side.toUpperCase()} ${o.size} ${o.symbol}`);
      onPlaced();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  const row = (k: string, v: React.ReactNode) => (
    <div className="flex justify-between py-1">
      <span className="text-muted">{k}</span>
      <span className="num font-medium">{v}</span>
    </div>
  );
  return (
    <Modal
      title="Confirm order"
      onClose={onClose}
      width="max-w-sm"
      footer={
        <>
          <button className="btn-ghost" onClick={onClose}>
            Cancel
          </button>
          <button className={o.side === 'buy' ? 'btn-buy' : 'btn-sell'} disabled={!preview.check.ok || busy} onClick={place}>
            {busy && <Spinner size={14} />} Confirm {o.side === 'buy' ? 'BUY' : 'SELL'}
          </button>
        </>
      }
    >
      <div className={`mb-3 rounded-md p-2 text-center text-[15px] font-bold ${o.side === 'buy' ? 'bg-up/15 text-up' : 'bg-down/15 text-down'}`}>
        {o.side.toUpperCase()} {o.size} × {o.symbol}
      </div>
      <div className="divide-y divide-line text-[13px]">
        {row('Order type', o.type.replace('_', ' '))}
        {o.limitPrice !== undefined && row('Limit price', fmtPrice(o.limitPrice, dec))}
        {o.stopPrice !== undefined && row('Stop price', fmtPrice(o.stopPrice, dec))}
        {row('Reference price', fmtPrice(preview.refPrice, dec))}
        {row('Contract value', `${preview.contractValue} ${product?.underlying ?? ''}`)}
        {row('Est. notional', preview.check.notional !== null ? `$${fmtNum(preview.check.notional, 2)}` : '—')}
        {row('Reduce only', o.reduceOnly ? 'Yes' : 'No')}
        {row("Today's P&L", preview.daily.pnl !== null ? `$${fmtNum(preview.daily.pnl, 2)}` : '—')}
      </div>
      {!preview.check.ok && (
        <div className="mt-3 rounded-md border border-down/40 bg-down/10 p-2 text-[12px] text-down">
          <div className="font-semibold">Blocked by safety limits</div>
          <ul className="ml-4 list-disc">
            {preview.check.reasons.map((r) => (
              <li key={r}>{r}</li>
            ))}
          </ul>
        </div>
      )}
      {error && <div className="mt-3 break-words rounded-md border border-down/40 bg-down/10 p-2 font-mono text-[12px] text-down">{error}</div>}
      <p className="mt-3 text-[11px] text-muted">This sends a real order to the exchange using your saved keys.</p>
    </Modal>
  );
}

function OrderTicket({ onPlaced }: { onPlaced: () => void }) {
  const symbol = useApp((s) => s.layout.charts[s.layout.active].symbol);
  const product = useApp((s) => s.productMap[symbol]);
  const ticker = useApp((s) => s.tickers[symbol]);
  const draft = useApp((s) => s.orderDraft);
  const [side, setSide] = useState<'buy' | 'sell'>('buy');
  const [type, setType] = useState<OrderType>('limit');
  const [size, setSize] = useState('1');
  const [limitPrice, setLimitPrice] = useState('');
  const [stopPrice, setStopPrice] = useState('');
  const [reduceOnly, setReduceOnly] = useState(false);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [ticketSymbol, setTicketSymbol] = useState(symbol);
  const dec = decimalsFromTick(product?.tickSize ?? 0.01);

  useEffect(() => setTicketSymbol(symbol), [symbol]);
  useEffect(() => {
    if (!draft) return;
    setTicketSymbol(draft.symbol);
    setSide(draft.side);
    if (draft.limitPrice !== undefined) {
      setType('limit');
      setLimitPrice(draft.limitPrice.toFixed(dec));
    }
    if (draft.size) setSize(String(draft.size));
    if (draft.reduceOnly) {
      setReduceOnly(true);
      setType('market');
    }
    useApp.setState({ orderDraft: null });
  }, [draft]);

  const review = async () => {
    setBusy(true);
    setError(null);
    const p = useApp.getState().productMap[ticketSymbol];
    const req: OrderRequest = {
      symbol: ticketSymbol,
      productId: p?.id ?? '',
      side,
      type,
      size: Number(size),
      limitPrice: type === 'limit' || type === 'stop_limit' ? Number(limitPrice) : undefined,
      stopPrice: type === 'stop_market' || type === 'stop_limit' ? Number(stopPrice) : undefined,
      reduceOnly,
    };
    try {
      setPreview(await api.post<Preview>('/api/trading/orders/preview', req));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-2 p-3">
      <div className="flex items-center justify-between">
        <span className="font-semibold">{ticketSymbol}</span>
        <span className="num text-[12px] text-muted">
          Bid {fmtPrice(ticker?.bid, dec)} · Ask {fmtPrice(ticker?.ask, dec)}
        </span>
      </div>
      <div className="grid grid-cols-2 gap-1 rounded-md bg-panel2 p-1">
        <button className={`rounded py-1.5 font-semibold ${side === 'buy' ? 'bg-up text-white' : 'text-muted'}`} onClick={() => setSide('buy')}>
          Buy / Long
        </button>
        <button className={`rounded py-1.5 font-semibold ${side === 'sell' ? 'bg-down text-white' : 'text-muted'}`} onClick={() => setSide('sell')}>
          Sell / Short
        </button>
      </div>
      <select className="input" value={type} onChange={(e) => setType(e.target.value as OrderType)}>
        <option value="limit">Limit</option>
        <option value="market">Market</option>
        <option value="stop_market">Stop market</option>
        <option value="stop_limit">Stop limit</option>
      </select>
      <label className="block">
        <span className="label">Size (contracts{product ? ` · 1 = ${product.contractValue} ${product.underlying}` : ''})</span>
        <input className="input num" type="number" min={1} step={1} value={size} onChange={(e) => setSize(e.target.value)} />
      </label>
      {(type === 'limit' || type === 'stop_limit') && (
        <label className="block">
          <span className="label flex justify-between">
            Limit price
            <button type="button" className="normal-case text-accent" onClick={() => ticker && setLimitPrice(ticker.last.toFixed(dec))}>
              use last
            </button>
          </span>
          <input className="input num" type="number" step="any" value={limitPrice} onChange={(e) => setLimitPrice(e.target.value)} />
        </label>
      )}
      {(type === 'stop_market' || type === 'stop_limit') && (
        <label className="block">
          <span className="label">Stop (trigger) price</span>
          <input className="input num" type="number" step="any" value={stopPrice} onChange={(e) => setStopPrice(e.target.value)} />
        </label>
      )}
      <label className="flex items-center gap-2 text-[12px]">
        <input type="checkbox" className="accent-amber-500" checked={reduceOnly} onChange={(e) => setReduceOnly(e.target.checked)} />
        Reduce only
      </label>
      {product && Number(size) > 0 && ticker && (
        <div className="text-[11px] text-muted">≈ ${fmtNum(Number(size) * product.contractValue * (Number(limitPrice) || ticker.last), 2)} notional</div>
      )}
      {error && <div className="break-words rounded bg-down/10 p-2 text-[12px] text-down">{error}</div>}
      <button className={`w-full ${side === 'buy' ? 'btn-buy' : 'btn-sell'}`} disabled={busy || !(Number(size) > 0)} onClick={review}>
        {busy && <Spinner size={14} />} Review {side === 'buy' ? 'buy' : 'sell'} order
      </button>
      {preview && (
        <OrderConfirm
          preview={preview}
          onClose={() => setPreview(null)}
          onPlaced={() => {
            setPreview(null);
            onPlaced();
          }}
        />
      )}
    </div>
  );
}

function OrderBook({ symbol }: { symbol: string }) {
  const { data } = usePoll<{ bids: [number, number][]; asks: [number, number][] }>(`/api/market/orderbook/${encodeURIComponent(symbol)}?depth=8`, 2000);
  const product = useApp((s) => s.productMap[symbol]);
  const dec = decimalsFromTick(product?.tickSize ?? 0.01);
  if (!data) return null;
  const max = Math.max(1, ...data.bids.map((b) => b[1]), ...data.asks.map((a) => a[1]));
  const rowFor = (lvl: [number, number], side: 'bid' | 'ask') => (
    <div key={`${side}${lvl[0]}`} className="relative flex justify-between px-3 py-[1px] text-[11px]">
      <div className={`absolute inset-y-0 right-0 ${side === 'bid' ? 'bg-up/15' : 'bg-down/15'}`} style={{ width: `${(lvl[1] / max) * 100}%` }} />
      <span className={`num relative ${side === 'bid' ? 'text-up' : 'text-down'}`}>{fmtPrice(lvl[0], dec)}</span>
      <span className="num relative text-muted">{fmtNum(lvl[1], 0)}</span>
    </div>
  );
  return (
    <div className="border-t border-line py-2">
      <div className="px-3 pb-1 text-[11px] font-semibold uppercase tracking-wide text-muted">Order book</div>
      {[...data.asks].reverse().map((a) => rowFor(a, 'ask'))}
      <div className="my-0.5 h-px bg-line" />
      {data.bids.map((b) => rowFor(b, 'bid'))}
    </div>
  );
}

export function TradingPanel() {
  const status = useApp((s) => s.accountStatus);
  const acct = useApp((s) => s.activeAccount);
  const symbol = useApp((s) => s.layout.charts[s.layout.active].symbol);
  const connected = status.status === 'connected';
  const account = usePoll<AccountResp>(connected ? '/api/trading/account' : null, 8000);
  const positions = usePoll<Position[]>(connected ? '/api/trading/positions' : null, 5000);
  const orders = usePoll<OpenOrder[]>(connected ? '/api/trading/orders' : null, 5000);
  const [cancelId, setCancelId] = useState<string | number | null>(null);
  const productMap = useApp((s) => s.productMap);

  const refresh = () => {
    void positions.reload();
    void orders.reload();
    void account.reload();
  };

  return (
    <div className="flex h-full flex-col overflow-y-auto">
      {!connected ? (
        <div className="m-3 rounded-lg border border-dashed border-line p-4 text-center">
          <div className="font-medium">{acct ? `${acct.label}: ${status.status === 'invalid' ? 'invalid keys' : status.status}` : 'No exchange connected'}</div>
          <div className="mt-1 break-words text-[12px] text-muted">{status.message}</div>
          <button className="btn-primary mt-3" onClick={() => useApp.getState().openModal('settings')}>
            {acct ? 'Open settings' : 'Connect exchange'}
          </button>
        </div>
      ) : (
        <>
          <div className="border-b border-line p-3">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-semibold uppercase tracking-wide text-muted">Account · {acct?.label}</span>
              {account.loading && <Spinner size={12} />}
            </div>
            {account.error && <div className="mt-1 break-words text-[12px] text-down">{account.error}</div>}
            {account.data && (
              <div className="mt-1 space-y-0.5 text-[12px]">
                <div className="flex justify-between">
                  <span className="text-muted">Equity</span>
                  <span className="num font-semibold">{account.data.equity !== null ? `$${fmtNum(account.data.equity, 2)}` : '—'}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted">Today's P&L</span>
                  <span className={`num ${(account.data.daily.pnl ?? 0) >= 0 ? 'text-up' : 'text-down'}`}>
                    {account.data.daily.pnl !== null ? `$${fmtNum(account.data.daily.pnl, 2)}` : '—'}
                    {account.data.limits.maxDailyLoss > 0 && <span className="text-muted"> / -{account.data.limits.maxDailyLoss}</span>}
                  </span>
                </div>
                {account.data.balances
                  .filter((b) => b.balance !== 0)
                  .map((b) => (
                    <div key={b.asset} className="flex justify-between">
                      <span className="text-muted">{b.asset}</span>
                      <span className="num">
                        {fmtNum(b.balance, 4)} <span className="text-muted">(avail {fmtNum(b.available, 4)})</span>
                      </span>
                    </div>
                  ))}
              </div>
            )}
          </div>
          <OrderTicket onPlaced={refresh} />
          <div className="border-t border-line">
            <div className="px-3 pb-1 pt-2 text-[11px] font-semibold uppercase tracking-wide text-muted">Positions ({positions.data?.length ?? 0})</div>
            {positions.error && <div className="px-3 text-[12px] text-down">{positions.error}</div>}
            {positions.data?.map((p) => {
              const dec = decimalsFromTick(productMap[p.symbol]?.tickSize ?? 0.01);
              return (
                <div key={p.symbol} className="flex items-center gap-2 px-3 py-1 text-[12px] hover:bg-panel2">
                  <span className={`w-10 font-semibold ${p.size > 0 ? 'text-up' : 'text-down'}`}>{p.size > 0 ? 'LONG' : 'SHORT'}</span>
                  <span className="flex-1">
                    <span className="font-medium">{p.symbol}</span> <span className="num text-muted">{Math.abs(p.size)} @ {fmtPrice(p.entryPrice, dec)}</span>
                  </span>
                  {p.unrealizedPnl !== undefined && <span className={`num ${p.unrealizedPnl >= 0 ? 'text-up' : 'text-down'}`}>{fmtNum(p.unrealizedPnl, 2)}</span>}
                  <button
                    className="btn-outline px-1.5 py-0.5 text-[11px]"
                    title="Prefill a reduce-only market order to close (needs confirmation)"
                    onClick={() =>
                      useApp.setState({ orderDraft: { symbol: p.symbol, side: p.size > 0 ? 'sell' : 'buy', size: Math.abs(p.size), reduceOnly: true } })
                    }
                  >
                    Close…
                  </button>
                </div>
              );
            })}
            {positions.data && !positions.data.length && <div className="px-3 pb-2 text-[12px] text-muted">No open positions</div>}
          </div>
          <div className="border-t border-line">
            <div className="px-3 pb-1 pt-2 text-[11px] font-semibold uppercase tracking-wide text-muted">Open orders ({orders.data?.length ?? 0})</div>
            {orders.error && <div className="px-3 text-[12px] text-down">{orders.error}</div>}
            {orders.data?.map((o) => {
              const dec = decimalsFromTick(productMap[o.symbol]?.tickSize ?? 0.01);
              return (
                <div key={o.id} className="flex items-center gap-2 px-3 py-1 text-[12px] hover:bg-panel2">
                  <span className={`w-9 font-semibold ${o.side === 'buy' ? 'text-up' : 'text-down'}`}>{o.side.toUpperCase()}</span>
                  <span className="flex-1 truncate">
                    <span className="font-medium">{o.symbol}</span>{' '}
                    <span className="num text-muted">
                      {o.unfilled}/{o.size} {o.limitPrice !== undefined ? `@ ${fmtPrice(o.limitPrice, dec)}` : 'mkt'}
                      {o.stopPrice !== undefined ? ` stop ${fmtPrice(o.stopPrice, dec)}` : ''}
                    </span>
                  </span>
                  {cancelId === o.id ? (
                    <>
                      <button
                        className="btn-danger px-1.5 py-0.5 text-[11px]"
                        onClick={async () => {
                          try {
                            await api.del(`/api/trading/orders/${o.id}?productId=${o.productId}`);
                            useApp.getState().toast('success', 'Order cancelled');
                          } catch (e) {
                            useApp.getState().toast('error', (e as Error).message);
                          }
                          setCancelId(null);
                          refresh();
                        }}
                      >
                        Confirm
                      </button>
                      <button className="text-[11px] text-muted" onClick={() => setCancelId(null)}>
                        Keep
                      </button>
                    </>
                  ) : (
                    <button className="btn-outline px-1.5 py-0.5 text-[11px]" onClick={() => setCancelId(o.id)}>
                      Cancel
                    </button>
                  )}
                </div>
              );
            })}
            {orders.data && !orders.data.length && <div className="px-3 pb-2 text-[12px] text-muted">No open orders</div>}
          </div>
        </>
      )}
      <OrderBook symbol={symbol} />
    </div>
  );
}
