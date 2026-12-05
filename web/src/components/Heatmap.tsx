import { useEffect, useRef, useState } from 'react';
import { api } from '../lib/api';
import { fmtCompact } from '../lib/format';
import { stream } from '../lib/stream';
import { useApp } from '../store/app';
import type { FlowColumn, Level } from '../types';
import { DEPTH_AXIS_H, DEPTH_LADDER_W, drawDepthMap } from './depthMapDraw';
import { smoothColumns } from './flowSmooth';

/**
 * Order-flow heatmap: resting order-book liquidity over time (colour), best
 * bid/ask lines, executed trades as bubbles (green = aggressive buys, red =
 * aggressive sells; area ~ volume) and the current book on the right.
 */

const SYMBOLS = ['XAUTUSD', 'ETHUSD'];
const WINDOWS = [2, 5, 15, 30, 60, 180, 360, 1440]; // minutes
const windowLabel = (m: number) => (m >= 60 ? `${m / 60}h` : `${m}m`);
/** minutes kept in server memory at full detail; anything older is loaded from disk on demand */
const LIVE_MINUTES = 180;
const AXIS_W = 62;
const AXIS_H = 18;
const DOM_W = 90;
const MAX_COLUMNS = 9000; // 3h of 2s columns plus merged older history

// colour ramp: black -> blue -> cyan -> white -> yellow -> orange
const STOPS: [number, number, number, number][] = [
  [0.0, 0, 0, 0],
  [0.12, 6, 28, 52],
  [0.35, 10, 82, 134],
  [0.55, 22, 148, 205],
  [0.7, 150, 215, 235],
  [0.78, 240, 248, 250],
  [0.88, 255, 222, 40],
  [1.0, 255, 138, 0],
];
const RAMP: string[] = Array.from({ length: 256 }, (_, i) => {
  const v = i / 255;
  let k = 1;
  while (k < STOPS.length - 1 && v > STOPS[k][0]) k++;
  const a = STOPS[k - 1];
  const b = STOPS[k];
  const f = Math.max(0, Math.min(1, (v - a[0]) / (b[0] - a[0])));
  return `rgb(${Math.round(a[1] + (b[1] - a[1]) * f)},${Math.round(a[2] + (b[2] - a[2]) * f)},${Math.round(a[3] + (b[3] - a[3]) * f)})`;
});

interface View {
  /** visible price rows (buckets) */
  rows: number;
  /** centre bucket when the user has panned; null = follow price */
  center: number | null;
  /** visible time span */
  spanMs: number;
  /** right edge when the user has scrolled back in time; null = live */
  end: number | null;
}

interface Data {
  symbol: string;
  step: number;
  columnMs: number;
  columns: FlowColumn[];
}

/** how recorded data is simplified for display: buckets per price row, and the averaging window */
interface Look {
  group: number;
  smoothMs: number;
}

const cache = new WeakMap<Data, { key: string; columns: FlowColumn[] }>();
function shown(data: Data, look: Look) {
  const cols = data.columns;
  const key = `${look.group}|${look.smoothMs}|${cols.length}|${cols[0]?.t}|${cols[cols.length - 1]?.t}`;
  let hit = cache.get(data);
  if (!hit || hit.key !== key) cache.set(data, (hit = { key, columns: smoothColumns(cols, look.group, look.smoothMs) }));
  return hit.columns;
}

