import { db, kvGet } from '../db.js';
import { INR_PER_USD, type AutoTrader } from './autotrade.js';
import { openSessions } from './context.js';
import { FLOW_SYMBOLS, type OrderFlowRecorder } from './orderflow.js';
import type { PaperEngine } from './paper.js';

/**
 * Trading performance for the dashboard: equity curve, drawdown, expectancy,
 * profit factor, R multiples, excursions, breakdowns by symbol / setup /
 * confidence / session, signal calibration, a decision log and plain-English
 * findings. Read-only: it never changes the account.
 */

interface TradeRow {
  id: number;
  symbol: string;
  side: 'long' | 'short';
  qty: number;
  entry: number;
  exit: number;
  pnl: number;
  fees: number;
  reason: string;
  source: string;
  opened_at: number;
  closed_at: number;
  init_sl: number | null;
  mfe: number | null;
  mae: number | null;
  setup: string | null;
  confidence: number | null;
}

export interface Metrics {
  trades: number;
  wins: number;
  winRate: number | null;
  net: number;
  grossWin: number;
  grossLoss: number;
  profitFactor: number | null;
  expectancy: number | null;
  avgWin: number | null;
  avgLoss: number | null;
  /** average gross R (price move / initial stop distance) */
  avgR: number | null;
  fees: number;
  avgHoldMin: number | null;
}

const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);

function riskOf(t: TradeRow) {
  return t.init_sl !== null ? Math.abs(t.entry - t.init_sl) : 0;
}

function grossR(t: TradeRow) {
  const risk = riskOf(t);
  return risk ? ((t.exit - t.entry) * (t.side === 'long' ? 1 : -1)) / risk : null;
}

function metrics(list: TradeRow[]): Metrics {
  const wins = list.filter((t) => t.pnl > 0);
  const losses = list.filter((t) => t.pnl <= 0);
  const grossWin = wins.reduce((s, t) => s + t.pnl, 0);
  const grossLoss = -losses.reduce((s, t) => s + t.pnl, 0);
  const net = grossWin - grossLoss;
  const rs = list.map(grossR).filter((r): r is number => r !== null);
  return {
    trades: list.length,
    wins: wins.length,
    winRate: list.length ? wins.length / list.length : null,
    net,
    grossWin,
    grossLoss,
    profitFactor: grossLoss > 0 ? grossWin / grossLoss : null,
    expectancy: list.length ? net / list.length : null,
    avgWin: avg(wins.map((t) => t.pnl)),
    avgLoss: avg(losses.map((t) => t.pnl)),
    avgR: avg(rs),
    fees: list.reduce((s, t) => s + t.fees, 0),
    avgHoldMin: avg(list.map((t) => (t.closed_at - t.opened_at) / 60_000)),
  };
}

function sessionOf(t: number) {
  const d = new Date(t).getUTCDay();
  if (d === 0 || d === 6) return 'Weekend';
  const open = openSessions(t);
  if (open.includes('London') && open.includes('New York')) return 'London + New York';
  return open[0] ?? 'Off-hours';
}

function confBucket(c: number | null) {
  if (c === null) return 'manual / unknown';
  if (c < 50) return '< 50';
  if (c < 60) return '50-59';
  if (c < 70) return '60-69';
  return '70+';
}

function breakdown(list: TradeRow[], key: (t: TradeRow) => string) {
  const groups = new Map<string, TradeRow[]>();
  for (const t of list) groups.set(key(t), [...(groups.get(key(t)) ?? []), t]);
  return [...groups]
    .map(([name, rows]) => ({ name, ...metrics(rows) }))
    .sort((a, b) => (b.expectancy ?? 0) - (a.expectancy ?? 0));
}

export class PerformanceService {
  constructor(
    private paper: PaperEngine,
    private auto: AutoTrader,
    private flow: OrderFlowRecorder,
  ) {}

