import { useEffect, useRef, useState } from 'react';
import { ChartController } from '../chart/ChartController';
import { crosshairBus } from '../chart/sync';
import { ALL_TOOLS, toolByOverlay } from '../chart/tools';
import { decimalsFromTick, fmtPct, fmtPrice } from '../lib/format';
import { tfLabel } from '../lib/timeframe';
import { controllers, useApp } from '../store/app';
import { Flash } from './ui/Flash';
import { Spinner } from './ui/Modal';

/** Freehand capture layer for the brush tool. */
function BrushLayer({ controller, color, onDone }: { controller: ChartController; color: string; onDone: () => void }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const pts = useRef<{ x: number; y: number }[]>([]);
  const drawing = useRef(false);

  useEffect(() => {
    const c = ref.current!;
    const r = c.getBoundingClientRect();
    c.width = r.width * devicePixelRatio;
    c.height = r.height * devicePixelRatio;
  }, []);

  const pos = (e: React.PointerEvent) => {
    const r = ref.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  const paint = () => {
    const c = ref.current!;
    const ctx = c.getContext('2d')!;
    ctx.setTransform(devicePixelRatio, 0, 0, devicePixelRatio, 0, 0);
    ctx.clearRect(0, 0, c.width, c.height);
    ctx.strokeStyle = color;
    ctx.lineWidth = 2;
    ctx.lineJoin = 'round';
    ctx.beginPath();
    pts.current.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
    ctx.stroke();
  };

  return (
    <canvas
      ref={ref}
      className="absolute inset-0 z-10 h-full w-full cursor-crosshair"
      onPointerDown={(e) => {
        (e.target as HTMLElement).setPointerCapture(e.pointerId);
        drawing.current = true;
        pts.current = [pos(e)];
      }}
      onPointerMove={(e) => {
        if (!drawing.current) return;
        const p = pos(e);
        const last = pts.current[pts.current.length - 1];
        if (Math.hypot(p.x - last.x, p.y - last.y) >= 3) {
          pts.current.push(p);
          paint();
        }
      }}
      onPointerUp={() => {
        if (!drawing.current) return;
        drawing.current = false;
        controller.addBrushStroke(pts.current, { color });
        pts.current = [];
        paint();
        onDone();
      }}
    />
  );
}

export function ChartPane({ index }: { index: number }) {
  const elRef = useRef<HTMLDivElement>(null);
  const [ctrl, setCtrl] = useState<ChartController | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const cfg = useApp((s) => s.layout.charts[index]);
  const isActive = useApp((s) => s.layout.active === index);
  const multi = useApp((s) => s.layout.mode !== '1');
  const theme = useApp((s) => s.prefs.theme);
  const magnet = useApp((s) => s.prefs.magnet);
  const product = useApp((s) => s.productMap[cfg.symbol]);
  const productsLoaded = useApp((s) => s.products.length > 0);
  const ticker = useApp((s) => s.tickers[cfg.symbol]);
  const tool = useApp((s) => s.tool);
  const drawColor = useApp((s) => s.prefs.drawColor);
  const alerts = useApp((s) => s.alerts);
  const signals = useApp((s) => s.signals);
  const lastIndicators = useRef<string>('');

  // create controller once
  useEffect(() => {
    const el = elRef.current!;
    const set = useApp.setState;
    const c = new ChartController(el, {
      onLoading: setLoading,
      onError: setError,
      onSelect: (sel) => set({ selected: sel ? { ...sel, chart: index } : null }),
      onDrawingsChange: (list) => set((s) => ({ drawings: { ...s.drawings, [index]: list } })),
      onHistoryChange: (undo, redo) => set((s) => ({ history: { ...s.history, [index]: { undo, redo } } })),
      onContextMenu: (id, x, y) => set({ contextMenu: { chart: index, id, x, y } }),
      onCrosshair: (ts, price) => {
        const st = useApp.getState();
        if (st.layout.mode !== '1' && st.layout.syncCrosshair) crosshairBus.emit(index, ts, price, st.layout.charts[index].symbol);
      },
      onDrawEnd: (name, id) => {
        const st = useApp.getState();
        const t = toolByOverlay(name);
        if (t?.needsText && id) {
          const d = c.getDrawing(id);
          set({ textEdit: { chart: index, id, text: d?.extendData?.text ?? '' } });
        }
        if (t?.id === 'brush') return; // brush layer manages its own tool state
        if (st.prefs.stayInDrawMode && t && !t.needsText) c.startDrawing(t.overlay, undefined, { color: st.prefs.drawColor });
        else set({ tool: null });
      },
    });
    controllers.set(index, c);
    setCtrl(c);
    const ro = new ResizeObserver(() => c.resize());
    ro.observe(el);
    const off = crosshairBus.on((src, ts, price, symbol) => {
      if (src === index) return;
      const st = useApp.getState();
      if (!st.layout.syncCrosshair) return;
      c.showExternalCrosshair(ts, symbol === st.layout.charts[index].symbol ? price : null);
    });
    return () => {
      off();
      ro.disconnect();
      controllers.delete(index);
      c.destroy();
    };
  }, [index]);

  // theme
  useEffect(() => {
    ctrl?.setTheme(theme);
  }, [ctrl, theme]);

  // symbol / timeframe (wait for product list so price precision is right)
  useEffect(() => {
    if (!ctrl || !productsLoaded) return;
    void ctrl.load(cfg.symbol, cfg.tf, useApp.getState().productMap[cfg.symbol]);
  }, [ctrl, cfg.symbol, cfg.tf, productsLoaded]);

  useEffect(() => {
    ctrl?.applyChartType(cfg.chartType);
  }, [ctrl, cfg.chartType]);

  useEffect(() => {
    ctrl?.setScale(cfg.scale);
  }, [ctrl, cfg.scale]);

  useEffect(() => {
    ctrl?.setMagnet(magnet);
  }, [ctrl, magnet]);

  // indicators (diffed by JSON to avoid needless pane rebuilds)
  useEffect(() => {
    if (!ctrl) return;
    const key = JSON.stringify(cfg.indicators);
    if (key === lastIndicators.current) return;
    const prev: typeof cfg.indicators = lastIndicators.current ? JSON.parse(lastIndicators.current) : [];
    lastIndicators.current = key;
    const sameShape = prev.length === cfg.indicators.length && prev.every((p, i) => p.name === cfg.indicators[i].name && p.overlay === cfg.indicators[i].overlay);
    if (sameShape) cfg.indicators.forEach((ind, i) => ctrl.updateIndicator(i, ind));
    else ctrl.setIndicators(cfg.indicators);
  }, [ctrl, cfg.indicators]);

  // OI indicator / custom indicators need symbol context: rebuild on symbol change
  useEffect(() => {
    if (!ctrl) return;
    if (cfg.indicators.some((i) => i.name === 'K_OI')) ctrl.setIndicators(cfg.indicators);
  }, [ctrl, cfg.symbol, cfg.tf]);

  // drawing tool activation
  useEffect(() => {
    if (!ctrl) return;
    if (!isActive || !tool) {
      ctrl.cancelDrawing();
      return;
    }
    const t = ALL_TOOLS.find((x) => x.id === tool);
    if (!t || t.id === 'brush') return;
    ctrl.startDrawing(t.overlay, undefined, { color: drawColor });
  }, [ctrl, tool, isActive]);

  // price alerts drawn as dashed lines
  useEffect(() => {
    ctrl?.setAlertLines(alerts.filter((a) => a.symbol === cfg.symbol));
  }, [ctrl, alerts, cfg.symbol, loading]);

  // paper-trading levels; keyed by a string so the 2s P&L poll doesn't redraw them
  const paperKey = useApp((s) =>
    JSON.stringify(
      !s.paper
        ? []
        : [
            ...s.paper.positions.flatMap((p) => [
              { symbol: p.symbol, price: p.entry, color: '#38bdf8', label: `PAPER ${p.qty > 0 ? 'LONG' : 'SHORT'} ${Math.abs(p.qty)}` },
              ...(p.sl !== null ? [{ symbol: p.symbol, price: p.sl, color: '#f43f5e', label: 'PAPER SL' }] : []),
              ...(p.tp !== null ? [{ symbol: p.symbol, price: p.tp, color: '#10b981', label: 'PAPER TP' }] : []),
            ]),
            ...s.paper.orders.map((o) => ({ symbol: o.symbol, price: o.price, color: '#f59e0b', label: `PAPER ${o.type.toUpperCase()} ${o.side.toUpperCase()} ${o.qty}` })),
          ],
    ),
  );
  useEffect(() => {
    ctrl?.setPaperLevels(JSON.parse(paperKey));
  }, [ctrl, paperKey, cfg.symbol, cfg.tf, loading]);

  // Smart Money Concepts: redrawn automatically after each closed candle, or every N minutes
  const smc = useApp((s) => s.prefs.smc);
  const [smcInfo, setSmcInfo] = useState<{ at: number; trend: 'bullish' | 'bearish' | null } | null>(null);
  useEffect(() => {
    if (!ctrl) return;
    let drawnBar: number | null = null;
    let drawnAt = 0;
    const run = () => {
      const trend = ctrl.applySmc(smc);
      drawnBar = ctrl.lastClosedTime();
      drawnAt = Date.now();
      setSmcInfo(smc.enabled && drawnBar !== null ? { at: drawnAt, trend } : null);
    };
    run();
    if (!smc.enabled) return;
    const timer = window.setInterval(() => {
      if (drawnBar === null) {
        if (ctrl.lastClosedTime() !== null) run();
      } else if (smc.refreshMinutes === 0 ? ctrl.lastClosedTime() !== drawnBar : Date.now() - drawnAt >= smc.refreshMinutes * 60_000) {
        run();
      }
    }, 2000);
    return () => clearInterval(timer);
  }, [ctrl, smc, cfg.symbol, cfg.tf, loading]);

  // hourly AI key levels
  const map = useApp((s) => s.levels[cfg.symbol]);
  const showLevels = useApp((s) => s.prefs.showLevels);
  useEffect(() => {
    ctrl?.setLevels(showLevels && map ? map.levels : []);
  }, [ctrl, map, showLevels, cfg.symbol, cfg.tf, loading]);

  // AI signal markers (Claude)
  useEffect(() => {
    ctrl?.setSignals(signals.filter((s) => s.symbol === cfg.symbol));
  }, [ctrl, signals, cfg.symbol, cfg.tf, loading]);

  // the same mouse controls as the heatmaps: wheel on the price scale (or Ctrl / Shift
  // + wheel) zooms price, and "Back to live" appears once the view has been moved
  const [moved, setMoved] = useState(false);
  useEffect(() => {
    const el = elRef.current;
    if (!ctrl || !el) return;
    let frame = 0;
    const check = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => setMoved(ctrl.isMoved()));
    };
    const onWheel = (e: WheelEvent) => {
      const overPriceScale = e.clientX > el.getBoundingClientRect().right - ctrl.priceAxisWidth();
      if (overPriceScale || e.ctrlKey || e.shiftKey) {
        // capture phase: stop the chart library from also zooming time
        e.preventDefault();
        e.stopPropagation();
        const delta = e.deltaY || e.deltaX; // Shift turns the wheel sideways in some browsers
        ctrl.zoomPrice(delta > 0 ? 1.15 : 1 / 1.15);
      }
      check();
    };
    el.addEventListener('wheel', onWheel, { capture: true, passive: false });
    window.addEventListener('pointerup', check);
    window.addEventListener('keyup', check);
    const timer = window.setInterval(check, 1000);
    return () => {
      el.removeEventListener('wheel', onWheel, { capture: true });
      window.removeEventListener('pointerup', check);
      window.removeEventListener('keyup', check);
      clearInterval(timer);
      cancelAnimationFrame(frame);
    };
  }, [ctrl]);

  const backToLive = () => {
    ctrl?.resetView();
    window.setTimeout(() => setMoved(ctrl?.isMoved() ?? false), 300);
  };

  const dec = decimalsFromTick(product?.tickSize ?? 0.01);
  const chg = ticker?.changePct24h;

  return (
    <div
      className={`fx-fade relative h-full w-full overflow-hidden bg-panel ${multi ? (isActive ? 'ring-1 ring-inset ring-accent/60' : '') : ''}`}
      onMouseDown={() => {
        if (!isActive) useApp.getState().setLayout({ active: index });
      }}
    >
      <div
        ref={elRef}
        className="absolute inset-0 top-7"
        // double-click resets the view (not while drawing or with a drawing selected)
        onDoubleClick={() => {
          const st = useApp.getState();
          if (!st.tool && !st.selected) backToLive();
        }}
        // closed-hand cursor while the chart is being dragged, like TradingView
        onPointerDown={(e) => {
          const el = e.currentTarget;
          if (e.button !== 0 || useApp.getState().tool) return;
          const x = e.clientX;
          const y = e.clientY;
          const move = (m: PointerEvent) => {
            if (Math.hypot(m.clientX - x, m.clientY - y) > 4) el.classList.add('panning');
          };
          const up = () => {
            el.classList.remove('panning');
            window.removeEventListener('pointermove', move);
            window.removeEventListener('pointerup', up);
          };
          window.addEventListener('pointermove', move);
          window.addEventListener('pointerup', up);
        }}
      />
      {moved && (
        <button className="btn-outline absolute right-24 top-9 z-20 whitespace-nowrap bg-panel px-2 py-0.5 text-[11px]" onClick={backToLive}>
          Back to live
        </button>
      )}
      {/* header */}
      <div className="absolute inset-x-0 top-0 z-20 flex h-7 items-center gap-2 border-b border-line bg-panel px-2 text-[12px]">
        <button
          className="font-semibold hover:text-accent"
          onClick={() => {
            useApp.getState().setLayout({ active: index });
            useApp.getState().openModal('symbol');
          }}
        >
          {cfg.symbol}
        </button>
        <span className="text-muted">{tfLabel(cfg.tf)}</span>
        {product && <span className="hidden truncate text-muted md:inline">· {product.description}</span>}
        {smcInfo && (
          <span className="hidden truncate text-[11px] text-muted lg:inline" title="Smart Money Concepts update automatically">
            SMC {smcInfo.trend && <span className={smcInfo.trend === 'bullish' ? 'text-up' : 'text-down'}>{smcInfo.trend}</span>} · updated{' '}
            {new Date(smcInfo.at).toLocaleTimeString([], { hour12: false })}
          </span>
        )}
        <span className="ml-auto flex items-center gap-2 num">
          {loading && <Spinner size={12} />}
          {ticker && (
            <>
              <Flash value={ticker.last} className="font-medium">{fmtPrice(ticker.last, dec)}</Flash>
              <span className={chg !== undefined && chg >= 0 ? 'text-up' : 'text-down'}>{fmtPct(chg)}</span>
            </>
          )}
        </span>
      </div>
      {error && (
        <div className="absolute left-1/2 top-1/2 z-20 -translate-x-1/2 -translate-y-1/2 rounded-md border border-down/50 bg-panel px-4 py-3 text-center text-[13px] shadow-lg">
          <div className="font-medium text-down">Could not load chart</div>
          <div className="mt-1 max-w-sm text-muted">{error}</div>
          <button className="btn-outline mt-3" onClick={() => ctrl && void ctrl.load(cfg.symbol, cfg.tf, product)}>
            Retry
          </button>
        </div>
      )}
      {ctrl && isActive && tool === 'brush' && (
        <div className="absolute inset-0 top-7 z-10">
          <BrushLayer
            controller={ctrl}
            color={drawColor}
            onDone={() => {
              if (!useApp.getState().prefs.stayInDrawMode) useApp.setState({ tool: null });
            }}
          />
        </div>
      )}
      {isActive && tool && ALL_TOOLS.find((t) => t.id === tool)?.hint && (
        <div className="pointer-events-none absolute left-1/2 top-9 z-20 -translate-x-1/2 rounded bg-black/70 px-3 py-1 text-[12px] text-white">
          {ALL_TOOLS.find((t) => t.id === tool)?.hint} · <span className="opacity-70">Esc to cancel</span>
        </div>
      )}
    </div>
  );
}
