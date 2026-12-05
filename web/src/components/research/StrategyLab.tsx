import { useEffect, useState } from 'react';
import { api } from '../../lib/api';
import { Badge, Curve, num, pct, Panel, signedR, tone } from './ui';

/** Strategy Lab: walk-forward backtests of the rule-based setups against baselines, with costs. */

interface Perf {
  trades: number;
  winRate: number | null;
  profitFactor: number | null;
  expectancyR: number | null;
  avgWinR: number | null;
  avgLossR: number | null;
  netPnl: number;
  fees: number;
  avgCostR: number | null;
  maxDrawdown: number;
  maxDrawdownPct: number;
  sharpe: number | null;
  maxWinStreak: number;
  maxLossStreak: number;
}
interface Report {
  id: string;
  name: string;
  description: string;
  baseline: boolean;
  full: Perf;
  inSample: Perf;
  outOfSample: Perf;
  walkForward: { folds: { from: number; to: number; chosenRr: number; trainExpectancyR: number | null; trainTrades: number; test: Perf }[]; oos: Perf; curve: { t: number; equity: number }[] };
  verdict: { label: 'edge' | 'no-edge' | 'insufficient'; reasons: string[] };
}
interface Result {
  symbol: string;
  tf: string;
  days: number;
  bars: number;
  from: number;
  to: number;
  costs: { takerPct: number; makerPct: number; gstPct: number; slippageBps: number; fundingPer8hPct: number };
  sizing: { capital: number; riskFrac: number };
  strategies: Report[];
  random: { runs: number; meanR: number; p95R: number };
  durationMs: number;
  notes: string[];
}
interface Run { id: number; symbol: string; tf: string; days: number; createdAt: number; edges: string[] }

const SYMBOLS = ['ETHUSD', 'XAUTUSD', 'BTCUSD', 'SOLUSD', 'PAXGUSD'];
const day = (t: number) => new Date(t).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: '2-digit' });
const pf = (v: number | null) => (v === null ? '—' : Number.isFinite(v) ? v.toFixed(2) : '∞');

function VerdictBadge({ v }: { v: Report['verdict'] }) {
  return (
    <Badge kind={v.label === 'edge' ? 'up' : v.label === 'insufficient' ? 'warn' : 'down'} title={v.reasons.join('\n')}>
      {v.label === 'edge' ? 'edge (so far)' : v.label === 'insufficient' ? 'too few trades' : 'no edge'}
    </Badge>
  );
}

