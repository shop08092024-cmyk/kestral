import { registerIndicator, type IndicatorTemplate, type KLineData } from 'klinecharts';
import { ema, onNonNull, rma, sma, stdev, trueRange, highest, lowest, type Series } from './math';

export interface IndicatorMeta {
  name: string;
  label: string;
  overlay: boolean;
  params: { label: string; default: number }[];
  colors: string[];
  /** needs extra data (OI) */
  derivativesOnly?: boolean;
}

const C = ['#f59e0b', '#38bdf8', '#a78bfa', '#f472b6', '#34d399'];

export const BUILTIN_INDICATORS: IndicatorMeta[] = [
  { name: 'K_SMA', label: 'Simple Moving Average (SMA)', overlay: true, params: [{ label: 'Length', default: 20 }], colors: [C[0]] },
  { name: 'K_EMA', label: 'Exponential Moving Average (EMA)', overlay: true, params: [{ label: 'Length', default: 50 }], colors: [C[1]] },
  { name: 'K_VWAP', label: 'VWAP (daily session)', overlay: true, params: [], colors: ['#e879f9'] },
  { name: 'K_BB', label: 'Bollinger Bands', overlay: true, params: [{ label: 'Length', default: 20 }, { label: 'StdDev', default: 2 }], colors: [C[1], C[0], C[1]] },
  { name: 'K_ST', label: 'SuperTrend', overlay: true, params: [{ label: 'ATR length', default: 10 }, { label: 'Multiplier', default: 3 }], colors: ['#10b981', '#f43f5e'] },
  { name: 'K_VOL', label: 'Volume', overlay: false, params: [{ label: 'MA length', default: 20 }], colors: ['#94a3b8'] },
  { name: 'K_RSI', label: 'Relative Strength Index (RSI)', overlay: false, params: [{ label: 'Length', default: 14 }], colors: [C[2], '#64748b', '#64748b'] },
  { name: 'K_MACD', label: 'MACD', overlay: false, params: [{ label: 'Fast', default: 12 }, { label: 'Slow', default: 26 }, { label: 'Signal', default: 9 }], colors: [C[1], C[0]] },
  { name: 'K_STOCH', label: 'Stochastic', overlay: false, params: [{ label: '%K length', default: 14 }, { label: '%K smoothing', default: 3 }, { label: '%D smoothing', default: 3 }], colors: [C[1], C[0]] },
  { name: 'K_ATR', label: 'Average True Range (ATR)', overlay: false, params: [{ label: 'Length', default: 14 }], colors: [C[3]] },
  { name: 'K_OI', label: 'Open Interest', overlay: false, params: [], colors: ['#22d3ee'], derivativesOnly: true },
];

/** strips the stacking alias suffix: K_EMA__2 -> K_EMA */
export const baseName = (name: string) => name.split('__')[0];

export function metaFor(name: string): IndicatorMeta | undefined {
  return BUILTIN_INDICATORS.find((m) => m.name === baseName(name));
}

/** Aliases let the same indicator be stacked several times on one pane (klinecharts keys indicators by name per pane). */
export const MAX_COPIES = 4;
export function registerWithAliases(t: IndicatorTemplate) {
  registerIndicator(t);
  for (let i = 2; i <= MAX_COPIES; i++) registerIndicator({ ...t, name: `${t.name}__${i}` });
}

const closes = (d: KLineData[]) => d.map((k) => k.close);
const zip = <T extends Record<string, Series>>(n: number, cols: T) =>
  Array.from({ length: n }, (_, i) => {
    const o: Record<string, number | undefined> = {};
    for (const [k, v] of Object.entries(cols)) o[k] = v[i] ?? undefined;
    return o;
  });

const sma_: IndicatorTemplate = {
  name: 'K_SMA',
  shortName: 'SMA',
  series: 'price' as any,
  calcParams: [20],
  precision: 2,
  figures: [{ key: 'v', title: 'SMA: ', type: 'line' }],
  calc: (d, ind) => zip(d.length, { v: sma(closes(d), ind.calcParams[0]) }),
};

const ema_: IndicatorTemplate = {
  name: 'K_EMA',
  shortName: 'EMA',
  series: 'price' as any,
  calcParams: [50],
  precision: 2,
  figures: [{ key: 'v', title: 'EMA: ', type: 'line' }],
  calc: (d, ind) => zip(d.length, { v: ema(closes(d), ind.calcParams[0]) }),
};

