import { create } from 'zustand';
import { DEFAULT_SMC, type SmcOptions } from '../chart/smc';
import type { ChartController, MagnetMode, SelectedDrawing } from '../chart/ChartController';
import { api } from '../lib/api';
import type { UpstreamState, WsState } from '../lib/stream';
import type {
  Account,
  AccountStatus,
  Alert,
  AlertEvent,
  ChartConfig,
  CustomIndicatorDef,
  DrawingData,
  LayoutMode,
  AutoTradeSettings,
  MarketMap,
  NewsEvent,
  PaperState,
  Product,
  Signal,
  SignalStatus,
  Ticker,
} from '../types';

export type RightTab = 'watchlist' | 'trade' | 'alerts' | 'objects' | 'signals' | 'paper';
export type MainView = 'chart' | 'heatmap' | 'depthmap' | 'split' | 'desk' | 'scan' | 'lab' | 'journal';

export interface LayoutState {
  mode: LayoutMode;
  charts: ChartConfig[];
  active: number;
  syncCrosshair: boolean;
  syncSymbol: boolean;
  syncInterval: boolean;
}

export const DEFAULT_CHART: ChartConfig = {
  symbol: 'BTCUSD',
  tf: '15m',
  chartType: 'candle',
  scale: 'normal',
  indicators: [{ name: 'K_VOL', params: [20], overlay: false }],
};

const DEFAULT_LAYOUT: LayoutState = {
  mode: '1',
  charts: [
    DEFAULT_CHART,
    { ...DEFAULT_CHART, symbol: 'ETHUSD', indicators: [] },
    { ...DEFAULT_CHART, symbol: 'XAUTUSD', indicators: [] },
    { ...DEFAULT_CHART, symbol: 'PAXGUSD', indicators: [] },
  ],
  active: 0,
  syncCrosshair: true,
  syncSymbol: false,
  syncInterval: false,
};

const DEFAULT_WATCHLIST = ['BTCUSD', 'ETHUSD', 'XAUTUSD', 'PAXGUSD', 'SOLUSD', 'XRPUSD'];

export interface Prefs {
  theme: 'dark' | 'light';
  mainView: MainView;
  showLevels: boolean;
  smc: SmcOptions;
  rightTab: RightTab;
  rightOpen: boolean;
  magnet: MagnetMode;
  stayInDrawMode: boolean;
  drawColor: string;
  customTimeframes: string[];
}

const DEFAULT_PREFS: Prefs = {
  theme: 'dark',
  mainView: 'chart',
  showLevels: true,
  smc: DEFAULT_SMC,
  rightTab: 'watchlist',
  rightOpen: true,
  magnet: 'normal',
  stayInDrawMode: false,
  drawColor: '#38bdf8',
  customTimeframes: ['10m', '45m', '3h', '12h'],
};

/** Live chart controllers by chart slot index (not part of React state). */
export const controllers = new Map<number, ChartController>();

export interface Toast {
  id: number;
  kind: 'info' | 'success' | 'error' | 'alert';
  text: string;
}

interface AppState {
  hydrated: boolean;
  prefs: Prefs;
  layout: LayoutState;
  watchlist: string[];
  customIndicators: CustomIndicatorDef[];

  products: Product[];
  productMap: Record<string, Product>;
  productsError: string | null;
  tickers: Record<string, Ticker>;

  wsState: WsState;
  upstream: UpstreamState;
  accounts: Account[];
  activeAccount: Account | null;
  accountStatus: AccountStatus;

  alerts: Alert[];
  alertEvents: AlertEvent[];

  /** AI signals (newest first), engine status and USD news from Forex Factory */
  signals: Signal[];
  signalStatus: SignalStatus | null;
  news: NewsEvent[];
  newsInfo: { fetchedAt: number; lastError: string | null } | null;

  paper: PaperState | null;
  /** hourly AI levels by symbol */
  levels: Record<string, MarketMap>;
  autoTrade: AutoTradeSettings | null;
  /** prefill for the paper ticket (from an AI signal) */
  paperDraft: { symbol: string; sl: number | null; tp: number } | null;