export default function StrategyLab() {
  const [symbol, setSymbol] = useState('ETHUSD');
  const [tf, setTf] = useState('1h');
  const [days, setDays] = useState('180');
  const [slip, setSlip] = useState('2');
  const [funding, setFunding] = useState('0.01');
  const [limits, setLimits] = useState<Record<string, number>>({ '5m': 30, '15m': 120, '1h': 365, '4h': 730 });
  const [runs, setRuns] = useState<Run[]>([]);
  const [result, setResult] = useState<Result | null>(null);
  const [pick, setPick] = useState<string>('ob_retest');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const refresh = async (openLatest = false) => {
    const s = await api.get<{ runs: Run[]; limits: Record<string, number> }>('/api/research/lab');
    setRuns(s.runs);
    setLimits(s.limits);
    if (openLatest && s.runs[0]) setResult(await api.get(`/api/research/lab/runs/${s.runs[0].id}`));
  };
  useEffect(() => {
    void refresh(true).catch((e) => setErr((e as Error).message));
  }, []);

  const run = async () => {
    setBusy(true);
    setErr(null);
    try {
      const r = await api.post<{ id: number; result: Result }>('/api/research/lab/run', { symbol, tf, days: Number(days), slippageBps: Number(slip), fundingPer8hPct: Number(funding) });
      setResult(r.result);
      await refresh();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const sel = result?.strategies.find((s) => s.id === pick) ?? result?.strategies[0];
  const field = 'rounded bg-panel2 px-1.5 py-1 text-fg num';
  return (
    <div className="min-h-0 flex-1 overflow-auto bg-black p-3 text-[12px]">
      <div className="mb-3 flex flex-wrap items-end gap-3">
        <h2 className="mr-2 self-center text-[13px] font-bold uppercase tracking-wider">Strategy lab</h2>
        <label className="flex flex-col gap-0.5 text-[10px] uppercase text-muted">
          Symbol
          <select className={field} value={symbol} onChange={(e) => setSymbol(e.target.value)}>
            {SYMBOLS.map((s) => <option key={s}>{s}</option>)}
          </select>
        </label>
        <label className="flex flex-col gap-0.5 text-[10px] uppercase text-muted">
          Timeframe
          <select className={field} value={tf} onChange={(e) => setTf(e.target.value)}>
            {Object.keys(limits).map((s) => <option key={s}>{s}</option>)}
          </select>
        </label>
        <label className="flex flex-col gap-0.5 text-[10px] uppercase text-muted" title={`7 to ${limits[tf]} days for ${tf}`}>
          Days
          <input className={`${field} w-16`} value={days} onChange={(e) => setDays(e.target.value)} />
        </label>
        <label className="flex flex-col gap-0.5 text-[10px] uppercase text-muted" title="Slippage on market entries, stops and time exits, in basis points">
          Slippage bps
          <input className={`${field} w-16`} value={slip} onChange={(e) => setSlip(e.target.value)} />
        </label>
        <label className="flex flex-col gap-0.5 text-[10px] uppercase text-muted" title="Assumed constant funding per 8h (historical funding is not fetched)">
          Funding %/8h
          <input className={`${field} w-16`} value={funding} onChange={(e) => setFunding(e.target.value)} />
        </label>
        <button className="btn-primary px-3 py-1" disabled={busy} onClick={() => void run()}>
          {busy ? 'Running…' : 'Run backtest'}
        </button>
        <select
          className={`${field} ml-auto`}
          value=""
          onChange={async (e) => e.target.value && setResult(await api.get(`/api/research/lab/runs/${e.target.value}`))}
        >
          <option value="">Previous runs ({runs.length})</option>
          {runs.map((r) => (
            <option key={r.id} value={r.id}>
              {r.symbol} {r.tf} {r.days}d · {new Date(r.createdAt).toLocaleString()} {r.edges.length ? `· edge: ${r.edges.join(', ')}` : ''}
            </option>
          ))}
        </select>
      </div>
      {err && <div className="mb-3 rounded border border-down/40 bg-down/10 p-2 text-down">{err}</div>}
      {!result && !busy && <div className="text-muted">No backtest yet. Pick a market and run one; it takes a few seconds.</div>}

      {result && (
        <div className="grid gap-3">
          <Panel
            title={`${result.symbol} · ${result.tf} · ${result.bars.toLocaleString()} candles`}
            right={`${day(result.from)} – ${day(result.to)} · risk ${(result.sizing.riskFrac * 100).toFixed(0)}% of $${result.sizing.capital} per trade · ${(result.durationMs / 1000).toFixed(1)}s`}
          >
            <div className="overflow-x-auto">
              <table className="w-full min-w-[980px] text-right num">
                <thead className="text-[10px] uppercase text-muted">
                  <tr className="border-b border-line">
                    <th className="py-1 text-left">Strategy</th>
                    <th>Verdict</th>
                    <th title="All trades at 2R">Full E</th>
                    <th title="First 70% of history, 2R">In-sample E</th>
                    <th title="Last 30% of history, 2R">Out-of-sample E</th>
                    <th title="Walk-forward unseen trades">WF trades</th>
                    <th>Win</th>
                    <th title="Expectancy per trade, after costs">WF E</th>
                    <th>PF</th>
                    <th>Sharpe</th>
                    <th>Max DD</th>
                    <th title="Fees + slippage + funding per trade, in R">Cost/trade</th>
                    <th title="Longest losing / winning run">Streaks</th>
                    <th title="Reward:risk chosen on each training window">R:R chosen</th>
                  </tr>
                </thead>
                <tbody>
                  {result.strategies.map((s) => {
                    const o = s.walkForward.oos;
                    return (
                      <tr
                        key={s.id}
                        className={`cursor-pointer border-b border-line/40 hover:bg-panel2/40 ${sel?.id === s.id ? 'bg-panel2/60' : ''}`}
                        onClick={() => setPick(s.id)}
                        title={s.description}
                      >
                        <td className="py-1 text-left">
                          {s.name} {s.baseline && <span className="text-[10px] text-muted">baseline</span>}
                        </td>
                        <td>{s.id === 'random' ? <span className="text-muted">reference</span> : <VerdictBadge v={s.verdict} />}</td>
                        <td className={tone(s.full.expectancyR)}>{signedR(s.full.expectancyR)}</td>
                        <td className={tone(s.inSample.expectancyR)}>{signedR(s.inSample.expectancyR)}</td>
                        <td className={tone(s.outOfSample.expectancyR)}>{signedR(s.outOfSample.expectancyR)}</td>
                        <td>{o.trades}</td>
                        <td>{pct(o.winRate)}</td>
                        <td className={`font-semibold ${tone(o.expectancyR)}`}>{signedR(o.expectancyR)}</td>
                        <td>{pf(o.profitFactor)}</td>
                        <td className={tone(o.sharpe)}>{num(o.sharpe, 2)}</td>
                        <td className="text-down">{pct(o.maxDrawdownPct, 1)}</td>
                        <td className={o.avgCostR !== null && o.avgCostR > 0.25 ? 'text-amber-400' : ''}>{num(o.avgCostR, 2)}R</td>
                        <td>
                          {o.maxLossStreak} / {o.maxWinStreak}
                        </td>
                        <td>{s.walkForward.folds.map((f) => f.chosenRr).join(' · ')}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <div className="mt-2 text-[11px] text-muted">
              Random entries ({result.random.runs} runs, same exits and costs): mean {signedR(result.random.meanR)}, 95th percentile {signedR(result.random.p95R)}. A strategy must beat that,
              stay positive after costs over at least 30 unseen trades and have a profit factor above 1.1. Testing several strategies raises the chance that one passes by luck:
              confirm any "edge" on later data and in paper trading before trusting it.
            </div>
          </Panel>

          {sel && (
            <div className="grid gap-3 lg:grid-cols-[2fr_1fr]">
              <Panel title={`${sel.name}: walk-forward equity (unseen windows only)`} right={<VerdictBadge v={sel.verdict} />}>
                <Curve points={sel.walkForward.curve} start={result.sizing.capital} height={150} />
                <ul className="mt-2 space-y-0.5 text-[11px]">
                  {sel.verdict.reasons.map((r) => (
                    <li key={r} className={sel.verdict.label === 'edge' ? 'text-up' : 'text-amber-400'}>
                      {r}
                    </li>
                  ))}
                </ul>
              </Panel>
              <Panel title="Walk-forward windows">
                <table className="w-full text-right num text-[11px]">
                  <thead className="text-[10px] uppercase text-muted">
                    <tr>
                      <th className="text-left">Test window</th>
                      <th>R:R</th>
                      <th title="Expectancy on the training window">Train E</th>
                      <th>Trades</th>
                      <th>Test E</th>
                    </tr>
                  </thead>
                  <tbody>
                    {sel.walkForward.folds.map((f) => (
                      <tr key={f.from} className="border-t border-line/40">
                        <td className="py-0.5 text-left">
                          {day(f.from)}–{day(f.to)}
                        </td>
                        <td>{f.chosenRr}</td>
                        <td className={tone(f.trainExpectancyR)}>{signedR(f.trainExpectancyR)}</td>
                        <td>{f.test.trades}</td>
                        <td className={tone(f.test.expectancyR)}>{signedR(f.test.expectancyR)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <p className="mt-2 text-[11px] text-muted">{sel.description}</p>
              </Panel>
            </div>
          )}

          <Panel title="Assumptions">
            <ul className="list-disc space-y-0.5 pl-4 text-[11px] text-muted">
              <li>
                Fees: taker {result.costs.takerPct}%, maker {result.costs.makerPct}%, plus {result.costs.gstPct}% GST; slippage {result.costs.slippageBps} bps.
              </li>
              {result.notes.map((n) => (
                <li key={n}>{n}</li>
              ))}
            </ul>
          </Panel>
        </div>
      )}
    </div>
  );
}