const vwap_: IndicatorTemplate = {
  name: 'K_VWAP',
  shortName: 'VWAP',
  series: 'price' as any,
  calcParams: [],
  precision: 2,
  figures: [{ key: 'v', title: 'VWAP: ', type: 'line' }],
  calc: (d) => {
    let day = -1;
    let pv = 0;
    let vol = 0;
    return d.map((k) => {
      const kd = Math.floor(k.timestamp / 86_400_000);
      if (kd !== day) {
        day = kd;
        pv = 0;
        vol = 0;
      }
      const tp = (k.high + k.low + k.close) / 3;
      const v = k.volume ?? 0;
      pv += tp * v;
      vol += v;
      return { v: vol ? pv / vol : tp };
    });
  },
};

const bb_: IndicatorTemplate = {
  name: 'K_BB',
  shortName: 'BB',
  series: 'price' as any,
  calcParams: [20, 2],
  precision: 2,
  figures: [
    { key: 'up', title: 'Upper: ', type: 'line' },
    { key: 'mid', title: 'Basis: ', type: 'line' },
    { key: 'dn', title: 'Lower: ', type: 'line' },
  ],
  calc: (d, ind) => {
    const [n, m] = ind.calcParams;
    const c = closes(d);
    const mid = sma(c, n);
    const sd = stdev(c, n);
    return zip(d.length, {
      up: mid.map((v, i) => (v === null || sd[i] === null ? null : v + m * sd[i]!)),
      mid,
      dn: mid.map((v, i) => (v === null || sd[i] === null ? null : v - m * sd[i]!)),
    });
  },
};

const st_: IndicatorTemplate = {
  name: 'K_ST',
  shortName: 'SuperTrend',
  series: 'price' as any,
  calcParams: [10, 3],
  precision: 2,
  figures: [
    { key: 'up', title: 'Up: ', type: 'line' },
    { key: 'dn', title: 'Down: ', type: 'line' },
  ],
  calc: (d, ind) => {
    const [n, mult] = ind.calcParams;
    const h = d.map((k) => k.high);
    const l = d.map((k) => k.low);
    const c = closes(d);
    const atr = rma(trueRange(h, l, c), n);
    const out: { up?: number; dn?: number }[] = [];
    let finalUpper = 0;
    let finalLower = 0;
    let trend = 1;
    for (let i = 0; i < d.length; i++) {
      const a = atr[i];
      if (a === null) {
        out.push({});
        continue;
      }
      const hl2 = (h[i] + l[i]) / 2;
      const bu = hl2 + mult * a;
      const bl = hl2 - mult * a;
      const prevUpper = finalUpper || bu;
      const prevLower = finalLower || bl;
      finalUpper = bu < prevUpper || c[i - 1] > prevUpper ? bu : prevUpper;
      finalLower = bl > prevLower || c[i - 1] < prevLower ? bl : prevLower;
      if (trend === 1 && c[i] < prevLower) trend = -1;
      else if (trend === -1 && c[i] > prevUpper) trend = 1;
      out.push(trend === 1 ? { up: finalLower } : { dn: finalUpper });
    }
    return out;
  },
};

const vol_: IndicatorTemplate = {
  name: 'K_VOL',
  shortName: 'Vol',
  series: 'volume' as any,
  calcParams: [20],
  shouldFormatBigNumber: true,
  precision: 0,
  minValue: 0,
  figures: [
    {
      key: 'vol',
      title: 'Vol: ',
      type: 'bar',
      baseValue: 0,
      styles: (data, _ind, defaults) => {
        const k = data.current.kLineData;
        const up = k ? k.close >= k.open : true;
        return { color: up ? defaults.bars[0].upColor : defaults.bars[0].downColor };
      },
    },
    { key: 'ma', title: 'MA: ', type: 'line' },
  ],
  calc: (d, ind) => {
    const v = d.map((k) => k.volume ?? 0);
    return zip(d.length, { vol: v, ma: sma(v, ind.calcParams[0]) });
  },
};

