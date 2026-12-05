import { useEffect, useRef, useState } from 'react';
import { normalizeTf, PRESET_TIMEFRAMES, tfLabel } from '../lib/timeframe';
import { activeController, useApp } from '../store/app';
import type { ChartType, LayoutMode, ScaleMode } from '../types';
import { Icon } from './ui/Icon';

const CHART_TYPES: { id: ChartType; label: string }[] = [
  { id: 'candle', label: 'Candles' },
  { id: 'hollow', label: 'Hollow candles' },
  { id: 'heikin', label: 'Heikin Ashi' },
  { id: 'bar', label: 'Bars (OHLC)' },
  { id: 'line', label: 'Line' },
  { id: 'area', label: 'Area' },
];

const LAYOUTS: { id: LayoutMode; icon: string; label: string }[] = [
  { id: '1', icon: 'layout1', label: 'Single chart' },
  { id: '2h', icon: 'layout2h', label: '2 charts side by side' },
  { id: '2v', icon: 'layout2v', label: '2 charts stacked' },
  { id: '4', icon: 'layout4', label: '4 charts' },
];

function Dropdown({ label, children, title }: { label: React.ReactNode; children: (close: () => void) => React.ReactNode; title?: string }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const h = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    window.addEventListener('mousedown', h);
    return () => window.removeEventListener('mousedown', h);
  }, [open]);
  return (
    <div ref={ref} className="relative">
      <button className="btn-ghost h-8 px-2" title={title} onClick={() => setOpen((v) => !v)}>
        {label}
        <Icon name="chevronDown" size={14} className="text-muted" />
      </button>
      {open && <div className="card fx-modal absolute left-0 top-9 z-40 min-w-[180px] py-1 shadow-xl">{children(() => setOpen(false))}</div>}
    </div>
  );
}

function TimeframeBar() {
  const active = useApp((s) => s.layout.active);
  const cfg = useApp((s) => s.layout.charts[active]);
  const custom = useApp((s) => s.prefs.customTimeframes);
  const [input, setInput] = useState('');
  const [err, setErr] = useState(false);
  const setTf = (tf: string) => useApp.getState().updateChart(active, { tf });
  const quick = ['1m', '5m', '15m', '1h', '4h', '1d'];
  const inQuick = quick.includes(cfg.tf);

  return (
    <div className="flex items-center">
      {quick.map((tf) => (
        <button key={tf} className={`btn-ghost h-8 px-2 ${cfg.tf === tf ? 'text-accent' : 'text-fg/80'}`} onClick={() => setTf(tf)}>
          {tfLabel(tf)}
        </button>
      ))}
      <Dropdown label={<span className={!inQuick ? 'text-accent' : ''}>{!inQuick ? tfLabel(cfg.tf) : ''}</span>} title="More timeframes">
        {(close) => (
          <div className="w-56">
            <div className="px-3 pb-1 pt-1.5 text-[11px] font-semibold uppercase tracking-wide text-muted">Timeframes</div>
            <div className="grid grid-cols-4 gap-1 px-2">
              {[...PRESET_TIMEFRAMES, ...custom].map((tf) => (
                <button
                  key={tf}
                  className={`rounded px-1 py-1 text-[12px] hover:bg-panel2 ${cfg.tf === tf ? 'bg-accent/15 text-accent' : ''}`}
                  onClick={() => {
                    setTf(tf);
                    close();
                  }}
                >
                  {tfLabel(tf)}
                </button>
              ))}
            </div>
            <form
              className="mt-2 flex gap-1 border-t border-line px-2 pt-2"
              onSubmit={(e) => {
                e.preventDefault();
                const tf = normalizeTf(input);
                if (!tf) return setErr(true);
                const prefs = useApp.getState().prefs;
                if (!PRESET_TIMEFRAMES.includes(tf) && !prefs.customTimeframes.includes(tf))
                  useApp.getState().setPrefs({ customTimeframes: [...prefs.customTimeframes, tf] });
                setTf(tf);
                setInput('');
                setErr(false);
                close();
              }}
            >
              <input
                className={`input py-1 ${err ? 'border-down' : ''}`}
                placeholder="Custom: 7m, 90m, 3h, 2D"
                value={input}
                onChange={(e) => {
                  setInput(e.target.value);
                  setErr(false);
                }}
              />
              <button className="btn-outline px-2 py-1" type="submit">
                Add
              </button>
            </form>
            <p className="px-3 pb-2 pt-1 text-[11px] text-muted">Custom timeframes are built from the closest exchange resolution.</p>
          </div>
        )}
      </Dropdown>
    </div>
  );
}

