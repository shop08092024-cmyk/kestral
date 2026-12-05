import type { FlowColumn, Level } from '../types';

/**
 * Bookmap-style "depth map": liquidity heatmap (dark blue -> white -> yellow ->
 * red), best bid / ask lines, trade bubbles, volume bars, a cumulative volume
 * delta panel, and a right-hand ladder with the current order book (COB), the
 * volume traded in the visible window (CVP) and over all loaded history (SVP).
 */

const PRICE_W = 60;
const COB_W = 84;
const CVP_W = 72;
const SVP_W = 72;
const LADDER_W = PRICE_W + COB_W + CVP_W + SVP_W;
export const DEPTH_LADDER_W = LADDER_W;
const AXIS_H = 18;
const HEAD_H = 20;
const CVD_H = 74;
/** everything that is not the price plot vertically */
export const DEPTH_AXIS_H = AXIS_H + HEAD_H + CVD_H;
const VOL_H = 46;

const BUY = '#2ecc71';
const SELL = '#e8503f';
const BUY_A = 'rgba(46,204,113,0.8)';
const SELL_A = 'rgba(232,80,63,0.8)';
const BG = '#050d1a';

// dark navy -> blue -> light blue -> white -> yellow -> orange -> red (low liquidity stays visible as blue)
const STOPS: [number, number, number, number][] = [
  [0.0, 6, 16, 34],
  [0.14, 10, 38, 78],
  [0.32, 18, 78, 140],
  [0.48, 36, 128, 190],
  [0.6, 150, 205, 232],
  [0.68, 238, 244, 246],
  [0.77, 250, 226, 80],
  [0.88, 246, 140, 22],
  [1.0, 222, 38, 22],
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

const short = (v: number) => {
  const a = Math.abs(v);
  const s = a >= 1e6 ? `${(a / 1e6).toFixed(1)}M` : a >= 1e4 ? `${Math.round(a / 1e3)}K` : a >= 1e3 ? `${(a / 1e3).toFixed(1)}K` : String(Math.round(a));
  return v < 0 ? `-${s}` : s;
};

export interface DepthDrawArgs {
  columns: FlowColumn[];
  step: number;
  columnMs: number;
  rows: number;
  /** centre bucket */
  center: number;
  spanMs: number;
  /** right edge when scrolled back; null = live */
  end: number | null;
  contrast: number;
  mouse: { x: number; y: number } | null;
  levels: Level[];
}

const TIME_STEPS = [15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200, 10800, 21600].map((s) => s * 1000);

export function drawDepthMap(g: CanvasRenderingContext2D, W: number, H: number, a: DepthDrawArgs) {
  const { columns, step, columnMs, rows, center, spanMs: span, end, contrast, mouse, levels } = a;
  const last = columns[columns.length - 1];
  if (!last) return;
  const dur = (c: FlowColumn) => c.d ?? columnMs;

  const plotW = Math.max(50, W - LADDER_W);
  const plotH = Math.max(50, H - DEPTH_AXIS_H);
  const plotBottom = HEAD_H + plotH;
  const cvdTop = plotBottom;
  const now = end ?? last.t + columnMs;
  const from = now - span;
  const top = center + rows / 2;
  const rowH = plotH / rows;
  const xOf = (t: number) => ((t - from) / span) * plotW;
  const yOfIdx = (idx: number) => HEAD_H + (top - idx) * rowH;
  const yOfPrice = (p: number) => yOfIdx(p / step);
  const firstIdx = Math.floor(top - rows);
  const lastIdx = Math.ceil(top);
  const eachBucket = (c: FlowColumn, fn: (idx: number, size: number) => void) => {
    for (let idx = Math.max(firstIdx, c.lo); idx <= Math.min(lastIdx, c.lo + c.sizes.length - 1); idx++) {
      if (c.sizes[idx - c.lo] > 0) fn(idx, c.sizes[idx - c.lo]);
    }
  };

  const visible = columns.filter((c) => c.t + dur(c) >= from && c.t < now);

  // colour reference: high percentile so only really large orders turn orange / red
  const sample: number[] = [];
  const stride = Math.max(1, Math.floor(visible.length / 80));
  for (let i = visible.length - 1; i >= 0; i -= stride) eachBucket(visible[i], (_, s) => sample.push(s));
  sample.sort((x, y) => x - y);
  const ref = (sample[Math.floor(sample.length * 0.985)] || 1) / contrast;
  const colorFor = (size: number) => RAMP[Math.min(255, Math.floor(Math.pow(size / ref, 0.7) * 255))];

  // ------------------------------------------------------------ plot background + heatmap
  g.fillStyle = BG;
  g.fillRect(0, HEAD_H, plotW, plotH + CVD_H);
  g.save();
  g.beginPath();
  g.rect(0, HEAD_H, plotW, plotH);
  g.clip();

  const colW = (columnMs / span) * plotW;
  const group = Math.max(1, Math.ceil(1.2 / colW));
  const cellH = Math.max(1, rowH * 0.9);
  for (let i = 0; i < visible.length; i += group) {
    const c = visible[Math.min(visible.length - 1, i + group - 1)];
    const x = xOf(visible[i].t);
    const nextT = visible[i + group]?.t ?? c.t + dur(c);
    // never stretch a column across a recording gap
    const w = Math.max(1, xOf(Math.min(nextT, c.t + dur(c) * (group + 2))) - x) + 0.6;
    eachBucket(c, (idx, size) => {
      g.fillStyle = colorFor(size);
      g.fillRect(x, yOfIdx(idx) - cellH / 2, w, cellH);
    });
  }

  // time grid
  const tEvery = TIME_STEPS.find((s) => (s / span) * plotW >= 90) ?? 21_600_000;
  g.strokeStyle = 'rgba(255,255,255,0.22)';
  g.setLineDash([1, 4]);
  g.lineWidth = 1;
  for (let t = Math.ceil(from / tEvery) * tEvery; t < now; t += tEvery) {
    g.beginPath();
    g.moveTo(xOf(t), HEAD_H);
    g.lineTo(xOf(t), plotBottom);
    g.stroke();
  }
  g.setLineDash([]);

  // hourly AI key levels
  g.font = '10px Consolas, monospace';
  g.textAlign = 'left';
  g.textBaseline = 'bottom';
  for (const l of levels) {
    const y = yOfPrice(l.price);
    const color = l.type === 'support' ? BUY : l.type === 'resistance' ? SELL : '#eab308';
    g.strokeStyle = color;
    g.setLineDash([8, 5]);
    g.beginPath();
    g.moveTo(0, y);
    g.lineTo(plotW, y);
    g.stroke();
    g.setLineDash([]);
    g.fillStyle = color;
    g.fillText(`${l.label} ${l.price.toFixed(2)}`, 6, y - 2);
  }

  // best bid (green) and best ask (red) as step lines
  for (const [key, color] of [['ask', SELL], ['bid', BUY]] as const) {
    g.strokeStyle = color;
    g.lineWidth = 1.6;
    g.beginPath();
    let prev: FlowColumn | null = null;
    for (const c of visible) {
      const x = xOf(c.t);
      const y = yOfPrice(c[key]);
      if (!prev || c.t - prev.t > Math.max(columnMs * 4, dur(prev) * 1.5)) g.moveTo(x, y);
      else g.lineTo(x, y);
      g.lineTo(xOf(c.t + dur(c)), y);
      prev = c;
    }
    g.stroke();
  }
  // dashed bid / ask extension to the right edge
  if (end === null) {
    g.setLineDash([5, 4]);
    for (const [price, color] of [[last.ask, SELL], [last.bid, BUY]] as const) {
      g.strokeStyle = color;
      g.beginPath();
      g.moveTo(xOf(last.t + columnMs), yOfPrice(price));
      g.lineTo(plotW, yOfPrice(price));
      g.stroke();
    }
    g.setLineDash([]);
  }

  // trade bubbles: colour = dominant aggressor, area ~ volume
  const slotMs = Math.max(columnMs, (14 / plotW) * span);
  const priceGroup = Math.max(1, Math.round(10 / rowH));
  const bmap = new Map<string, { t: number; sum: number; buy: number; sell: number }>();
  for (const c of visible) {
    const slot = Math.floor(c.t / slotMs);
    for (const [idx, buy, sell] of c.trades) {
      const key = `${slot}|${Math.floor(idx / priceGroup)}`;
      const b = bmap.get(key) ?? { t: (slot + 0.5) * slotMs, sum: 0, buy: 0, sell: 0 };
      b.sum += idx * (buy + sell);
      b.buy += buy;
      b.sell += sell;
      bmap.set(key, b);
    }
  }
  const bubbles = [...bmap.values()].sort((x, y) => y.buy + y.sell - (x.buy + x.sell));
  const refB = bubbles[Math.floor(bubbles.length * 0.02)];
  const volRef = refB ? refB.buy + refB.sell : 1;
  for (const b of bubbles) {
    const vol = b.buy + b.sell;
    const radius = Math.min(22, Math.sqrt(vol / volRef) * 15);
    if (radius < 2.5) continue; // small prints are left to the bid / ask lines
    const x = Math.min(plotW - radius, xOf(b.t));
    const y = yOfIdx(b.sum / vol);
    const rgb = b.buy >= b.sell ? '46,204,113' : '232,80,63';
    const fill = g.createRadialGradient(x - radius * 0.35, y - radius * 0.35, 0, x, y, radius);
    fill.addColorStop(0, `rgba(${rgb},1)`);
    fill.addColorStop(1, `rgba(${rgb},0.6)`);
    g.fillStyle = fill;
    g.beginPath();
    g.arc(x, y, radius, 0, Math.PI * 2);
    g.fill();
    g.strokeStyle = 'rgba(255,255,255,0.45)';
    g.lineWidth = 0.8;
    g.stroke();
  }

  // volume bars along the bottom of the plot, per time slot (green buys on top of red sells)
  const vSlotMs = Math.max(columnMs, (5 / plotW) * span);
  const vol = new Map<number, { buy: number; sell: number }>();
  for (const c of visible) {
    const k = Math.floor(c.t / vSlotMs);
    const v = vol.get(k) ?? { buy: 0, sell: 0 };
    for (const [, b, s] of c.trades) {
      v.buy += b;
      v.sell += s;
    }
    vol.set(k, v);
  }
  const volMax = Math.max(1, ...[...vol.values()].map((v) => v.buy + v.sell));
  const barW = Math.max(1, (vSlotMs / span) * plotW - 1);
  for (const [k, v] of vol) {
    const x = xOf(k * vSlotMs);
    const hs = (v.sell / volMax) * VOL_H;
    const hb = (v.buy / volMax) * VOL_H;
    g.fillStyle = SELL_A;
    g.fillRect(x, plotBottom - hs, barW, hs);
    g.fillStyle = BUY_A;
    g.fillRect(x, plotBottom - hs - hb, barW, hb);
  }
  g.restore();

  // ------------------------------------------------------------ cumulative volume delta panel
  g.fillStyle = '#0b1320';
  g.fillRect(0, cvdTop, plotW, CVD_H);
  g.fillStyle = '#262626';
  g.fillRect(0, cvdTop, plotW + LADDER_W, 1);
  const cvd: { x: number; v: number }[] = [];
  let run = 0;
  for (const c of visible) {
    for (const [, b, s] of c.trades) run += b - s;
    cvd.push({ x: xOf(c.t + dur(c)), v: run });
  }
  if (cvd.length > 1) {
    const lo = Math.min(0, ...cvd.map((p) => p.v));
    const hi = Math.max(0, ...cvd.map((p) => p.v));
    const range = hi - lo || 1;
    const yOf = (v: number) => cvdTop + 8 + (1 - (v - lo) / range) * (CVD_H - 16);
    g.strokeStyle = 'rgba(255,255,255,0.25)';
    g.setLineDash([2, 3]);
    g.beginPath();
    g.moveTo(0, yOf(0));
    g.lineTo(plotW, yOf(0));
    g.stroke();
    g.setLineDash([]);
    g.strokeStyle = run >= 0 ? '#38bdf8' : '#fb923c';
    g.lineWidth = 1.5;
    g.beginPath();
    cvd.forEach((p, i) => (i ? g.lineTo(p.x, yOf(p.v)) : g.moveTo(p.x, yOf(p.v))));
    g.stroke();
  }
  g.font = '10px Consolas, monospace';
  g.textAlign = 'left';
  g.textBaseline = 'top';
  g.fillStyle = '#9aa4ad';
  g.fillText(`CVD (buys - sells, visible window)  ${run >= 0 ? '+' : ''}${short(run)}`, 6, cvdTop + 4);

  // ------------------------------------------------------------ ladder: price | COB | CVP | SVP
  const priceX = plotW;
  const cobX = priceX + PRICE_W;
  const cvpX = cobX + COB_W;
  const svpX = cvpX + CVP_W;
  g.fillStyle = '#05080d';
  g.fillRect(plotW, HEAD_H, LADDER_W, plotH + CVD_H);
  const rowGroup = Math.max(1, Math.ceil(12 / rowH)); // keep ladder text readable
  const lastMid = (last.bid + last.ask) / 2;
  const cob = new Map<number, { bid: number; ask: number }>();
  eachBucket(last, (idx, size) => {
    const key = Math.floor(idx / rowGroup);
    const v = cob.get(key) ?? { bid: 0, ask: 0 };
    if (idx * step >= lastMid) v.ask += size;
    else v.bid += size;
    cob.set(key, v);
  });
  const profile = (list: FlowColumn[]) => {
    const m = new Map<number, { buy: number; sell: number }>();
    for (const c of list) {
      for (const [idx, buy, sell] of c.trades) {
        if (idx < firstIdx || idx > lastIdx) continue;
        const key = Math.floor(idx / rowGroup);
        const v = m.get(key) ?? { buy: 0, sell: 0 };
        v.buy += buy;
        v.sell += sell;
        m.set(key, v);
      }
    }
    return m;
  };
  const cvp = profile(visible);
  const svp = profile(columns);
  const maxOf = (m: Map<number, { buy: number; sell: number }>) => Math.max(1, ...[...m.values()].map((v) => v.buy + v.sell));
  const cobMax = Math.max(1, ...[...cob.values()].map((v) => v.bid + v.ask));
  const cvpMax = maxOf(cvp);
  const svpMax = maxOf(svp);

  g.save();
  g.beginPath();
  g.rect(plotW, HEAD_H, LADDER_W, plotH);
  g.clip();
  g.textBaseline = 'middle';
  g.font = '10px Consolas, monospace';
  const bandH = rowGroup * rowH;
  const h = Math.max(1, bandH - 1);
  // highlight the current price row across the ladder
  const yNow = yOfPrice(last.bid);
  g.fillStyle = '#1d2a3a';
  g.fillRect(plotW, yNow - Math.max(7, h / 2), LADDER_W, Math.max(14, h));
  const drawProfile = (x: number, width: number, v: { buy: number; sell: number } | undefined, max: number, y: number) => {
    if (!v) return;
    const total = v.buy + v.sell;
    const full = Math.max(1, (total / max) * (width - 3));
    const sellW = full * (v.sell / total);
    g.fillStyle = SELL_A;
    g.fillRect(x + 1, y - h / 2, sellW, h);
    g.fillStyle = BUY_A;
    g.fillRect(x + 1 + sellW, y - h / 2, full - sellW, h);
    if (h >= 9) {
      g.fillStyle = '#fff';
      g.fillText(short(total), x + 3, y);
    }
  };
  for (let key = Math.floor(firstIdx / rowGroup); key <= Math.floor(lastIdx / rowGroup); key++) {
    const y = yOfIdx(key * rowGroup + (rowGroup - 1) / 2);
    g.fillStyle = '#9aa4ad';
    g.textAlign = 'left';
    g.fillText((key * rowGroup * step).toFixed(2), priceX + 5, y);
    const book = cob.get(key);
    if (book) {
      const total = book.bid + book.ask;
      g.fillStyle = book.ask > book.bid ? 'rgba(214,60,48,0.85)' : 'rgba(34,170,90,0.85)';
      g.fillRect(cobX + 1, y - h / 2, Math.max(1, (total / cobMax) * (COB_W - 3)), h);
      if (h >= 9) {
        g.fillStyle = '#fff';
        g.fillText(short(total), cobX + 3, y);
      }
    }
    drawProfile(cvpX, CVP_W, cvp.get(key), cvpMax, y);
    drawProfile(svpX, SVP_W, svp.get(key), svpMax, y);
  }
  // current price tag
  g.fillStyle = '#000';
  g.fillRect(priceX + 1, yNow - 7, PRICE_W - 2, 14);
  g.strokeStyle = SELL;
  g.strokeRect(priceX + 1.5, yNow - 6.5, PRICE_W - 3, 13);
  g.fillStyle = '#fff';
  g.textAlign = 'left';
  g.fillText(last.bid.toFixed(2), priceX + 5, yNow);
  g.restore();

  g.fillStyle = '#262626';
  for (const x of [priceX, cobX, cvpX, svpX]) g.fillRect(x, HEAD_H, 1, plotH + CVD_H);

  // ladder footer: what the columns mean
  g.font = '10px Consolas, monospace';
  g.textAlign = 'left';
  g.textBaseline = 'top';
  g.fillStyle = '#6b7680';
  ['COB = current order book', 'CVP = volume, visible window', 'SVP = volume, all loaded history'].forEach((t, i) => g.fillText(t, priceX + 6, cvdTop + 8 + i * 14));

  // ------------------------------------------------------------ header: column titles + imbalance / delta
  g.fillStyle = '#000';
  g.fillRect(0, 0, W, HEAD_H);
  g.font = '11px Consolas, monospace';
  g.textBaseline = 'middle';
  g.textAlign = 'center';
  g.fillStyle = '#cfd6dc';
  g.fillText('COB', cobX + COB_W / 2, HEAD_H / 2);
  g.fillText('CVP', cvpX + CVP_W / 2, HEAD_H / 2);
  g.fillText('SVP', svpX + SVP_W / 2, HEAD_H / 2);

  let bidDepth = 0;
  let askDepth = 0;
  for (const v of cob.values()) {
    bidDepth += v.bid;
    askDepth += v.ask;
  }
  let buys = 0;
  let sells = 0;
  for (const c of visible) for (const [, b, s] of c.trades) {
    buys += b;
    sells += s;
  }
  const meter = (x: number, label: string, plus: number, minus: number) => {
    const total = plus + minus;
    const pct = total ? Math.round(((plus - minus) / total) * 100) : 0;
    g.textAlign = 'left';
    g.fillStyle = '#cfd6dc';
    g.fillText(`${label} ${pct >= 0 ? '+' : ''}${pct}%`, x, HEAD_H / 2);
    const bx = x + 118;
    const share = total ? plus / total : 0.5;
    g.fillStyle = BUY;
    g.fillRect(bx, 6, 90 * share, 8);
    g.fillStyle = SELL;
    g.fillRect(bx + 90 * share, 6, 90 * (1 - share), 8);
  };
  meter(8, 'Book', bidDepth, askDepth);
  meter(240, 'Volume', buys, sells);

  // time axis
  g.fillStyle = '#000';
  g.fillRect(0, H - AXIS_H, W, AXIS_H);
  g.textAlign = 'center';
  g.fillStyle = '#8a8a8a';
  g.font = '10px Consolas, monospace';
  for (let t = Math.ceil(from / tEvery) * tEvery; t < now; t += tEvery) {
    const x = xOf(t);
    if (x < 26 || x > plotW - 26) continue;
    g.fillText(new Date(t).toLocaleTimeString([], { hour12: false, hour: '2-digit', minute: '2-digit', ...(tEvery < 60_000 ? { second: '2-digit' } : {}) }), x, H - AXIS_H / 2);
  }

  // ------------------------------------------------------------ crosshair
  if (mouse && mouse.x < plotW && mouse.y > HEAD_H && mouse.y < plotBottom) {
    const idx = Math.round(top - (mouse.y - HEAD_H) / rowH);
    const t = from + (mouse.x / plotW) * span;
    let col: FlowColumn | undefined;
    for (let i = visible.length - 1; i >= 0; i--) if (visible[i].t <= t) { col = visible[i]; break; }
    const size = col ? col.sizes[idx - col.lo] ?? 0 : 0;
    const trade = col?.trades.find((x) => x[0] === idx);
    g.strokeStyle = 'rgba(255,255,255,0.45)';
    g.setLineDash([3, 3]);
    g.beginPath();
    g.moveTo(0, mouse.y);
    g.lineTo(W, mouse.y);
    g.moveTo(mouse.x, HEAD_H);
    g.lineTo(mouse.x, cvdTop + CVD_H);
    g.stroke();
    g.setLineDash([]);
    const lines = [
      `${(idx * step).toFixed(2)}  ${new Date(t).toLocaleString([], { hour12: false, month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' })}`,
      `Resting: ${Math.round(size).toLocaleString()} contracts`,
      ...(trade ? [`Traded: buy ${Math.round(trade[1])} / sell ${Math.round(trade[2])}`] : []),
    ];
    g.font = '11px Consolas, monospace';
    const bw = Math.max(...lines.map((l) => g.measureText(l).width)) + 14;
    const bx = mouse.x + bw + 16 > plotW ? mouse.x - bw - 10 : mouse.x + 10;
    const by = Math.min(mouse.y + 10, plotBottom - lines.length * 15 - 8);
    g.fillStyle = 'rgba(0,0,0,0.9)';
    g.fillRect(bx, by, bw, lines.length * 15 + 6);
    g.strokeStyle = '#333';
    g.strokeRect(bx, by, bw, lines.length * 15 + 6);
    g.fillStyle = '#e6e6e6';
    g.textAlign = 'left';
    g.textBaseline = 'middle';
    lines.forEach((l, i) => g.fillText(l, bx + 7, by + 11 + i * 15));
  }
}
