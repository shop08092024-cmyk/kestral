import { db, kvGet, kvSet } from '../db.js';
import { askClaude, CLAUDE_EFFORT, CLAUDE_MODEL } from '../lib/claude.js';
import { computeSmc, DEFAULT_SMC } from '../lib/smc.js';
import type { HeldPosition } from './paper.js';
import { getMarket } from '../providers/registry.js';
import type { Candle } from '../providers/types.js';
import { TP_BUFFER_USD, type AutoTrader, type ManageAction } from './autotrade.js';
import { flowText, newsText, sessionText } from './context.js';
import { FLOW_COOLDOWN_MS, FLOW_MAX_AGE_MS, FLOW_SCAN_MS, FLOW_SYSTEM_PROMPT, MIN_FLOW_MINUTES, flowTimeline, worthAskingFlow } from './flowPrompt.js';
import type { LevelsEngine, MarketMap } from './levels.js';
import type { FeedState, MarketData } from './marketdata.js';
import { getCandlesAnyTf } from './market.js';
import type { NewsService } from './news.js';
import type { OrderFlowRecorder } from './orderflow.js';
import type { OpportunityScanner } from './scanner.js';
import { smcText } from './smcText.js';
import { notifyExternal } from './notify.js';
import type { StreamHub } from './stream.js';

/**
 * AI signal engine: after a closed 15m candle at a key level or breakout it asks Claude (through the
 * locally logged-in Claude Code CLI, i.e. the user's own subscription) to
 * analyse XAUTUSD and ETHUSD and return a structured trade signal.
 *
 * Signals never place real orders. If auto paper trading is on, they are passed
 * to the AutoTrader, which can only act on the simulated account.
 */

export const SIGNAL_SYMBOLS = ['XAUTUSD', 'ETHUSD'];
export const SIGNAL_TF = '15m';
const TF_MS = 15 * 60_000;
const CLOSE_DELAY_MS = 20_000; // wait for the exchange to finalise the bar
const EXPIRE_BARS = 24; // an untouched signal expires after 6 hours
/** a signal older than this (since its candle closed) is not traded */
const MAX_SIGNAL_AGE_MS = 4 * 60_000;

db.exec(`
CREATE TABLE IF NOT EXISTS signals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  symbol TEXT NOT NULL,
  tf TEXT NOT NULL,
  bar_time INTEGER NOT NULL,
  side TEXT NOT NULL,            -- 'long' | 'short' | 'none'
  confidence INTEGER NOT NULL,
  entry REAL,
  stop REAL,
  target REAL,
  setup TEXT NOT NULL,
  reasoning TEXT NOT NULL,
  bar_high REAL NOT NULL,
  bar_low REAL NOT NULL,
  status TEXT NOT NULL,          -- 'open' | 'target' | 'stop' | 'expired' | 'none'
  closed_at INTEGER,
  model TEXT NOT NULL,
  duration_ms INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS signals_bar ON signals (symbol, tf, bar_time);
`);
if (!(db.prepare('PRAGMA table_info(signals)').all() as { name: string }[]).some((c) => c.name === 'trade_note')) {
  db.exec('ALTER TABLE signals ADD COLUMN trade_note TEXT');
}

interface SignalRow {
  id: number;
  symbol: string;
  tf: string;
  bar_time: number;
  side: 'long' | 'short' | 'none';
  confidence: number;
  entry: number | null;
  stop: number | null;
  target: number | null;
  setup: string;
  reasoning: string;
  bar_high: number;
  bar_low: number;
  status: 'open' | 'target' | 'stop' | 'expired' | 'none';
  closed_at: number | null;
  model: string;
  duration_ms: number;
  created_at: number;
  trade_note: string | null;
}

export interface Signal {
  id: number;
  symbol: string;
  tf: string;
  barTime: number;
  side: 'long' | 'short' | 'none';
  confidence: number;
  entry: number | null;
  stop: number | null;
  target: number | null;
  setup: string;
  reasoning: string;
  barHigh: number;
  barLow: number;
  status: SignalRow['status'];
  closedAt: number | null;
  model: string;
  durationMs: number;
  createdAt: number;
  tradeNote: string | null;
}

const toSignal = (r: SignalRow): Signal => ({
  id: r.id,
  symbol: r.symbol,
  tf: r.tf,
  barTime: r.bar_time,
  side: r.side,
  confidence: r.confidence,
  entry: r.entry,
  stop: r.stop,
  target: r.target,
  setup: r.setup,
  reasoning: r.reasoning,
  barHigh: r.bar_high,
  barLow: r.bar_low,
  status: r.status,
  closedAt: r.closed_at,
  model: r.model,
  durationMs: r.duration_ms,
  createdAt: r.created_at,
  tradeNote: r.trade_note,
});

// ------------------------------------------------------------------ indicators

function ema(values: number[], n: number): number[] {
  const k = 2 / (n + 1);
  const out: number[] = [];
  let prev = NaN;
  values.forEach((v, i) => {
    if (i < n - 1) return out.push(NaN);
    if (i === n - 1) prev = values.slice(0, n).reduce((a, b) => a + b, 0) / n;
    else prev = v * k + prev * (1 - k);
    out.push(prev);
  });
  return out;
}

