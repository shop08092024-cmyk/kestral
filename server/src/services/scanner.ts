import { classifyRegime, atr, ema, type Bar, type RegimeInfo } from '../lib/quant.js';
import { computeSmc, DEFAULT_SMC, type SmcResult, type SmcZone } from '../lib/smc.js';
import { tfToMs } from '../lib/timeframe.js';
import { getMarket } from '../providers/registry.js';
import { openSessions } from './context.js';
import type { StrategyLab } from './lab.js';
import { getCandlesAnyTf } from './market.js';
import type { NewsService } from './news.js';

/**
 * Opportunity scanner: ranks instruments by a transparent, rule-based setup score
 * built from multi-timeframe structure (15m / 1h / 4h), the market regime, the
 * nearest valid order block / FVG, liquidity targets, costs, news and the
 * strategy's measured walk-forward result from the Strategy Lab.
 *
 * The score is a checklist, not a probability. Nothing here is fitted to past
 * returns except the Lab results it quotes.
 */

export const SCAN_SYMBOLS = ['XAUTUSD', 'ETHUSD', 'BTCUSD', 'SOLUSD', 'PAXGUSD'];
const CACHE_MS = 60_000;
/** maker + taker round trip with GST, as a fraction of price (Delta India defaults) */
const ROUND_TRIP = ((0.05 + 0.02) / 100) * 1.18;

export interface TfView {
  tf: string;
  smcTrend: 'bullish' | 'bearish' | null;
  aboveEma50: boolean | null;
  dir: 1 | -1 | 0;
}

export interface LiquidityLevel {
  price: number;
  label: string;
  distAtr: number;
}

export interface ScoreItem {
  name: string;
  points: number;
  max: number;
  note: string;
}

export interface Opportunity {
  symbol: string;
  price: number;
  data: 'live' | 'delayed' | 'unavailable';
  dataNote: string;
  lastCandleAt: number | null;
  regime: RegimeInfo | null;
  timeframes: TfView[];
  bias: 1 | -1 | 0;
  direction: 'long' | 'short' | 'none';
  score: number;
  breakdown: ScoreItem[];
  zone: {
    kind: string;
    top: number;
    bottom: number;
    entry: number;
    stop: number;
    target: number;
    targetLabel: string;
    rr: number;
    distAtr: number;
    costR: number;
  } | null;
  buySide: LiquidityLevel[];
  sellSide: LiquidityLevel[];
  measured: ReturnType<StrategyLab['measured']>;
  noTrade: string[];
  sessions: string[];
  at: number;
}

const toBars = (cs: { time: number; open: number; high: number; low: number; close: number; volume: number }[]): Bar[] => cs;
const smcOf = (bars: Bar[]) => computeSmc(bars.slice(-200).map((b) => ({ timestamp: b.time, open: b.open, high: b.high, low: b.low, close: b.close })), DEFAULT_SMC);

function tfView(tf: string, bars: Bar[], smc: SmcResult): TfView {
  const closes = bars.map((b) => b.close);
  const e = ema(closes, 50).at(-1)!;
  const above = Number.isFinite(e) ? closes.at(-1)! > e : null;
  const s = smc.trend === 'bullish' ? 1 : smc.trend === 'bearish' ? -1 : 0;
  const m = above === null ? 0 : above ? 1 : -1;
  return { tf, smcTrend: smc.trend, aboveEma50: above, dir: s !== 0 && s === m ? (s as 1 | -1) : 0 };
}

export class OpportunityScanner {
  private cache: { at: number; list: Opportunity[] } | null = null;
  private inflight: Promise<Opportunity[]> | null = null;

  constructor(
    private lab: StrategyLab,
    private news: NewsService,
  ) {}

  async scan(force = false): Promise<{ at: number; list: Opportunity[] }> {
    if (!force && this.cache && Date.now() - this.cache.at < CACHE_MS) return this.cache;
    if (!this.inflight) {
      this.inflight = this.run().finally(() => (this.inflight = null));
    }
    const list = await this.inflight;
    this.cache = { at: Date.now(), list };
    return this.cache;
  }