  tool: string | null; // tool id
  selected: (SelectedDrawing & { chart: number }) | null;
  drawings: Record<number, DrawingData[]>;
  history: Record<number, { undo: boolean; redo: boolean }>;

  modal: null | 'settings' | 'symbol' | 'indicators' | 'customIndicator' | 'shortcuts';
  /** text editing for text / callout / note drawings */
  textEdit: { chart: number; id: string; text: string } | null;
  contextMenu: { chart: number; id: string; x: number; y: number } | null;
  /** prefill for the alert form (from chart context menu / drawings) */
  alertDraft: Partial<Alert> | null;
  /** prefill for order ticket (from position tool) */
  orderDraft: { symbol: string; side: 'buy' | 'sell'; limitPrice?: number; stopPrice?: number; size?: number; reduceOnly?: boolean } | null;
  symbolTarget: 'chart' | 'watchlist';
  toasts: Toast[];

  hydrate: () => Promise<void>;
  setPrefs: (p: Partial<Prefs>) => void;
  setLayout: (p: Partial<LayoutState>) => void;
  updateChart: (index: number, p: Partial<ChartConfig>) => void;
  setWatchlist: (w: string[]) => void;
  setCustomIndicators: (c: CustomIndicatorDef[]) => void;
  setTool: (t: string | null) => void;
  openModal: (m: AppState['modal'], target?: AppState['symbolTarget']) => void;
  toast: (kind: Toast['kind'], text: string, ms?: number) => void;
  loadAccounts: () => Promise<void>;
  loadAlerts: () => Promise<void>;
  loadSignals: () => Promise<void>;
  loadNews: () => Promise<void>;
  upsertSignal: (s: Signal) => void;
  loadPaper: () => Promise<void>;
  loadLevels: () => Promise<void>;
}

let saveTimers: Record<string, number> = {};
function persist(key: string, value: unknown) {
  if (saveTimers[key]) clearTimeout(saveTimers[key]);
  saveTimers[key] = window.setTimeout(() => {
    void api.put(`/api/storage/kv/${key}`, { value }).catch((e) => console.warn('persist failed', key, e));
  }, 500);
}

let toastId = 1;

