import { Dashboard } from './components/Dashboard';
import Scanner from './components/research/Scanner';
import StrategyLab from './components/research/StrategyLab';
import Journal from './components/research/Journal';
import { useEffect, useState } from 'react';
import { registerCustomIndicator } from './chart/indicators/custom';
import { AlertsPanel } from './components/AlertsPanel';
import { ChartGrid } from './components/ChartGrid';
import { DrawingToolbar } from './components/DrawingToolbar';
import { CustomIndicatorEditor, IndicatorDialog } from './components/IndicatorDialog';
import { ObjectTree } from './components/ObjectTree';
import { SettingsModal } from './components/SettingsModal';
import { SignalsPanel } from './components/SignalsPanel';
import { StatusBar } from './components/StatusBar';
import { Heatmap } from './components/Heatmap';
import { PaperPanel } from './components/PaperPanel';
import { SymbolSearch } from './components/SymbolSearch';
import { Toasts } from './components/Toasts';
import { TopBar } from './components/TopBar';
import { TradingPanel } from './components/TradingPanel';
import { Icon } from './components/ui/Icon';
import { Modal, Spinner } from './components/ui/Modal';
import { useLiveTickers, Watchlist } from './components/Watchlist';
import { api } from './lib/api';
import { stream } from './lib/stream';
import { activeController, controllers, useApp, type RightTab } from './store/app';
import type { Product, Ticker } from './types';

function useBootstrap() {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    let cancelled = false;
    (async () => {
      await useApp.getState().hydrate();
      for (const def of useApp.getState().customIndicators) {
        try {
          registerCustomIndicator(def);
        } catch (e) {
          console.warn('custom indicator failed', def.name, e);
        }
      }
      if (!cancelled) setReady(true);
    })();

    const loadProducts = async (attempt = 0) => {
      try {
        const products = await api.get<Product[]>('/api/market/products');
        const productMap = Object.fromEntries(products.map((p) => [p.symbol, p]));
        useApp.setState({ products, productMap, productsError: null });
      } catch (e) {
        useApp.setState({ productsError: (e as Error).message });
        setTimeout(() => loadProducts(attempt + 1), Math.min(30_000, 2000 * 2 ** attempt));
      }
    };
    const loadTickers = async () => {
      try {
        const list = await api.get<Ticker[]>('/api/market/tickers');
        useApp.setState((s) => ({ tickers: { ...Object.fromEntries(list.map((t) => [t.symbol, t])), ...s.tickers } }));
      } catch {
        /* ignore – live stream fills in */
      }
    };
    void loadProducts();
    void loadTickers();
    void useApp.getState().loadAccounts();
    void useApp.getState().loadAlerts();
    void useApp.getState().loadSignals();
    void useApp.getState().loadNews();
    void useApp.getState().loadPaper();
    void useApp.getState().loadLevels();
    const acctTimer = setInterval(() => void useApp.getState().loadAccounts(), 30_000);
    const newsTimer = setInterval(() => void useApp.getState().loadNews(), 15 * 60_000);
    const offResync = stream.onResync(() => {
      void useApp.getState().loadSignals();
      void useApp.getState().loadLevels();
    });
    const offEvent = stream.onEvent((ev) => {
      const st = useApp.getState();
      if (ev.type === 'levels') useApp.setState({ levels: { ...st.levels, [ev.map.symbol]: ev.map } });
      else if (ev.type === 'paper') {
        void st.loadPaper();
        if (ev.message) st.toast('info', ev.message, 8000);
      } else if (ev.type === 'signalStatus') useApp.setState({ signalStatus: ev.status });
      else if (ev.type === 'news') st.toast('alert', `📰 ${ev.message}`, 15_000);
      else if (ev.type === 'signal') {
        const isNew = !st.signals.some((s) => s.id === ev.signal.id);
        st.upsertSignal(ev.signal);
        const s = ev.signal;
        if (isNew && s.side !== 'none') {
          const text = `AI ${s.symbol} ${s.side.toUpperCase()} (${s.confidence}%) · ${s.setup} · entry ${s.entry} SL ${s.stop} TP ${s.target}`;
          st.toast('alert', text, 15_000);
          if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
            new Notification(`AI signal: ${s.symbol} ${s.side.toUpperCase()}`, { body: `${s.setup}\n${s.reasoning}`, icon: '/kestrel.svg', tag: `signal-${s.id}` });
          }
        }
      }
    });

    const offState = stream.onState((wsState, upstream) => useApp.setState({ wsState, upstream }));
    const offAlert = stream.onAlert((e) => {
      useApp.getState().toast('alert', e.message, 10_000);
      void useApp.getState().loadAlerts();
      if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
        new Notification('Kestrel alert', { body: e.message, icon: '/kestrel.svg', tag: `alert-${e.id}` });
      }
    });
    return () => {
      cancelled = true;
      clearInterval(acctTimer);
      clearInterval(newsTimer);
      offState();
      offAlert();
      offResync();
      offEvent();
    };
  }, []);
  return ready;
}