  /** Text block for Claude's prompt. */
  async text(symbol: string): Promise<string> {
    const o = (await this.scan()).list.find((x) => x.symbol === symbol);
    if (!o || o.data === 'unavailable') return 'not available';
    const f = (v: number) => v.toFixed(2);
    const tfs = o.timeframes.map((t) => `${t.tf} ${t.dir > 0 ? 'bullish' : t.dir < 0 ? 'bearish' : 'mixed'} (SMC ${t.smcTrend ?? 'unclear'}, ${t.aboveEma50 ? 'above' : 'below'} EMA50)`).join('; ');
    const z = o.zone
      ? `${o.zone.kind} ${f(o.zone.bottom)}-${f(o.zone.top)}: entry ${f(o.zone.entry)}, stop ${f(o.zone.stop)}, target ${f(o.zone.target)} (${o.zone.targetLabel}), ${o.zone.rr.toFixed(2)}R, ${o.zone.distAtr.toFixed(1)} ATR away, fees+spread cost ${o.zone.costR.toFixed(2)}R`
      : 'none in the bias direction';
    const m = o.measured
      ? `${o.measured.verdict}: walk-forward ${o.measured.trades} unseen trades, expectancy ${o.measured.expectancyR?.toFixed(2) ?? 'n/a'}R (${o.measured.tf}, ${o.measured.days} days)`
      : 'not backtested yet';
    const liq = (l: LiquidityLevel[]) => l.slice(0, 3).map((x) => `${x.label} ${f(x.price)} (${x.distAtr.toFixed(1)} ATR)`).join(', ') || 'none found';
    return [
      `Regime (1h): ${o.regime ? `${o.regime.regime}, volatility ${o.regime.volatility} - ${o.regime.explain}` : 'n/a'}`,
      `Timeframes: ${tfs}. Bias: ${o.bias > 0 ? 'long' : o.bias < 0 ? 'short' : 'none (conflict or unclear)'}`,
      `Nearest rule-based zone: ${z}`,
      `Historical result of that setup type on ${symbol}: ${m}`,
      `Buy-side liquidity above: ${liq(o.buySide)}. Sell-side liquidity below: ${liq(o.sellSide)}`,
      `Checklist score ${o.score}/100 (not a probability). No-trade flags: ${o.noTrade.join('; ') || 'none'}`,
    ].join('\n');
  }

  private async run(): Promise<Opportunity[]> {
    const p = getMarket('delta');
    const products = new Set((await p.getProducts()).filter((x) => x.kind === 'perpetual').map((x) => x.symbol));
    const tickers = new Map((await p.getTickers().catch(() => [])).map((t) => [t.symbol, t]));
    const out: Opportunity[] = [];
    // one symbol at a time keeps Delta's rate limit comfortable
    for (const symbol of SCAN_SYMBOLS.filter((s) => products.has(s))) {
      try {
        out.push(await this.one(symbol, tickers.get(symbol)?.last ?? null));
      } catch (e) {
        out.push(this.unavailable(symbol, (e as Error).message));
      }
    }
    return out.sort((a, b) => b.score - a.score);
  }

  private unavailable(symbol: string, why: string): Opportunity {
    return {
      symbol, price: NaN, data: 'unavailable', dataNote: why, lastCandleAt: null, regime: null, timeframes: [], bias: 0, direction: 'none', score: 0,
      breakdown: [], zone: null, buySide: [], sellSide: [], measured: null, noTrade: ['market data unavailable'], sessions: openSessions(Date.now()), at: Date.now(),
    };
  }

  private async closed(symbol: string, tf: string, count: number): Promise<Bar[]> {
    const step = tfToMs(tf);
    const now = Date.now();
    const cs = await getCandlesAnyTf(getMarket('delta'), symbol, tf, now - step * (count + 2), now);
    return toBars(cs.filter((c) => c.time + step <= now));
  }

