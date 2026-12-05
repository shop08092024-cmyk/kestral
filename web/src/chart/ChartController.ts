import {
  ActionType,
  dispose,
  init,
  type Chart,
  type Crosshair,
  type KLineData,
  type OverlayCreate,
  type OverlayEvent,
} from 'klinecharts';
import { api, qs } from '../lib/api';
import { decimalsFromTick } from '../lib/format';
import { stream } from '../lib/stream';
import { initialBars, tfToMs } from '../lib/timeframe';
import type { Alert, Candle, Level, ChartType, DrawingData, IndicatorConfig, Product, ScaleMode, Signal } from '../types';
import { haBar, toHeikinAshi } from './heikinAshi';
import { MAX_COPIES, metaFor, oiStore } from './indicators';
import { CUSTOM_PREFIX } from './indicators/custom';
import { registerAll } from './register';
import { chartStyles, DOWN, UP } from './theme';
import { ACCENT } from './theme';
import { computeSmc, type SmcOptions, type SmcResult } from './smc';
import { withAlpha } from './overlays/util';

export type MagnetMode = 'normal' | 'weak_magnet' | 'strong_magnet';

export interface SelectedDrawing {
  id: string;
  name: string;
  styleMeta: StyleMeta;
  lock: boolean;
  visible: boolean;
  extendData: any;
}

export interface StyleMeta {
  color?: string;
  width?: number;
  dash?: 'solid' | 'dashed' | 'dotted';
}

export interface ControllerEvents {
  onLoading?: (loading: boolean) => void;
  onError?: (msg: string | null) => void;
  onSelect?: (sel: SelectedDrawing | null) => void;
  onDrawingsChange?: (list: DrawingData[]) => void;
  onDrawEnd?: (overlayName: string, id: string) => void;
  onContextMenu?: (id: string, x: number, y: number) => void;
  onCrosshair?: (timestamp: number | null, price: number | null) => void;
  onHistoryChange?: (canUndo: boolean, canRedo: boolean) => void;
  onBarsChange?: (count: number) => void;
}

const DRAW_GROUP = 'drawings';
const ALERT_GROUP = 'alerts';
const SIGNAL_GROUP = 'aiSignals';
const PAPER_GROUP = 'paperLevels';
const LEVEL_GROUP = 'aiKeyLevels';
const SMC_GROUP = 'smartMoney';
const CANDLE_PANE = 'candle_pane';
const MAX_UNDO = 100;

const toK = (c: Candle): KLineData => ({
  timestamp: c.time,
  open: c.open,
  high: c.high,
  low: c.low,
  close: c.close,
  volume: c.volume,
});

export function stylesFromMeta(m: StyleMeta) {
  const out: Record<string, any> = {};
  const dashed = m.dash === 'dashed' || m.dash === 'dotted';
  const dashedValue = m.dash === 'dotted' ? [1, 3] : [6, 4];
  const line: Record<string, any> = {};
  if (m.color) line.color = m.color;
  if (m.width) line.size = m.width;
  if (m.dash) {
    line.style = dashed ? 'dashed' : 'solid';
    line.dashedValue = dashedValue;
  }
  out.line = line;
  const shape: Record<string, any> = {};
  if (m.color) {
    shape.borderColor = m.color;
    shape.color = withAlpha(m.color, 0.15);
  }
  if (m.width) shape.borderSize = m.width;
  if (m.dash) {
    shape.borderStyle = dashed ? 'dashed' : 'solid';
    shape.borderDashedValue = dashedValue;
  }
  out.polygon = shape;
  out.rect = shape;
  out.circle = shape;
  return out;
}

interface IndicatorSlot {
  cfg: IndicatorConfig;
  paneId: string;
  instanceName: string;
}

/**
 * Owns one klinecharts instance: data loading (REST history + WS live merge with
 * gap repair), chart type / scale, drawings (persisted per symbol+timeframe with
 * undo/redo) and indicators.
 */
export class ChartController {
  chart: Chart;
  symbol = '';
  tf = '';
  product: Product | undefined;
  chartType: ChartType = 'candle';
  scale: ScaleMode = 'normal';
  theme: 'dark' | 'light' = 'dark';
  magnet: MagnetMode = 'normal';

  private raw: KLineData[] = [];
  private ha: KLineData[] = [];
  private loadSeq = 0;
  private unsubCandles: (() => void) | null = null;
  private unsubResync: (() => void) | null = null;
  private syncing = false;
  private loading = false;
  private resyncing = false;
  private drawingInProgress: string | null = null;
  private pendingLive: KLineData[] = [];
  private oiTimer: number | null = null;

  private drawings = new Map<string, DrawingData>();
  private undoStack: DrawingData[][] = [];
  private redoStack: DrawingData[][] = [];
  private suppressEvents = false;
  private moveSnapshot: DrawingData[] | null = null;
  private saveTimer: number | null = null;
  private drawingsKey = '';

  private indicators: IndicatorSlot[] = [];
  private crosshairCb: (c: Crosshair) => void;
  private disposed = false;