  report(scope: 'ai' | 'all') {
    const snap = this.paper.snapshot();
    const all = db
      .prepare(
        `SELECT t.*, s.setup AS setup, s.confidence AS confidence
         FROM paper_trades t LEFT JOIN signals s ON s.id = t.signal_id
         ORDER BY t.closed_at, t.id`,
      )
      .all() as unknown as TradeRow[];
    const list = scope === 'ai' ? all.filter((t) => t.source === 'ai') : all;

    // equity path of the whole account (it is one balance) with drawdown
    const start = snap.account.startBalance;
    let equity = start;
    let peak = start;
    let maxDd = 0;
    let maxDdPct = 0;
    const curve = [{ t: all[0]?.opened_at ?? Date.now(), equity: start }];
    for (const t of all) {
      equity += t.pnl;
      peak = Math.max(peak, equity);
      maxDd = Math.max(maxDd, peak - equity);
      maxDdPct = Math.max(maxDdPct, peak > 0 ? (peak - equity) / peak : 0);
      curve.push({ t: t.closed_at, equity });
    }
    const nowEquity = snap.equity;
    const curPeak = Math.max(peak, nowEquity);

    // streaks on the selected trades
    let streak = 0;
    let worstStreak = 0;
    let run = 0;
    for (const t of list) {
      run = t.pnl > 0 ? 0 : run + 1;
      worstStreak = Math.max(worstStreak, run);
    }
    for (let i = list.length - 1; i >= 0; i--) {
      const win = list[i].pnl > 0;
      if (streak === 0) streak = win ? 1 : -1;
      else if (win === streak > 0) streak += win ? 1 : -1;
      else break;
    }

    // how far trades went before they ended (in R), the key input for stop / target tuning
    const exc = (rows: TradeRow[]) => ({
      mfeR: avg(rows.filter((t) => riskOf(t) && t.mfe !== null).map((t) => t.mfe! / riskOf(t))),
      maeR: avg(rows.filter((t) => riskOf(t) && t.mae !== null).map((t) => t.mae! / riskOf(t))),
    });
    const winners = list.filter((t) => t.pnl > 0);
    const losers = list.filter((t) => t.pnl <= 0);

    // every AI signal, traded or not: does Claude's confidence predict results?
    const signals = db
      .prepare("SELECT confidence, status, trade_note FROM signals WHERE side != 'none' AND created_at >= ?")
      .all(Date.now() - 30 * 86_400_000) as { confidence: number; status: string; trade_note: string | null }[];
    const calibration = ['< 50', '50-59', '60-69', '70+'].map((bucket) => {
      const rows = signals.filter((s) => confBucket(s.confidence) === bucket);
      const target = rows.filter((s) => s.status === 'target').length;
      const stop = rows.filter((s) => s.status === 'stop').length;
      const expired = rows.filter((s) => s.status === 'expired').length;
      return {
        bucket,
        signals: rows.length,
        target,
        stop,
        expired,
        open: rows.filter((s) => s.status === 'open').length,
        // expired signals count as misses, otherwise signals without a stop would always show 100%
        hitRate: target + stop + expired ? target / (target + stop + expired) : null,
        traded: rows.filter((s) => s.trade_note?.includes('Paper ')).length,
      };
    });
    const skipReasons = new Map<string, number>();
    for (const s of signals) {
      for (const part of (s.trade_note ?? '').split(' | ')) {
        if (!part.startsWith('Not traded')) continue;
        const key = part.replace(/^Not traded: /, '').replace(/\(.*?\)/g, '').replace(/[\d.]+/g, '#').trim().slice(0, 80);
        skipReasons.set(key, (skipReasons.get(key) ?? 0) + 1);
      }
    }
    const waits = (db.prepare("SELECT COUNT(*) AS n FROM signals WHERE side = 'none' AND created_at >= ?").get(Date.now() - 3 * 86_400_000) as { n: number }).n;

    // decision log: signals (open / skip / wait / manage) and exits
    const recentSignals = db
      .prepare('SELECT id, symbol, side, confidence, setup, reasoning, trade_note, created_at FROM signals ORDER BY created_at DESC LIMIT 60')
      .all() as { id: number; symbol: string; side: string; confidence: number; setup: string; reasoning: string; trade_note: string | null; created_at: number }[];
    const trace = [
      ...recentSignals.map((s) => {
        const note = s.trade_note ?? '';
        const kind = note.includes('Managed:') ? 'MANAGE' : note.includes('Paper ') ? 'OPEN' : s.side === 'none' ? 'WAIT' : note.startsWith('Not traded') ? 'SKIP' : 'SIGNAL';
        return {
          t: s.created_at,
          kind,
          symbol: s.symbol,
          text: `${s.side === 'none' ? 'Wait' : s.side.toUpperCase()} ${s.confidence}% · ${s.setup}${note ? ` · ${note}` : ''}`,
          detail: s.reasoning,
          pnl: null as number | null,
        };
      }),
      ...all.slice(-60).map((t) => ({
        t: t.closed_at,
        kind: 'EXIT',
        symbol: t.symbol,
        text: `${t.side.toUpperCase()} closed by ${{ sl: 'stop-loss', tp: 'take-profit', 'ai-exit': 'Claude (early exit)', manual: 'you', liquidation: 'liquidation' }[t.reason] ?? t.reason} at ${t.exit}${grossR(t) !== null ? ` · ${grossR(t)!.toFixed(2)}R` : ''}`,
        detail: `${t.source === 'ai' ? 'AI' : 'manual'} trade, entry ${t.entry}, fees $${t.fees.toFixed(3)}`,
        pnl: t.pnl,
      })),
    ]
      .sort((a, b) => b.t - a.t)
      .slice(0, 60);

    // aggressive buying vs selling, per minute, from the recorded order flow
    const flow = Object.keys(FLOW_SYMBOLS).map((symbol) => {
      const h = this.flow.history(symbol, 30);
      const bars = new Map<number, { buy: number; sell: number }>();
      for (const c of h?.columns ?? []) {
        const m = Math.floor(c.t / 60_000) * 60_000;
        const v = bars.get(m) ?? { buy: 0, sell: 0 };
        for (const [, b, s] of c.trades) {
          v.buy += b;
          v.sell += s;
        }
        bars.set(m, v);
      }
      const s = this.flow.summary(symbol);
      return {
        symbol,
        recordedMinutes: s?.recordedMinutes ?? 0,
        last15m: s?.last15m ?? null,
        last60m: s?.last60m ?? null,
        bidDepth: s?.bidDepth ?? null,
        askDepth: s?.askDepth ?? null,
        minutes: [...bars].sort((a, b) => a[0] - b[0]).map(([t, v]) => ({ t, buy: Math.round(v.buy), sell: Math.round(v.sell) })),
      };
    });

    const settings = this.auto.settings();
    const dayStart = new Date().setHours(0, 0, 0, 0);
    const todayRows = all.filter((t) => t.source === 'ai' && t.closed_at >= dayStart);
    const m = metrics(list);

    return {
      scope,
      inrPerUsd: INR_PER_USD,
      account: { start, balance: snap.account.balance, equity: nowEquity, unrealized: snap.unrealized, available: snap.available, leverage: snap.account.leverage },
      curve,
      drawdown: { max: maxDd, maxPct: maxDdPct, current: curPeak - nowEquity, currentPct: curPeak > 0 ? (curPeak - nowEquity) / curPeak : 0 },
      metrics: m,
      streak: { current: streak, worstLosing: worstStreak },
      excursion: { winners: exc(winners), losers: exc(losers) },
      bySymbol: breakdown(list, (t) => `${t.symbol} ${t.side}`),
      bySetup: breakdown(list, (t) => t.setup ?? (t.source === 'ai' ? 'unlinked' : 'manual')),
      byConfidence: breakdown(list, (t) => confBucket(t.confidence)),
      bySession: breakdown(list, (t) => sessionOf(t.opened_at)),
      byExit: breakdown(list, (t) => t.reason),
      calibration,
      skipReasons: [...skipReasons].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([reason, count]) => ({ reason, count })),
      waits,
      today: {
        pnl: todayRows.reduce((s, t) => s + t.pnl, 0),
        trades: kvGet<number[]>('autoTradeTimes', []).filter((t) => t >= dayStart).length,
        maxTrades: settings.maxTradesPerDay,
        lossLimit: (nowEquity * settings.dailyLossPct) / 100,
      },
      riskNowInr: Math.min(settings.riskInr, (nowEquity * INR_PER_USD * settings.maxRiskPctEquity) / 100),
      settings,
      positions: snap.positions,
      trace,
      flow,
      findings: findings(m, list, winners, losers, exc, calibration),
    };
  }
}