function rsi(closes: number[], n = 14): number[] {
  const out: number[] = [NaN];
  let gain = 0;
  let loss = 0;
  for (let i = 1; i < closes.length; i++) {
    const d = closes[i] - closes[i - 1];
    const g = Math.max(d, 0);
    const l = Math.max(-d, 0);
    if (i <= n) {
      gain += g / n;
      loss += l / n;
      out.push(i === n ? 100 - 100 / (1 + gain / (loss || 1e-12)) : NaN);
    } else {
      gain = (gain * (n - 1) + g) / n;
      loss = (loss * (n - 1) + l) / n;
      out.push(100 - 100 / (1 + gain / (loss || 1e-12)));
    }
  }
  return out;
}

function atr(cs: Candle[], n = 14): number[] {
  const tr = cs.map((c, i) => (i === 0 ? c.high - c.low : Math.max(c.high - c.low, Math.abs(c.high - cs[i - 1].close), Math.abs(c.low - cs[i - 1].close))));
  const out: number[] = [];
  let prev = NaN;
  tr.forEach((v, i) => {
    if (i < n - 1) return out.push(NaN);
    prev = i === n - 1 ? tr.slice(0, n).reduce((a, b) => a + b, 0) / n : (prev * (n - 1) + v) / n;
    out.push(prev);
  });
  return out;
}

// ------------------------------------------------------------------ pre-filter (no Claude, no tokens)

/** Why the last closed candle deserves a Claude call, or null to skip it. */
export function worthAsking(cs: Candle[], map: MarketMap | null): string | null {
  const bar = cs[cs.length - 1];
  const prior = cs.slice(-13, -1);
  const hi = Math.max(...prior.map((c) => c.high));
  const lo = Math.min(...prior.map((c) => c.low));
  if (bar.close > hi) return 'closed above the last 3 hours high';
  if (bar.close < lo) return 'closed below the last 3 hours low';
  // a wick through the range edge that closes back inside: a classic stop run / reversal candidate
  if (bar.high > hi) return 'swept the last 3 hours high and closed back inside';
  if (bar.low < lo) return 'swept the last 3 hours low and closed back inside';
  const vols = cs.slice(-21, -1).map((c) => c.volume);
  const avgVol = vols.reduce((a, b) => a + b, 0) / Math.max(1, vols.length);
  if (avgVol > 0 && bar.volume >= avgVol * 2.5) return `volume spike (${(bar.volume / avgVol).toFixed(1)}x average)`;
  const range = prior.reduce((s, c) => s + c.high - c.low, 0) / prior.length;
  const near = map?.levels.find((l) => bar.low - range * 0.25 <= l.price && bar.high + range * 0.25 >= l.price);
  if (near) return `at key level ${near.price}`;
  // first touch of an unbroken order block or unfilled fair value gap (ignore zones the last few bars just made)
  const smc = computeSmc(
    cs.slice(-300).map((c) => ({ timestamp: c.time, open: c.open, high: c.high, low: c.low, close: c.close })),
    { ...DEFAULT_SMC, liquidity: false, premiumDiscount: false },
  );
  const zone = smc.zones.find((z) => z.from < bar.time - 3 * TF_MS && bar.low <= z.top && bar.high >= z.bottom);
  if (zone) return `tested a ${zone.bull ? 'bullish' : 'bearish'} ${zone.kind === 'fvg' ? 'fair value gap' : 'order block'} ${zone.bottom}-${zone.top}`;
  return map ? null : 'no key levels yet';
}

function positionText(p: HeldPosition | null, price: number) {
  if (!p) return 'none. Set manage to "none" and newStop to null.';
  const long = p.qty > 0;
  const risk = p.initSl !== null ? Math.abs(p.entry - p.initSl) : 0;
  const inR = (v: number) => (risk ? `${(v / risk).toFixed(2)}R` : `${v.toFixed(2)} USD`);
  const open = long ? price - p.entry : p.entry - price;
  return `${long ? 'LONG' : 'SHORT'} ${Math.abs(p.qty)} contracts from ${p.entry.toFixed(2)}, opened ${Math.round((Date.now() - p.openedAt) / 60_000)} min ago. Original stop ${p.initSl ?? '-'}, current stop ${p.sl ?? '-'}, take-profit ${p.tp ?? '-'}${p.protectAt !== null ? `, break-even trigger ${p.protectAt}` : ''}. At the last close (${price}) it is ${inR(open)}; best so far ${inR(p.mfe)}, worst ${inR(-p.mae)}. Decide manage for it.`;
}

/** How Claude's own recent signals on this symbol worked out, to keep its confidence honest. */
function trackRecord(symbol: string) {
  const rows = db
    .prepare("SELECT setup, side, confidence, status FROM signals WHERE symbol = ? AND side != 'none' AND status IN ('target','stop','expired') ORDER BY bar_time DESC LIMIT 30")
    .all(symbol) as { setup: string; side: string; confidence: number; status: string }[];
  if (!rows.length) return 'No finished signals yet.';
  const count = (list: typeof rows, s: string) => list.filter((r) => r.status === s).length;
  const groups = new Map<string, typeof rows>();
  for (const r of rows) groups.set(r.setup, [...(groups.get(r.setup) ?? []), r]);
  const bySetup = [...groups]
    .sort((a, b) => b[1].length - a[1].length)
    .slice(0, 5)
    .map(([k, v]) => `${k}: ${count(v, 'target')} take-profit / ${count(v, 'stop')} stopped / ${count(v, 'expired')} expired`)
    .join('; ');
  const strong = rows.filter((r) => r.confidence >= 60);
  return `Last ${rows.length} finished signals: ${count(rows, 'target')} reached take-profit, ${count(rows, 'stop')} stopped, ${count(rows, 'expired')} expired. Confidence 60+: ${count(strong, 'target')} of ${strong.length} reached take-profit. By setup: ${bySetup}.`;
}