  constructor(
    private el: HTMLElement,
    private events: ControllerEvents,
  ) {
    registerAll();
    const chart = init(el, { locale: 'en-US', styles: chartStyles('dark') });
    if (!chart) throw new Error('Failed to init chart');
    this.chart = chart;
    this.applyLegend();
    chart.setOffsetRightDistance(60);
    chart.setLoadDataCallback((params) => this.onLoadMore(params));
    this.crosshairCb = (c: Crosshair) => {
      if (!this.events.onCrosshair) return;
      const ts = c.kLineData?.timestamp ?? null;
      let price: number | null = null;
      if (c.paneId === CANDLE_PANE && typeof c.y === 'number') {
        const p = chart.convertFromPixel([{ y: c.y }], { paneId: CANDLE_PANE }) as any[];
        price = p[0]?.value ?? null;
      }
      this.events.onCrosshair(typeof c.x === 'number' ? ts : null, price);
    };
    chart.subscribeAction(ActionType.OnCrosshairChange, this.crosshairCb);
    this.unsubResync = stream.onResync(() => void this.resync());
  }

  destroy() {
    this.disposed = true;
    this.flushSave();
    this.unsubCandles?.();
    this.unsubResync?.();
    if (this.oiTimer) clearInterval(this.oiTimer);
    dispose(this.el);
  }

  resize() {
    this.fitPanes();
    this.chart.resize();
  }

  /** Keep the price pane >= ~50% of the chart by shrinking indicator panes when space is tight. */
  private paneHeight(): number {
    const subs = this.indicators.filter((s) => s.paneId !== CANDLE_PANE).length + 1;
    const h = this.el.clientHeight || 600;
    return Math.max(40, Math.min(110, Math.floor((h * 0.5) / subs)));
  }

  private lastPaneHeight = 0;
  fitPanes() {
    const subs = this.indicators.filter((s) => s.paneId !== CANDLE_PANE);
    if (!subs.length) return;
    const height = this.paneHeight();
    if (Math.abs(height - this.lastPaneHeight) < 4) return;
    this.lastPaneHeight = height;
    for (const s of subs) this.chart.setPaneOptions({ id: s.paneId, height });
  }

  // ------------------------------------------------------------------ data

  get barCount() {
    return this.raw.length;
  }

  async load(symbol: string, tf: string, product: Product | undefined) {
    const seq = ++this.loadSeq;
    const changedKey = `${symbol}|${tf}` !== `${this.symbol}|${this.tf}`;
    this.flushSave();
    this.symbol = symbol;
    this.tf = tf;
    this.product = product;
    this.unsubCandles?.();
    this.syncing = true;
    this.loading = true;
    this.pendingLive = [];
    this.unsubCandles = stream.subscribeCandles(symbol, tf, (c) => this.onLive(toK(c)));
    this.events.onLoading?.(true);
    this.events.onError?.(null);
    if (changedKey) {
      this.autoFitPrice(); // a dragged price range makes no sense for another symbol
      this.clearDrawingsLocal();
    }
    try {
      const limit = initialBars(tf);
      const { candles } = await api.get<{ candles: Candle[] }>(`/api/market/candles?${qs({ symbol, tf, limit })}`);
      if (seq !== this.loadSeq || this.disposed) return;
      this.raw = candles.map(toK);
      // apply live updates that arrived while history was loading
      const queued = this.pendingLive;
      this.pendingLive = [];
      this.syncing = false;
      this.loading = false;
      for (const k of queued) this.mergeBar(k, false);
      const dec = decimalsFromTick(product?.tickSize ?? 0.01);
      this.chart.setPriceVolumePrecision(dec, 0);
      this.applyData();
      this.events.onBarsChange?.(this.raw.length);
      if (!candles.length) this.events.onError?.(`No data for ${symbol} on ${tf}`);
    } catch (e) {
      if (seq !== this.loadSeq) return;
      this.syncing = false;
      this.loading = false;
      this.events.onError?.((e as Error).message);
    } finally {
      if (seq === this.loadSeq) this.events.onLoading?.(false);
    }
    if (seq !== this.loadSeq) return;
    if (changedKey || !this.drawingsKey) await this.loadDrawings(seq);
    this.refreshOI();
  }

  private display(): KLineData[] {
    if (this.chartType === 'heikin') {
      this.ha = toHeikinAshi(this.raw);
      return this.ha.slice();
    }
    return this.raw.slice();
  }

  private applyData() {
    this.chart.applyNewData(this.display(), this.raw.length > 0);
  }

  private displayBarAt(i: number): KLineData {
    if (this.chartType !== 'heikin') return this.raw[i];
    const bar = haBar(this.raw[i], i > 0 ? this.ha[i - 1] ?? null : null);
    this.ha[i] = bar;
    return bar;
  }

