import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { api } from '../lib/api';
import { fmtDuration } from '../lib/format';
import { useApp } from '../store/app';
import type { Signal } from '../types';

/**
 * Performance desk: everything needed to judge whether the AI trader has an
 * edge. Numbers come from /api/performance (recomputed from the trade log on
 * every poll); live prices and positions come from the store.
 */

interface Metrics {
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
  avgR: number | null;
  fees: number;
  avgHoldMin: number | null;
}
type Row = Metrics & { name: string };
interface Perf {
  scope: 'ai' | 'all';
  inrPerUsd: number;
  account: { start: number; balance: number; equity: number; unrealized: number; available: number; leverage: number };
  curve: { t: number; equity: number }[];
  drawdown: { max: number; maxPct: number; current: number; currentPct: number };
  metrics: Metrics;
  streak: { current: number; worstLosing: number };
  excursion: { winners: { mfeR: number | null; maeR: number | null }; losers: { mfeR: number | null; maeR: number | null } };
  bySymbol: Row[];
  bySetup: Row[];
  byConfidence: Row[];
  bySession: Row[];
  byExit: Row[];
  calibration: { bucket: string; signals: number; target: number; stop: number; expired: number; open: number; hitRate: number | null; traded: number }[];
  skipReasons: { reason: string; count: number }[];
  waits: number;
  today: { pnl: number; trades: number; maxTrades: number; lossLimit: number };
  riskNowInr: number;
  settings: { minConfidence: number; riskInr: number; maxRiskPctEquity: number; enabled: boolean; fixedMode: boolean; marginInr: number; targetPips: number; stopPips: number; targetInr: number; noStop: boolean; maxLossInr: number };
  positions: { symbol: string; qty: number; entry: number; sl: number | null; tp: number | null; source: string; openedAt: number; mark: number | null; pnl: number | null; initSl: number | null }[];
  trace: { t: number; kind: string; symbol: string; text: string; detail: string; pnl: number | null }[];
  flow: { symbol: string; recordedMinutes: number; last15m: { buy: number; sell: number } | null; bidDepth: number | null; askDepth: number | null; minutes: { t: number; buy: number; sell: number }[] }[];
  findings: { level: 'info' | 'good' | 'warn'; text: string }[];
}