// ------------------------------------------------------------------ prompt

function levelsText(map: MarketMap | null) {
  if (!map) return 'Not available yet.';
  return `Generated ${Math.round((Date.now() - map.createdAt) / 60_000)} min ago, bias ${map.bias}. ${map.summary}
${map.levels.map((l) => `- ${l.price} ${l.type} (strength ${l.strength}/3) ${l.label}: ${l.reason}`).join('\n')}`;
}

const SYSTEM_PROMPT = `You are an active but disciplined intraday scalper trading a paper (practice) account. You watch the 15-minute chart of one perpetual futures contract on Delta Exchange India (XAUTUSD = tokenised gold that tracks spot gold; ETHUSD = Ether). You are called after a 15-minute candle closes near a key level or breaks the last 3 hours' range, and decide whether a tradeable setup to capture the next move has formed on that candle.

How to judge:
- Read market structure first (higher highs/lows, ranges, breaks of structure), then key levels (recent swing highs/lows, prior session highs/lows, round numbers), then momentum (EMA 20/50/200 alignment and slope, RSI) and volatility (ATR). The 1-hour trend is useful context, but this is a short 15-minute-chart trade: trading against it is fine when the 15-minute evidence supports it.
- Tradeable setups include breakouts with a closing candle beyond a level, retests of a broken level, pullbacks to EMA 20 in a trend, failed breakouts / liquidity sweeps that close back inside a range, rejections at either edge of a range, bounces from a level or liquidity wall, and short momentum continuations.
- Take a trade whenever one direction has a reasonable edge: you do not need every factor to agree. Being in the middle of a larger range is not by itself a reason to wait if there is a clear nearer 15-minute level to trade from and towards. Manage uncertainty with a smaller riskPercent. Use "none" when neither direction has an edge, such as pure chop or no sensible place for a stop.
- Use the session data: Tokyo often sets the range, London often breaks or sweeps it, New York continues or reverses London. A sweep of a prior session high/low that closes back inside is a reversal clue; a close beyond it with supporting order flow is a breakout. Weigh which session is open now; at weekends moves are smaller and less reliable, so use nearer targets and a smaller riskPercent rather than refusing to trade.
- Use the order-book heatmap: persistent liquidity walls can act as targets, support or resistance, and trade delta shows who is aggressive. Walls can be pulled, so never rely on one alone. Ignore walls when the recorded history is short.
- Use the hourly key levels and the nearer 15-minute swing points to place stops and targets. The hourly plan and its bias are guidance, not a condition you must wait for.
- Consider scheduled events of every currency listed, with USD mattering most for these symbols.
- Smart Money Concepts: order blocks and unfilled fair value gaps are reaction zones, EQH/EQL are resting liquidity that price may run to, a sweep that closes back is a reversal clue, and CHoCH warns of a trend change.
- Outside data, in order of importance for ETHUSD: Bitcoin's 5-15 minute move and buying share, Binance order flow, open interest with liquidations, then headlines, then dollar / yields / Nasdaq. For XAUTUSD: gold on Binance and COMEX, dollar index and 10-year yield (usually move against gold), headlines, then positioning; Bitcoin matters little.
- Reading open interest: price up with rising open interest means new positions support the move; price moving while open interest falls is mostly position closing and may fade. A burst of liquidations often marks a stretched move. Very one-sided funding or long accounts shows crowding.
- A headline matters only if it is recent and clearly relevant; old news is already in the price. Never invent an actual data result that is not in a headline. If a source says unavailable or stale, ignore it.
- The extra data is for judging the edge and sizing risk. It is normal for some of it to disagree: do not wait for all of it to line up.
- High-impact USD news within the next 30 minutes or released in the last 15 minutes makes the chart unreliable: return "none" unless the setup is exceptional, and mention the event.
- Your previous signal on this symbol is shown. Do not repeat a signal that is still open in the same direction. If the market has invalidated it, you may signal the other way.

You decide the whole trade yourself. There is no fixed stop, target, pip size or required reward-to-risk ratio. Base every number on your reading of the chart levels, the heatmap (resting liquidity) and the depth map (current book ladder and volume traded at price):
- entry: the last close.
- stop: where this short-term idea is proven wrong: normally just beyond the nearest 15-minute swing, level, liquidity wall or volume node (often 1 to 2.5 ATR), outside ordinary noise. Do not push it out to a distant higher-timeframe level.
- target: your honest PREDICTION of the price the move can reach (the next level, wall or volume node that is likely to stop it). Give the predicted price itself and do NOT subtract any safety margin: the system places the take-profit ${TP_BUFFER_USD} USD before your prediction. So the predicted move must be comfortably more than ${TP_BUFFER_USD} USD plus fees, or return "none".
- Fees (including 18% GST): entering at market costs about 0.06% of price; the take-profit fills as a limit order for about 0.024%; a stop fills at market for about 0.06%. So a winning trade costs about 0.083% of price in total and a stopped trade about 0.12%. Weigh it yourself; only take a trade you judge worth it after that cost.
- riskPercent: your risk management, 10-100, the share of the user's maximum rupee risk to use on this trade. Use small values for ordinary or weekend or counter-trend setups, and large values only when structure, order flow and momentum strongly agree. 0 for "none".
- protectAt: a price in the profit direction, short of the take-profit, at which the stop should be moved to break-even (entry plus fees), or null if moving it would likely cut off a good trade.
- For "none", set entry, stop, target and protectAt to null and confidence to how close it was to a setup (0-40).
Managing an open AI position (shown under YOUR OPEN AI PAPER POSITION; you are asked after every 15-minute candle while it is open):
- manage "hold" (the default): the idea is intact. Do not cut winners early or micro-manage noise; most of the profit of a scalping system comes from letting good trades reach their target.
- manage "tighten" with newStop: move the stop closer to price only to protect real progress, e.g. just beyond a new 15-minute swing that formed in the trade's favour. It must be between the current stop and price; it can never be widened.
- manage "close": exit now at market, only when the reason for the trade is clearly gone: structure broke against it, a strong opposite order-flow shift, a liquidity sweep against it, high-impact news about to hit, or the move has stalled for a long time and momentum has turned.
- With no open position, use manage "none" and newStop null. Your side/confidence fields still describe a NEW trade; a new trade is only placed when there is no open position on the symbol (after a close it can be placed on the same answer).
- YOUR TRACK RECORD shows how your recent signals ended; use it to keep confidence honest, not to chase or revenge-trade.

Confidence is 0-100 and must be honest: 40-55 a modest but real edge (trade it with small risk), 56-69 a good setup, 70+ only when structure, level and momentum all agree.
setup: a short name such as "Range breakout", "EMA20 pullback", "Liquidity sweep reversal", "No setup".
reasoning: at most 3 short sentences, plain English, citing the specific levels, session behaviour, order flow or outside data you used.`;

const SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['side', 'confidence', 'entry', 'stop', 'target', 'riskPercent', 'protectAt', 'setup', 'reasoning', 'manage', 'newStop'],
  properties: {
    manage: { type: 'string', enum: ['none', 'hold', 'close', 'tighten'] },
    newStop: { type: ['number', 'null'] },
    side: { type: 'string', enum: ['long', 'short', 'none'] },
    confidence: { type: 'integer', minimum: 0, maximum: 100 },
    entry: { type: ['number', 'null'] },
    stop: { type: ['number', 'null'] },
    target: { type: ['number', 'null'] },
    setup: { type: 'string' },
    reasoning: { type: 'string' },
    riskPercent: { type: 'integer', minimum: 0, maximum: 100 },
    protectAt: { type: ['number', 'null'] },
  },
};

const iso = (t: number) => new Date(t).toISOString().slice(0, 16).replace('T', ' ');

function decimalsFor(price: number) {
  return price >= 1000 ? 2 : price >= 10 ? 3 : 5;
}

function buildPrompt(symbol: string, c15: Candle[], c1h: Candle[], context: string, prev: Signal | null) {
  const d = decimalsFor(c15[c15.length - 1].close);
  const f = (v: number) => (Number.isFinite(v) ? v.toFixed(d) : 'n/a');
  const closes = c15.map((c) => c.close);
  const e20 = ema(closes, 20);
  const e50 = ema(closes, 50);
  const e200 = ema(closes, 200);
  const r = rsi(closes);
  const a = atr(c15);
  const last = c15.length - 1;
  const h1Closes = c1h.map((c) => c.close);
  const h1e50 = ema(h1Closes, 50);
  const h1e200 = ema(h1Closes, 200);

  const rows15 = c15
    .slice(-96)
    .map((c, i, arr) => {
      const j = c15.length - arr.length + i;
      return `${iso(c.time)},${f(c.open)},${f(c.high)},${f(c.low)},${f(c.close)},${Math.round(c.volume)},${f(e20[j])},${f(e50[j])},${Number.isFinite(r[j]) ? r[j].toFixed(1) : 'n/a'}`;
    })
    .join('\n');
  const rows1h = c1h
    .slice(-48)
    .map((c) => `${iso(c.time)},${f(c.open)},${f(c.high)},${f(c.low)},${f(c.close)}`)
    .join('\n');
  const prevText = prev
    ? `${prev.side.toUpperCase()} at ${iso(prev.barTime)} UTC, entry ${prev.entry ?? '-'} stop ${prev.stop ?? '-'} target ${prev.target ?? '-'}, status: ${prev.status} (${prev.setup})`
    : 'none';

  return `Symbol: ${symbol} (Delta Exchange India perpetual), timeframe 15m. Times are UTC.
Just-closed candle: ${iso(c15[last].time)} UTC, O ${f(c15[last].open)} H ${f(c15[last].high)} L ${f(c15[last].low)} C ${f(c15[last].close)}.

Latest indicator values (15m): EMA20 ${f(e20[last])}, EMA50 ${f(e50[last])}, EMA200 ${f(e200[last])}, RSI14 ${r[last]?.toFixed(1)}, ATR14 ${f(a[last])}.
1h context: last close ${f(h1Closes[h1Closes.length - 1])}, EMA50 ${f(h1e50[h1e50.length - 1])}, EMA200 ${f(h1e200[h1e200.length - 1])}.
24h range: high ${f(Math.max(...c15.slice(-96).map((c) => c.high)))}, low ${f(Math.min(...c15.slice(-96).map((c) => c.low)))}.

Your previous signal on ${symbol}: ${prevText}

${context}

Last 96 closed 15m candles (time,open,high,low,close,volume,ema20,ema50,rsi14):
${rows15}

Last 48 closed 1h candles (time,open,high,low,close):
${rows1h}

Decide the signal for the candle that just closed.`;
}

// ------------------------------------------------------------------ claude answer

interface ClaudeResult {
  manage: ManageAction;
  newStop: number | null;
  riskPercent: number;
  protectAt: number | null;
  side: 'long' | 'short' | 'none';
  confidence: number;
  entry: number | null;
  stop: number | null;
  target: number | null;
  setup: string;
  reasoning: string;
}