  /** Merge a bar into raw data; `render` pushes it to the chart. */
  private mergeBar(k: KLineData, render: boolean) {
    const n = this.raw.length;
    const last = this.raw[n - 1];
    if (!last) {
      this.raw.push(k);
      if (render) this.chart.updateData(this.displayBarAt(0));
      return;
    }
    if (k.timestamp < last.timestamp) {
      // update an earlier bar only if it exists (late correction)
      return;
    }
    if (k.timestamp === last.timestamp) {
      this.raw[n - 1] = k;
      if (render) this.chart.updateData(this.displayBarAt(n - 1));
      return;
    }
    this.raw.push(k);
    if (render) this.chart.updateData(this.displayBarAt(n));
  }

  private onLive(k: KLineData) {
    if (this.syncing) {
      this.pendingLive.push(k);
      return;
    }
    const last = this.raw[this.raw.length - 1];
    const step = tfToMs(this.tf);
    if (last && k.timestamp - last.timestamp > step * 1.5 && step < 7 * 86_400_000) {
      // missing bars between our last bar and this one -> repair via REST
      this.pendingLive.push(k);
      void this.resync();
      return;
    }
    this.mergeBar(k, true);
    if (k.timestamp !== last?.timestamp) this.events.onBarsChange?.(this.raw.length);
  }

  /** Fetch bars since the last known bar and merge (after reconnects / gaps). */
  async resync() {
    if (!this.symbol || this.loading || this.resyncing) return;
    const last = this.raw[this.raw.length - 1];
    if (!last) return;
    const seq = this.loadSeq;
    this.resyncing = true;
    this.syncing = true;
    try {
      const step = tfToMs(this.tf);
      const missing = (Date.now() - last.timestamp) / step;
      if (missing > 1500) {
        this.syncing = false;
        this.resyncing = false;
        await this.load(this.symbol, this.tf, this.product);
        return;
      }
      const { candles } = await api.get<{ candles: Candle[] }>(
        `/api/market/candles?${qs({ symbol: this.symbol, tf: this.tf, from: last.timestamp, to: Date.now() + step })}`,
      );
      if (seq !== this.loadSeq) return;
      for (const c of candles) this.mergeBar(toK(c), true);
    } catch (e) {
      console.warn('resync failed', e);
    } finally {
      this.resyncing = false;
      if (seq === this.loadSeq && !this.loading) {
        this.syncing = false;
        const queued = this.pendingLive;
        this.pendingLive = [];
        for (const k of queued) this.mergeBar(k, true);
        this.events.onBarsChange?.(this.raw.length);
      }
    }
  }

  private onLoadMore({ type, callback }: { type: string; callback: (d: KLineData[], more?: boolean) => void }) {
    if (type !== 'forward') {
      callback([], false);
      return;
    }
    const first = this.raw[0];
    if (!first) {
      callback([], false);
      return;
    }
    const seq = this.loadSeq;
    const limit = 1500;
    api
      .get<{ candles: Candle[] }>(`/api/market/candles?${qs({ symbol: this.symbol, tf: this.tf, to: first.timestamp - 1, limit })}`)
      .then(({ candles }) => {
        if (seq !== this.loadSeq) return; // a new applyNewData already reset loading state
        const older = candles.map(toK).filter((k) => k.timestamp < first.timestamp);
        this.raw = older.concat(this.raw);
        let shown = older;
        if (this.chartType === 'heikin') {
          const hOlder = toHeikinAshi(older);
          this.ha = hOlder.concat(this.ha);
          shown = hOlder;
        }
        callback(shown, older.length > 0);
        this.events.onBarsChange?.(this.raw.length);
      })
      .catch(() => {
        if (seq === this.loadSeq) callback([], true);
      });
  }

  // ------------------------------------------------------------------ appearance

  setTheme(theme: 'dark' | 'light') {
    this.theme = theme;
    this.chart.setStyles(chartStyles(theme));
    this.applyChartType(this.chartType, false);
    this.applyLegend();
  }

  private applyLegend() {
    this.chart.setStyles({
      candle: {
        tooltip: {
          custom: (data: { current: KLineData; prev: KLineData | null }) => {
            const c = data.current;
            const r = (c.raw as KLineData | undefined) ?? c;
            const prevClose = (data.prev?.raw as KLineData | undefined)?.close ?? data.prev?.close ?? r.open;
            const chg = prevClose ? ((r.close - prevClose) / prevClose) * 100 : 0;
            const color = chg >= 0 ? UP : DOWN;
            const p = this.chart.getPriceVolumePrecision().price;
            const f = (v: number) => v.toFixed(p);
            return [
              { title: 'O ', value: { text: f(r.open), color } },
              { title: 'H ', value: { text: f(r.high), color } },
              { title: 'L ', value: { text: f(r.low), color } },
              { title: 'C ', value: { text: f(r.close), color } },
              { title: '', value: { text: `${chg >= 0 ? '+' : ''}${chg.toFixed(2)}%`, color } },
              { title: 'Vol ', value: { text: Intl.NumberFormat('en', { notation: 'compact' }).format(r.volume ?? 0), color } },
            ];
          },
        } as any,
      },
    });
  }

