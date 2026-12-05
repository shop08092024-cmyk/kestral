import { useCallback, useEffect, useState } from 'react';
import { api } from '../../lib/api';
import { useApp } from '../../store/app';
import { Badge, num, Panel } from './ui';

/**
 * Command center / opportunity board: every scanned instrument ranked by the
 * server's rule-based checklist score, with the reasons behind it and the
 * reasons not to trade. Data comes from /api/research/scanner (Delta candles).
 */

interface TfView { tf: string; smcTrend: 'bullish' | 'bearish' | null; aboveEma50: boolean | null; dir: 1 | -1 | 0 }
interface Level { price: number; label: string; distAtr: number }
interface Opportunity {
  symbol: string;
  price: number;
  data: 'live' | 'delayed' | 'unavailable';
  dataNote: string;
  regime: { regime: string; volatility: string; direction: number; er: number; atrPercentile: number; explain: string } | null;
  timeframes: TfView[];
  bias: 1 | -1 | 0;
  direction: 'long' | 'short' | 'none';
  score: number;
  breakdown: { name: string; points: number; max: number; note: string }[];
  zone: { kind: string; top: number; bottom: number; entry: number; stop: number; target: number; targetLabel: string; rr: number; distAtr: number; costR: number } | null;
  buySide: Level[];
  sellSide: Level[];
  measured: { tf: string; days: number; trades: number; expectancyR: number | null; verdict: string; at: number } | null;
  noTrade: string[];
  sessions: string[];
  at: number;
}

const arrow = (d: number) => (d > 0 ? '▲' : d < 0 ? '▼' : '◆');
const dirCls = (d: number) => (d > 0 ? 'text-up' : d < 0 ? 'text-down' : 'text-muted');