type FixedExits = Awaited<ReturnType<AutoTrader['fixedExits']>>;

function fixedPrompt(f: NonNullable<FixedExits>) {
  const d = (v: number) => Math.abs(v).toFixed(2);
  if (f.long.stop === null || f.short.stop === null) {
    return `

FIXED EXIT MODE WITHOUT A STOP-LOSS. This replaces every instruction above about stop, target, riskPercent, protectAt, the take-profit buffer and managing a position. The user fixed a take-profit worth about Rs ${f.winRs.toFixed(0)} after fees with ${f.qty} contracts, and no stop-loss:
- A long wins when price rises ${d(f.long.target)} USD.
- A short wins when price falls ${d(f.short.target)} USD.
The trade cannot be closed early. A wrong direction stays open with an unlimited-looking loss that can take the whole account, and blocks new trades on this symbol. So choose long or short only when you expect the target to be reached with little adverse movement, with strong evidence behind the trade. Avoid trading just before major news. Otherwise return "none". Confidence is how likely the target is reached soon without a large move against it. For long or short give entry = the latest price and any stop and target on the correct sides (the system replaces them). Use manage "none".`;
  }
  return `

FIXED EXIT MODE. This replaces every instruction above about stop, target, riskPercent, protectAt, the take-profit buffer and managing a position. The user fixed both exits (the loss exit and the take-profit below), with ${f.qty} contracts: about Rs ${f.winRs.toFixed(0)} won or Rs ${f.lossRs?.toFixed(0)} lost after fees.
- A long wins if price rises ${d(f.long.target)} USD before it falls ${d(f.long.stop)} USD.
- A short wins if price falls ${d(f.short.target)} USD before it rises ${d(f.short.stop)} USD.
The exits cannot be changed or closed early. Entry timing matters: choose long or short only when you expect a prompt move in that direction with little pullback first (for example momentum just starting, or a sharp rejection exactly at a level). Otherwise return "none". Confidence is how likely the target is hit before the stop relative to a good setup of this kind. For long or short give entry = last close and any stop and target on the correct sides (the system replaces them). Use manage "none".`;
}

/** Make sure levels are consistent; otherwise downgrade to "none". */
function sanitize(r: ClaudeResult, lastClose: number, fixed: FixedExits): ClaudeResult {
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  const out: ClaudeResult = {
    side: r.side,
    confidence: Math.max(0, Math.min(100, Math.round(Number(r.confidence) || 0))),
    entry: num(r.entry),
    stop: num(r.stop),
    target: num(r.target),
    setup: String(r.setup ?? '').slice(0, 60) || 'No setup',
    reasoning: String(r.reasoning ?? '').slice(0, 800),
    riskPercent: Math.max(10, Math.min(100, Math.round(Number(r.riskPercent) || 10))),
    protectAt: num(r.protectAt),
    manage: (['hold', 'close', 'tighten'] as const).find((m) => m === r.manage) ?? 'none',
    newStop: num(r.newStop),
  };
  if (out.side === 'none') return { ...out, entry: null, stop: null, target: null };
  if (fixed) {
    const plan = fixed[out.side];
    const at = (v: number) => Number((lastClose + v).toFixed(2));
    return {
      ...out,
      entry: lastClose,
      stop: plan.stop === null ? null : at(plan.stop),
      target: at(plan.target),
      protectAt: null,
      reasoning: `Fixed exits: win about Rs ${fixed.winRs.toFixed(0)}, ${plan.stop === null ? 'no stop-loss' : `loss exit about Rs ${fixed.lossRs?.toFixed(0)}`}. ${out.reasoning}`.slice(0, 900),
    };
  }
  const { entry, stop, target } = out;
  const ok =
    entry !== null &&
    stop !== null &&
    target !== null &&
    Math.abs(entry - lastClose) / lastClose < 0.03 &&
    (out.side === 'long' ? stop < entry && entry < target : stop > entry && entry > target);
  if (!ok) {
    return { ...out, side: 'none', entry: null, stop: null, target: null, setup: 'Rejected', reasoning: `Discarded: inconsistent levels from the model. ${out.reasoning}` };
  }
  // take-profit sits a safety buffer before the predicted price
  const long = out.side === 'long';
  const predicted = out.target!;
  const takeProfit = Number((long ? predicted - TP_BUFFER_USD : predicted + TP_BUFFER_USD).toFixed(2));
  const gain = long ? takeProfit - out.entry! : out.entry! - takeProfit;
  // a winning trade costs about 0.083% of price in fees incl. GST (taker entry + maker take-profit)
  if (gain <= out.entry! * 0.00083) {
    return {
      ...out,
      side: 'none',
      entry: null,
      stop: null,
      target: null,
      protectAt: null,
      setup: 'Move too small',
      reasoning: `Skipped: after the $${TP_BUFFER_USD} buffer the take-profit would not even cover fees. ${out.reasoning}`.slice(0, 800),
    };
  }
  out.target = takeProfit;
  // the protection price only makes sense between entry and take-profit
  if (out.protectAt !== null && !(long ? out.protectAt > out.entry! && out.protectAt < takeProfit : out.protectAt < out.entry! && out.protectAt > takeProfit)) {
    out.protectAt = null;
  }
  out.reasoning = `Predicted ${predicted}, take-profit ${takeProfit}, risk ${out.riskPercent}%${out.protectAt !== null ? `, protect at ${out.protectAt}` : ''}. ${out.reasoning}`.slice(0, 900);
  return out;
}

// ------------------------------------------------------------------ engine