  applyChartType(t: ChartType, reloadData = true) {
    const wasHeikin = this.chartType === 'heikin';
    this.chartType = t;
    const typeMap: Record<ChartType, string> = {
      candle: 'candle_solid',
      hollow: 'candle_up_stroke',
      heikin: 'candle_solid',
      bar: 'ohlc',
      line: 'area',
      area: 'area',
    };
    const transparent = [
      { offset: 0, color: 'rgba(0,0,0,0)' },
      { offset: 1, color: 'rgba(0,0,0,0)' },
    ];
    const gradient = [
      { offset: 0, color: withAlpha(ACCENT, 0.02) },
      { offset: 1, color: withAlpha(ACCENT, 0.28) },
    ];
    this.chart.setStyles({
      candle: {
        type: typeMap[t] as any,
        area: {
          lineSize: 2,
          lineColor: ACCENT,
          value: 'close',
          backgroundColor: t === 'line' ? transparent : gradient,
        },
      },
    });
    if (reloadData && (wasHeikin || t === 'heikin') && this.raw.length) this.applyData();
  }

  setScale(s: ScaleMode) {
    this.scale = s;
    this.chart.setStyles({ yAxis: { type: s as any } });
  }

  /** back to automatic price fitting after the user dragged the chart up or down */
  private autoFitPrice() {
    const chart = this.chart as any; // not in the public typings
    chart.getDrawPaneById?.(CANDLE_PANE)?.getAxisComponent().setAutoCalcTickFlag(true);
    chart.adjustPaneViewport?.(false, true, true, true);
  }

  /** true when the user has moved away from the live, auto-fitted view */
  isMoved(): boolean {
    const chart = this.chart as any;
    const axis = chart.getDrawPaneById?.(CANDLE_PANE)?.getAxisComponent();
    const manualPrice = axis ? !axis.getAutoCalcTickFlag() : false;
    return manualPrice || (this.raw.length > 0 && this.chart.getVisibleRange().to < this.raw.length);
  }

  /** width of the price scale on the right, in pixels */
  priceAxisWidth(): number {
    return (this.chart as any).getSize?.(CANDLE_PANE, 'yAxis')?.width ?? 60;
  }

  /** stretch (factor > 1) or squeeze the price scale around its middle */
  zoomPrice(factor: number) {
    const chart = this.chart as any;
    const axis = chart.getDrawPaneById?.(CANDLE_PANE)?.getAxisComponent();
    const r = axis?.getRange();
    if (!r) return;
    const mid = (r.from + r.to) / 2;
    const half = ((r.to - r.from) / 2) * factor;
    const from = mid - half;
    const to = mid + half;
    const realFrom = axis.convertToRealValue(from);
    const realTo = axis.convertToRealValue(to);
    axis.setAutoCalcTickFlag(false);
    axis.setRange({ from, to, range: to - from, realFrom, realTo, realRange: realTo - realFrom });
    chart.adjustPaneViewport(false, true, true, true);
  }

  resetView() {
    this.autoFitPrice();
    this.chart.setBarSpace(8);
    this.chart.scrollToRealTime(200);
  }

  zoom(scale: number) {
    this.chart.zoomAtCoordinate(scale, undefined, 150);
  }

  /** Show a crosshair driven by another chart. */
  showExternalCrosshair(timestamp: number | null, price: number | null) {
    if (timestamp === null) {
      this.chart.executeAction(ActionType.OnCrosshairChange, { paneId: '__none__' });
      return;
    }
    const c = this.chart.convertToPixel({ timestamp, value: price ?? 0 }, { paneId: CANDLE_PANE }) as { x?: number; y?: number };
    this.chart.executeAction(ActionType.OnCrosshairChange, {
      x: c.x,
      y: price === null ? undefined : c.y,
      paneId: CANDLE_PANE,
    });
  }

  // ------------------------------------------------------------------ indicators

  private instanceNameFor(cfg: IndicatorConfig): string {
    // sub-pane indicators get their own pane, so only the price pane can collide
    const paneTaken = (name: string) => cfg.overlay && this.indicators.some((s) => s.paneId === CANDLE_PANE && s.instanceName === name);
    if (!paneTaken(cfg.name)) return cfg.name;
    for (let i = 2; i <= MAX_COPIES; i++) if (!paneTaken(`${cfg.name}__${i}`)) return `${cfg.name}__${i}`;
    throw new Error('Too many copies of this indicator on the price pane (max 4)');
  }

  private indicatorStyles(cfg: IndicatorConfig) {
    const meta = metaFor(cfg.name);
    const colors = cfg.colors?.length ? cfg.colors : meta?.colors ?? ['#f59e0b'];
    const lines = colors.map((color, i) => ({
      color,
      size: cfg.name === 'K_RSI' && i > 0 ? 1 : 1.5,
      style: cfg.name === 'K_RSI' && i > 0 ? 'dashed' : 'solid',
      smooth: false,
      dashedValue: [4, 4],
    }));
    return { lines } as any;
  }