function useHotkeys() {
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      const typing = el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable;
      const st = useApp.getState();
      if (typing || st.modal || st.textEdit) return;
      const c = activeController();
      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.key.toLowerCase() === 'z' && !e.shiftKey) {
        e.preventDefault();
        c?.undo();
      } else if (mod && (e.key.toLowerCase() === 'y' || (e.key.toLowerCase() === 'z' && e.shiftKey))) {
        e.preventDefault();
        c?.redo();
      } else if (e.key === 'Escape') {
        st.setTool(null);
        c?.cancelDrawing();
        useApp.setState({ contextMenu: null });
      } else if ((e.key === 'Delete' || e.key === 'Backspace') && st.selected) {
        e.preventDefault();
        const sel = st.selected;
        if (!sel.lock) controllers.get(sel.chart)?.removeDrawing(sel.id);
      } else if (e.key === '/' || (mod && e.key.toLowerCase() === 'k')) {
        e.preventDefault();
        st.openModal('symbol');
      } else if (e.altKey && e.key.toLowerCase() === 'r') {
        e.preventDefault();
        c?.resetView();
      } else if (e.altKey && e.key.toLowerCase() === 'i') {
        e.preventDefault();
        st.openModal('indicators');
      } else if (e.altKey && e.key.toLowerCase() === 't') {
        e.preventDefault();
        st.setTool('trend');
      } else if (e.altKey && e.key.toLowerCase() === 'h') {
        e.preventDefault();
        st.setTool('hline');
      } else if (e.altKey && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        st.setTool('fibret');
      }
    };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, []);
}

const TABS: { id: RightTab; icon: string; label: string }[] = [
  { id: 'watchlist', icon: 'list', label: 'Watchlist' },
  { id: 'trade', icon: 'wallet', label: 'Trade' },
  { id: 'alerts', icon: 'bell', label: 'Alerts' },
  { id: 'objects', icon: 'layers', label: 'Objects' },
  { id: 'signals', icon: 'sparkle', label: 'AI signals (Claude)' },
  { id: 'paper', icon: 'flask', label: 'Paper trading' },
];

function RightPanel() {
  const tab = useApp((s) => s.prefs.rightTab);
  const open = useApp((s) => s.prefs.rightOpen);
  const activeAlerts = useApp((s) => s.alerts.filter((a) => a.active).length);
  const openSignals = useApp((s) => s.signals.filter((x) => x.status === 'open').length);
  const aiRunning = useApp((s) => Boolean(s.signalStatus?.running));
  const setPrefs = useApp((s) => s.setPrefs);
  return (
    <div className="flex shrink-0 border-l border-line bg-panel">
      {open && (
        // phones: the panel floats over the screen (tap the dimmed area or the tab again to close)
        <div className="fixed inset-0 z-30 bg-black/60 md:hidden" onClick={() => setPrefs({ rightOpen: false })} />
      )}
      {open && (
        <div className="fixed bottom-0 right-11 top-0 z-40 w-[min(340px,calc(100vw-44px))] min-w-0 overflow-hidden border-l border-line bg-panel md:static md:z-auto md:w-[300px] md:border-l-0 xl:w-[320px]">
          <div key={tab} className="fx-panel-in h-full">
          {tab === 'watchlist' && <Watchlist />}
          {tab === 'trade' && <TradingPanel />}
          {tab === 'alerts' && <AlertsPanel />}
          {tab === 'objects' && <ObjectTree />}
          {tab === 'signals' && <SignalsPanel />}
          {tab === 'paper' && <PaperPanel />}
          </div>
        </div>
      )}
      <div className="flex w-11 flex-col items-center gap-1 border-l border-line py-1.5">
        {TABS.map((t) => (
          <button
            key={t.id}
            className={`icon-btn fx-tab relative ${open && tab === t.id ? 'icon-btn-active' : ''}`}
            title={t.label}
            onClick={() => setPrefs(open && tab === t.id ? { rightOpen: false } : { rightTab: t.id, rightOpen: true })}
          >
            <Icon name={t.icon} />
            {t.id === 'alerts' && activeAlerts > 0 && (
              <span className="absolute -right-0.5 -top-0.5 rounded-full bg-accent px-1 text-[9px] font-bold text-black">{activeAlerts}</span>
            )}
            {t.id === 'signals' && openSignals > 0 && (
              <span className="absolute -right-0.5 -top-0.5 rounded-full bg-sky-400 px-1 text-[9px] font-bold text-black">{openSignals}</span>
            )}
            {t.id === 'signals' && aiRunning && <span className="absolute bottom-0.5 right-0.5 h-1.5 w-1.5 animate-pulse rounded-full bg-sky-400" />}
          </button>
        ))}
      </div>
    </div>
  );
}