function StatusBadges() {
  const ws = useApp((s) => s.wsState);
  const upstream = useApp((s) => s.upstream);
  const st = useApp((s) => s.accountStatus);
  const acct = useApp((s) => s.activeAccount);
  const feedOk = ws === 'open' && upstream === 'connected';
  const feed = ws !== 'open' ? 'Backend offline' : upstream === 'connected' ? 'Live' : upstream === 'connecting' ? 'Connecting' : 'Feed reconnecting';
  const acctMap = {
    connected: ['bg-up', 'Connected'],
    invalid: ['bg-down', 'Invalid keys'],
    offline: ['bg-amber-500', 'Offline'],
    checking: ['bg-slate-400 animate-pulse', 'Checking'],
    none: ['bg-slate-500', 'No account'],
  } as const;
  const [dot, text] = acctMap[st.status];
  return (
    <div className="flex items-center gap-1">
      <div className="flex items-center gap-1.5 rounded-md px-2 py-1 text-[12px]" title={`Market data: ${feed}`}>
        <span className={`h-2 w-2 rounded-full ${feedOk ? 'fx-ping bg-up text-up' : ws === 'open' ? 'animate-pulse bg-amber-500' : 'bg-down'}`} />
        <span className="hidden text-muted lg:inline">{feed}</span>
      </div>
      <button
        className="flex items-center gap-1.5 rounded-md px-2 py-1 text-[12px] hover:bg-panel2"
        title={`${acct ? acct.label + ': ' : ''}${st.message}`}
        onClick={() => useApp.getState().openModal('settings')}
      >
        <span className={`h-2 w-2 rounded-full ${dot}`} />
        <span>{acct ? `${acct.label} · ${text}` : 'Connect exchange'}</span>
      </button>
    </div>
  );
}