  addIndicator(cfg: IndicatorConfig): void {
    const instanceName = this.instanceNameFor(cfg);
    const extendData = cfg.name === 'K_OI' ? { key: `${this.symbol}|${this.tf}` } : undefined;
    const create = {
      name: instanceName,
      calcParams: cfg.params,
      styles: this.indicatorStyles(cfg),
      visible: cfg.visible !== false,
      extendData,
    };
    let paneId: string | null;
    if (cfg.overlay) {
      paneId = this.chart.createIndicator(create, true, { id: CANDLE_PANE });
      paneId = CANDLE_PANE;
    } else {
      paneId = this.chart.createIndicator(create, false, { height: this.paneHeight(), minHeight: 30, dragEnabled: true });
    }
    if (!paneId) throw new Error(`Could not add indicator ${cfg.name}`);
    this.indicators.push({ cfg, paneId, instanceName });
    this.lastPaneHeight = 0;
    if (!cfg.overlay) this.fitPanes();
    if (cfg.name === 'K_OI') this.refreshOI();
  }

  setIndicators(list: IndicatorConfig[]) {
    for (const s of this.indicators) this.chart.removeIndicator(s.paneId, s.instanceName);
    this.indicators = [];
    for (const cfg of list) {
      try {
        if (cfg.name.startsWith(CUSTOM_PREFIX) || metaFor(cfg.name)) this.addIndicator(cfg);
      } catch (e) {
        console.warn('indicator', cfg.name, e);
      }
    }
  }

  updateIndicator(index: number, cfg: IndicatorConfig) {
    const slot = this.indicators[index];
    if (!slot) return;
    slot.cfg = cfg;
    this.chart.overrideIndicator(
      { name: slot.instanceName, calcParams: [...cfg.params], styles: this.indicatorStyles(cfg), visible: cfg.visible !== false },
      slot.paneId,
    );
  }

  removeIndicator(index: number) {
    const slot = this.indicators[index];
    if (!slot) return;
    this.chart.removeIndicator(slot.paneId, slot.instanceName);
    this.indicators.splice(index, 1);
  }

  private refreshOI() {
    const has = this.indicators.some((s) => s.cfg.name === 'K_OI');
    if (this.oiTimer) {
      clearInterval(this.oiTimer);
      this.oiTimer = null;
    }
    if (!has || !this.symbol) return;
    const run = async () => {
      const first = this.raw[0];
      const key = `${this.symbol}|${this.tf}`;
      try {
        const { points } = await api.get<{ points: { time: number; value: number }[] }>(
          `/api/market/oi?${qs({ symbol: this.symbol, tf: this.tf, from: first?.timestamp ?? Date.now() - 86_400_000, to: Date.now() })}`,
        );
        oiStore.set(key, points);
        for (const s of this.indicators)
          if (s.cfg.name === 'K_OI') this.chart.overrideIndicator({ name: s.instanceName, calcParams: [], extendData: { key } }, s.paneId);
      } catch (e) {
        console.warn('OI fetch failed', e);
      }
    };
    void run();
    this.oiTimer = window.setInterval(run, 60_000);
  }

  // ------------------------------------------------------------------ drawings

  private serialize(id: string): DrawingData | null {
    const o = this.chart.getOverlayById(id);
    if (!o) return null;
    return {
      id: o.id,
      name: o.name,
      points: o.points.map((p) => ({ timestamp: p.timestamp!, value: p.value! })),
      styles: o.styles ?? undefined,
      lock: o.lock,
      visible: o.visible,
      extendData: o.extendData,
    };
  }

  list(): DrawingData[] {
    return [...this.drawings.values()];
  }

  private snapshot(): DrawingData[] {
    return this.list().map((d) => JSON.parse(JSON.stringify(d)));
  }

  private pushUndo(snap: DrawingData[]) {
    this.undoStack.push(snap);
    if (this.undoStack.length > MAX_UNDO) this.undoStack.shift();
    this.redoStack = [];
    this.emitHistory();
  }

  private emitHistory() {
    this.events.onHistoryChange?.(this.undoStack.length > 0, this.redoStack.length > 0);
  }

  private changed() {
    this.events.onDrawingsChange?.(this.list());
    this.scheduleSave();
  }

  private callbacks(): Partial<OverlayCreate> {
    return {
      onDrawEnd: (e: OverlayEvent) => {
        this.onDrawEnd(e.overlay.id);
        return false;
      },
      onPressedMoveStart: () => {
        this.moveSnapshot = this.snapshot();
        return false;
      },
      onPressedMoveEnd: (e: OverlayEvent) => {
        const d = this.serialize(e.overlay.id);
        if (d && this.drawings.has(d.id)) {
          if (this.moveSnapshot) this.pushUndo(this.moveSnapshot);
          this.moveSnapshot = null;
          this.drawings.set(d.id, d);
          this.changed();
          this.emitSelected(d.id);
        }
        return false;
      },
      onSelected: (e: OverlayEvent) => {
        this.emitSelected(e.overlay.id);
        return false;
      },
      onDeselected: () => {
        this.events.onSelect?.(null);
        return false;
      },
      onRightClick: (e: OverlayEvent) => {
        this.events.onContextMenu?.(e.overlay.id, e.pageX ?? 0, e.pageY ?? 0);
        return true; // prevent default (remove)
      },
      onRemoved: (e: OverlayEvent) => {
        if (this.suppressEvents) return false;
        if (this.drawings.has(e.overlay.id)) {
          this.pushUndo(this.snapshot());
          this.drawings.delete(e.overlay.id);
          this.changed();
          this.events.onSelect?.(null);
        }
        return false;
      },
    };
  }

