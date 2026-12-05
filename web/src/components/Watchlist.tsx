import { useEffect, useRef } from 'react';
import { decimalsFromTick, fmtCompact, fmtPct, fmtPrice } from '../lib/format';
import { stream } from '../lib/stream';
import { useApp } from '../store/app';
import type { Ticker } from '../types';
import { Flash } from './ui/Flash';
import { Icon } from './ui/Icon';

/** Subscribes to live tickers for the watchlist + visible charts and batches store updates per animation frame. */
export function useLiveTickers() {
  const watchlist = useApp((s) => s.watchlist);
  const charts = useApp((s) => s.layout.charts);
  const symbols = [...new Set([...watchlist, ...charts.map((c) => c.symbol)])].sort().join(',');
  const pending = useRef<Record<string, Ticker>>({});
  const raf = useRef<number | null>(null);

  useEffect(() => {
    const flush = () => {
      raf.current = null;
      const batch = pending.current;
      pending.current = {};
      useApp.setState((s) => ({ tickers: { ...s.tickers, ...batch } }));
    };
    const offs = symbols
      .split(',')
      .filter(Boolean)
      .map((sym) =>
        stream.subscribeTicker(sym, (t) => {
          pending.current[t.symbol] = t;
          if (raf.current === null) raf.current = requestAnimationFrame(flush);
        }),
      );
    return () => offs.forEach((o) => o());
  }, [symbols]);
}

export function Watchlist() {
  const watchlist = useApp((s) => s.watchlist);
  const tickers = useApp((s) => s.tickers);
  const productMap = useApp((s) => s.productMap);
  const activeSymbol = useApp((s) => s.layout.charts[s.layout.active].symbol);
  const { setWatchlist, updateChart, openModal } = useApp.getState();
  const dragIdx = useRef<number | null>(null);

  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center justify-between px-3 py-2">
        <span className="text-[12px] font-semibold uppercase tracking-wide text-muted">Watchlist</span>
        <button className="icon-btn h-7 w-7" title="Add symbol" onClick={() => openModal('symbol', 'watchlist')}>
          <Icon name="plus" size={16} />
        </button>
      </div>
      <div className="grid grid-cols-[1fr_auto_auto] gap-x-3 border-b border-line px-3 pb-1 text-[11px] text-muted">
        <span>Symbol</span>
        <span className="text-right">Last</span>
        <span className="w-16 text-right">Chg%</span>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {watchlist.map((sym, i) => {
          const t = tickers[sym];
          const p = productMap[sym];
          const dec = decimalsFromTick(p?.tickSize ?? 0.01);
          const up = (t?.changePct24h ?? 0) >= 0;
          return (
            <div
              key={sym}
              draggable
              onDragStart={() => (dragIdx.current = i)}
              onDragOver={(e) => e.preventDefault()}
              onDrop={() => {
                const from = dragIdx.current;
                if (from === null || from === i) return;
                const next = [...watchlist];
                const [m] = next.splice(from, 1);
                next.splice(i, 0, m);
                setWatchlist(next);
              }}
              style={{ animationDelay: `${Math.min(i, 20) * 35}ms` }}
              className={`fx-row fx-row-in group grid cursor-pointer grid-cols-[1fr_auto_auto] items-center gap-x-3 px-3 py-1.5 hover:bg-panel2 ${activeSymbol === sym ? 'bg-panel2' : ''}`}
              onClick={() => updateChart(useApp.getState().layout.active, { symbol: sym })}
            >
              <div className="min-w-0">
                <div className="truncate font-medium">{sym}</div>
                <div className="truncate text-[11px] text-muted">{t ? `Vol ${fmtCompact(t.turnover24h)}` : p ? p.underlying : 'not listed'}</div>
              </div>
              <div className={`num text-right ${up ? 'text-up' : 'text-down'}`}>
                <Flash value={t?.last}>{fmtPrice(t?.last, dec)}</Flash>
              </div>
              <div className="flex w-16 items-center justify-end">
                <span className={`num text-[12px] group-hover:hidden ${up ? 'text-up' : 'text-down'}`}>{fmtPct(t?.changePct24h)}</span>
                <button
                  className="hidden text-muted hover:text-down group-hover:block"
                  title="Remove"
                  onClick={(e) => {
                    e.stopPropagation();
                    setWatchlist(watchlist.filter((s) => s !== sym));
                  }}
                >
                  <Icon name="x" size={14} />
                </button>
              </div>
            </div>
          );
        })}
        {!watchlist.length && <div className="p-4 text-center text-muted">Watchlist is empty</div>}
      </div>
      <SymbolInfo symbol={activeSymbol} />
    </div>
  );
}

function SymbolInfo({ symbol }: { symbol: string }) {
  const t = useApp((s) => s.tickers[symbol]);
  const p = useApp((s) => s.productMap[symbol]);
  if (!t || !p) return null;
  const dec = decimalsFromTick(p.tickSize);
  const row = (k: string, v: string) => (
    <div className="flex justify-between">
      <span className="text-muted">{k}</span>
      <span className="num">{v}</span>
    </div>
  );
  return (
    <div className="space-y-0.5 border-t border-line p-3 text-[12px]">
      <div className="mb-1 font-semibold">{symbol}</div>
      {row('24h high', fmtPrice(t.high24h, dec))}
      {row('24h low', fmtPrice(t.low24h, dec))}
      {t.markPrice !== undefined && row('Mark', fmtPrice(t.markPrice, dec))}
      {t.bid !== undefined && row('Bid / Ask', `${fmtPrice(t.bid, dec)} / ${fmtPrice(t.ask, dec)}`)}
      {t.oi !== undefined && row('Open interest', fmtCompact(t.oi))}
      {row('Contract value', `${p.contractValue} ${p.underlying}`)}
    </div>
  );
}
