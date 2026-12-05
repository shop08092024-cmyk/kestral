import { useEffect, useMemo, useState } from 'react';
import { api } from '../lib/api';
import { decimalsFromTick, fmtDuration, fmtPrice } from '../lib/format';
import { useApp } from '../store/app';
import type { AutoTradeSettings, Signal, SignalStatus } from '../types';
import { Icon } from './ui/Icon';
import { Spinner, Toggle } from './ui/Modal';

const SIDE_CLS: Record<Signal['side'], string> = {
  long: 'bg-up/15 text-up',
  short: 'bg-down/15 text-down',
  none: 'bg-panel2 text-muted',
};

const STATUS_LABEL: Record<Signal['status'], string> = {
  open: 'Open',
  target: 'Target hit',
  stop: 'Stopped',
  expired: 'Expired',
  none: 'No setup',
};

const STATUS_CLS: Record<Signal['status'], string> = {
  open: 'text-sky-400',
  target: 'text-up',
  stop: 'text-down',
  expired: 'text-muted',
  none: 'text-muted',
};

function timeOf(ms: number) {
  return new Date(ms).toLocaleString(undefined, { hour12: false, month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

function useNow(ms = 15_000) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(t);
  }, [ms]);
  return now;
}

function rr(s: Signal) {
  if (s.entry === null || s.stop === null || s.target === null) return null;
  const risk = Math.abs(s.entry - s.stop);
  return risk ? Math.abs(s.target - s.entry) / risk : null;
}

/** Focus the active chart on this symbol at 15m. */
function showOnChart(symbol: string, tf: string) {
  const st = useApp.getState();
  st.updateChart(st.layout.active, { symbol, tf });
}

function Levels({ s, dec }: { s: Signal; dec: number }) {
  const r = rr(s);
  return (
    <div className="mt-1.5 grid grid-cols-4 gap-1 text-[11px] num">
      <div>
        <div className="text-muted">Entry</div>
        <div>{fmtPrice(s.entry, dec)}</div>
      </div>
      <div>
        <div className="text-muted">Stop</div>
        <div className="text-down">{fmtPrice(s.stop, dec)}</div>
      </div>
      <div>
        <div className="text-muted">Target</div>
        <div className="text-up">{fmtPrice(s.target, dec)}</div>
      </div>
      <div>
        <div className="text-muted">R:R</div>
        <div>{r ? r.toFixed(2) : '—'}</div>
      </div>
    </div>
  );
}