  private emitSelected(id: string) {
    const o = this.chart.getOverlayById(id);
    if (!o) return;
    this.events.onSelect?.({
      id,
      name: o.name,
      styleMeta: (o.extendData?._style as StyleMeta) ?? {},
      lock: o.lock,
      visible: o.visible,
      extendData: o.extendData,
    });
  }

  private onDrawEnd(id: string) {
    const o = this.chart.getOverlayById(id);
    if (!o) return;
    const before = this.snapshot();
    if (o.name === 'pathDraft') {
      // drop the duplicate points created by the finishing double-click
      const pts = o.points.filter(
        (p, i, arr) => i === 0 || p.timestamp !== arr[i - 1].timestamp || p.value !== arr[i - 1].value,
      );
      const styles = o.styles;
      const extendData = o.extendData;
      this.suppressEvents = true;
      this.chart.removeOverlay(id);
      this.suppressEvents = false;
      if (pts.length >= 2) {
        const newId = this.createFromData({
          id: '',
          name: 'path',
          points: pts.map((p) => ({ timestamp: p.timestamp!, value: p.value! })),
          styles: styles ?? undefined,
          extendData,
        });
        if (newId) {
          this.pushUndo(before);
          this.drawings.set(newId, this.serialize(newId)!);
          this.changed();
          this.events.onDrawEnd?.('path', newId);
        }
      } else {
        this.events.onDrawEnd?.('path', '');
      }
      return;
    }
    const d = this.serialize(id);
    if (!d) return;
    this.pushUndo(before);
    this.drawings.set(id, d);
    this.changed();
    this.events.onDrawEnd?.(o.name, id);
  }

  /** Start interactive drawing with a tool. */
  startDrawing(overlayName: string, extendData?: any, styleMeta?: StyleMeta) {
    const ext = { ...(extendData ?? {}), _style: styleMeta ?? {} };
    if (overlayName === 'longPosition' || overlayName === 'shortPosition') {
      ext.qty ??= 1;
      ext.contractValue ??= this.product?.contractValue ?? 1;
    }
    this.cancelDrawing();
    this.drawingInProgress = this.chart.createOverlay({
      name: overlayName,
      groupId: DRAW_GROUP,
      mode: this.magnet as any,
      extendData: ext,
      styles: styleMeta ? (stylesFromMeta(styleMeta) as any) : undefined,
      ...this.callbacks(),
    }) as string | null;
  }

  /** Cancel an in-progress (unfinished) drawing, e.g. on Esc or tool change. */
  cancelDrawing() {
    const id = this.drawingInProgress;
    this.drawingInProgress = null;
    if (id && !this.drawings.has(id) && this.chart.getOverlayById(id)) {
      this.suppressEvents = true;
      this.chart.removeOverlay(id);
      this.suppressEvents = false;
    }
  }

  private createFromData(d: DrawingData): string | null {
    const id = this.chart.createOverlay({
      id: d.id || undefined,
      name: d.name,
      groupId: DRAW_GROUP,
      points: d.points,
      styles: d.styles as any,
      lock: d.lock ?? false,
      visible: d.visible ?? true,
      extendData: d.extendData,
      mode: this.magnet as any,
      ...this.callbacks(),
    } as OverlayCreate) as string | null;
    return id;
  }

  /** Freehand stroke from the brush layer (pixel coords relative to the chart root). */
  addBrushStroke(coords: { x: number; y: number }[], styleMeta?: StyleMeta) {
    if (coords.length < 2) return;
    const pts = this.chart.convertFromPixel(coords, { paneId: CANDLE_PANE, absolute: true }) as { timestamp?: number; value?: number }[];
    const points = pts
      .filter((p) => p.timestamp !== undefined && p.value !== undefined)
      .map((p) => ({ timestamp: p.timestamp!, value: p.value! }));
    if (points.length < 2) return;
    const before = this.snapshot();
    const id = this.createFromData({
      id: '',
      name: 'brush',
      points,
      styles: styleMeta ? stylesFromMeta(styleMeta) : undefined,
      extendData: { _style: styleMeta ?? {} },
    });
    if (id) {
      this.pushUndo(before);
      this.drawings.set(id, this.serialize(id)!);
      this.changed();
      this.events.onDrawEnd?.('brush', id);
    }
  }

  updateDrawing(id: string, patch: { styleMeta?: StyleMeta; lock?: boolean; visible?: boolean; extendData?: Record<string, any> }) {
    const o = this.chart.getOverlayById(id);
    if (!o || !this.drawings.has(id)) return;
    const before = this.snapshot();
    const ext = { ...(o.extendData ?? {}), ...(patch.extendData ?? {}) };
    if (patch.styleMeta) ext._style = { ...(ext._style ?? {}), ...patch.styleMeta };
    this.chart.overrideOverlay({
      id,
      styles: patch.styleMeta ? (stylesFromMeta(ext._style) as any) : undefined,
      lock: patch.lock,
      visible: patch.visible,
      extendData: ext,
    });
    this.pushUndo(before);
    this.drawings.set(id, this.serialize(id)!);
    this.changed();
    this.emitSelected(id);
  }