const rsi_: IndicatorTemplate = {
  name: 'K_RSI',
  shortName: 'RSI',
  calcParams: [14],
  precision: 2,
  minValue: 0,
  maxValue: 100,
  figures: [
    { key: 'rsi', title: 'RSI: ', type: 'line' },
    { key: 'ob', title: '', type: 'line' },
    { key: 'os', title: '', type: 'line' },
  ],
  calc: (d, ind) => {
    const n = ind.calcParams[0];
    const c = closes(d);
    const gains = c.map((v, i) => (i === 0 ? 0 : Math.max(0, v - c[i - 1])));
    const losses = c.map((v, i) => (i === 0 ? 0 : Math.max(0, c[i - 1] - v)));
    const ag = rma(gains, n);
    const al = rma(losses, n);
    return d.map((_, i) => {
      const g = ag[i];
      const l = al[i];
      const rsi = g === null || l === null ? undefined : l === 0 ? 100 : 100 - 100 / (1 + g / l);
      return { rsi, ob: 70, os: 30 };
    });
  },
};

const macd_: IndicatorTemplate = {
  name: 'K_MACD',
  shortName: 'MACD',
  calcParams: [12, 26, 9],
  precision: 4,
  figures: [
    { key: 'macd', title: 'MACD: ', type: 'line' },
    { key: 'signal', title: 'Signal: ', type: 'line' },
    {
      key: 'hist',
      title: 'Hist: ',
      type: 'bar',
      baseValue: 0,
      styles: (data, _ind, defaults) => {
        const v = data.current.indicatorData?.hist ?? 0;
        return { color: v >= 0 ? defaults.bars[0].upColor : defaults.bars[0].downColor };
      },
    },
  ],
  calc: (d, ind) => {
    const [f, s, sig] = ind.calcParams;
    const c = closes(d);
    const ef = ema(c, f);
    const es = ema(c, s);
    const macd = ef.map((v, i) => (v === null || es[i] === null ? null : v - es[i]!));
    const signal = onNonNull(macd, (v) => ema(v, sig));
    return zip(d.length, { macd, signal, hist: macd.map((v, i) => (v === null || signal[i] === null ? null : v - signal[i]!)) });
  },
};

const stoch_: IndicatorTemplate = {
  name: 'K_STOCH',
  shortName: 'Stoch',
  calcParams: [14, 3, 3],
  precision: 2,
  minValue: 0,
  maxValue: 100,
  figures: [
    { key: 'k', title: '%K: ', type: 'line' },
    { key: 'd', title: '%D: ', type: 'line' },
  ],
  calc: (d, ind) => {
    const [n, sk, sd] = ind.calcParams;
    const hh = highest(d.map((k) => k.high), n);
    const ll = lowest(d.map((k) => k.low), n);
    const raw = d.map((k, i) => (hh[i] === null || ll[i] === null ? null : hh[i] === ll[i] ? 50 : ((k.close - ll[i]!) / (hh[i]! - ll[i]!)) * 100));
    const k = onNonNull(raw, (v) => sma(v, sk));
    const dd = onNonNull(k, (v) => sma(v, sd));
    return zip(d.length, { k, d: dd });
  },
};

const atr_: IndicatorTemplate = {
  name: 'K_ATR',
  shortName: 'ATR',
  calcParams: [14],
  precision: 4,
  figures: [{ key: 'atr', title: 'ATR: ', type: 'line' }],
  calc: (d, ind) =>
    zip(d.length, {
      atr: rma(
        trueRange(
          d.map((k) => k.high),
          d.map((k) => k.low),
          closes(d),
        ),
        ind.calcParams[0],
      ),
    }),
};

/** Open-interest data cache, filled asynchronously by the chart controller. */
export const oiStore = new Map<string, { time: number; value: number }[]>();

const oi_: IndicatorTemplate = {
  name: 'K_OI',
  shortName: 'OI',
  calcParams: [],
  precision: 2,
  shouldFormatBigNumber: true,
  figures: [{ key: 'oi', title: 'OI: ', type: 'line' }],
  calc: (d, ind) => {
    const pts = oiStore.get(ind.extendData?.key ?? '') ?? [];
    if (!pts.length) return d.map(() => ({}));
    let j = 0;
    const first = pts[0].time;
    return d.map((k) => {
      while (j + 1 < pts.length && pts[j + 1].time <= k.timestamp) j++;
      return k.timestamp < first ? {} : { oi: pts[j].value };
    });
  },
};

let registered = false;
export function registerIndicators() {
  if (registered) return;
  registered = true;
  [sma_, ema_, vwap_, bb_, st_, vol_, rsi_, macd_, stoch_, atr_, oi_].forEach((t) => registerWithAliases(t));
}
