import { Fragment, useEffect, useMemo, useState } from 'react';
import { api } from '../../lib/api';
import { Badge, ist, num, Panel, rs, signedR, tone } from './ui';

/**
 * Trade journal: every closed paper trade with Claude's setup and reasoning (when
 * it came from a signal) and a measured review of what happened during and after
 * it. Recurring review tags are counted at the top, so mistakes that repeat stand out.
 */

interface Review {
  final: boolean;
  riskPrice: number | null;
  mfeR: number | null;
  maeR: number | null;
  afterBestR: number | null;
  tags: string[];
  findings: string[];
  alternative: string;
}
interface Entry {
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
  openedAt: number;
  closedAt: number;
  setup: string | null;
  confidence: number | null;
  target: number | null;
  reasoning: string | null;
  review: Review | null;
}

const BAD = new Set(['early entry', 'stop too tight', 'gave back profit', 'no stop', 'near miss']);

export default function Journal() {
  const [rows, setRows] = useState<Entry[] | null>(null);
  const [open, setOpen] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const load = async () => {
    setBusy(true);
    try {
      setRows(await api.get('/api/research/journal'));
      setErr(null);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => {
    void load();
  }, []);

  const tags = useMemo(() => {
    const m = new Map<string, { n: number; pnl: number }>();
    for (const r of rows ?? []) for (const t of r.review?.tags ?? []) m.set(t, { n: (m.get(t)?.n ?? 0) + 1, pnl: (m.get(t)?.pnl ?? 0) + r.pnl });
    return [...m.entries()].sort((a, b) => b[1].n - a[1].n);
  }, [rows]);
  const pending = rows?.filter((r) => !r.review).length ?? 0;

  return (
    <div className="min-h-0 flex-1 overflow-auto bg-black p-3 text-[12px]">
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <h2 className="text-[13px] font-bold uppercase tracking-wider">Trade journal</h2>
        <span className="text-muted">Closed paper trades with a review from Delta 1-minute candles: during the trade and 6 hours after it.</span>
        <button className="btn-outline ml-auto px-2 py-0.5 text-[11px]" disabled={busy} onClick={() => void load()}>
          {busy ? 'Reviewing…' : pending ? `Review more (${pending} waiting)` : 'Refresh'}
        </button>
      </div>
      {err && <div className="mb-3 rounded border border-down/40 bg-down/10 p-2 text-down">{err}</div>}

      {tags.length > 0 && (
        <Panel title="Recurring patterns" className="mb-3" right="from the reviewed trades below">
          <div className="flex flex-wrap gap-2">
            {tags.map(([t, v]) => (
              <span key={t} className="rounded border border-line px-2 py-1">
                <Badge kind={BAD.has(t) ? 'warn' : 'info'}>{t}</Badge> <span className="num">×{v.n}</span>{' '}
                <span className={`num ${tone(v.pnl)}`}>{rs(v.pnl)}</span>
              </span>
            ))}
          </div>
        </Panel>
      )}

      {rows && rows.length === 0 && <div className="text-muted">No closed paper trades yet.</div>}
      {rows && rows.length > 0 && (
        <div className="overflow-x-auto">
        <table className="w-full min-w-[900px] text-right num">
          <thead className="text-[10px] uppercase text-muted">
            <tr className="border-b border-line">
              <th className="py-1 text-left">Closed (IST)</th>
              <th className="text-left">Market</th>
              <th className="text-left">Setup</th>
              <th>Entry</th>
              <th>Exit</th>
              <th>Exit reason</th>
              <th>P&amp;L</th>
              <th title="Best move in favour during the trade">MFE</th>
              <th title="Worst move against during the trade">MAE</th>
              <th title="Best move from entry in the 6h after exit">After</th>
              <th className="text-left">Review</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <Fragment key={r.id}>
                <tr className="cursor-pointer border-b border-line/40 hover:bg-panel2/40" onClick={() => setOpen(open === r.id ? null : r.id)}>
                  <td className="py-1 text-left">{ist(r.closedAt)}</td>
                  <td className="text-left">
                    <span className={r.side === 'long' ? 'text-up' : 'text-down'}>{r.side === 'long' ? '▲' : '▼'}</span> {r.symbol}
                    {r.source === 'ai' && <span className="ml-1 text-[10px] text-sky-400">AI</span>}
                  </td>
                  <td className="max-w-[220px] truncate text-left text-muted" title={r.setup ?? ''}>
                    {r.setup ?? (r.source === 'ai' ? '—' : 'manual')}
                    {r.confidence !== null && ` · ${r.confidence}%`}
                  </td>
                  <td>{num(r.entry)}</td>
                  <td>{num(r.exit)}</td>
                  <td>{r.reason}</td>
                  <td className={`font-semibold ${tone(r.pnl)}`}>{rs(r.pnl)}</td>
                  <td>{r.review ? signedR(r.review.mfeR) : '…'}</td>
                  <td>{r.review ? signedR(r.review.maeR === null ? null : -r.review.maeR) : '…'}</td>
                  <td>{r.review ? signedR(r.review.afterBestR) : '…'}</td>
                  <td className="text-left">
                    <span className="flex flex-wrap gap-1">
                      {r.review?.tags.map((t) => (
                        <Badge key={t} kind={BAD.has(t) ? 'warn' : 'info'}>
                          {t}
                        </Badge>
                      ))}
                      {r.review && !r.review.final && <Badge kind="muted">provisional</Badge>}
                      {!r.review && <span className="text-muted">waiting</span>}
                    </span>
                  </td>
                </tr>
                {open === r.id && (
                  <tr className="border-b border-line/40 bg-panel2/30">
                    <td colSpan={11} className="p-3 text-left">
                      {r.review ? (
                        <>
                          <ul className="list-disc space-y-0.5 pl-4">
                            {r.review.findings.map((f) => (
                              <li key={f}>{f}</li>
                            ))}
                          </ul>
                          <div className="mt-2">
                            <span className="text-muted">Better alternative: </span>
                            {r.review.alternative}
                          </div>
                        </>
                      ) : (
                        <span className="text-muted">Not reviewed yet.</span>
                      )}
                      {r.reasoning && (
                        <div className="mt-2 whitespace-pre-wrap text-muted">
                          <span className="font-semibold text-fg">Claude's reasoning: </span>
                          {r.reasoning}
                        </div>
                      )}
                      <div className="mt-1 text-[11px] text-muted">
                        {r.qty} contracts · opened {ist(r.openedAt)} · fees {rs(r.fees)}
                        {r.target !== null && ` · signal target ${num(r.target)}`}
                      </div>
                    </td>
                  </tr>
                )}
              </Fragment>
            ))}
          </tbody>
        </table>
        </div>
      )}
    </div>
  );
}