  removeDrawing(id: string) {
    if (!this.drawings.has(id)) return;
    this.chart.removeOverlay(id); // onRemoved handles undo + save
  }

  cloneDrawing(id: string) {
    const d = this.drawings.get(id);
    if (!d) return;
    const shift = tfToMs(this.tf) * 5;
    const before = this.snapshot();
    const copy: DrawingData = JSON.parse(JSON.stringify(d));
    copy.id = '';
    copy.lock = false;
    copy.points = copy.points.map((p) => ({ ...p, timestamp: p.timestamp + shift }));
    const newId = this.createFromData(copy);
    if (newId) {
      this.pushUndo(before);
      this.drawings.set(newId, this.serialize(newId)!);
      this.changed();
    }
  }

  removeAllDrawings() {
    if (!this.drawings.size) return;
    this.pushUndo(this.snapshot());
    this.suppressEvents = true;
    this.chart.removeOverlay({ groupId: DRAW_GROUP });
    this.suppressEvents = false;
    this.drawings.clear();
    this.changed();
    this.events.onSelect?.(null);
  }

  setAllLocked(lock: boolean) {
    if (!this.drawings.size) return;
    const before = this.snapshot();
    for (const id of this.drawings.keys()) {
      this.chart.overrideOverlay({ id, lock });
      this.drawings.set(id, this.serialize(id)!);
    }
    this.pushUndo(before);
    this.changed();
  }

  setAllVisible(visible: boolean) {
    if (!this.drawings.size) return;
    const before = this.snapshot();
    for (const id of this.drawings.keys()) {
      this.chart.overrideOverlay({ id, visible });
      this.drawings.set(id, this.serialize(id)!);
    }
    this.pushUndo(before);
    this.changed();
  }

  setMagnet(mode: MagnetMode) {
    this.magnet = mode;
    for (const id of this.drawings.keys()) this.chart.overrideOverlay({ id, mode: mode as any });
  }

  private restore(list: DrawingData[]) {
    this.suppressEvents = true;
    this.chart.removeOverlay({ groupId: DRAW_GROUP });
    this.suppressEvents = false;
    this.drawings.clear();
    for (const d of list) {
      const id = this.createFromData(d);
      if (id) this.drawings.set(id, { ...d, id });
    }
    this.changed();
    this.events.onSelect?.(null);
  }

  undo() {
    const prev = this.undoStack.pop();
    if (!prev) return;
    this.redoStack.push(this.snapshot());
    this.restore(prev);
    this.emitHistory();
  }

  redo() {
    const next = this.redoStack.pop();
    if (!next) return;
    this.undoStack.push(this.snapshot());
    this.restore(next);
    this.emitHistory();
  }

  private clearDrawingsLocal() {
    this.suppressEvents = true;
    this.chart.removeOverlay({ groupId: DRAW_GROUP });
    this.suppressEvents = false;
    this.drawings.clear();
    this.undoStack = [];
    this.redoStack = [];
    this.emitHistory();
    this.events.onDrawingsChange?.([]);
    this.events.onSelect?.(null);
  }

  private async loadDrawings(seq: number) {
    const key = `${this.symbol}|${this.tf}`;
    try {
      const { drawings } = await api.get<{ drawings: DrawingData[] }>(`/api/storage/drawings?${qs({ symbol: this.symbol, tf: this.tf })}`);
      if (seq !== this.loadSeq) return;
      this.drawingsKey = key;
      this.suppressEvents = true;
      this.chart.removeOverlay({ groupId: DRAW_GROUP });
      this.suppressEvents = false;
      this.drawings.clear();
      for (const d of drawings) {
        const id = this.createFromData(d);
        if (id) this.drawings.set(id, { ...d, id });
      }
      this.events.onDrawingsChange?.(this.list());
    } catch (e) {
      console.warn('Failed to load drawings', e);
      this.drawingsKey = key;
    }
  }

  private scheduleSave() {
    if (this.saveTimer) clearTimeout(this.saveTimer);
    const symbol = this.symbol;
    const tf = this.tf;
    const data = this.list();
    this.saveTimer = window.setTimeout(() => {
      this.saveTimer = null;
      void api.put('/api/storage/drawings', { symbol, tf, drawings: data }).catch((e) => console.warn('save drawings failed', e));
    }, 400);
    this.pendingSave = { symbol, tf, data };
  }

  private pendingSave: { symbol: string; tf: string; data: DrawingData[] } | null = null;