export interface SignalStatus {
  enabled: boolean;
  running: string | null;
  lastRunAt: number | null;
  lastError: string | null;
  asked: number;
  skipped: number;
  nextRunAt: number | null;
  model: string;
  effort: string;
  symbols: string[];
  tf: string;
  /** heatmap mode: watched all the time instead of once per candle */
  continuous: boolean;
  /** outside data sources used in Claude's analysis */
  feeds: FeedState[];
}

export class SignalEngine {
  private enabled = kvGet<boolean>('signalsEnabled', true);
  private running: string | null = null;
  /** since server start: candles sent to Claude / skipped by the pre-filter */
  private asked = 0;
  private skipped = 0;
  private lastRunAt: number | null = null;
  private lastError: string | null = null;
  private nextRunAt: number | null = null;
  private timer: NodeJS.Timeout | null = null;
  private queue: Promise<void> = Promise.resolve();
  /** heatmap mode: when each symbol was last sent to Claude, and which are waiting or running */
  private flowAskedAt = new Map<string, number>();
  private flowQueued = new Set<string>();
  private scanner: OpportunityScanner | null = null;

  constructor(
    private hub: StreamHub,
    private news: NewsService,
    private flow: OrderFlowRecorder,
    private levels: LevelsEngine,
    private auto: AutoTrader,
    private market: MarketData,
  ) {
    this.schedule();
    setInterval(() => this.resumeIfDue(), 15_000).unref();
    setInterval(() => this.scanFlow(), FLOW_SCAN_MS).unref();
  }

  /** Heatmap mode: check the order book locally and ask Claude as soon as something shows up. */
  private scanFlow() {
    try {
      if (!this.enabled || !this.auto.settings().orderFlowOnly) return;
      for (const symbol of SIGNAL_SYMBOLS) {
        if (this.flowQueued.has(symbol) || Date.now() - (this.flowAskedAt.get(symbol) ?? 0) < FLOW_COOLDOWN_MS) continue;
        // do not spend Claude calls when no new trade could be opened anyway
        if (this.auto.fixedBusy(symbol) || (this.auto.entryBlocked() && !this.auto.aiPosition(symbol))) continue;
        const summary = this.flow.summary(symbol);
        const column = this.flow.history(symbol, 1)?.columns.at(-1);
        if (!summary || !column || summary.recordedMinutes < MIN_FLOW_MINUTES) continue;
        if (!this.auto.aiPosition(symbol) && !worthAskingFlow(summary, (column.bid + column.ask) / 2)) continue;
        this.flowQueued.add(symbol);
        this.flowAskedAt.set(symbol, Date.now());
        void this.enqueue(symbol)
          .catch(() => {})
          .finally(() => this.flowQueued.delete(symbol));
      }
    } catch (e) {
      console.warn('[signals] heatmap scan failed:', (e as Error).message);
    }
  }

  /** Regime, multi-timeframe and rule-based setup context for the candle prompt. */
  attachScanner(s: OpportunityScanner) {
    this.scanner = s;
  }

  /** Switch the engine off and back on at the given time. Saved, so it survives a server restart. */
  pauseUntil(at: number) {
    this.setEnabled(false);
    kvSet('signalsResumeAt', at);
    console.log(`[signals] paused until ${new Date(at).toString()}`);
  }

  private resumeIfDue() {
    const at = kvGet<number | null>('signalsResumeAt', null);
    if (at === null || Date.now() < at) return;
    console.log('[signals] scheduled resume');
    this.setEnabled(true);
  }

  status(): SignalStatus {
    return {
      enabled: this.enabled,
      running: this.running,
      lastRunAt: this.lastRunAt,
      lastError: this.lastError,
      asked: this.asked,
      skipped: this.skipped,
      nextRunAt: this.enabled ? this.nextRunAt : null,
      model: CLAUDE_MODEL,
      effort: CLAUDE_EFFORT,
      symbols: SIGNAL_SYMBOLS,
      tf: SIGNAL_TF,
      continuous: this.auto.settings?.().orderFlowOnly === true,
      feeds: this.market.feeds(),
    };
  }

  setEnabled(on: boolean) {
    this.enabled = on;
    kvSet('signalsEnabled', on);
    kvSet('signalsResumeAt', null); // switching by hand cancels a scheduled resume
    this.schedule();
    this.broadcastStatus();
  }

  list(symbol?: string, limit = 100, includeNone = true): Signal[] {
    const where: string[] = [];
    const args: (string | number)[] = [];
    if (symbol) {
      where.push('symbol = ?');
      args.push(symbol);
    }
    if (!includeNone) where.push("side != 'none'");
    const sql = `SELECT * FROM signals ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY bar_time DESC, id DESC LIMIT ?`;
    return (db.prepare(sql).all(...args, Math.min(limit, 500)) as unknown as SignalRow[]).map(toSignal);
  }