const GOLD = '#f5b301';
const pct = (v: number | null | undefined, d = 0) => (v === null || v === undefined ? '—' : `${(v * 100).toFixed(d)}%`);
const num = (v: number | null | undefined, d = 2) => (v === null || v === undefined || !Number.isFinite(v) ? '—' : v.toFixed(d));
const tone = (v: number | null | undefined) => (v === null || v === undefined || v === 0 ? '' : v > 0 ? 'text-up' : 'text-down');
const hhmm = (t: number) => new Date(t).toLocaleTimeString(undefined, { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' });

function Panel({ n, title, right, className = '', children }: { n: string; title: string; right?: ReactNode; className?: string; children: ReactNode }) {
  return (
    <section className={`flex min-w-0 flex-col rounded-md border border-line bg-black/60 ${className}`}>
      <header className="flex items-center gap-2 border-b border-line/70 px-3 py-1.5 text-[11px] font-bold uppercase tracking-wider">
        <span style={{ color: GOLD }}>{n}</span>
        <span>{title}</span>
        <span className="ml-auto font-normal normal-case tracking-normal text-muted">{right}</span>
      </header>
      <div className="min-h-0 flex-1 p-3">{children}</div>
    </section>
  );
}

function Stat({ label, value, cls = '', hint }: { label: string; value: ReactNode; cls?: string; hint?: string }) {
  return (
    <div title={hint}>
      <div className="text-[10px] uppercase tracking-wide text-muted">{label}</div>
      <div className={`num text-[15px] font-semibold ${cls}`}>{value}</div>
    </div>
  );
}

function EquityPath({ p, rs }: { p: Perf; rs: (usd: number) => string }) {
  const pts = [...p.curve, { t: Date.now(), equity: p.account.equity }];
  if (pts.length < 3) return <div className="flex h-full items-center justify-center text-[12px] text-muted">The equity line appears after the first closed trade.</div>;
  const W = 600;
  const H = 150;
  const t0 = pts[0].t;
  const t1 = pts[pts.length - 1].t;
  const lo = Math.min(...pts.map((x) => x.equity), p.account.start);
  const hi = Math.max(...pts.map((x) => x.equity), p.account.start);
  const x = (t: number) => ((t - t0) / Math.max(1, t1 - t0)) * W;
  const y = (v: number) => H - 8 - ((v - lo) / Math.max(1e-9, hi - lo)) * (H - 16);
  // step line: equity only changes when a trade closes
  let d = `M${x(pts[0].t)},${y(pts[0].equity)}`;
  for (let i = 1; i < pts.length; i++) d += ` H${x(pts[i].t)} V${y(pts[i].equity)}`;
  return (
    <div className="flex h-full flex-col">
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="h-full min-h-[110px] w-full">
        <defs>
          <linearGradient id="eqfill" x1="0" x2="0" y1="0" y2="1">
            <stop offset="0" stopColor={GOLD} stopOpacity="0.35" />
            <stop offset="1" stopColor={GOLD} stopOpacity="0" />
          </linearGradient>
        </defs>
        <line x1="0" x2={W} y1={y(p.account.start)} y2={y(p.account.start)} stroke="#555" strokeDasharray="4 4" vectorEffect="non-scaling-stroke" />
        <path d={`${d} V${H} H0 Z`} fill="url(#eqfill)" />
        <path d={d} fill="none" stroke={GOLD} strokeWidth="2" vectorEffect="non-scaling-stroke" />
      </svg>
      <div className="mt-1 flex justify-between text-[10px] text-muted num">
        <span>low {rs(lo)}</span>
        <span>start {rs(p.account.start)} (dashed)</span>
        <span>high {rs(hi)}</span>
      </div>
    </div>
  );
}

const CELL: Record<string, string> = {
  target: 'bg-up',
  stop: 'bg-down',
  open: 'bg-sky-400',
  expired: 'bg-zinc-500',
};

function SignalMatrix({ signals }: { signals: Signal[] }) {
  const cells = signals.slice(0, 96).reverse();
  return (
    <div>
      <div className="grid grid-cols-12 gap-[3px]">
        {cells.map((s) => (
          <div
            key={s.id}
            title={`${s.symbol} ${new Date(s.barTime).toLocaleString()} · ${s.side === 'none' ? 'wait' : s.side} ${s.confidence}% · ${s.setup}${s.side !== 'none' ? ` · ${s.status}` : ''}`}
            className={`aspect-square rounded-[2px] ${s.side === 'none' ? '' : CELL[s.status] ?? 'bg-zinc-500'}`}
            style={s.side === 'none' ? { background: GOLD, opacity: 0.08 + (s.confidence / 100) * 0.6 } : undefined}
          />
        ))}
      </div>
      <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-[10px] text-muted">
        <span><i className="mr-1 inline-block h-2 w-2 bg-up" />take-profit</span>
        <span><i className="mr-1 inline-block h-2 w-2 bg-down" />stopped</span>
        <span><i className="mr-1 inline-block h-2 w-2 bg-sky-400" />open</span>
        <span><i className="mr-1 inline-block h-2 w-2" style={{ background: GOLD, opacity: 0.5 }} />wait (brighter = closer)</span>
      </div>
    </div>
  );
}

function AiDesk() {
  const status = useApp((s) => s.signalStatus);
  const signals = useApp((s) => s.signals);
  const levels = useApp((s) => s.levels);
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  const symbols = status?.symbols ?? ['XAUTUSD', 'ETHUSD'];
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-muted">
        <span>{status?.model ?? '—'} · {status?.effort} effort</span>
        <span>{status?.running ? <b className="text-sky-400">analysing {status.running}…</b> : status?.continuous && status.nextRunAt ? 'watching the heatmap live' : status?.nextRunAt ? `next check in ${fmtDuration(Math.max(0, status.nextRunAt - now))}` : 'paused'}</span>
        <span>since restart: {status?.asked ?? 0} asked / {status?.skipped ?? 0} skipped</span>
        {status?.feeds && <span>outside data {status.feeds.filter((f) => f.ok).length}/{status.feeds.length}</span>}
      </div>
      {symbols.map((sym) => {
        const latest = signals.find((s) => s.symbol === sym);
        const map = levels[sym];
        const conf = latest?.confidence ?? 0;
        return (
          <div key={sym}>
            <div className="flex items-center gap-2 text-[12px]">
              <b>{sym}</b>
              {map && <span className={`rounded px-1 text-[10px] font-bold uppercase ${map.bias === 'bullish' ? 'bg-up/15 text-up' : map.bias === 'bearish' ? 'bg-down/15 text-down' : 'bg-panel2 text-muted'}`}>{map.bias} hourly bias</span>}
              <span className="ml-auto text-[11px] text-muted">{latest ? `${latest.side === 'none' ? 'WAIT' : latest.side.toUpperCase()} · ${latest.setup} · ${fmtDuration(Math.max(0, now - latest.createdAt))} ago` : 'no analysis yet'}</span>
            </div>
            <div className="mt-1 h-2 overflow-hidden rounded bg-zinc-800" title="confidence of the latest analysis">
              <div className={`h-full ${latest?.side === 'long' ? 'bg-up' : latest?.side === 'short' ? 'bg-down' : ''}`} style={{ width: `${conf}%`, background: latest?.side === 'none' ? GOLD : undefined }} />
            </div>
            {latest?.tradeNote && <div className="mt-1 truncate text-[11px] text-sky-300" title={latest.tradeNote}>{latest.tradeNote}</div>}
          </div>
        );
      })}
    </div>
  );
}

function OrderFlow({ p }: { p: Perf }) {
  return (
    <div className="space-y-3">
      {p.flow.map((f) => {
        const buy = f.last15m?.buy ?? 0;
        const sell = f.last15m?.sell ?? 0;
        const share = buy + sell ? buy / (buy + sell) : 0.5;
        const bars = f.minutes.slice(-30);
        const max = Math.max(1, ...bars.map((b) => Math.max(b.buy, b.sell)));
        return (
          <div key={f.symbol}>
            <div className="flex items-baseline gap-3 text-[12px]">
              <b>{f.symbol}</b>
              <span className="text-up num">buy {buy.toLocaleString()}</span>
              <span className="text-down num">sell {sell.toLocaleString()}</span>
              <span className={`num ${tone(buy - sell)}`}>Δ {(buy - sell).toLocaleString()}</span>
              <span className="ml-auto text-[10px] text-muted">last 15m · recorded {f.recordedMinutes} min</span>
            </div>
            <svg viewBox="0 0 300 60" preserveAspectRatio="none" className="mt-1 h-14 w-full">
              <line x1="0" x2="300" y1="30" y2="30" stroke="#333" />
              {bars.map((b, i) => {
                const w = 300 / 30;
                return (
                  <g key={b.t}>
                    <rect x={i * w + 1} width={w - 2} y={30 - (b.buy / max) * 28} height={(b.buy / max) * 28} className="fill-up" />
                    <rect x={i * w + 1} width={w - 2} y={30} height={(b.sell / max) * 28} className="fill-down" />
                  </g>
                );
              })}
            </svg>
            <div className="flex h-1.5 overflow-hidden rounded" title="share of aggressive buying, last 15 minutes">
              <div className="bg-up" style={{ width: `${share * 100}%` }} />
              <div className="flex-1 bg-down" />
            </div>
            <div className="mt-0.5 flex justify-between text-[10px] text-muted num">
              <span>{pct(share, 1)} BUY</span>
              <span>book ±0.25%: bids {f.bidDepth?.toLocaleString() ?? '—'} / asks {f.askDepth?.toLocaleString() ?? '—'}</span>
            </div>
          </div>
        );
      })}
    </div>
  );
}

function RankTable({ rows, rs }: { rows: Row[]; rs: (usd: number) => string }) {
  if (!rows.length) return <div className="text-[12px] text-muted">No closed trades yet.</div>;
  const maxAbs = Math.max(...rows.map((r) => Math.abs(r.net)), 1e-9);
  return (
    <table className="w-full text-[11px] num">
      <thead className="text-left text-[10px] uppercase text-muted">
        <tr>
          <th className="py-1 font-normal">Name</th>
          <th className="font-normal">Trades</th>
          <th className="font-normal">Win %</th>
          <th className="font-normal" title="average result per trade after fees">Exp./trade</th>
          <th className="font-normal" title="gross profit / gross loss">PF</th>
          <th className="font-normal">Net</th>
          <th className="w-1/5 font-normal" />
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.name} className="border-t border-line/50">
            <td className="max-w-[160px] truncate py-1 font-sans" title={r.name}>{r.name}</td>
            <td>{r.trades}</td>
            <td>{pct(r.winRate)}</td>
            <td className={tone(r.expectancy)}>{r.expectancy === null ? '—' : rs(r.expectancy)}</td>
            <td>{num(r.profitFactor)}</td>
            <td className={tone(r.net)}>{rs(r.net)}</td>
            <td>
              <div className="h-1.5 rounded" style={{ width: `${(Math.abs(r.net) / maxAbs) * 100}%`, background: r.net >= 0 ? GOLD : '#ef4444' }} />
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function LivePositions({ rs }: { rs: (usd: number) => string }) {
  const positions = useApp((s) => s.paper?.positions) ?? [];
  if (!positions.length) return <div className="text-[12px] text-muted">No open paper positions.</div>;
  return (
    <div className="space-y-1.5">
      {positions.map((p) => {
        const long = p.qty > 0;
        const initSl = (p as { initSl?: number | null }).initSl ?? null;
        const risk = initSl !== null ? Math.abs(p.entry - initSl) : 0;
        const r = risk && p.mark !== null ? ((p.mark - p.entry) * (long ? 1 : -1)) / risk : null;
        return (
          <div key={p.symbol} className={`rounded border-l-4 px-2 py-1.5 text-[12px] ${long ? 'border-up bg-up/10' : 'border-down bg-down/10'}`}>
            <div className="flex items-center gap-2">
              <span className={`rounded px-1 text-[10px] font-bold ${long ? 'bg-up/25 text-up' : 'bg-down/25 text-down'}`}>{long ? 'LONG' : 'SHORT'}</span>
              <b>{p.symbol}</b>
              <span className="text-[10px] text-muted">{p.source === 'ai' ? 'AI' : 'manual'} · {Math.abs(p.qty)} contracts · {fmtDuration(Date.now() - p.openedAt)}</span>
              <span className={`ml-auto num font-semibold ${tone(p.pnl)}`}>{p.pnl === null ? '—' : rs(p.pnl)}</span>
            </div>
            <div className="mt-0.5 text-[11px] text-muted num">
              entry {p.entry} · now {p.mark ?? '—'} · SL {p.sl ?? '—'} · TP {p.tp ?? '—'}
              {r !== null && <span className={tone(r)}> · {r.toFixed(2)}R</span>}
            </div>
          </div>
        );
      })}
    </div>
  );
}

const KIND_CLS: Record<string, string> = {
  OPEN: 'text-sky-400',
  EXIT: 'text-amber-400',
  MANAGE: 'text-violet-400',
  SKIP: 'text-zinc-400',
  WAIT: 'text-zinc-600',
  SIGNAL: 'text-zinc-300',
};

export function Dashboard() {
  const [scope, setScope] = useState<'ai' | 'all'>('ai');
  const [p, setP] = useState<Perf | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [showWaits, setShowWaits] = useState(false);
  const signals = useApp((s) => s.signals);
  const paperVersion = useApp((s) => s.paper);

  useEffect(() => {
    let alive = true;
    const load = () =>
      api
        .get<Perf>(`/api/performance?scope=${scope}`)
        .then((x) => alive && (setP(x), setError(null)))
        .catch((e) => alive && setError((e as Error).message));
    void load();
    const t = setInterval(load, 5000);
    return () => {
      alive = false;
      clearInterval(t);
    };
    // a paper change (fill, exit) refreshes at once
  }, [scope, paperVersion]);

  const trace = useMemo(() => (p ? (showWaits ? p.trace : p.trace.filter((x) => x.kind !== 'WAIT')) : []), [p, showWaits]);

  if (!p) return <div className="flex h-full items-center justify-center text-[13px] text-muted">{error ? `Could not load performance: ${error}` : 'Loading performance…'}</div>;

  const k = p.inrPerUsd;
  const rs = (usd: number) => `${usd < 0 ? '-' : ''}₹${Math.abs(usd * k).toFixed(2)}`;
  const m = p.metrics;
  const change = p.account.equity - p.account.start;

  return (
    <div className="h-full overflow-y-auto bg-black p-3 text-fg">
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <h1 className="text-[20px] font-black tracking-tight">
          KESTREL <span style={{ color: GOLD }}>//</span> PERFORMANCE DESK
        </h1>
        <span className={`rounded px-2 py-0.5 text-[11px] font-bold ${p.settings.enabled ? 'bg-amber-400 text-black' : 'bg-zinc-700 text-zinc-300'}`}>{p.settings.enabled ? '● AUTO PAPER ON' : 'AUTO PAPER OFF'}</span>
        <span className="text-[11px] text-muted">paper money only · min confidence {p.settings.minConfidence}% · {p.settings.fixedMode ? `fixed ₹${p.settings.marginInr} margin, profit ${p.settings.targetInr > 0 ? `₹${p.settings.targetInr}` : `${p.settings.targetPips} pips`}, ${p.settings.noStop ? (p.settings.maxLossInr > 0 ? `safety exit −₹${p.settings.maxLossInr}` : 'NO stop-loss: win rate ignores open losses, watch equity') : `stop ${p.settings.stopPips} pips`}` : `risk now up to ₹${p.riskNowInr.toFixed(0)}/trade`}</span>
        <div className="ml-auto flex rounded-md border border-line text-[12px]">
          {(['ai', 'all'] as const).map((s) => (
            <button key={s} className={`px-2 py-1 ${scope === s ? 'bg-accent/15 text-accent' : 'text-muted hover:text-fg'}`} onClick={() => setScope(s)}>
              {s === 'ai' ? 'AI trades' : 'All trades'}
            </button>
          ))}
        </div>
      </div>

      <div className="grid grid-cols-1 gap-3 lg:grid-cols-12">
        <Panel n="01" title="Session equity" right="₹ (₹85 = $1)" className="lg:col-span-4">
          <div className="text-[10px] uppercase text-muted">Equity</div>
          <div className="num text-[38px] font-black leading-none">{rs(p.account.equity)}</div>
          <div className="mt-1 flex justify-between text-[12px] num">
            <span className="text-muted">from {rs(p.account.start)}</span>
            <span className={tone(change)}>{change >= 0 ? '+' : ''}{rs(change)} ({pct(change / p.account.start, 1)})</span>
          </div>
          <div className="mt-3 grid grid-cols-3 gap-2">
            <Stat label="Settled" value={`${m.wins} / ${m.trades}`} hint="winning / closed trades" />
            <Stat label="Win rate" value={pct(m.winRate, 1)} cls="text-amber-400" />
            <Stat label="Balance ×" value={`${num(p.account.equity / p.account.start)}×`} cls="text-amber-400" />
            <Stat label="Open P&L" value={rs(p.account.unrealized)} cls={tone(p.account.unrealized)} />
            <Stat label="Today (AI)" value={rs(p.today.pnl)} cls={tone(p.today.pnl)} hint={`daily loss stop at -${rs(p.today.lossLimit)}`} />
            <Stat label="Trades today" value={`${p.today.trades} / ${p.today.maxTrades}`} />
          </div>
        </Panel>

        <Panel n="02" title="Equity path" right="realised, whole account" className="lg:col-span-5">
          <EquityPath p={p} rs={rs} />
        </Panel>

        <Panel n="03" title="Signal matrix" right={`last ${Math.min(96, signals.length)} analyses`} className="lg:col-span-3">
          <SignalMatrix signals={signals} />
        </Panel>

        <Panel n="04" title="AI desk" right="Claude, live" className="lg:col-span-7">
          <AiDesk />
        </Panel>

        <Panel n="05" title="Order flow" right="aggressive fills / minute" className="lg:col-span-5">
          <OrderFlow p={p} />
        </Panel>

        <Panel n="06" title="Edge ranker" right="sorted by expectancy" className="lg:col-span-7">
          <div className="mb-1 text-[10px] uppercase text-muted">By symbol and side</div>
          <RankTable rows={p.bySymbol} rs={rs} />
          <div className="mb-1 mt-3 text-[10px] uppercase text-muted">By setup</div>
          <RankTable rows={p.bySetup} rs={rs} />
        </Panel>

        <Panel n="07" title="Live positions" className="lg:col-span-5">
          <LivePositions rs={rs} />
        </Panel>

        <Panel n="08" title="Risk & execution" className="lg:col-span-4">
          <div className="grid grid-cols-2 gap-x-3 gap-y-2.5">
            <Stat label="Expectancy / trade" value={m.expectancy === null ? '—' : rs(m.expectancy)} cls={tone(m.expectancy)} hint="average result per trade after fees: the number that decides everything" />
            <Stat label="Profit factor" value={num(m.profitFactor)} hint="gross profit / gross loss; above 1.3 is decent" />
            <Stat label="Avg win / avg loss" value={`${m.avgWin === null ? '—' : rs(m.avgWin)} / ${m.avgLoss === null ? '—' : rs(m.avgLoss)}`} />
            <Stat label="Avg R (before fees)" value={num(m.avgR)} cls={tone(m.avgR)} hint="price move divided by the initial stop distance" />
            <Stat label="Max drawdown" value={`${rs(p.drawdown.max)} (${pct(p.drawdown.maxPct, 1)})`} cls="text-down" />
            <Stat label="Now below peak" value={`${rs(p.drawdown.current)} (${pct(p.drawdown.currentPct, 1)})`} />
            <Stat label="Fees paid" value={rs(m.fees)} hint="incl. 18% GST" />
            <Stat label="Fees / gross profit" value={m.net + m.fees > 0 ? pct(m.fees / (m.net + m.fees)) : '—'} />
            <Stat label="Streak" value={p.streak.current === 0 ? '—' : p.streak.current > 0 ? `${p.streak.current} wins` : `${-p.streak.current} losses`} hint={`worst losing streak ${p.streak.worstLosing}`} />
            <Stat label="Avg hold" value={m.avgHoldMin === null ? '—' : `${m.avgHoldMin.toFixed(0)} min`} />
            <Stat label="Winners: best / worst" value={`${num(p.excursion.winners.mfeR)}R / -${num(p.excursion.winners.maeR)}R`} hint="how far winning trades went for and against them" />
            <Stat label="Losers: best / worst" value={`${num(p.excursion.losers.mfeR)}R / -${num(p.excursion.losers.maeR)}R`} hint="a high 'best' means losers were once in profit" />
          </div>
        </Panel>

        <Panel n="09" title="Confidence calibration" right="all AI signals, 30 days" className="lg:col-span-4">
          <table className="w-full text-[11px] num">
            <thead className="text-left text-[10px] uppercase text-muted">
              <tr>
                <th className="py-1 font-normal">Confidence</th>
                <th className="font-normal">Signals</th>
                <th className="font-normal">TP / SL</th>
                <th className="font-normal" title="take-profit hits / (take-profit + stops)">Hit rate</th>
                <th className="font-normal">Traded</th>
              </tr>
            </thead>
            <tbody>
              {p.calibration.map((c) => (
                <tr key={c.bucket} className="border-t border-line/50">
                  <td className="py-1">{c.bucket}</td>
                  <td>{c.signals}</td>
                  <td>
                    <span className="text-up">{c.target}</span> / <span className="text-down">{c.stop}</span>
                  </td>
                  <td>{pct(c.hitRate)}</td>
                  <td>{c.traded}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="mt-2 text-[11px] text-muted">Counts every long/short signal, traded or not. {p.waits} "wait" answers in the last 3 days.</p>
          {p.skipReasons.length > 0 && (
            <>
              <div className="mb-1 mt-2 text-[10px] uppercase text-muted">Why signals were not traded</div>
              {p.skipReasons.map((s) => (
                <div key={s.reason} className="flex gap-2 text-[11px]">
                  <span className="num w-6 text-right text-amber-400">{s.count}</span>
                  <span className="truncate" title={s.reason}>{s.reason}</span>
                </div>
              ))}
            </>
          )}
        </Panel>

        <Panel n="10" title="Sessions & exits" className="lg:col-span-4">
          <div className="mb-1 text-[10px] uppercase text-muted">By session opened (UTC)</div>
          <RankTable rows={p.bySession} rs={rs} />
          <div className="mb-1 mt-3 text-[10px] uppercase text-muted">By exit</div>
          <RankTable rows={p.byExit} rs={rs} />
        </Panel>

        <Panel
          n="11"
          title="Decision trace"
          right={
            <label className="flex cursor-pointer items-center gap-1">
              <input type="checkbox" checked={showWaits} onChange={(e) => setShowWaits(e.target.checked)} /> show waits
            </label>
          }
          className="lg:col-span-8"
        >
          <div className="max-h-[340px] overflow-y-auto">
            {!trace.length && <div className="text-[12px] text-muted">Nothing yet.</div>}
            {trace.map((x, i) => (
              <div key={i} className="grid grid-cols-[64px_58px_70px_1fr_auto] gap-2 border-b border-line/40 py-1 text-[11px]" title={x.detail}>
                <span className="text-muted num">{hhmm(x.t)}</span>
                <b className={KIND_CLS[x.kind] ?? ''}>{x.kind}</b>
                <span>{x.symbol}</span>
                <span className="truncate">{x.text}</span>
                <span className={`num ${tone(x.pnl)}`}>{x.pnl === null ? '' : rs(x.pnl)}</span>
              </div>
            ))}
          </div>
        </Panel>

        <Panel n="12" title="Desk findings" className="lg:col-span-4">
          <div className="space-y-2">
            {p.findings.map((f, i) => (
              <div key={i} className={`rounded border-l-2 px-2 py-1 text-[12px] leading-snug ${f.level === 'warn' ? 'border-down bg-down/10' : f.level === 'good' ? 'border-up bg-up/10' : 'border-amber-400 bg-amber-400/10'}`}>
                {f.text}
              </div>
            ))}
            {!p.findings.length && <div className="text-[12px] text-muted">No findings yet.</div>}
          </div>
        </Panel>
      </div>
    </div>
  );
}