export const useApp = create<AppState>((set, get) => ({
  hydrated: false,
  prefs: DEFAULT_PREFS,
  layout: DEFAULT_LAYOUT,
  watchlist: DEFAULT_WATCHLIST,
  customIndicators: [],
  products: [],
  productMap: {},
  productsError: null,
  tickers: {},
  wsState: 'connecting',
  upstream: 'connecting',
  accounts: [],
  activeAccount: null,
  accountStatus: { status: 'checking', message: 'Checking…', checkedAt: 0 },
  alerts: [],
  alertEvents: [],
  signals: [],
  signalStatus: null,
  news: [],
  newsInfo: null,
  paper: null,
  levels: {},
  autoTrade: null,
  paperDraft: null,
  tool: null,
  selected: null,
  drawings: {},
  history: {},
  modal: null,
  symbolTarget: 'chart',
  toasts: [],
  textEdit: null,
  contextMenu: null,
  alertDraft: null,
  orderDraft: null,

  hydrate: async () => {
    const get_ = <T>(key: string) => api.get<{ value: T | null }>(`/api/storage/kv/${key}`).then((r) => r.value).catch(() => null);
    const [layout, watchlist, prefs, customIndicators] = await Promise.all([
      get_<LayoutState>('layout'),
      get_<string[]>('watchlist'),
      get_<Prefs>('prefs'),
      get_<CustomIndicatorDef[]>('customIndicators'),
    ]);
    const mergedLayout: LayoutState = layout ? { ...DEFAULT_LAYOUT, ...layout } : DEFAULT_LAYOUT;
    while (mergedLayout.charts.length < 4) mergedLayout.charts.push({ ...DEFAULT_CHART, indicators: [] });
    set({
      layout: mergedLayout,
      watchlist: watchlist ?? DEFAULT_WATCHLIST,
      prefs: { ...DEFAULT_PREFS, ...(prefs ?? {}) },
      customIndicators: customIndicators ?? [],
      hydrated: true,
    });
  },

  setPrefs: (p) => {
    const prefs = { ...get().prefs, ...p };
    set({ prefs });
    persist('prefs', prefs);
  },

  setLayout: (p) => {
    const layout = { ...get().layout, ...p };
    set({ layout });
    persist('layout', layout);
  },

  updateChart: (index, p) => {
    const { layout } = get();
    const visible = layout.mode === '1' ? 1 : layout.mode === '4' ? 4 : 2;
    const charts = layout.charts.map((c, i) => {
      if (i === index) return { ...c, ...p };
      // synced symbol / interval propagate to the other visible charts
      if (i < visible) {
        const extra: Partial<ChartConfig> = {};
        if (layout.syncSymbol && p.symbol) extra.symbol = p.symbol;
        if (layout.syncInterval && p.tf) extra.tf = p.tf;
        return { ...c, ...extra };
      }
      return c;
    });
    const next = { ...layout, charts };
    set({ layout: next });
    persist('layout', next);
  },

  setWatchlist: (w) => {
    set({ watchlist: w });
    persist('watchlist', w);
  },

  setCustomIndicators: (c) => {
    set({ customIndicators: c });
    persist('customIndicators', c);
  },

  setTool: (t) => set({ tool: t }),

  openModal: (m, target = 'chart') => set({ modal: m, symbolTarget: target }),

  toast: (kind, text, ms = 4000) => {
    const id = toastId++;
    set({ toasts: [...get().toasts, { id, kind, text }] });
    window.setTimeout(() => set({ toasts: get().toasts.filter((t) => t.id !== id) }), ms);
  },

  loadAccounts: async () => {
    try {
      const [accounts, st] = await Promise.all([
        api.get<Account[]>('/api/accounts'),
        api.get<{ account: Account | null; status: AccountStatus }>('/api/accounts/status'),
      ]);
      set({ accounts, activeAccount: st.account, accountStatus: st.status });
    } catch (e) {
      set({ accountStatus: { status: 'offline', message: (e as Error).message, checkedAt: Date.now() } });
    }
  },

  loadAlerts: async () => {
    try {
      const [alerts, alertEvents] = await Promise.all([api.get<Alert[]>('/api/alerts'), api.get<AlertEvent[]>('/api/alerts/events')]);
      set({ alerts, alertEvents });
    } catch {
      /* backend offline – keep previous */
    }
  },

  loadSignals: async () => {
    try {
      const [signals, signalStatus] = await Promise.all([api.get<Signal[]>('/api/signals?limit=300'), api.get<SignalStatus>('/api/signals/status')]);
      set({ signals, signalStatus });
    } catch {
      /* keep previous */
    }
  },

  loadNews: async () => {
    try {
      const r = await api.get<{ events: NewsEvent[]; fetchedAt: number; lastError: string | null }>('/api/signals/news');
      set({ news: r.events, newsInfo: { fetchedAt: r.fetchedAt, lastError: r.lastError } });
    } catch {
      /* keep previous */
    }
  },

  loadPaper: async () => {
    try {
      set({ paper: await api.get<PaperState>('/api/paper') });
    } catch {
      /* keep previous */
    }
  },

  loadLevels: async () => {
    try {
      const [maps, autoTrade] = await Promise.all([api.get<MarketMap[]>('/api/signals/levels'), api.get<AutoTradeSettings>('/api/signals/autotrade')]);
      set({ levels: Object.fromEntries(maps.map((m) => [m.symbol, m])), autoTrade });
    } catch {
      /* keep previous */
    }
  },

  upsertSignal: (s) => {
    const rest = get().signals.filter((x) => x.id !== s.id && !(x.symbol === s.symbol && x.tf === s.tf && x.barTime === s.barTime));
    set({ signals: [s, ...rest].sort((a, b) => b.barTime - a.barTime || b.id - a.id) });
  },
}));

export const visibleCount = (mode: LayoutMode) => (mode === '1' ? 1 : mode === '4' ? 4 : 2);

export function activeController(): ChartController | undefined {
  return controllers.get(useApp.getState().layout.active);
}