function Card({ o }: { o: Opportunity }) {
  const dec = o.price >= 1000 ? 2 : o.price >= 10 ? 3 : 4;
  const f = (v: number) => num(v, dec);
  const open = () => {
    const s = useApp.getState();
    s.updateChart(s.layout.active, { symbol: o.symbol });
    s.setPrefs({ mainView: 'chart' });
  };
  const scoreCol = o.score >= 70 ? 'rgb(var(--up))' : o.score >= 50 ? '#f5b301' : '#71717a';
  return (
    <Panel
      title={o.symbol}
      right={
        <span className="flex items-center gap-1.5">
          <Badge kind={o.data === 'live' ? 'up' : o.data === 'delayed' ? 'warn' : 'down'} title={o.dataNote}>
            {o.data}
          </Badge>
          {o.direction === 'none' ? <Badge kind="muted">no trade</Badge> : <Badge kind={o.direction === 'long' ? 'up' : 'down'}>{o.direction} setup</Badge>}
        </span>
      }
    >
      <div className="flex items-start gap-3">
        <button className="text-left" onClick={open} title="Open on the chart">
          <div className="num text-[20px] font-semibold leading-none">{Number.isFinite(o.price) ? f(o.price) : '—'}</div>
          <div className="mt-1 text-[11px] text-muted hover:text-accent">open chart →</div>
        </button>
        <div className="ml-auto text-right" title="Checklist score out of 100. It is not a win probability.">
          <div className="num text-[22px] font-bold leading-none" style={{ color: scoreCol }}>
            {o.score}
          </div>
          <div className="text-[10px] uppercase tracking-wide text-muted">score / 100</div>
        </div>
      </div>

      {o.data !== 'unavailable' && (
        <>
          <div className="mt-2 flex flex-wrap items-center gap-2 text-[11px]">
            {o.timeframes.map((t) => (
              <span key={t.tf} className="rounded border border-line px-1.5 py-px" title={`SMC ${t.smcTrend ?? 'unclear'}, ${t.aboveEma50 ? 'above' : 'below'} EMA50`}>
                <span className="text-muted">{t.tf}</span> <span className={dirCls(t.dir)}>{arrow(t.dir)}</span>
              </span>
            ))}
            {o.regime && (
              <span className="text-muted" title={o.regime.explain}>
                {o.regime.regime} · {o.regime.volatility} vol
              </span>
            )}
          </div>

          <div className="mt-2 rounded border border-line/70 bg-panel2/40 p-2 text-[11px]">
            {o.zone ? (
              <>
                <div className="mb-1 flex items-center gap-2">
                  <span className="font-semibold capitalize">{o.zone.kind}</span>
                  <span className="num text-muted">
                    {f(o.zone.bottom)} – {f(o.zone.top)}
                  </span>
                  <span className="ml-auto text-muted">{num(o.zone.distAtr, 1)} ATR away</span>
                </div>
                <div className="grid grid-cols-4 gap-1 num">
                  <div><div className="text-muted">Entry</div>{f(o.zone.entry)}</div>
                  <div><div className="text-muted">Stop</div><span className="text-down">{f(o.zone.stop)}</span></div>
                  <div title={o.zone.targetLabel}><div className="text-muted">Target</div><span className="text-up">{f(o.zone.target)}</span></div>
                  <div><div className="text-muted">R:R</div>{num(o.zone.rr, 2)}</div>
                </div>
                <div className="mt-1 text-[10px] text-muted">
                  target: {o.zone.targetLabel} · fees + spread ≈ {num(o.zone.costR, 2)}R
                </div>
              </>
            ) : (
              <span className="text-muted">No unmitigated zone in the bias direction.</span>
            )}
          </div>

          <div className="mt-2 grid grid-cols-2 gap-2 text-[10.5px]">
            <div>
              <div className="mb-0.5 text-muted">Buy-side liquidity (above)</div>
              {o.buySide.slice(0, 3).map((l) => (
                <div key={l.label + l.price} className="flex num">
                  <span>{l.label}</span>
                  <span className="ml-auto">{f(l.price)}</span>
                </div>
              ))}
            </div>
            <div>
              <div className="mb-0.5 text-muted">Sell-side liquidity (below)</div>
              {o.sellSide.slice(0, 3).map((l) => (
                <div key={l.label + l.price} className="flex num">
                  <span>{l.label}</span>
                  <span className="ml-auto">{f(l.price)}</span>
                </div>
              ))}
            </div>
          </div>

          <div className="mt-2 space-y-0.5">
            {o.breakdown.map((b) => (
              <div key={b.name} className="flex items-center gap-2 text-[10.5px]" title={b.note}>
                <span className="w-32 shrink-0 text-muted">{b.name}</span>
                <span className="h-1.5 flex-1 overflow-hidden rounded bg-panel2">
                  <span className="block h-full rounded bg-accent/80" style={{ width: `${(100 * b.points) / b.max}%` }} />
                </span>
                <span className="num w-10 text-right">
                  {b.points}/{b.max}
                </span>
              </div>
            ))}
          </div>
        </>
      )}

      {o.noTrade.length > 0 && (
        <ul className="mt-2 space-y-0.5 text-[10.5px] text-amber-400">
          {o.noTrade.map((r) => (
            <li key={r}>⚠ {r}</li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

export default function Scanner() {
  const [data, setData] = useState<{ at: number; list: Opportunity[] } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async (force = false) => {
    setBusy(true);
    try {
      setData(await api.get(`/api/research/scanner${force ? '?force=1' : ''}`));
      setErr(null);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    void load();
    const id = window.setInterval(() => void load(), 60_000);
    return () => window.clearInterval(id);
  }, [load]);

  const sessions = data?.list[0]?.sessions ?? [];
  return (
    <div className="min-h-0 flex-1 overflow-auto bg-black p-3">
      <div className="mb-3 flex flex-wrap items-center gap-3 text-[12px]">
        <h2 className="text-[13px] font-bold uppercase tracking-wider">Opportunity scanner</h2>
        <span className="text-muted">15m / 1h / 4h structure, regime, zones and liquidity from Delta candles. Ranked by a checklist score, not a probability.</span>
        <span className="ml-auto text-muted">
          {sessions.length ? `Open sessions: ${sessions.join(', ')}` : 'No major session open'}
          {data && ` · updated ${new Date(data.at).toLocaleTimeString()}`}
        </span>
        <button className="btn-outline px-2 py-0.5 text-[11px]" disabled={busy} onClick={() => void load(true)}>
          {busy ? 'Scanning…' : 'Rescan'}
        </button>
      </div>
      {err && <div className="mb-3 rounded border border-down/40 bg-down/10 p-2 text-[12px] text-down">{err}</div>}
      {!data && !err && <div className="text-[12px] text-muted">Scanning…</div>}
      <div className="grid gap-3" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(330px, 1fr))' }}>
        {data?.list.map((o) => <Card key={o.symbol} o={o} />)}
      </div>
      <p className="mt-3 text-[11px] text-muted">
        A setup is shown only when the higher timeframes agree, an untested zone exists, reward:risk is at least 1.5, costs are under 0.25R, volatility is
        normal and no high-impact news is due. "Measured history" comes from the latest Strategy Lab run for that symbol.
      </p>
    </div>
  );
}
