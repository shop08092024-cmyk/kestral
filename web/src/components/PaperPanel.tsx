import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { decimalsFromTick, fmtNum, fmtPrice } from '../lib/format';
import { useApp } from '../store/app';
import type { PaperPosition, PaperState } from '../types';
import { Flash } from './ui/Flash';
import { Icon } from './ui/Icon';

type OrderType = 'market' | 'limit' | 'stop';

// the account is kept in USD and shown in rupees at Delta India's fixed rate
const INR = 85;
const money = (v: number) => `${v < 0 ? '-' : ''}₹${Math.abs(v * INR).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const signed = (v: number) => `${v >= 0 ? '+' : ''}${money(v)}`;
const pnlCls = (v: number) => (v >= 0 ? 'text-up' : 'text-down');

async function act(fn: () => Promise<unknown>) {
  try {
    await fn();
    await useApp.getState().loadPaper();
    return true;
  } catch (e) {
    useApp.getState().toast('error', (e as Error).message, 8000);
    return false;
  }
}

function Ticket({ state }: { state: PaperState }) {
  const chartSymbol = useApp((s) => s.layout.charts[s.layout.active].symbol);
  const draft = useApp((s) => s.paperDraft);
  const [symbol, setSymbol] = useState(chartSymbol);
  const [type, setType] = useState<OrderType>('market');
  const [qty, setQty] = useState('10');
  const [price, setPrice] = useState('');
  const [sl, setSl] = useState('');
  const [tp, setTp] = useState('');
  const [source, setSource] = useState<'manual' | 'ai'>('manual');
  const [busy, setBusy] = useState(false);
  const product = useApp((s) => s.productMap[symbol]);
  const ticker = useApp((s) => s.tickers[symbol]);
  const dec = decimalsFromTick(product?.tickSize ?? 0.01);

  useEffect(() => {
    setSymbol(chartSymbol);
    setPrice('');
    setSl('');
    setTp('');
    setSource('manual');
  }, [chartSymbol]);

  // prefill from an AI signal
  useEffect(() => {
    if (!draft) return;
    setSymbol(draft.symbol);
    setType('market');
    setPrice('');
    setSl(draft.sl === null ? '' : String(draft.sl));
    setTp(String(draft.tp));
    setSource('ai');
    useApp.setState({ paperDraft: null });
  }, [draft, chartSymbol]);

  const size = Number(qty) || 0;
  const refPrice = type !== 'market' && Number(price) ? Number(price) : ticker?.last ?? 0;
  const cv = product?.contractValue ?? 0;
  const notional = size * cv * refPrice;
  const margin = notional / state.account.leverage;
  const fee = (notional * (type === 'limit' ? state.account.makerFeePct : state.account.takerFeePct)) / 100;
  const risk = Number(sl) && refPrice ? Math.abs(refPrice - Number(sl)) * size * cv : null;
  const reward = Number(tp) && refPrice ? Math.abs(Number(tp) - refPrice) * size * cv : null;

  const submit = async (side: 'buy' | 'sell') => {
    setBusy(true);
    await act(() => api.post('/api/paper/orders', { symbol, side, type, qty: size, price: type === 'market' ? undefined : price, sl, tp, source }));
    setBusy(false);
  };

  const field = (label: string, value: string, set: (v: string) => void, placeholder = '') => (
    <label className="block">
      <span className="label">{label}</span>
      <input className="input num py-1" inputMode="decimal" value={value} placeholder={placeholder} onChange={(e) => set(e.target.value)} />
    </label>
  );

  return (
    <div className="space-y-2 px-3 py-2">
      <div className="flex items-center gap-2 text-[13px]">
        <span className="font-semibold">{symbol}</span>
        <span className="num text-muted">{fmtPrice(ticker?.last, dec)}</span>
        {source === 'ai' && <span className="ml-auto rounded bg-sky-400/15 px-1.5 text-[10px] font-bold text-sky-400">FROM AI SIGNAL</span>}
      </div>
      <div className="grid grid-cols-3 gap-1">
        {(['market', 'limit', 'stop'] as OrderType[]).map((t) => (
          <button key={t} className={`rounded border px-2 py-1 text-[12px] capitalize ${type === t ? 'border-accent text-accent' : 'border-line text-muted'}`} onClick={() => setType(t)}>
            {t}
          </button>
        ))}
      </div>
      <div className="grid grid-cols-2 gap-2">
        {field('Size (contracts)', qty, setQty)}
        {type === 'market' ? <div /> : field(type === 'limit' ? 'Limit price' : 'Stop price', price, setPrice, ticker ? ticker.last.toFixed(dec) : '')}
        {field('Stop-loss', sl, setSl, 'optional')}
        {field('Take-profit', tp, setTp, 'optional')}
      </div>
      <div className="grid grid-cols-2 gap-x-2 text-[11px] text-muted num">
        <span>Value {money(notional)}</span>
        <span>Margin {money(margin)}</span>
        <span>Fee ≈ {money(fee)}</span>
        <span>1 contract = {cv || '—'} {product?.underlying}</span>
        {risk !== null && <span className="text-down">Risk {money(risk)}</span>}
        {reward !== null && <span className="text-up">Reward {money(reward)}</span>}
      </div>
      <div className="grid grid-cols-2 gap-2">
        <button className="btn-buy" disabled={busy || !size} onClick={() => submit('buy')}>
          Paper Buy
        </button>
        <button className="btn-sell" disabled={busy || !size} onClick={() => submit('sell')}>
          Paper Sell
        </button>
      </div>
    </div>
  );
}

function PositionCard({ p }: { p: PaperPosition }) {
  const tick = useApp((s) => s.productMap[p.symbol]?.tickSize);
  const dec = decimalsFromTick(tick ?? 0.01);
  const [editing, setEditing] = useState(false);
  const [sl, setSl] = useState('');
  const [tp, setTp] = useState('');
  const [tp1, setTp1] = useState('');
  const [frac, setFrac] = useState('50');
  const [trail, setTrail] = useState('');
  const long = p.qty > 0;
  return (
    <div className="card mx-3 mb-2 p-2 text-[12px]">
      <div className="flex items-center gap-2">
        <span className={`rounded px-1 text-[10px] font-bold ${long ? 'bg-up/15 text-up' : 'bg-down/15 text-down'}`}>{long ? 'LONG' : 'SHORT'}</span>
        <button className="font-semibold hover:text-accent" onClick={() => useApp.getState().updateChart(useApp.getState().layout.active, { symbol: p.symbol })}>
          {p.symbol}
        </button>
        <span className="text-muted num">× {Math.abs(p.qty)}</span>
        {p.source === 'ai' && <span className="text-[10px] text-sky-400">AI</span>}
        <Flash value={p.pnl} className={`ml-auto font-semibold num ${pnlCls(p.pnl ?? 0)}`}>{p.pnl === null ? '…' : signed(p.pnl)}</Flash>
      </div>
      <div className="mt-1 grid grid-cols-4 gap-1 text-[11px] num">
        <div><div className="text-muted">Entry</div>{fmtPrice(p.entry, dec)}</div>
        <div><div className="text-muted">Mark</div>{fmtPrice(p.mark, dec)}</div>
        <div><div className="text-muted">SL</div><span className="text-down">{fmtPrice(p.sl, dec)}</span></div>
        <div><div className="text-muted">TP</div><span className="text-up">{fmtPrice(p.tp, dec)}</span></div>
      </div>
      {(p.tp1 || p.trail || p.liqPrice) && (
        <div className="mt-1 flex flex-wrap gap-x-3 text-[10px] text-muted num">
          {p.tp1 ? <span>TP1 {fmtPrice(p.tp1, dec)} ({Math.round((p.tp1Frac ?? 0.5) * 100)}%, then stop to break-even)</span> : null}
          {p.trail ? <span>trailing {fmtPrice(p.trail, dec)} behind</span> : null}
          {p.liqPrice ? <span className="text-amber-400" title="Estimated cross-margin liquidation price, other positions held at their current marks">liq ≈ {fmtPrice(p.liqPrice, dec)}</span> : null}
        </div>
      )}
      {editing && (
        <form
          className="mt-2"
          onSubmit={async (e) => {
            e.preventDefault();
            if (await act(() => api.put(`/api/paper/positions/${p.symbol}`, { sl, tp, tp1, tp1Frac: Number(frac) / 100, trail }))) setEditing(false);
          }}
        >
          <div className="flex gap-1">
            <input className="input num py-1" placeholder="SL (empty = none)" value={sl} onChange={(e) => setSl(e.target.value)} />
            <input className="input num py-1" placeholder="TP (empty = none)" value={tp} onChange={(e) => setTp(e.target.value)} />
          </div>
          <div className="mt-1 flex gap-1">
            <input className="input num py-1" title="First take-profit: closes part of the position, then moves the stop to break-even" placeholder="TP1 (optional)" value={tp1} onChange={(e) => setTp1(e.target.value)} />
            <input className="input num w-14 py-1" title="Percent closed at TP1" value={frac} onChange={(e) => setFrac(e.target.value)} />
            <input className="input num py-1" title="Trailing stop: distance in price kept behind the best price. The stop only moves in your favour" placeholder="Trail dist." value={trail} onChange={(e) => setTrail(e.target.value)} />
          </div>
          <button className="btn-outline mt-1 w-full px-2 py-1" type="submit">Save</button>
        </form>
      )}
      <div className="mt-1.5 flex gap-1">
        <button
          className="btn-outline px-2 py-0.5 text-[11px]"
          onClick={() => {
            setSl(p.sl?.toString() ?? '');
            setTp(p.tp?.toString() ?? '');
            setTp1(p.tp1?.toString() ?? '');
            setFrac(String(Math.round((p.tp1Frac ?? 0.5) * 100)));
            setTrail(p.trail?.toString() ?? '');
            setEditing((v) => !v);
          }}
        >
          <Icon name="edit" size={12} /> Exits
        </button>
        <button className="btn-outline ml-auto px-2 py-0.5 text-[11px]" onClick={() => act(() => api.post(`/api/paper/positions/${p.symbol}/close`))}>
          Close at market
        </button>
      </div>
    </div>
  );
}

function AccountSettings({ state }: { state: PaperState }) {
  const [balance, setBalance] = useState(String(Math.round(state.account.startBalance * INR)));
  const [leverage, setLeverage] = useState(String(state.account.leverage));
  const [taker, setTaker] = useState(String(state.account.takerFeePct));
  const [maker, setMaker] = useState(String(state.account.makerFeePct));
  const [confirmReset, setConfirmReset] = useState(false);
  const field = (label: string, value: string, set: (v: string) => void) => (
    <label className="block">
      <span className="label">{label}</span>
      <input className="input num py-1" value={value} onChange={(e) => set(e.target.value)} />
    </label>
  );
  return (
    <div className="space-y-2 border-y border-line px-3 py-2">
      <div className="grid grid-cols-3 gap-2">
        {field('Leverage', leverage, setLeverage)}
        {field('Taker fee %', taker, setTaker)}
        {field('Maker fee %', maker, setMaker)}
      </div>
      <button className="btn-outline w-full py-1 text-[12px]" onClick={() => act(() => api.put('/api/paper/settings', { leverage, takerFeePct: taker, makerFeePct: maker }))}>
        Save settings
      </button>
      <div className="flex items-end gap-2">
        {field('Starting balance (₹)', balance, setBalance)}
        <button
          className={`${confirmReset ? 'btn-danger' : 'btn-outline'} shrink-0 py-1 text-[12px]`}
          onClick={async () => {
            if (!confirmReset) return setConfirmReset(true);
            await act(() => api.post('/api/paper/reset', { startBalance: Number(balance) / INR, confirmed: true }));
            setConfirmReset(false);
          }}
        >
          {confirmReset ? 'Click again: erase all' : 'Reset account'}
        </button>
      </div>
    </div>
  );
}

export function PaperPanel() {
  const state = useApp((s) => s.paper);
  const productMap = useApp((s) => s.productMap);
  const [showSettings, setShowSettings] = useState(false);

  // live P&L while the panel is open
  useEffect(() => {
    void useApp.getState().loadPaper();
    const t = setInterval(() => void useApp.getState().loadPaper(), 2000);
    return () => clearInterval(t);
  }, []);

  if (!state) return <div className="p-4 text-[12px] text-muted">Loading paper account…</div>;
  const total = state.equity - state.account.startBalance;
  const winRate = state.stats.trades ? (state.stats.wins / state.stats.trades) * 100 : null;
  const head = (t: string) => <div className="px-3 pb-1 pt-3 text-[11px] font-semibold uppercase tracking-wide text-muted">{t}</div>;

  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center gap-2 border-b border-sky-400/40 bg-sky-400/10 px-3 py-1.5">
        <span className="text-[12px] font-bold uppercase tracking-wide text-sky-400">Paper trading</span>
        <span className="text-[11px] text-muted">virtual money</span>
        <button className={`icon-btn ml-auto h-6 w-6 ${showSettings ? 'icon-btn-active' : ''}`} title="Paper account settings" onClick={() => setShowSettings((v) => !v)}>
          <Icon name="settings" size={14} />
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="grid grid-cols-2 gap-2 px-3 py-2 text-[12px] num">
          <div><div className="text-[11px] text-muted">Equity</div><div className="text-[15px] font-semibold"><Flash value={state.equity}>{money(state.equity)}</Flash></div></div>
          <div><div className="text-[11px] text-muted">Total P&amp;L</div><div className={`text-[15px] font-semibold ${pnlCls(total)}`}>{signed(total)}</div></div>
          <div><div className="text-[11px] text-muted">Available</div>{money(state.available)}</div>
          <div><div className="text-[11px] text-muted">Open P&amp;L</div><span className={pnlCls(state.unrealized)}>{signed(state.unrealized)}</span></div>
        </div>
        {showSettings && <AccountSettings state={state} />}
        <div className="border-t border-line">
          <Ticket state={state} />
        </div>

        {head(`Positions (${state.positions.length})`)}
        {!state.positions.length && <div className="px-3 text-[12px] text-muted">No open paper positions.</div>}
        {state.positions.map((p) => <PositionCard key={p.symbol} p={p} />)}

        {state.orders.length > 0 && head(`Pending orders (${state.orders.length})`)}
        {state.orders.map((o) => (
          <div key={o.id} className="flex items-center gap-2 px-3 py-1 text-[12px]">
            <span className={`font-semibold uppercase ${o.side === 'buy' ? 'text-up' : 'text-down'}`}>{o.side}</span>
            <span className="truncate num">
              {o.type} {o.qty} {o.symbol} @ {fmtNum(o.price)}
            </span>
            <button className="ml-auto text-muted hover:text-down" title="Cancel order" onClick={() => act(() => api.del(`/api/paper/orders/${o.id}`))}>
              <Icon name="x" size={14} />
            </button>
          </div>
        ))}

        {head('Performance')}
        <div className="grid grid-cols-2 gap-x-2 px-3 text-[12px] num">
          <span className="text-muted">Closed trades: <span className="text-fg">{state.stats.trades}</span></span>
          <span className="text-muted">Win rate: <span className="text-fg">{winRate === null ? '—' : `${winRate.toFixed(0)}%`}</span></span>
          <span className="text-muted">Realised: <span className={pnlCls(state.stats.netPnl)}>{signed(state.stats.netPnl)}</span></span>
          <span className="text-muted">Fees: <span className="text-fg">{money(state.stats.fees)}</span></span>
          <span className="col-span-2 text-muted">
            AI-signal trades: <span className="text-fg">{state.stats.aiTrades}</span> · <span className={pnlCls(state.stats.aiPnl)}>{signed(state.stats.aiPnl)}</span>
          </span>
        </div>

        {head('Trade history')}
        {!state.trades.length && <div className="px-3 pb-3 text-[12px] text-muted">No closed trades yet.</div>}
        {state.trades.map((t) => {
          const dec = decimalsFromTick(productMap[t.symbol]?.tickSize ?? 0.01);
          return (
            <div key={t.id} className="px-3 py-1 text-[12px] hover:bg-panel2">
              <div className="flex items-center gap-2">
                <span className={`text-[10px] font-bold uppercase ${t.side === 'long' ? 'text-up' : 'text-down'}`}>{t.side}</span>
                <span>{t.symbol}</span>
                <span className="text-muted num">× {t.qty}</span>
                <span className={`ml-auto num ${pnlCls(t.pnl)}`}>{signed(t.pnl)}</span>
              </div>
              <div className="text-[10px] text-muted num">
                {fmtPrice(t.entry, dec)} → {fmtPrice(t.exit, dec)} · {t.reason}
                {t.source === 'ai' ? ' · AI' : ''} · {new Date(t.closedAt).toLocaleString(undefined, { hour12: false, month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}
              </div>
            </div>
          );
        })}
      </div>
      <p className="border-t border-line p-2.5 text-[11px] text-muted">
        Fills use live Delta bid/ask. Never touches your real account. Funding, GST and deeper slippage are not simulated; stops only work while the server runs.
      </p>
    </div>
  );
}