function SymbolCard({ symbol, status }: { symbol: string; status: SignalStatus | null }) {
  const latest = useApp((s) => s.signals.find((x) => x.symbol === symbol));
  const lastTrade = useApp((s) => s.signals.find((x) => x.symbol === symbol && x.side !== 'none'));
  const tick = useApp((s) => s.productMap[symbol]?.tickSize);
  const last = useApp((s) => s.tickers[symbol]?.last);
  const [busy, setBusy] = useState(false);
  const heatmapMode = useApp((s) => s.autoTrade?.orderFlowOnly === true);
  const dec = decimalsFromTick(tick ?? 0.01);
  const running = status?.running === symbol;

  const run = async () => {
    setBusy(true);
    try {
      await api.post('/api/signals/run', { symbol });
    } catch (e) {
      useApp.getState().toast('error', (e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const shown = lastTrade && lastTrade.status === 'open' ? lastTrade : latest;

  return (
    <div className="card p-2.5">
      <div className="flex items-center gap-2">
        <button className="font-semibold hover:text-accent" onClick={() => showOnChart(symbol, '15m')} title="Show on chart (15m)">
          {symbol}
        </button>
        <span className="text-[11px] text-muted num">{fmtPrice(last, dec)}</span>
        <button className="btn-ghost ml-auto px-2 py-0.5 text-[11px]" disabled={busy || Boolean(status?.running)} onClick={run} title={heatmapMode ? 'Analyse the heatmap and depth map now' : 'Analyse the last closed 15m candle now'}>
          {running || busy ? <Spinner size={12} /> : <Icon name="refresh" size={13} />}
          {running ? 'Analysing…' : 'Analyse now'}
        </button>
      </div>
      {!shown && <div className="mt-2 text-[12px] text-muted">{heatmapMode ? 'No analysis yet. The heatmap and depth map are watched all the time; Claude is asked as soon as something shows up.' : 'No analysis yet. Claude is asked when a 15m candle reaches a key level or breaks out.'}</div>}
      {shown && (
        <div key={shown.id} className="fx-row-in mt-2">
          <div className="flex items-center gap-2 text-[12px]">
            <span className={`rounded px-1.5 py-0.5 text-[11px] font-bold uppercase ${SIDE_CLS[shown.side]}`}>{shown.side === 'none' ? 'Wait' : shown.side}</span>
            <span className="truncate font-medium">{shown.setup}</span>
            <span className="ml-auto text-[11px] text-muted num">{shown.confidence}%</span>
          </div>
          {shown.side !== 'none' && <Levels s={shown} dec={dec} />}
          {shown.side !== 'none' && shown.status === 'open' && (
            <button
              className="btn-outline mt-1.5 w-full py-0.5 text-[11px]"
              onClick={() => {
                showOnChart(shown.symbol, shown.tf);
                useApp.setState({ paperDraft: { symbol: shown.symbol, sl: shown.stop, tp: shown.target! } });
                useApp.getState().setPrefs({ rightTab: 'paper' });
              }}
            >
              <Icon name="flask" size={12} /> Try in paper trading
            </button>
          )}
          <p className="mt-1.5 text-[12px] leading-snug text-fg/85">{shown.reasoning}</p>
          <div className="mt-1 flex items-center gap-2 text-[10px] text-muted">
            <span>{timeOf(shown.barTime)} candle</span>
            <span className={STATUS_CLS[shown.status]}>{STATUS_LABEL[shown.status]}</span>
            {latest && shown !== latest && <span className="ml-auto">latest: {latest.side === 'none' ? 'no setup' : latest.side}</span>}
          </div>
          {shown.tradeNote && <div className="mt-1 rounded bg-sky-400/10 px-1.5 py-1 text-[11px] text-sky-300">🧪 {shown.tradeNote}</div>}
        </div>
      )}
      <MarketMapView symbol={symbol} />
    </div>
  );
}

function AutoTradeBox() {
  const s = useApp((x) => x.autoTrade);
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState<Record<string, string>>({});
  if (!s) return null;

  const save = async (patch: Partial<Record<keyof AutoTradeSettings, unknown>>) => {
    try {
      useApp.setState({ autoTrade: await api.put<AutoTradeSettings>('/api/signals/autotrade', patch) });
      setForm({});
      return true;
    } catch (e) {
      useApp.getState().toast('error', (e as Error).message);
      return false;
    }
  };
  const sizing: [keyof AutoTradeSettings, string][] = s.fixedMode
    ? [
        ['marginInr', 'Margin per trade ₹'],
        ['targetInr', 'Profit ₹ (0 = use pips)'],
        ['targetPips', 'Profit pips (10 = $1)'],
        ['maxLossInr', 'Safety exit ₹ (0 = off)'],
        ['stopPips', 'Loss pips (10 = $1)'],
      ]
    : [
        ['riskInr', 'Max risk per trade ₹'],
        ['maxRiskPctEquity', 'Max risk % of equity'],
      ];
  const fields: [keyof AutoTradeSettings, string][] = [
    ['minConfidence', 'Min confidence %'],
    ...sizing,
    ['dailyLossPct', 'Daily loss stop %'],
    ['maxTradesPerDay', 'Max trades / day'],
  ];

  return (
    <div className={`mx-3 mb-2 rounded-lg border p-2 transition-colors ${s.enabled ? 'fx-glow border-sky-400/50 bg-sky-400/10' : 'border-line'}`}>
      <div className="flex items-center gap-2 text-[12px]">
        <Icon name="flask" size={14} className="text-sky-400" />
        <span className="font-semibold">Auto paper trade</span>
        <button className="text-[11px] text-muted underline hover:text-fg" onClick={() => setOpen((v) => !v)}>
          rules
        </button>
        <span className="ml-auto">
          <Toggle checked={s.enabled} onChange={(enabled) => void save({ enabled })} />
        </span>
      </div>
      <div className="mt-1 text-[11px] text-muted">
        {s.enabled ? 'ON' : 'OFF'} · virtual money only{s.orderFlowOnly ? ' · HEATMAP + DEPTH MAP ONLY' : ''} · ≥{s.minConfidence}% confidence ·{' '}
        {s.fixedMode
          ? `fixed: ₹${s.marginInr} margin, profit ${s.targetInr > 0 ? `₹${s.targetInr}` : `${s.targetPips} pips`}, ${s.noStop ? (s.maxLossInr > 0 ? `safety exit −₹${s.maxLossInr}` : 'NO stop-loss') : `stop ${s.stopPips} pips`}`
          : `Claude sets SL, TP (2.5 before its prediction) and risk · max ₹${s.riskInr} or ${s.maxRiskPctEquity}% of equity`}
      </div>
      {open && (
        <form
          className="mt-2 grid grid-cols-2 gap-2"
          onSubmit={async (e) => {
            e.preventDefault();
            if (await save(form)) setOpen(false);
          }}
        >
          <label className="col-span-2 flex items-center gap-2 text-[12px]">
            <input type="checkbox" checked={s.orderFlowOnly} onChange={(e) => void save({ orderFlowOnly: e.target.checked })} />
            Analyse heatmap + depth map only (no candles, no hourly levels)
          </label>
          <label className="col-span-2 flex items-center gap-2 text-[12px]">
            <input type="checkbox" checked={s.fixedMode} onChange={(e) => void save({ fixedMode: e.target.checked })} />
            Fixed profit and loss per trade
          </label>
          {s.fixedMode && (
            <label className="col-span-2 flex items-center gap-2 text-[12px]">
              <input type="checkbox" checked={s.noStop} onChange={(e) => void save({ noStop: e.target.checked })} />
              No normal stop-loss (only the safety exit; with 0, a loss can take the whole paper account)
            </label>
          )}
          {fields.map(([k, label]) => (
            <label key={k} className="block">
              <span className="label">{label}</span>
              <input className="input num py-1" value={form[k] ?? String(s[k])} onChange={(e) => setForm({ ...form, [k]: e.target.value })} />
            </label>
          ))}
          <button className="btn-outline col-span-2 py-1 text-[12px]" type="submit">
            Save rules
          </button>
          <p className="col-span-2 text-[11px] text-muted">
            {s.fixedMode && 'FIXED MODE IS ON: Claude only picks the direction and timing. Size comes from your margin setting; exits come from your settings and never move (no early close, no break-even). A fast price jump can make a loss bigger than set. The risk text below applies only when fixed mode is off. '}
            Risk per trade is the lower of the rupee maximum and the % of current equity, so it shrinks after losses. Claude reviews an open AI trade after every 15m candle and may hold it, tighten its stop or close it early. Also always on: no new trade 30 min before to 15 min after high-impact USD news, Claude chooses the stop, predicted target, risk size (up to your maximum) and break-even price; take-profit is $2.50 before the prediction; size limited by margin and liquidation distance; one position per symbol, your own paper positions are never touched.
          </p>
        </form>
      )}
    </div>
  );
}

const BIAS_CLS = { bullish: 'bg-up/15 text-up', bearish: 'bg-down/15 text-down', neutral: 'bg-panel2 text-muted' } as const;
const LEVEL_CLS = { support: 'text-up', resistance: 'text-down', pivot: 'text-yellow-500' } as const;

/** Hourly levels + session read for one symbol */
function MarketMapView({ symbol }: { symbol: string }) {
  const map = useApp((s) => s.levels[symbol]);
  const tick = useApp((s) => s.productMap[symbol]?.tickSize);
  const price = useApp((s) => s.tickers[symbol]?.last);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const now = useNow();
  const dec = decimalsFromTick(tick ?? 0.01);

  const refresh = async () => {
    setBusy(true);
    try {
      await api.post('/api/signals/levels/run', { symbol });
    } catch (e) {
      useApp.getState().toast('error', (e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mt-2 border-t border-line pt-2">
      <div className="flex items-center gap-1.5 text-[11px]">
        <button className="font-semibold uppercase tracking-wide text-muted hover:text-fg" onClick={() => setOpen((v) => !v)}>
          {open ? '▾' : '▸'} Levels & sessions
        </button>
        {map && <span className={`rounded px-1 text-[10px] font-bold uppercase ${BIAS_CLS[map.bias]}`}>{map.bias}</span>}
        <span className="ml-auto text-muted num">{map ? `${fmtDuration(Math.max(0, now - map.createdAt))} ago` : 'pending'}</span>
        <button className="text-muted hover:text-fg" title="Update levels now" disabled={busy} onClick={refresh}>
          {busy ? <Spinner size={11} /> : <Icon name="refresh" size={12} />}
        </button>
      </div>
      {open && map && (
        <div className="mt-1.5 space-y-1.5 text-[12px] leading-snug">
          <p>{map.summary}</p>
          <div>
            {map.levels.map((l, i) => (
              <div key={i}>
                {price !== undefined && l.price < price && (i === 0 || map.levels[i - 1].price >= price) && (
                  <div className="my-0.5 border-t border-dashed border-muted/60 text-right text-[10px] text-muted num">price {fmtPrice(price, dec)}</div>
                )}
                <div className="flex items-center gap-2 py-0.5" title={l.reason}>
                  <span className={`w-16 shrink-0 num font-semibold ${LEVEL_CLS[l.type]}`}>{fmtPrice(l.price, dec)}</span>
                  <span className="truncate">{l.label}</span>
                  <span className="ml-auto shrink-0 text-[9px] text-muted">{'●'.repeat(l.strength)}</span>
                </div>
              </div>
            ))}
          </div>
          {(
            [
              ['Tokyo', map.sessions.tokyo],
              ['London', map.sessions.london],
              ['New York', map.sessions.newyork],
              ['News', map.newsImpact],
            ] as const
          ).map(([name, textValue]) => (
            <p key={name}>
              <span className="font-semibold text-sky-400">{name}: </span>
              <span className="text-fg/85">{textValue}</span>
            </p>
          ))}
        </div>
      )}
    </div>
  );
}

function NewsList() {
  const news = useApp((s) => s.news);
  const info = useApp((s) => s.newsInfo);
  const now = useNow();
  const upcoming = news.filter((n) => n.time >= now - 30 * 60_000).slice(0, 25);
  return (
    <div>
      <div className="flex items-center px-3 pb-1 pt-3 text-[11px] font-semibold uppercase tracking-wide text-muted">
        News · Forex Factory
        {info?.lastError && (
          <span className="ml-auto normal-case text-down" title={info.lastError}>
            feed error
          </span>
        )}
      </div>
      {!upcoming.length && <div className="px-3 pb-2 text-[12px] text-muted">No more events left in this week's calendar.</div>}
      {upcoming.map((n) => {
        const diff = n.time - now;
        const soon = n.impact === 'High' && diff > 0 && diff < 60 * 60_000;
        return (
          <div key={n.id} className={`flex items-start gap-2 px-3 py-1 text-[12px] ${diff < 0 ? 'opacity-50' : ''}`}>
            <span className={`mt-1 h-2 w-2 shrink-0 rounded-sm ${n.impact === 'High' ? 'bg-down' : 'bg-accent'}`} title={`${n.impact} impact`} />
            <div className="min-w-0 flex-1">
              <div className="truncate">
                <span className="font-semibold">{n.country}</span> {n.title}
              </div>
              <div className="text-[10px] text-muted num">
                {timeOf(n.time)}
                {n.forecast && ` · fcst ${n.forecast}`}
                {n.previous && ` · prev ${n.previous}`}
              </div>
            </div>
            <span className={`shrink-0 text-[10px] num ${soon ? 'font-semibold text-down' : 'text-muted'}`}>{diff >= 0 ? `in ${fmtDuration(diff)}` : 'done'}</span>
          </div>
        );
      })}
    </div>
  );
}

export function SignalsPanel() {
  const status = useApp((s) => s.signalStatus);
  const signals = useApp((s) => s.signals);
  // derive outside the store selector: a selector must not return a new array each call
  const history = useMemo(() => signals.filter((x) => x.side !== 'none').slice(0, 30), [signals]);
  const productMap = useApp((s) => s.productMap);
  const showLevels = useApp((s) => s.prefs.showLevels);
  const heatmapMode = useApp((s) => s.autoTrade?.orderFlowOnly === true);
  const now = useNow();

  const toggle = async (enabled: boolean) => {
    try {
      useApp.setState({ signalStatus: await api.put<SignalStatus>('/api/signals/settings', { enabled }) });
    } catch (e) {
      useApp.getState().toast('error', (e as Error).message);
    }
  };

  return (
    <div className="flex h-full flex-col">
      <div className={`flex items-center gap-2 px-3 py-2 ${status?.running ? 'fx-ai-running' : ''}`}>
        <Icon name="sparkle" size={15} className={`text-sky-400 ${status?.running ? 'fx-sparkle' : ''}`} />
        <span className="text-[12px] font-semibold uppercase tracking-wide text-muted">AI signals · {heatmapMode ? 'heatmap live' : '15m'}</span>
        <span className="ml-auto">{status && <Toggle checked={status.enabled} onChange={toggle} />}</span>
      </div>
      <div className="px-3 pb-2 text-[11px] text-muted">
        {status ? (
          <>
            Claude Opus 5.5 · {status.effort} effort ·{' '}
            {status.running ? (
              <span className="text-sky-400">analysing {status.running}…</span>
            ) : status.enabled && heatmapMode ? (
              <>watching the heatmap live</>
            ) : status.enabled && status.nextRunAt ? (
              <>next run in {fmtDuration(Math.max(0, status.nextRunAt - now))}</>
            ) : (
              <span className="text-down">paused</span>
            )}
          </>
        ) : (
          'Connecting…'
        )}
        {status && <div>Since restart: {status.asked} {heatmapMode ? 'analyses' : 'candles'} sent to Claude, {status.skipped} skipped to save tokens</div>}
        {status?.feeds?.length ? (
          <div title={status.feeds.map((x) => `${x.ok ? 'OK' : 'FAILED'}  ${x.name}${x.error ? `: ${x.error}` : ''}`).join('\n')}>
            Outside data: {status.feeds.filter((x) => x.ok).length}/{status.feeds.length} sources working
            {status.feeds.some((x) => !x.ok) && <span className="text-down"> · failed: {status.feeds.filter((x) => !x.ok).map((x) => x.name).join(', ')}</span>}
          </div>
        ) : null}
        {status?.lastError && <div className="mt-1 text-down">Last error: {status.lastError}</div>}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <AutoTradeBox />
        <label className="flex cursor-pointer items-center gap-2 px-3 pb-2 text-[12px]">
          <input type="checkbox" className="accent-amber-500" checked={showLevels} onChange={(e) => useApp.getState().setPrefs({ showLevels: e.target.checked })} />
          Show key levels on chart & heatmap <span className="text-muted">(updated hourly)</span>
        </label>
        <div className="space-y-2 px-3">
          {(status?.symbols ?? ['XAUTUSD', 'ETHUSD']).map((sym) => (
            <SymbolCard key={sym} symbol={sym} status={status} />
          ))}
        </div>
        <NewsList />
        <div className="px-3 pb-1 pt-3 text-[11px] font-semibold uppercase tracking-wide text-muted">Signal history</div>
        {!history.length && <div className="px-3 pb-3 text-[12px] text-muted">No long/short signals yet.</div>}
        {history.map((s) => {
          const dec = decimalsFromTick(productMap[s.symbol]?.tickSize ?? 0.01);
          return (
            <button key={s.id} className="block w-full px-3 py-1.5 text-left text-[12px] hover:bg-panel2" onClick={() => showOnChart(s.symbol, s.tf)} title={s.reasoning}>
              <div className="flex items-center gap-2">
                <span className={`rounded px-1 text-[10px] font-bold uppercase ${SIDE_CLS[s.side]}`}>{s.side}</span>
                <span className="font-medium">{s.symbol}</span>
                <span className="truncate text-muted">{s.setup}</span>
                <span className={`ml-auto shrink-0 text-[10px] ${STATUS_CLS[s.status]}`}>{STATUS_LABEL[s.status]}</span>
              </div>
              <div className="text-[10px] text-muted num">
                {timeOf(s.barTime)} · {s.confidence}% · E {fmtPrice(s.entry, dec)} SL {fmtPrice(s.stop, dec)} TP {fmtPrice(s.target, dec)}
              </div>
            </button>
          );
        })}
      </div>
      <p className="border-t border-line p-3 text-[11px] text-muted">
        ETHUSD (leads crypto) and XAUTUSD (leads gold) {heatmapMode ? 'have their heatmap and depth map checked every 15 seconds; Claude is asked when something shows up, at most once every 3 minutes per symbol' : 'are checked every 15m; Claude is asked only at key levels or breakouts'}. Signals never place real orders; auto paper trade uses virtual money only.
      </p>
    </div>
  );
}