function draw(canvas: HTMLCanvasElement, look: Look, data: Data, view: View, contrast: number, mouse: { x: number; y: number } | null, followRef: { current: number | null }, levels: Level[], depth: boolean) {
  const dpr = window.devicePixelRatio || 1;
  const W = canvas.clientWidth;
  const H = canvas.clientHeight;
  if (!W || !H) return;
  if (canvas.width !== Math.round(W * dpr) || canvas.height !== Math.round(H * dpr)) {
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
  }
  const g = canvas.getContext('2d')!;
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.fillStyle = '#000';
  g.fillRect(0, 0, W, H);

  const { columnMs } = data;
  const columns = shown(data, look);
  const step = data.step * look.group;
  const last = columns[columns.length - 1];
  if (!last) return;

  const plotW = Math.max(50, W - AXIS_W - DOM_W);
  const plotH = Math.max(50, H - AXIS_H);
  const now = view.end ?? last.t + columnMs;
  const span = view.spanMs;
  const from = now - span;
  const xOf = (t: number) => ((t - from) / span) * plotW;

  // follow price with a dead zone so the picture doesn't jitter on every tick
  // view.rows and view.center stay in recorded buckets; rows / center below are in displayed price rows
  const mid = (last.bid + last.ask) / 2 / data.step;
  if (followRef.current === null || Math.abs(mid - followRef.current) > view.rows * 0.2) followRef.current = Math.round(mid);
  const center = (view.center ?? followRef.current) / look.group;
  const rows = view.rows / look.group;
  if (depth) {
    drawDepthMap(g, W, H, { columns, step, columnMs, rows, center, spanMs: view.spanMs, end: view.end, contrast, mouse, levels });
    return;
  }
  const top = center + rows / 2;
  const rowH = plotH / rows;
  const yOfIdx = (idx: number) => (top - idx) * rowH; // centre of bucket idx
  const yOfPrice = (p: number) => yOfIdx(p / step);
  const firstIdx = Math.floor(top - rows) - 1;
  const lastIdx = Math.ceil(top) + 1;

  const visible = columns.filter((c) => c.t + columnMs >= from && c.t < now);

  // colour scale: a high percentile of visible sizes, so one huge order doesn't wash everything out
  const sample: number[] = [];
  const stride = Math.max(1, Math.floor(visible.length / 80));
  for (let i = visible.length - 1; i >= 0; i -= stride) {
    const c = visible[i];
    for (let idx = Math.max(firstIdx, c.lo); idx <= Math.min(lastIdx, c.lo + c.sizes.length - 1); idx++) {
      if (c.sizes[idx - c.lo] > 0) sample.push(c.sizes[idx - c.lo]);
    }
  }
  sample.sort((a, b) => a - b);
  const ref = (sample[Math.floor(sample.length * 0.97)] || 1) / contrast;
  const colorFor = (size: number) => RAMP[Math.min(255, Math.floor(Math.pow(size / (ref * 1.25), 0.75) * 255))];

  // ---- heatmap cells (columns merged when there are more of them than pixels)
  g.save();
  g.beginPath();
  g.rect(0, 0, plotW, plotH);
  g.clip();
  const colW = (columnMs / span) * plotW;
  const group = Math.max(1, Math.ceil(1.5 / colW));
  for (let i = 0; i < visible.length; i += group) {
    const c = visible[Math.min(visible.length - 1, i + group - 1)];
    const x = xOf(visible[i].t);
    const nextT = visible[i + group]?.t ?? c.t + columnMs;
    // don't stretch a column across a recording gap
    const w = Math.max(1, xOf(Math.min(nextT, c.t + (c.d ?? columnMs) * (group + 2))) - x) + 0.6;
    for (let idx = Math.max(firstIdx, c.lo); idx <= Math.min(lastIdx, c.lo + c.sizes.length - 1); idx++) {
      const size = c.sizes[idx - c.lo];
      if (size <= 0) continue;
      g.fillStyle = colorFor(size);
      g.fillRect(x, yOfIdx(idx) - rowH / 2, w, rowH + 0.6);
    }
  }

  // ---- best bid / ask
  for (const [key, color] of [['bid', '#22c55e'], ['ask', '#ef4444']] as const) {
    g.strokeStyle = color;
    g.lineWidth = 1.2;
    g.beginPath();
    let prevT = 0;
    let prevD = columnMs;
    for (const c of visible) {
      const x = xOf(c.t);
      const y = yOfPrice(c[key]);
      if (!prevT || c.t - prevT > Math.max(columnMs * 4, prevD * 1.5)) g.moveTo(x, y);
      else g.lineTo(x, y);
      g.lineTo(xOf(c.t + (c.d ?? columnMs)), y);
      prevT = c.t;
      prevD = c.d ?? columnMs;
    }
    g.stroke();
  }

  // ---- hourly AI key levels
  g.font = '10px Consolas, monospace';
  g.textAlign = 'left';
  g.textBaseline = 'bottom';
  for (const l of levels) {
    const y = yOfPrice(l.price);
    if (y < 0 || y > plotH) continue;
    const color = l.type === 'support' ? '#22c55e' : l.type === 'resistance' ? '#ef4444' : '#eab308';
    g.strokeStyle = color;
    g.lineWidth = l.strength >= 3 ? 1.8 : 1;
    g.setLineDash([7, 4]);
    g.beginPath();
    g.moveTo(0, y);
    g.lineTo(plotW, y);
    g.stroke();
    g.setLineDash([]);
    g.fillStyle = color;
    g.fillText(`${l.label} ${l.price.toFixed(2)}`, 6, y - 2);
  }

  // ---- trade bubbles, grouped into ~11px time slots and ~8px price slots
  const slotMs = Math.max(columnMs, (11 / plotW) * span);
  const priceGroup = Math.max(1, Math.round(8 / rowH));
  const bubbles = new Map<string, { t: number; sum: number; buy: number; sell: number }>();
  for (const c of visible) {
    const slot = Math.floor(c.t / slotMs);
    for (const [idx, buy, sell] of c.trades) {
      const key = `${slot}|${Math.floor(idx / priceGroup)}`;
      const b = bubbles.get(key) ?? { t: (slot + 0.5) * slotMs, sum: 0, buy: 0, sell: 0 };
      b.sum += idx * (buy + sell); // volume-weighted price
      b.buy += buy;
      b.sell += sell;
      bubbles.set(key, b);
    }
  }
  const list = [...bubbles.values()];
  const vols = list.map((b) => b.buy + b.sell).sort((a, b) => a - b);
  const volRef = vols[Math.floor(vols.length * 0.98)] || 1;
  list.sort((a, b) => b.buy + b.sell - (a.buy + a.sell)); // big first, small stay visible on top
  for (const b of list) {
    const vol = b.buy + b.sell;
    const radius = Math.max(1.5, Math.min(14, Math.sqrt(vol / volRef) * 11));
    const x = Math.min(plotW - radius, xOf(b.t));
    const y = yOfIdx(b.sum / vol);
    if (y < -radius || y > plotH + radius) continue;
    // pie: green share = aggressive buying, red share = aggressive selling
    const a0 = -Math.PI / 2;
    const a1 = a0 + (b.buy / vol) * Math.PI * 2;
    for (const [s, e, color] of [[a0, a1, '#22a45d'], [a1, a0 + Math.PI * 2, '#d63b4b']] as const) {
      if (e - s <= 0.001) continue;
      g.fillStyle = color;
      g.beginPath();
      g.moveTo(x, y);
      g.arc(x, y, radius, s, e);
      g.closePath();
      g.fill();
    }
    if (radius > 3) {
      const shade = g.createRadialGradient(x - radius * 0.35, y - radius * 0.35, 0, x, y, radius);
      shade.addColorStop(0, 'rgba(255,255,255,0.55)');
      shade.addColorStop(0.45, 'rgba(255,255,255,0.05)');
      shade.addColorStop(1, 'rgba(0,0,0,0.45)');
      g.fillStyle = shade;
      g.beginPath();
      g.arc(x, y, radius, 0, Math.PI * 2);
      g.fill();
    }
  }
  g.restore();

  // ---- current book (right strip)
  g.fillStyle = '#222';
  g.fillRect(plotW, 0, 1, plotH);
  let domMax = 1;
  for (let idx = Math.max(firstIdx, last.lo); idx <= Math.min(lastIdx, last.lo + last.sizes.length - 1); idx++) domMax = Math.max(domMax, last.sizes[idx - last.lo]);
  g.font = '10px Consolas, monospace';
  g.textBaseline = 'middle';
  for (let idx = Math.max(firstIdx, last.lo); idx <= Math.min(lastIdx, last.lo + last.sizes.length - 1); idx++) {
    const size = last.sizes[idx - last.lo];
    const y = yOfIdx(idx);
    if (size <= 0 || y < 0 || y > plotH) continue;
    g.fillStyle = colorFor(size);
    g.fillRect(plotW + 2, y - rowH / 2, Math.max(1, (size / domMax) * (DOM_W - 4)), Math.max(1, rowH - 0.5));
    if (rowH >= 10) {
      g.fillStyle = '#fff';
      g.textAlign = 'right';
      g.shadowColor = '#000';
      g.shadowBlur = 3;
      g.fillText(fmtCompact(size).replace(/\.00$/, ''), plotW + DOM_W - 3, y);
      g.shadowBlur = 0;
    }
  }

  // ---- price axis
  const decimals = step < 1 ? 2 : 0;
  const nice = [1, 2, 4, 10, 20, 40, 100, 200, 400];
  const every = nice.find((n) => n * rowH >= 22) ?? 400;
  g.textAlign = 'left';
  g.fillStyle = '#8a8a8a';
  for (let idx = Math.ceil((top - rows) / every) * every; idx <= top; idx += every) {
    const y = yOfIdx(idx);
    if (y > 5 && y < plotH - 5) g.fillText((idx * step).toFixed(decimals), plotW + DOM_W + 6, y);
  }
  for (const [price, color] of [[last.ask, '#ef4444'], [last.bid, '#16a34a']] as const) {
    const y = yOfPrice(price) + (color === '#ef4444' ? -6 : 6);
    g.fillStyle = color;
    g.fillRect(plotW + DOM_W + 1, y - 6, AXIS_W - 2, 12);
    g.fillStyle = '#fff';
    g.fillText(price.toFixed(2), plotW + DOM_W + 6, y);
  }

  // ---- time axis
  const tSteps = [15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200, 10800, 21600].map((s) => s * 1000);
  const tEvery = tSteps.find((s) => (s / span) * plotW >= 80) ?? 21_600_000;
  g.fillStyle = '#8a8a8a';
  g.textAlign = 'center';
  const time = (t: number) => new Date(t).toLocaleTimeString([], { hour12: false, hour: '2-digit', minute: '2-digit', ...(tEvery < 60_000 ? { second: '2-digit' } : {}) });
  for (let t = Math.ceil(from / tEvery) * tEvery; t < now; t += tEvery) {
    const x = xOf(t);
    if (x < 24 || x > plotW - 24) continue;
    g.fillStyle = 'rgba(255,255,255,0.12)';
    g.fillRect(x, 0, 1, plotH);
    g.fillStyle = '#8a8a8a';
    g.fillText(time(t), x, plotH + AXIS_H / 2 + 1);
  }

  // ---- crosshair
  if (mouse && mouse.x < plotW + DOM_W && mouse.y < plotH) {
    const idx = Math.round(top - mouse.y / rowH);
    const t = from + (Math.min(mouse.x, plotW) / plotW) * span;
    let col: FlowColumn | undefined = mouse.x > plotW ? last : undefined;
    if (!col) for (let i = visible.length - 1; i >= 0; i--) if (visible[i].t <= t) { col = visible[i]; break; }
    const size = col ? col.sizes[idx - col.lo] ?? 0 : 0;
    const trade = col?.trades.find((x) => x[0] === idx);
    g.strokeStyle = 'rgba(255,255,255,0.45)';
    g.setLineDash([3, 3]);
    g.beginPath();
    g.moveTo(0, mouse.y);
    g.lineTo(plotW + DOM_W, mouse.y);
    g.moveTo(mouse.x, 0);
    g.lineTo(mouse.x, plotH);
    g.stroke();
    g.setLineDash([]);
    const lines = [
      `${(idx * step).toFixed(2)}  ${new Date(t).toLocaleTimeString([], { hour12: false })}`,
      `Resting: ${Math.round(size).toLocaleString()} contracts`,
      ...(trade ? [`Traded: buy ${Math.round(trade[1])} / sell ${Math.round(trade[2])}`] : []),
    ];
    g.font = '11px Consolas, monospace';
    const bw = Math.max(...lines.map((l) => g.measureText(l).width)) + 14;
    const bx = mouse.x + bw + 16 > plotW ? mouse.x - bw - 10 : mouse.x + 10;
    const by = Math.min(mouse.y + 10, plotH - lines.length * 15 - 8);
    g.fillStyle = 'rgba(0,0,0,0.88)';
    g.fillRect(bx, by, bw, lines.length * 15 + 6);
    g.strokeStyle = '#333';
    g.strokeRect(bx, by, bw, lines.length * 15 + 6);
    g.fillStyle = '#e6e6e6';
    g.textAlign = 'left';
    lines.forEach((l, i) => g.fillText(l, bx + 7, by + 11 + i * 15));
  }
}

