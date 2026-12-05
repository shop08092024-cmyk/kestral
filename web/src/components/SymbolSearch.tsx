import { useMemo, useState } from 'react';
import { decimalsFromTick, fmtPct, fmtPrice } from '../lib/format';
import { fuzzyFilter } from '../lib/fuzzy';
import { useApp } from '../store/app';
import type { ContractKind, Product } from '../types';
import { Modal } from './ui/Modal';

const FILTERS: { id: string; label: string; kinds: ContractKind[] | null }[] = [
  { id: 'all', label: 'All', kinds: null },
  { id: 'perp', label: 'Perpetuals', kinds: ['perpetual'] },
  { id: 'fut', label: 'Futures', kinds: ['future'] },
  { id: 'opt', label: 'Options', kinds: ['call_option', 'put_option', 'option'] },
  { id: 'spot', label: 'Spot', kinds: ['spot'] },
];

const KIND_LABEL: Record<ContractKind, string> = {
  perpetual: 'PERP',
  future: 'FUT',
  call_option: 'CALL',
  put_option: 'PUT',
  option: 'OPT',
  spot: 'SPOT',
  other: 'OTHER',
};

export function SymbolSearch() {
  const products = useApp((s) => s.products);
  const tickers = useApp((s) => s.tickers);
  const target = useApp((s) => s.symbolTarget);
  const productsError = useApp((s) => s.productsError);
  const [q, setQ] = useState('');
  const [filter, setFilter] = useState('all');
  const [cursor, setCursor] = useState(0);
  const close = () => useApp.setState({ modal: null });

  const results = useMemo(() => {
    const kinds = FILTERS.find((f) => f.id === filter)?.kinds;
    const pool = kinds ? products.filter((p) => kinds.includes(p.kind)) : products;
    // perpetuals first when there's no query
    const sorted = q ? pool : [...pool].sort((a, b) => Number(b.kind === 'perpetual') - Number(a.kind === 'perpetual') || (tickers[b.symbol]?.turnover24h ?? 0) - (tickers[a.symbol]?.turnover24h ?? 0));
    return fuzzyFilter(sorted, q, [(p) => p.symbol, (p) => p.description, (p) => p.underlying], 120);
  }, [products, q, filter, tickers]);

  const choose = (p: Product) => {
    const st = useApp.getState();
    if (target === 'watchlist') {
      if (!st.watchlist.includes(p.symbol)) st.setWatchlist([...st.watchlist, p.symbol]);
      st.toast('success', `${p.symbol} added to watchlist`, 2000);
    } else {
      st.updateChart(st.layout.active, { symbol: p.symbol });
    }
    close();
  };

  return (
    <Modal title={target === 'watchlist' ? 'Add to watchlist' : 'Symbol search'} onClose={close} width="max-w-2xl">
      <input
        autoFocus
        className="input mb-3 py-2 text-[14px]"
        placeholder="Search e.g. btc, eth perp, xaut, C-BTC…"
        value={q}
        onChange={(e) => {
          setQ(e.target.value);
          setCursor(0);
        }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            setCursor((c) => Math.min(c + 1, results.length - 1));
          } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            setCursor((c) => Math.max(c - 1, 0));
          } else if (e.key === 'Enter' && results[cursor]) choose(results[cursor]);
        }}
      />
      <div className="mb-2 flex gap-1">
        {FILTERS.map((f) => (
          <button key={f.id} className={`rounded-full px-3 py-1 text-[12px] ${filter === f.id ? 'bg-accent text-black' : 'bg-panel2 text-muted hover:text-fg'}`} onClick={() => setFilter(f.id)}>
            {f.label}
          </button>
        ))}
        <span className="ml-auto self-center text-[11px] text-muted">{products.length} instruments</span>
      </div>
      {productsError && <div className="mb-2 rounded bg-down/10 p-2 text-[12px] text-down">Product list failed to load: {productsError}</div>}
      <div className="max-h-[50vh] overflow-y-auto">
        {results.map((p, i) => {
          const t = tickers[p.symbol];
          const dec = decimalsFromTick(p.tickSize);
          return (
            <button
              key={p.symbol}
              className={`flex w-full items-center gap-3 rounded px-2 py-1.5 text-left ${i === cursor ? 'bg-panel2' : 'hover:bg-panel2'}`}
              onMouseEnter={() => setCursor(i)}
              onClick={() => choose(p)}
            >
              <span className="w-12 shrink-0 rounded bg-panel2 px-1 py-0.5 text-center text-[10px] font-semibold text-muted">{KIND_LABEL[p.kind]}</span>
              <span className="w-44 shrink-0 truncate font-semibold">{p.symbol}</span>
              <span className="flex-1 truncate text-[12px] text-muted">{p.description}</span>
              {t && (
                <span className="num w-36 shrink-0 text-right text-[12px]">
                  {fmtPrice(t.last, dec)} <span className={t.changePct24h >= 0 ? 'text-up' : 'text-down'}>{fmtPct(t.changePct24h)}</span>
                </span>
              )}
            </button>
          );
        })}
        {!results.length && <div className="py-8 text-center text-muted">{products.length ? 'No matches' : 'Loading instruments…'}</div>}
      </div>
    </Modal>
  );
}