  private async one(symbol: string, tick: number | null): Promise<Opportunity> {
    const now = Date.now();
    const [b15, b1h, b4h] = [await this.closed(symbol, '15m', 300), await this.closed(symbol, '1h', 300), await this.closed(symbol, '4h', 200)];
    if (b15.length < 60 || b1h.length < 60) return this.unavailable(symbol, `not enough candles (${b15.length} x 15m, ${b1h.length} x 1h)`);
    const lastAt = b15.at(-1)!.time;
    const lag = now - (lastAt + 15 * 60_000);
    const data: Opportunity['data'] = lag <= 15 * 60_000 ? 'live' : 'delayed';
    const price = tick ?? b15.at(-1)!.close;
    const a15 = atr(b15).at(-1)!;

    const s15 = smcOf(b15);
    const s1h = smcOf(b1h);
    const s4h = b4h.length >= 60 ? smcOf(b4h) : null;
    const timeframes = [tfView('15m', b15, s15), tfView('1h', b1h, s1h), ...(s4h ? [tfView('4h', b4h, s4h)] : [])];
    const higher = timeframes.filter((t) => t.tf !== '15m').map((t) => t.dir);
    const bias: 1 | -1 | 0 = higher.every((d) => d >= 0) && higher.some((d) => d > 0) ? 1 : higher.every((d) => d <= 0) && higher.some((d) => d < 0) ? -1 : 0;
    const regime = classifyRegime(b1h);
    const regime15 = classifyRegime(b15);

    // liquidity: equal highs / lows and previous-day levels from 15m, swing extremes from 1h
    const levels: { price: number; label: string }[] = [];
    for (const l of s15.lines) if (l.kind === 'liquidity' && l.label !== 'Sweep') levels.push({ price: l.price, label: l.label.replace(' $$$', '') });
    const day = b1h.slice(-24);
    levels.push({ price: Math.max(...day.map((b) => b.high)), label: '24h high' }, { price: Math.min(...day.map((b) => b.low)), label: '24h low' });
    const week = b4h.slice(-42);
    if (week.length) levels.push({ price: Math.max(...week.map((b) => b.high)), label: '7d high' }, { price: Math.min(...week.map((b) => b.low)), label: '7d low' });
    const dist = (x: number) => Math.abs(x - price) / a15;
    // the same price under two names (e.g. 24h high = 7d high) is one level
    for (let k = levels.length - 1; k >= 0; k--) if (levels.findIndex((l) => Math.abs(l.price - levels[k].price) < 1e-9) < k) levels.splice(k, 1);
    const buySide = levels.filter((l) => l.price > price).map((l) => ({ ...l, distAtr: dist(l.price) })).sort((a, b) => a.price - b.price);
    const sellSide = levels.filter((l) => l.price < price).map((l) => ({ ...l, distAtr: dist(l.price) })).sort((a, b) => b.price - a.price);

    // nearest zone in the bias direction that price has not reached yet
    let zone: Opportunity['zone'] = null;
    let zoneSrc: SmcZone | null = null;
    if (bias !== 0) {
      const bull = bias > 0;
      const cands = s15.zones.filter((z) => z.bull === bull && (bull ? z.top < price : z.bottom > price)).sort((x, y) => (bull ? y.top - x.top : x.bottom - y.bottom));
      zoneSrc = cands[0] ?? null;
      if (zoneSrc) {
        const z = zoneSrc;
        const entry = bull ? z.top : z.bottom;
        const stop = bull ? z.bottom - 0.25 * a15 : z.top + 0.25 * a15;
        const risk = Math.abs(entry - stop);
        const targets = (bull ? buySide : sellSide).filter((l) => Math.abs(l.price - entry) >= risk);
        const t = targets[0];
        const target = t ? t.price : entry + (bull ? 2 : -2) * risk;
        zone = {
          kind: z.label === 'IFVG' ? 'inverse FVG' : z.kind === 'fvg' ? 'fair value gap' : 'order block',
          top: z.top,
          bottom: z.bottom,
          entry,
          stop,
          target,
          targetLabel: t ? t.label : '2R (no liquidity target beyond 1R)',
          rr: Math.abs(target - entry) / risk,
          distAtr: dist(entry),
          costR: (ROUND_TRIP * entry) / risk,
        };
      }
    }
    const measured = zoneSrc ? this.lab.measured(symbol, zoneSrc.kind === 'orderBlock' ? 'ob_retest' : 'fvg_continuation') : null;

    // ---- checklist score
    const breakdown: ScoreItem[] = [];
    const agree = timeframes.filter((t) => bias !== 0 && t.dir === bias).length;
    breakdown.push({
      name: 'Timeframe alignment',
      points: bias === 0 ? 0 : agree >= 3 ? 30 : agree === 2 ? 20 : 8,
      max: 30,
      note: bias === 0 ? '1h and 4h disagree or are unclear' : `${agree} of ${timeframes.length} timeframes agree`,
    });
    breakdown.push({
      name: 'Zone',
      points: zone ? Math.round(Math.max(5, 25 - 5 * Math.max(0, zone.distAtr - 1))) : 0,
      max: 25,
      note: zone ? `${zone.kind} ${zone.distAtr.toFixed(1)} ATR from price` : 'no unmitigated zone in the bias direction',
    });
    breakdown.push({
      name: 'Reward : risk',
      points: zone ? Math.round(Math.min(20, zone.rr >= 1.5 ? zone.rr * 7 : zone.rr * 4)) : 0,
      max: 20,
      note: zone ? `${zone.rr.toFixed(2)}R to ${zone.targetLabel}` : '-',
    });
    const fit =
      regime.regime === 'trending' ? (regime.direction === bias ? 15 : 0) : regime.regime === 'accumulation' ? (bias > 0 ? 10 : 3) : regime.regime === 'distribution' ? (bias < 0 ? 10 : 3) : 6;
    // high volatility halves the regime credit: stops get run and slippage grows
    const volCut = regime.volatility === 'high' || regime15.volatility === 'high';
    breakdown.push({
      name: 'Regime fit',
      points: bias === 0 ? 0 : volCut ? Math.round(fit / 2) : fit,
      max: 15,
      note: `${regime.regime}, ${regime.volatility} volatility${volCut ? ' (halved for high volatility)' : ''}`,
    });
    breakdown.push({
      name: 'Measured history',
      points: !measured ? 4 : measured.verdict === 'edge' ? 10 : measured.verdict === 'insufficient' ? 4 : 0,
      max: 10,
      note: measured ? `${measured.verdict}, ${measured.expectancyR?.toFixed(2) ?? 'n/a'}R over ${measured.trades} unseen trades` : 'not backtested yet (run the Strategy Lab)',
    });
    const score = breakdown.reduce((s, b) => s + b.points, 0);

    // ---- no-trade intelligence
    const noTrade: string[] = [];
    if (data !== 'live') noTrade.push(`candles are delayed by ${Math.round(lag / 60_000)} min`);
    if (bias === 0) noTrade.push('higher timeframes conflict or have no clear structure');
    if (bias !== 0 && !zone) noTrade.push('no zone to enter from; chasing price is not a setup');
    if (zone && zone.rr < 1.5) noTrade.push(`reward:risk ${zone.rr.toFixed(2)} is below 1.5`);
    if (zone && zone.costR > 0.25) noTrade.push(`fees and spread would cost ${zone.costR.toFixed(2)}R; the stop is too tight for this market`);
    const volPct = Math.max(regime15.atrPercentile, regime.atrPercentile);
    if (volPct >= 95) noTrade.push(`volatility is abnormal (ATR at the ${volPct.toFixed(0)}th percentile of its recent range)`);
    if (regime15.atrPercentile <= 5) noTrade.push('volatility is unusually low; moves may not cover costs');
    if (measured?.verdict === 'no-edge') noTrade.push('this setup type lost money out-of-sample in the latest backtest');
    const soon = this.news.window(0, 60 * 60_000).filter((e) => e.impact === 'High' && ['USD', 'ALL'].includes(e.country));
    if (soon.length) noTrade.push(`high-impact news within the hour: ${soon.map((e) => e.title).join(', ')}`);

    const direction = bias !== 0 && zone && score >= 50 && noTrade.length === 0 ? (bias > 0 ? 'long' : 'short') : 'none';
    return {
      symbol, price, data, dataNote: data === 'live' ? 'Delta candles up to date' : `last closed 15m candle ${new Date(lastAt + 15 * 60_000).toISOString()}`,
      lastCandleAt: lastAt, regime, timeframes, bias, direction, score, breakdown, zone, buySide: buySide.slice(0, 5), sellSide: sellSide.slice(0, 5),
      measured, noTrade, sessions: openSessions(now), at: now,
    };
  }
}