type Zone = 'plot' | 'price' | 'time';
const plotWidth = (w: number, depth: boolean) => Math.max(50, w - (depth ? DEPTH_LADDER_W : AXIS_W + DOM_W));
const plotHeight = (h: number, depth: boolean) => Math.max(50, h - (depth ? DEPTH_AXIS_H : AXIS_H));
const zoneAt = (r: DOMRect, x: number, y: number, depth: boolean): Zone =>
  y > r.height - AXIS_H ? 'time' : x > plotWidth(r.width, depth) ? 'price' : 'plot';
const cursorFor = (z: Zone, dragging: boolean) => (z === 'price' ? 'ns-resize' : z === 'time' ? 'ew-resize' : dragging ? 'grabbing' : 'crosshair');
const clampRows = (v: number) => Math.max(20, Math.min(320, v));
const clampSpan = (ms: number) => Math.max(60_000, Math.min(1440 * 60_000, ms));

export function Heatmap({ variant = 'classic' }: { variant?: 'classic' | 'depth' }) {
  const depth = variant === 'depth';
  const chartSymbol = useApp((s) => s.layout.charts[s.layout.active].symbol);
  const [symbol, setSymbol] = useState(SYMBOLS.includes(chartSymbol) ? chartSymbol : 'ETHUSD');
  const [minutes, setMinutes] = useState(5);
  const [contrast, setContrast] = useState(1);
  const [rowUsd, setRowUsd] = useState(1);
  const [smoothSec, setSmoothSec] = useState(10);
  const [panned, setPanned] = useState(false);
  const [info, setInfo] = useState<{ since: number | null; error: string | null }>({ since: null, error: null });

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const data = useRef<Data>({ symbol, step: 0.25, columnMs: 2000, columns: [] });
  const view = useRef<View>({ rows: depth ? 130 : 70, center: null, spanMs: 5 * 60_000, end: null });
  const follow = useRef<number | null>(null);
  const mouse = useRef<{ x: number; y: number } | null>(null);
  const drag = useRef<{ zone: Zone; x: number; y: number; center: number; end: number; spanMs: number; rows: number; moved: boolean } | null>(null);
  const map = useApp((s) => s.levels[symbol]);
  const showLevels = useApp((s) => s.prefs.showLevels);
  const levels = showLevels && map ? map.levels : [];
  const settings = useRef({ contrast, levels, rowUsd, smoothSec });
  settings.current = { contrast, levels, rowUsd, smoothSec };
  const frame = useRef(0);
  /** minutes of history already requested; zooming out further loads older, stored history */
  const loaded = useRef(LIVE_MINUTES);
  const loadMore = useRef<(minutes: number) => void>(() => {});

  const redraw = () => {
    cancelAnimationFrame(frame.current);
    frame.current = requestAnimationFrame(() => {
      const c = canvasRef.current;
      const { rowUsd: usd, smoothSec: sec } = settings.current;
      const look = { group: Math.max(1, Math.round(usd / data.current.step)), smoothMs: sec * 1000 };
      if (c) draw(c, look, data.current, view.current, settings.current.contrast, mouse.current, follow, settings.current.levels, depth);
    });
  };

  // follow the active chart's symbol when it is one we record
  useEffect(() => {
    if (SYMBOLS.includes(chartSymbol)) setSymbol(chartSymbol);
  }, [chartSymbol]);

  useEffect(() => {
    let alive = true;
    data.current = { symbol, step: 0.25, columnMs: 2000, columns: [] };
    view.current.center = null;
    view.current.end = null;
    follow.current = null;
    setPanned(false);
    setInfo({ since: null, error: null });
    redraw();

    const merge = (cols: FlowColumn[]) => {
      const map = new Map(data.current.columns.map((c) => [c.t, c]));
      for (const c of cols) map.set(c.t, c);
      data.current.columns = [...map.values()].sort((a, b) => a.t - b.t).slice(-MAX_COLUMNS);
    };
    loaded.current = LIVE_MINUTES;
    const load = async (minutes = loaded.current) => {
      try {
        const h = await api.get<Data>(`/api/flow/${symbol}?minutes=${minutes}`);
        if (!alive) return;
        data.current.step = h.step;
        data.current.columnMs = h.columnMs;
        merge(h.columns);
        setInfo({ since: data.current.columns[0]?.t ?? null, error: null });
        redraw();
      } catch (e) {
        if (alive) setInfo({ since: null, error: (e as Error).message });
      }
    };
    const off = stream.subscribeFlow(symbol, (c) => {
      const cols = data.current.columns;
      if (!cols.length || c.t > cols[cols.length - 1].t) {
        cols.push(c);
        if (cols.length > MAX_COLUMNS) cols.shift();
      }
      setInfo((i) => (i.since ? i : { since: c.t, error: null }));
      redraw();
    });
    loadMore.current = (spanMinutes: number) => {
      if (spanMinutes <= loaded.current) return;
      loaded.current = spanMinutes <= 360 ? 360 : 1440;
      void load(loaded.current);
    };
    const offResync = stream.onResync(() => void load());
    void load();
    return () => {
      alive = false;
      off();
      offResync();
    };
  }, [symbol]);

  useEffect(redraw, [contrast, map, showLevels, rowUsd, smoothSec]);

  /** time window buttons */
  const pickWindow = (m: number) => {
    setMinutes(m);
    view.current.spanMs = m * 60_000;
    loadMore.current(m);
    redraw();
  };

  useEffect(() => {
    const c = canvasRef.current!;
    const ro = new ResizeObserver(redraw);
    ro.observe(c);
    // native listener: React's wheel handler is passive and can't preventDefault
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const v = view.current;
      const r = c.getBoundingClientRect();
      const x = e.clientX - r.left;
      const factor = e.deltaY > 0 ? 1.15 : 1 / 1.15;
      // like TradingView: wheel zooms time; over the price axis (or with Ctrl / Shift) it zooms price
      if (zoneAt(r, x, e.clientY - r.top, depth) === 'price' || e.ctrlKey || e.shiftKey) {
        v.rows = clampRows(v.rows * factor);
      } else {
        const cols = data.current.columns;
        const latest = cols.length ? cols[cols.length - 1].t + data.current.columnMs : Date.now();
        const end = v.end ?? latest;
        const span = clampSpan(v.spanMs * factor);
        if (v.end !== null) {
          // keep the time under the cursor in place while scrolled back
          const frac = Math.min(1, Math.max(0, x / plotWidth(r.width, depth)));
          const anchor = end - v.spanMs * (1 - frac);
          const next = anchor + span * (1 - frac);
          v.end = next >= latest ? null : next;
        }
        v.spanMs = span;
        setMinutes(span / 60_000);
        loadMore.current(span / 60_000);
        setPanned(v.end !== null || v.center !== null);
      }
      redraw();
    };
    c.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      ro.disconnect();
      c.removeEventListener('wheel', onWheel);
      cancelAnimationFrame(frame.current);
    };
  }, []);

  const recenter = () => {
    view.current.center = null;
    view.current.end = null;
    follow.current = null;
    setPanned(false);
    redraw();
  };

  return (
    <div className="flex h-full w-full flex-col bg-black">
      <div className="flex h-8 shrink-0 items-center gap-1 border-b border-line px-2 text-[12px]">
        <span className="mr-1 whitespace-nowrap font-semibold">{depth ? 'Depth map' : 'Order-flow heatmap'}</span>
        {SYMBOLS.map((s) => (
          <button key={s} className={`rounded px-2 py-0.5 hover:bg-panel2 ${symbol === s ? 'bg-panel2 text-accent' : 'text-muted'}`} onClick={() => setSymbol(s)}>
            {s}
          </button>
        ))}
        <span className="mx-1 h-4 w-px bg-line" />
        {WINDOWS.map((m) => (
          <button key={m} className={`rounded px-1.5 py-0.5 hover:bg-panel2 ${minutes === m ? 'text-accent' : 'text-muted'}`} onClick={() => pickWindow(m)}>
            {windowLabel(m)}
          </button>
        ))}
        <span className="mx-1 h-4 w-px bg-line" />
        <label className="flex items-center gap-1 whitespace-nowrap text-muted" title="Height of one price row. Wider rows keep re-placed orders in the same line">
          Row
          <select className="rounded bg-panel2 px-1 py-0.5 text-fg" value={rowUsd} onChange={(e) => setRowUsd(Number(e.target.value))}>
            {[0.25, 0.5, 1, 2, 5].map((v) => (
              <option key={v} value={v}>
                ${v}
              </option>
            ))}
          </select>
        </label>
        <label className="mr-1 flex items-center gap-1 whitespace-nowrap text-muted" title="Average each price row over this time. Off shows every raw update">
          Smooth
          <select className="rounded bg-panel2 px-1 py-0.5 text-fg" value={smoothSec} onChange={(e) => setSmoothSec(Number(e.target.value))}>
            {[0, 10, 30, 60].map((v) => (
              <option key={v} value={v}>
                {v ? `${v}s` : 'off'}
              </option>
            ))}
          </select>
        </label>
        <label className="flex items-center gap-1 text-muted" title="Colour intensity">
          Intensity
          <input type="range" min={0.4} max={3} step={0.1} value={contrast} onChange={(e) => setContrast(Number(e.target.value))} className="w-20 accent-amber-500" />
        </label>
        {panned && (
          <button className="btn-outline ml-1 whitespace-nowrap px-2 py-0 text-[11px]" onClick={recenter}>
            Back to live
          </button>
        )}
        <span className="ml-auto hidden truncate text-[11px] text-muted lg:inline">
          {info.since ? `history from ${new Date(info.since).toLocaleString([], { hour12: false, month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })} (kept 24h, survives restarts)` : ''} · drag = move · scroll = zoom time · drag axes = stretch · double-click = reset
        </span>
      </div>
      <div className="relative min-h-0 flex-1">
        <canvas
          ref={canvasRef}
          className="absolute inset-0 h-full w-full cursor-crosshair touch-none"
          onPointerDown={(e) => {
            if (e.button !== 0) return;
            const r = e.currentTarget.getBoundingClientRect();
            const center = view.current.center ?? follow.current;
            const cols = data.current.columns;
            if (center === null || !cols.length) return;
            e.currentTarget.setPointerCapture(e.pointerId); // keep dragging outside the canvas
            drag.current = {
              zone: zoneAt(r, e.clientX - r.left, e.clientY - r.top, depth),
              x: e.clientX,
              y: e.clientY,
              center,
              end: view.current.end ?? cols[cols.length - 1].t + data.current.columnMs,
              spanMs: view.current.spanMs,
              rows: view.current.rows,
              moved: false,
            };
          }}
          onPointerUp={(e) => {
            drag.current = null;
            const r = e.currentTarget.getBoundingClientRect();
            e.currentTarget.style.cursor = cursorFor(zoneAt(r, e.clientX - r.left, e.clientY - r.top, depth), false);
          }}
          onPointerCancel={() => (drag.current = null)}
          onPointerMove={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            mouse.current = { x: e.clientX - r.left, y: e.clientY - r.top };
            const d = drag.current;
            const v = view.current;
            e.currentTarget.style.cursor = cursorFor(d ? d.zone : zoneAt(r, mouse.current.x, mouse.current.y, depth), Boolean(d?.moved));
            if (d) {
              const dx = e.clientX - d.x;
              const dy = e.clientY - d.y;
              if (d.moved || Math.hypot(dx, dy) > 3) {
                d.moved = true;
                if (d.zone === 'price') {
                  v.rows = clampRows(d.rows * Math.exp(dy / 200));
                } else if (d.zone === 'time') {
                  v.spanMs = clampSpan(d.spanMs * Math.exp(-dx / 250));
                  setMinutes(v.spanMs / 60_000);
                  loadMore.current(v.spanMs / 60_000);
                } else {
                  const cols = data.current.columns;
                  const latest = cols[cols.length - 1].t + data.current.columnMs;
                  const oldest = cols[0].t;
                  const end = d.end - (dx / plotWidth(r.width, depth)) * v.spanMs;
                  // dragged back to the newest data = live again; never scroll entirely past the oldest
                  v.end = end >= latest ? null : Math.max(end, oldest + v.spanMs * 0.15);
                  v.center = d.center + dy / (plotHeight(r.height, depth) / v.rows);
                }
                setPanned(v.end !== null || v.center !== null);
              }
            }
            redraw();
          }}
          onPointerLeave={() => {
            mouse.current = null;
            redraw();
          }}
          onDoubleClick={recenter}
        />
        {(info.error || !info.since) && (
          <div className="pointer-events-none absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 text-center text-[13px] text-muted">
            {info.error ?? 'Recording the order book… the heatmap fills from the right.'}
          </div>
        )}
      </div>
    </div>
  );
}