  private flushSave() {
    if (this.saveTimer && this.pendingSave) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
      void api.put('/api/storage/drawings', { symbol: this.pendingSave.symbol, tf: this.pendingSave.tf, drawings: this.pendingSave.data }).catch(() => {});
    }
    this.pendingSave = null;
  }

  getDrawing(id: string) {
    return this.drawings.get(id);
  }

  selectDrawing(id: string) {
    // there is no public "select" API; flash by toggling visibility state is overkill — report selection to UI
    this.emitSelected(id);
  }

  // ------------------------------------------------------------------ alerts on chart

  setAlertLines(alerts: Alert[]) {
    this.chart.removeOverlay({ groupId: ALERT_GROUP });
    for (const a of alerts) {
      if (!a.active || a.symbol !== this.symbol || a.price === null || a.line) continue;
      this.chart.createOverlay({
        name: 'horizontalStraightLine',
        groupId: ALERT_GROUP,
        lock: true,
        points: [{ value: a.price, timestamp: this.raw[this.raw.length - 1]?.timestamp ?? Date.now() }],
        styles: { line: { color: ACCENT, style: 'dashed' as any, dashedValue: [6, 4], size: 1 } },
      });
    }
  }

  // ------------------------------------------------------------------ AI signals on chart

  /** Draw AI signal arrows (and levels of open signals) for this chart's symbol. Not saved as drawings. */
  setSignals(signals: Signal[]) {
    this.chart.removeOverlay({ groupId: SIGNAL_GROUP });
    if (!this.raw.length) return;
    const first = this.raw[0].timestamp;
    for (const s of signals) {
      if (s.symbol !== this.symbol || s.side === 'none' || s.barTime < first) continue;
      // the bar of this chart's timeframe that contains the 15m signal candle
      let lo = 0;
      let hi = this.raw.length - 1;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (this.raw[mid].timestamp <= s.barTime) lo = mid;
        else hi = mid - 1;
      }
      const bar = this.raw[lo];
      const long = s.side === 'long';
      const mark = s.status === 'target' ? ' ✓' : s.status === 'stop' ? ' ✗' : '';
      this.chart.createOverlay({
        name: 'aiSignal',
        groupId: SIGNAL_GROUP,
        lock: true,
        points: [{ timestamp: bar.timestamp, value: long ? bar.low : bar.high }],
        extendData: { side: s.side, label: `AI ${s.side.toUpperCase()} ${s.confidence}%${mark}` },
      });
      if (s.status === 'open' && s.entry !== null && s.stop !== null && s.target !== null) {
        this.chart.createOverlay({
          name: 'aiSignalLevels',
          groupId: SIGNAL_GROUP,
          lock: true,
          points: [{ timestamp: bar.timestamp, value: s.entry }],
          extendData: { entry: s.entry, stop: s.stop, target: s.target },
        });
      }
    }
  }

  /** timestamp of the newest closed candle (the last bar is still forming) */
  lastClosedTime(): number | null {
    return this.raw.length > 1 ? this.raw[this.raw.length - 2].timestamp : null;
  }

  /** Detect and draw Smart Money Concepts from closed candles. Returns the trend, or null when off. */
  applySmc(options: SmcOptions): SmcResult['trend'] {
    this.chart.removeOverlay({ groupId: SMC_GROUP });
    if (!options.enabled || this.raw.length < 2) return null;
    const result = computeSmc(this.raw.slice(0, -1).slice(-600) as { timestamp: number; open: number; high: number; low: number; close: number }[], options);
    for (const z of result.zones) {
      this.chart.createOverlay({
        name: 'smcZone',
        groupId: SMC_GROUP,
        lock: true,
        points: [{ timestamp: z.from, value: z.top }, { timestamp: z.from, value: z.bottom }],
        extendData: z,
      });
    }
    for (const l of result.lines) {
      this.chart.createOverlay({
        name: 'smcLine',
        groupId: SMC_GROUP,
        lock: true,
        points: [{ timestamp: l.from, value: l.price }, { timestamp: l.to, value: l.price }],
        extendData: l,
      });
    }
    return result.trend;
  }

  /** Draw the hourly AI key levels for this chart's symbol. */
  setLevels(levels: Level[]) {
    this.chart.removeOverlay({ groupId: LEVEL_GROUP });
    const last = this.raw[this.raw.length - 1];
    if (!last) return;
    for (const l of levels) {
      this.chart.createOverlay({ name: 'aiLevel', groupId: LEVEL_GROUP, lock: true, points: [{ timestamp: last.timestamp, value: l.price }], extendData: l });
    }
  }

  /** Draw paper-trading entry / SL / TP / pending-order levels for this chart's symbol. */
  setPaperLevels(levels: { symbol: string; price: number; color: string; label: string }[]) {
    this.chart.removeOverlay({ groupId: PAPER_GROUP });
    const last = this.raw[this.raw.length - 1];
    if (!last) return;
    for (const l of levels) {
      if (l.symbol !== this.symbol) continue;
      this.chart.createOverlay({
        name: 'paperLine',
        groupId: PAPER_GROUP,
        lock: true,
        points: [{ timestamp: last.timestamp, value: l.price }],
        extendData: l,
      });
    }
  }

  lastPrice(): number | null {
    return this.raw[this.raw.length - 1]?.close ?? null;
  }
}