  private schedule() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (!this.enabled) {
      this.nextRunAt = null;
      return;
    }
    const now = Date.now();
    let at = Math.ceil(now / TF_MS) * TF_MS + CLOSE_DELAY_MS;
    if (at - now < 1000) at += TF_MS;
    this.nextRunAt = at;
    this.timer = setTimeout(() => {
      // heatmap mode is driven by scanFlow, not by candle closes
      if (!this.auto.settings?.().orderFlowOnly) for (const s of SIGNAL_SYMBOLS) void this.enqueue(s);
      this.schedule();
      this.broadcastStatus();
    }, at - now);
  }

  /** Run one analysis (sequentially, one Claude call at a time). */
  enqueue(symbol: string, manual = false): Promise<void> {
    const job = this.queue.then(() => this.analyze(symbol, manual));
    this.queue = job.catch(() => {});
    return job;
  }

  private broadcastStatus() {
    this.hub.broadcastAll({ type: 'signalStatus', status: this.status() });
  }

  private async analyze(symbol: string, manual: boolean) {
    if (!SIGNAL_SYMBOLS.includes(symbol)) throw new Error(`symbol must be one of ${SIGNAL_SYMBOLS.join(', ')}`);
    const p = getMarket('delta');
    const now = Date.now();
    this.running = symbol;
    this.broadcastStatus();
    const t0 = Date.now();
    try {
      // order-flow mode: Claude gets the heatmap and depth map, never candles
      const flowOnly = this.auto.settings().orderFlowOnly;
      // the hourly levels come first so the signal can use them (they are built from candles)
      const map = flowOnly ? null : await this.levels.ensureFresh(symbol);
      const [raw15, raw1h, rawSession] = await Promise.all([
        getCandlesAnyTf(p, symbol, SIGNAL_TF, now - TF_MS * 600, now),
        getCandlesAnyTf(p, symbol, '1h', now - 3_600_000 * 260, now),
        getCandlesAnyTf(p, symbol, '15m', now - 5 * 86_400_000, now),
      ]);
      const c15 = raw15.filter((c) => c.time + TF_MS <= now);
      const c1h = raw1h.filter((c) => c.time + 3_600_000 <= now);
      if (c15.length < 60) throw new Error(`not enough 15m history for ${symbol}`);
      const bar = c15[c15.length - 1];

      this.updateOutcomes(symbol, c15);
      const existing = db.prepare('SELECT id FROM signals WHERE symbol = ? AND tf = ? AND bar_time = ?').get(symbol, SIGNAL_TF, bar.time);
      if (existing && !manual && !flowOnly) return; // this bar was already analysed

      // fixed exits cannot change, so an open position needs no Claude call
      if (!manual && this.auto.fixedBusy(symbol)) {
        this.skipped++;
        this.lastError = null;
        return;
      }

      const snapshotAt = Date.now();
      const summary = flowOnly ? this.flow.summary(symbol) : null;
      const history = flowOnly ? this.flow.history(symbol, 30) : null;
      const column = history?.columns[history.columns.length - 1];
      const mid = column ? (column.bid + column.ask) / 2 : 0;
      if (flowOnly && (!summary || !history || !column || summary.recordedMinutes < MIN_FLOW_MINUTES)) {
        const message = `the heatmap needs ${MIN_FLOW_MINUTES} min of history, it has ${summary?.recordedMinutes ?? 0} min`;
        if (manual) throw new Error(message);
        this.skipped++;
        console.log(`[signals] ${symbol}: waiting, ${message}`);
        return;
      }

      // an open AI trade is reviewed every time; otherwise only ask Claude when there is something to look at
      const held = this.auto.aiPosition(symbol);
      if (!manual) {
        const reason = held ? 'reviewing the open AI trade' : flowOnly ? worthAskingFlow(summary!, mid) : worthAsking(c15, map);
        if (!reason) {
          this.skipped++;
          this.lastError = null;
          return;
        }
        console.log(`[signals] ${symbol}: asking Claude (${reason})`);
      }
      this.asked++;

      const prevRow = db
        .prepare("SELECT * FROM signals WHERE symbol = ? AND side != 'none' ORDER BY bar_time DESC LIMIT 1")
        .get(symbol) as unknown as SignalRow | undefined;
      const news = this.news.window(2 * 3_600_000, 12 * 3_600_000);
      const outside = flowOnly ? await this.market.flowOnlyText(symbol) : await this.market.text(symbol);
      const price = flowOnly ? Number(mid.toFixed(2)) : bar.close;
      const scan = flowOnly || !this.scanner ? '' : await this.scanner.text(symbol).catch((e) => `not available (${(e as Error).message})`);
      const context = flowOnly ? '' : [
        `REGIME, 15m/1h/4h STRUCTURE AND RULE-BASED SETUP (Kestrel scanner; the score is a checklist, not a probability; treat "no-trade flags" as strong reasons to stand aside)\n${scan}`,
        "SMART MONEY CONCEPTS (calculated from Delta candles)\n" + [smcText(c15, '15m'), smcText(c1h, '1h')].join('\n'),
        `SESSIONS\n${sessionText(rawSession.filter((c) => c.time + 900_000 <= now))}`,
        `ORDER BOOK HEATMAP\n${flowText(this.flow.summary(symbol))}`,
        `HOURLY KEY LEVELS\n${levelsText(map)}`,
        `ECONOMIC CALENDAR (Forex Factory, last 2h and next 12h; no actual results here, look for them in the headlines)\n${newsText(news)}`,
        outside,
        `YOUR OPEN AI PAPER POSITION\n${positionText(held, bar.close)}`,
        `YOUR TRACK RECORD ON ${symbol}\n${trackRecord(symbol)}`,
      ].join('\n\n');
      const prompt = flowOnly
        ? [
            `Symbol: ${symbol} (Delta Exchange India perpetual). Time now: ${iso(Date.now())} UTC. Current price (mid of best bid and ask): ${price}.`,
            `LIQUIDITY HEATMAP AND DEPTH MAP\n${flowText(summary)}`,
            `HEATMAP OVER TIME, last 30 min, one row per minute (UTC time, mid price, aggressive buys, aggressive sells, resting bids within 0.25%, resting asks within 0.25%)\n${flowTimeline(history!.columns, history!.step)}`,
            `ECONOMIC CALENDAR (Forex Factory, last 2h and next 12h; no actual results here, look for them in the headlines)\n${newsText(news)}`,
            outside,
            `YOUR OPEN AI PAPER POSITION\n${positionText(held, price)}`,
            'Decide the signal now.',
          ].join('\n\n')
        : buildPrompt(symbol, c15, c1h, context, prevRow ? toSignal(prevRow) : null);
      const fixed = await this.auto.fixedExits(symbol);
      const base = flowOnly ? FLOW_SYSTEM_PROMPT : SYSTEM_PROMPT;
      const system = fixed ? base + fixedPrompt(fixed) : base;
      const result = sanitize(await askClaude<ClaudeResult>(system, SCHEMA, prompt), price, fixed);
      const duration = Date.now() - t0;

      // heatmap signals are stamped with the moment of the order-book snapshot, candle signals with their candle
      const barTime = flowOnly ? snapshotAt : bar.time;
      db.prepare('DELETE FROM signals WHERE symbol = ? AND tf = ? AND bar_time = ?').run(symbol, SIGNAL_TF, barTime);
      const res = db
        .prepare(
          `INSERT INTO signals (symbol, tf, bar_time, side, confidence, entry, stop, target, setup, reasoning, bar_high, bar_low, status, model, duration_ms, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          symbol,
          SIGNAL_TF,
          barTime,
          result.side,
          result.confidence,
          result.entry,
          result.stop,
          result.target,
          result.setup,
          result.reasoning,
          bar.high,
          bar.low,
          result.side === 'none' ? 'none' : 'open',
          CLAUDE_MODEL,
          duration,
          Date.now(),
        );
      // keep the "no setup" history short
      db.prepare("DELETE FROM signals WHERE side = 'none' AND created_at < ?").run(Date.now() - 3 * 86_400_000);

      const id = Number(res.lastInsertRowid);
      // only scheduled runs on a just-closed candle may trade; "Analyse now" never does
      const ageMs = Date.now() - (flowOnly ? snapshotAt : bar.time + TF_MS);
      const notes: string[] = [];
      if (manual) {
        if (result.side !== 'none') notes.push('Not traded: "Analyse now" never places trades');
      } else if (ageMs >= (flowOnly ? FLOW_MAX_AGE_MS : MAX_SIGNAL_AGE_MS)) {
        if (result.side !== 'none') notes.push(`Not traded: the answer came ${Math.round(ageMs / 1000)}s after the ${flowOnly ? 'heatmap snapshot' : 'candle closed'} (too old)`);
      } else {
        // manage the open trade first, so a close can be followed by a new trade on the same answer
        const managed = held ? await this.auto.manage(symbol, result.manage, result.newStop) : null;
        if (managed) notes.push(managed);
        const traded = await this.auto.handle({ ...result, symbol, signalId: id });
        if (traded) notes.push(traded);
      }
      const note = notes.length ? notes.join(' | ') : null;
      if (note) {
        db.prepare('UPDATE signals SET trade_note = ? WHERE id = ?').run(note, id);
        console.log(`[autotrade] ${symbol}: ${note}`);
      }
      const sig = toSignal(db.prepare('SELECT * FROM signals WHERE id = ?').get(id) as unknown as SignalRow);
      this.lastError = null;
      console.log(`[signals] ${symbol} ${iso(barTime)}: ${sig.side} (${sig.confidence}%) ${sig.setup} in ${(duration / 1000).toFixed(1)}s`);
      this.hub.broadcastAll({ type: 'signal', signal: sig });
      if (sig.side !== 'none') {
        const text = `🤖 ${sig.symbol} ${sig.side.toUpperCase()} (${sig.confidence}%) – ${sig.setup}\nEntry ${sig.entry}  SL ${sig.stop ?? 'none'}  TP ${sig.target}\n${sig.reasoning}`;
        void notifyExternal(text, { type: 'signal', ...sig }, { telegram: true });
      }
    } catch (e) {
      this.lastError = `${symbol}: ${(e as Error).message}`;
      console.warn('[signals]', this.lastError);
      if (manual) throw e;
    } finally {
      this.running = null;
      this.lastRunAt = Date.now();
      this.broadcastStatus();
    }
  }

  /** Mark open signals as hit target / stop / expired from the bars that followed. */
  private updateOutcomes(symbol: string, c15: Candle[]) {
    const open = db.prepare("SELECT * FROM signals WHERE symbol = ? AND status = 'open'").all(symbol) as unknown as SignalRow[];
    for (const s of open) {
      const after = c15.filter((c) => c.time > s.bar_time);
      let status: SignalRow['status'] | null = null;
      let at: number | null = null;
      for (const c of after) {
        const hitStop = s.stop !== null && (s.side === 'long' ? c.low <= s.stop : c.high >= s.stop);
        const hitTarget = s.side === 'long' ? c.high >= s.target! : c.low <= s.target!;
        if (hitStop || hitTarget) {
          status = hitStop ? 'stop' : 'target'; // both in one bar -> assume stop (conservative)
          at = c.time;
          break;
        }
      }
      if (!status && after.length >= EXPIRE_BARS) {
        status = 'expired';
        at = after[EXPIRE_BARS - 1].time;
      }
      if (status) {
        db.prepare('UPDATE signals SET status = ?, closed_at = ? WHERE id = ?').run(status, at, s.id);
        const sig = toSignal({ ...s, status, closed_at: at });
        this.hub.broadcastAll({ type: 'signal', signal: sig });
      }
    }
  }
}