/** Plain-English observations a desk head would point out. Only claims the data supports. */
function findings(
  m: Metrics,
  list: TradeRow[],
  winners: TradeRow[],
  losers: TradeRow[],
  exc: (rows: TradeRow[]) => { mfeR: number | null; maeR: number | null },
  calibration: { bucket: string; target: number; stop: number; hitRate: number | null }[],
) {
  const out: { level: 'info' | 'good' | 'warn'; text: string }[] = [];
  if (m.trades < 30) out.push({ level: 'info', text: `Only ${m.trades} closed trade${m.trades === 1 ? '' : 's'}. Under about 30 trades the numbers mostly show luck, not skill; do not change rules or go live yet.` });
  if (m.trades >= 5) {
    if ((m.expectancy ?? 0) > 0) out.push({ level: 'good', text: `Positive expectancy: about Rs ${((m.expectancy ?? 0) * INR_PER_USD).toFixed(2)} per trade after fees.` });
    else out.push({ level: 'warn', text: `Negative expectancy: about Rs ${((m.expectancy ?? 0) * INR_PER_USD).toFixed(2)} per trade after fees.` });
    const gross = m.net + m.fees;
    if (gross > 0 && m.fees / gross > 0.3) out.push({ level: 'warn', text: `Fees took ${Math.round((m.fees / gross) * 100)}% of the profit before fees. Targets are too close for the cost of trading.` });
    const lx = exc(losers);
    if (losers.length >= 3 && (lx.mfeR ?? 0) >= 0.7) out.push({ level: 'warn', text: `Losing trades were on average +${lx.mfeR!.toFixed(2)}R in profit before turning into losses: protecting earlier (break-even or tighter management) would have saved some of them.` });
    const wx = exc(winners);
    if (winners.length >= 3 && (wx.maeR ?? 0) >= 0.8) out.push({ level: 'warn', text: `Winning trades went on average ${wx.maeR!.toFixed(2)}R against before winning: entries are early, or stops are barely surviving.` });
    if (losers.length >= 3 && (lx.maeR ?? 1) < 1.05 && (lx.mfeR ?? 0) < 0.3) out.push({ level: 'info', text: 'Most losers went straight to the stop: those entries were wrong from the start, not unlucky.' });
  }
  const lo = calibration.find((c) => c.bucket === '50-59');
  const hi = calibration.find((c) => c.bucket === '70+');
  if (lo && hi && lo.target + lo.stop >= 5 && hi.target + hi.stop >= 5 && (hi.hitRate ?? 0) <= (lo.hitRate ?? 0)) {
    out.push({ level: 'warn', text: "Claude's high-confidence signals did not do better than medium ones: confidence is not predictive yet, so raising the minimum confidence would not help." });
  }
  const bySetup = new Map<string, TradeRow[]>();
  for (const t of list) if (t.setup) bySetup.set(t.setup, [...(bySetup.get(t.setup) ?? []), t]);
  for (const [setup, rows] of bySetup) {
    const net = rows.reduce((s, t) => s + t.pnl, 0);
    if (rows.length >= 5 && net < 0) out.push({ level: 'warn', text: `"${setup}" lost money over ${rows.length} trades (Rs ${(net * INR_PER_USD).toFixed(2)}).` });
  }
  return out.slice(0, 8);
}