function Shortcuts() {
  const rows: [string, string][] = [
    ['/ or Ctrl+K', 'Symbol search'],
    ['Ctrl+Z / Ctrl+Y', 'Undo / redo drawings'],
    ['Esc', 'Cancel drawing / cursor mode'],
    ['Delete', 'Delete selected drawing'],
    ['Alt+T / Alt+H / Alt+F', 'Trend line / horizontal line / fib retracement'],
    ['Alt+I', 'Indicators'],
    ['Alt+R', 'Reset view (auto-fit)'],
    ['Mouse wheel / drag', 'Zoom / pan · drag the price axis to scale'],
    ['Right-click drawing', 'Context menu (lock, clone, alert, delete)'],
    ['Double-click', 'Finish a path (polyline)'],
  ];
  return (
    <Modal title="Keyboard shortcuts" onClose={() => useApp.setState({ modal: null })} width="max-w-md">
      <div className="space-y-1.5">
        {rows.map(([k, v]) => (
          <div key={k} className="flex justify-between gap-4 text-[13px]">
            <span className="kbd py-0.5 text-[11px]">{k}</span>
            <span className="text-muted">{v}</span>
          </div>
        ))}
      </div>
    </Modal>
  );
}

export default function App() {
  const ready = useBootstrap();
  useHotkeys();
  useLiveTickers();
  const theme = useApp((s) => s.prefs.theme);
  const mainView = useApp((s) => s.prefs.mainView);
  const modal = useApp((s) => s.modal);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark');
  }, [theme]);

  if (!ready) {
    return (
      <div className="fx-splash flex h-full flex-col items-center justify-center gap-6 text-muted">
        <div className="fx-float relative h-28 w-28">
          <span className="fx-orbit" />
          <span className="fx-orbit fx-orbit-2" />
          <span className="fx-orbit fx-orbit-3" />
          <img src="/kestrel.svg" alt="" className="absolute inset-0 m-auto h-11 w-11 drop-shadow-[0_0_14px_rgba(245,158,11,0.8)]" />
        </div>
        <div className="fx-brand text-[26px] font-bold tracking-tight">Kestrel.</div>
        <div className="flex flex-col items-center gap-2">
          <span className="flex items-center gap-2 text-[13px]">
            <Spinner size={14} /> Starting Kestrel…
          </span>
          <span className="fx-loadbar h-[2px] w-48 rounded-full" />
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col">
      <TopBar />
      <div className="flex min-h-0 flex-1">
        {(mainView === 'chart' || mainView === 'split') && (
          <div className="hidden md:flex">
            <DrawingToolbar />
          </div>
        )}
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          {(mainView === 'chart' || mainView === 'split') && <ChartGrid />}
          {mainView === 'desk' && <Dashboard />}
          {mainView === 'scan' && <Scanner />}
          {mainView === 'lab' && <StrategyLab />}
          {mainView === 'journal' && <Journal />}
          {(mainView === 'heatmap' || mainView === 'depthmap' || mainView === 'split') && (
            <div className={`fx-fade ${mainView === 'split' ? 'h-1/2 min-h-0 shrink-0 border-t border-line' : 'min-h-0 flex-1'}`}>
              <Heatmap key={mainView === 'depthmap' ? 'depth' : 'classic'} variant={mainView === 'depthmap' ? 'depth' : 'classic'} />
            </div>
          )}
        </div>
        <RightPanel />
      </div>
      <StatusBar />
      {modal === 'settings' && <SettingsModal />}
      {modal === 'symbol' && <SymbolSearch />}
      {modal === 'indicators' && <IndicatorDialog />}
      {modal === 'customIndicator' && <CustomIndicatorEditor />}
      {modal === 'shortcuts' && <Shortcuts />}
      <Toasts />
    </div>
  );
}