export function TopBar() {
  const active = useApp((s) => s.layout.active);
  const layout = useApp((s) => s.layout);
  const cfg = layout.charts[active];
  const theme = useApp((s) => s.prefs.theme);
  const mainView = useApp((s) => s.prefs.mainView);
  const smc = useApp((s) => s.prefs.smc);
  const rightOpen = useApp((s) => s.prefs.rightOpen);
  const { updateChart, setLayout, setPrefs, openModal } = useApp.getState();

  return (
    <header className="fx-topbar relative flex min-h-11 shrink-0 flex-wrap items-center gap-1 border-b border-line bg-panel px-2 py-1 md:h-11 md:flex-nowrap md:py-0">
      <div className="mr-2 flex items-center gap-2 pl-1">
        <img src="/kestrel.svg" alt="" className="fx-logo h-6 w-6" />
        <span className="fx-brand hidden text-[14px] font-bold tracking-tight sm:inline">
          Kestrel<span className="text-accent">.</span>
        </span>
      </div>
      <button className="btn-outline h-8 min-w-[110px] justify-start px-2" onClick={() => openModal('symbol')} title="Symbol search (/)">
        <Icon name="search" size={15} className="text-muted" />
        <span className="font-semibold">{cfg.symbol}</span>
      </button>
      <div className="mx-1 h-5 w-px bg-line" />
      <TimeframeBar />
      <div className="mx-1 h-5 w-px bg-line" />
      <Dropdown label={CHART_TYPES.find((c) => c.id === cfg.chartType)?.label ?? 'Candles'} title="Chart type">
        {(close) =>
          CHART_TYPES.map((t) => (
            <button
              key={t.id}
              className={`block w-full px-3 py-1.5 text-left text-[13px] hover:bg-panel2 ${cfg.chartType === t.id ? 'text-accent' : ''}`}
              onClick={() => {
                updateChart(active, { chartType: t.id });
                close();
              }}
            >
              {t.label}
            </button>
          ))
        }
      </Dropdown>
      <Dropdown label={{ normal: 'Linear', log: 'Log', percentage: '%' }[cfg.scale]} title="Price scale">
        {(close) =>
          (['normal', 'log', 'percentage'] as ScaleMode[]).map((s) => (
            <button
              key={s}
              className={`block w-full px-3 py-1.5 text-left text-[13px] hover:bg-panel2 ${cfg.scale === s ? 'text-accent' : ''}`}
              onClick={() => {
                updateChart(active, { scale: s });
                close();
              }}
            >
              {{ normal: 'Linear scale', log: 'Logarithmic scale', percentage: 'Percent scale' }[s]}
            </button>
          ))
        }
      </Dropdown>
      <Dropdown label={<span className={smc.enabled ? 'font-semibold text-accent' : 'text-muted'}>SMC</span>} title="Smart Money Concepts">
        {() => (
          <div className="w-60 space-y-1 px-3 py-2 text-[13px]">
            {(
              [
                ['enabled', 'Smart Money Concepts'],
                ['structure', 'Structure (BOS / CHoCH)'],
                ['orderBlocks', 'Order blocks'],
                ['fvg', 'Fair value gaps'],
                ['liquidity', 'Liquidity (EQH / EQL, sweeps)'],
                ['premiumDiscount', 'Premium / discount range'],
              ] as const
            ).map(([k, label]) => (
              <label key={k} className={`flex cursor-pointer items-center gap-2 ${k === 'enabled' ? 'border-b border-line pb-1.5 font-semibold' : smc.enabled ? '' : 'opacity-50'}`}>
                <input type="checkbox" className="accent-amber-500" checked={smc[k]} onChange={(e) => setPrefs({ smc: { ...smc, [k]: e.target.checked } })} />
                {label}
              </label>
            ))}
            <label className="block border-t border-line pt-1.5">
              <span className="label">Update automatically</span>
              <select className="input py-1" value={smc.refreshMinutes} onChange={(e) => setPrefs({ smc: { ...smc, refreshMinutes: Number(e.target.value) } })}>
                <option value={0}>After every closed candle</option>
                <option value={5}>Every 5 minutes</option>
                <option value={15}>Every 15 minutes</option>
                <option value={60}>Every 1 hour</option>
              </select>
            </label>
          </div>
        )}
      </Dropdown>
      <button className="btn-ghost h-8 px-2" onClick={() => openModal('indicators')} title="Indicators">
        <Icon name="indicator" size={16} />
        <span className="hidden md:inline">Indicators</span>
      </button>
      <div className="mx-1 h-5 w-px bg-line" />
      <button className="icon-btn" title="Zoom in" onClick={() => activeController()?.zoom(1.25)}>
        <Icon name="zoomIn" />
      </button>
      <button className="icon-btn" title="Zoom out" onClick={() => activeController()?.zoom(0.8)}>
        <Icon name="zoomOut" />
      </button>
      <button className="icon-btn" title="Reset view / auto-fit (Alt+R)" onClick={() => activeController()?.resetView()}>
        <Icon name="fit" />
      </button>
      <div className="mx-1 h-5 w-px bg-line" />
      {LAYOUTS.map((l) => (
        <button key={l.id} className={`icon-btn ${layout.mode === l.id ? 'icon-btn-active' : ''}`} title={l.label} onClick={() => setLayout({ mode: l.id, active: 0 })}>
          <Icon name={l.icon} />
        </button>
      ))}
      {layout.mode !== '1' && (
        <Dropdown label={<Icon name="link" size={16} />} title="Sync charts">
          {() => (
            <div className="space-y-1 px-3 py-2 text-[13px]">
              {(
                [
                  ['syncCrosshair', 'Sync crosshair'],
                  ['syncSymbol', 'Sync symbol'],
                  ['syncInterval', 'Sync timeframe'],
                ] as const
              ).map(([k, label]) => (
                <label key={k} className="flex cursor-pointer items-center gap-2">
                  <input type="checkbox" className="accent-amber-500" checked={layout[k]} onChange={(e) => setLayout({ [k]: e.target.checked })} />
                  {label}
                </label>
              ))}
            </div>
          )}
        </Dropdown>
      )}
      <div className="mx-1 h-5 w-px bg-line" />
      <div className="no-scrollbar flex max-w-full shrink-0 overflow-x-auto rounded-md border border-line text-[12px] max-md:order-last max-md:w-full">
        {(['scan', 'chart', 'heatmap', 'depthmap', 'split', 'desk', 'lab', 'journal'] as const).map((v) => (
          <button
            key={v}
            className={`whitespace-nowrap px-2 py-1 capitalize ${mainView === v ? 'bg-accent/15 text-accent' : 'text-muted hover:text-fg'}`}
            title={v === 'scan' ? 'Opportunity scanner: markets ranked by structure, regime, zones and liquidity' : v === 'lab' ? 'Strategy lab: walk-forward backtests with costs' : v === 'journal' ? 'Trade journal with reviews of every closed paper trade' : v === 'desk' ? 'Performance dashboard: equity, edge, risk and the AI decision log' : v === 'depthmap' ? 'Depth map with order book and volume columns' : v === 'heatmap' ? 'Order-flow heatmap (XAUTUSD, ETHUSD)' : v === 'split' ? 'Chart and heatmap' : 'Candle chart'}
            onClick={() => setPrefs({ mainView: v })}
          >
            {v === 'depthmap' ? 'Depth Map' : v === 'desk' ? 'Dashboard' : v === 'scan' ? 'Scanner' : v}
          </button>
        ))}
      </div>
      <div className="flex-1" />
      <StatusBadges />
      <button className="icon-btn" title="Keyboard shortcuts" onClick={() => openModal('shortcuts')}>
        <Icon name="keyboard" />
      </button>
      <button className="icon-btn" title="Toggle theme" onClick={() => setPrefs({ theme: theme === 'dark' ? 'light' : 'dark' })}>
        <Icon name={theme === 'dark' ? 'sun' : 'moon'} />
      </button>
      <button className="icon-btn" title="Settings / Connect exchange" onClick={() => openModal('settings')}>
        <Icon name="settings" />
      </button>
      <button className={`icon-btn ${rightOpen ? 'icon-btn-active' : ''}`} title="Toggle right panel" onClick={() => setPrefs({ rightOpen: !rightOpen })}>
        <Icon name="panelRight" />
      </button>
    </header>
  );
}
