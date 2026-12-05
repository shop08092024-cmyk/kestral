import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { decimalsFromTick, fmtPrice } from '../lib/format';
import { useApp } from '../store/app';
import type { Alert, AlertCondition } from '../types';
import { Icon } from './ui/Icon';
import { Toggle } from './ui/Modal';

const CONDITIONS: { id: AlertCondition; label: string }[] = [
  { id: 'crossing', label: 'Crossing' },
  { id: 'crossing_up', label: 'Crossing up' },
  { id: 'crossing_down', label: 'Crossing down' },
  { id: 'above', label: 'Greater than' },
  { id: 'below', label: 'Less than' },
];

interface NotifySettings {
  telegramEnabled: boolean;
  telegramBotToken: string;
  telegramChatId: string;
  webhookEnabled: boolean;
  webhookUrl: string;
  hasTelegramToken?: boolean;
}

export function NotifySettingsForm() {
  const [s, setS] = useState<NotifySettings | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [perm, setPerm] = useState(typeof Notification !== 'undefined' ? Notification.permission : 'denied');
  useEffect(() => {
    api.get<NotifySettings>('/api/alerts/notify').then(setS).catch((e) => setMsg({ ok: false, text: e.message }));
  }, []);
  if (!s) return <div className="text-muted">{msg?.text ?? 'Loading…'}</div>;
  const save = async () => {
    try {
      setS(await api.put<NotifySettings>('/api/alerts/notify', s));
      setMsg({ ok: true, text: 'Saved' });
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message });
    }
  };
  const test = async (channel: 'telegram' | 'webhook') => {
    try {
      await save();
      await api.post('/api/alerts/notify/test', { channel });
      setMsg({ ok: true, text: `Test ${channel} notification sent` });
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message });
    }
  };
  return (
    <div className="space-y-4">
      <section className="space-y-2">
        <div className="font-semibold">Browser notifications</div>
        <div className="flex items-center gap-2 text-[12px]">
          <span className="text-muted">Permission: {perm}</span>
          {perm !== 'granted' && typeof Notification !== 'undefined' && (
            <button className="btn-outline px-2 py-1 text-[12px]" onClick={async () => setPerm(await Notification.requestPermission())}>
              Enable
            </button>
          )}
        </div>
      </section>
      <section className="space-y-2">
        <Toggle checked={s.telegramEnabled} onChange={(v) => setS({ ...s, telegramEnabled: v })} label={<span className="font-semibold">Telegram</span>} />
        <p className="text-[11px] text-muted">Create a bot with @BotFather, send it a message, then use your chat id (e.g. from @userinfobot).</p>
        <div className="grid gap-2 sm:grid-cols-2">
          <label>
            <span className="label">Bot token</span>
            <input className="input font-mono" type="password" value={s.telegramBotToken} placeholder="123456:ABC…" onChange={(e) => setS({ ...s, telegramBotToken: e.target.value })} />
          </label>
          <label>
            <span className="label">Chat id</span>
            <input className="input font-mono" value={s.telegramChatId} onChange={(e) => setS({ ...s, telegramChatId: e.target.value })} />
          </label>
        </div>
        <button className="btn-outline px-2 py-1 text-[12px]" onClick={() => test('telegram')}>
          Send test message
        </button>
      </section>
      <section className="space-y-2">
        <Toggle checked={s.webhookEnabled} onChange={(v) => setS({ ...s, webhookEnabled: v })} label={<span className="font-semibold">Webhook</span>} />
        <input className="input" value={s.webhookUrl} placeholder="https://example.com/hook (receives JSON POST)" onChange={(e) => setS({ ...s, webhookUrl: e.target.value })} />
        <button className="btn-outline px-2 py-1 text-[12px]" onClick={() => test('webhook')}>
          Send test webhook
        </button>
      </section>
      <div className="flex items-center gap-2">
        <button className="btn-primary" onClick={save}>
          Save notification settings
        </button>
        {msg && <span className={`text-[12px] ${msg.ok ? 'text-up' : 'text-down'}`}>{msg.text}</span>}
      </div>
    </div>
  );
}

function describe(a: Alert, dec: number) {
  const cond = CONDITIONS.find((c) => c.id === a.condition)?.label ?? a.condition;
  if (a.line) return `${cond} trend line`;
  return `${cond} ${fmtPrice(a.price, dec)}${a.kind === 'drawing' ? ' (line)' : ''}`;
}

export function AlertsPanel() {
  const symbol = useApp((s) => s.layout.charts[s.layout.active].symbol);
  const ticker = useApp((s) => s.tickers[symbol]);
  const productMap = useApp((s) => s.productMap);
  const alerts = useApp((s) => s.alerts);
  const events = useApp((s) => s.alertEvents);
  const draft = useApp((s) => s.alertDraft);
  const dec = decimalsFromTick(productMap[symbol]?.tickSize ?? 0.01);

  const [condition, setCondition] = useState<AlertCondition>('crossing');
  const [price, setPrice] = useState('');
  const [message, setMessage] = useState('');
  const [triggerMode, setTriggerMode] = useState<'once' | 'every'>('once');
  const [telegram, setTelegram] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [view, setView] = useState<'alerts' | 'log'>('alerts');

  useEffect(() => {
    if (draft?.price !== undefined && draft.price !== null) setPrice(String(draft.price));
    if (draft?.condition) setCondition(draft.condition);
  }, [draft]);

  const create = async () => {
    setError(null);
    try {
      const body = draft
        ? { ...draft, symbol: draft.symbol ?? symbol, condition, message, triggerMode, notifyTelegram: telegram, price: draft.line ? null : Number(price) }
        : { symbol, kind: 'price', condition, price: Number(price), message, triggerMode, notifyTelegram: telegram };
      await api.post('/api/alerts', body);
      useApp.setState({ alertDraft: null });
      setMessage('');
      await useApp.getState().loadAlerts();
      useApp.getState().toast('success', 'Alert created');
      if (typeof Notification !== 'undefined' && Notification.permission === 'default') void Notification.requestPermission();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const toggle = async (a: Alert) => {
    await api.put(`/api/alerts/${a.id}`, { active: !a.active }).catch((e) => useApp.getState().toast('error', e.message));
    await useApp.getState().loadAlerts();
  };
  const remove = async (a: Alert) => {
    await api.del(`/api/alerts/${a.id}`).catch((e) => useApp.getState().toast('error', e.message));
    await useApp.getState().loadAlerts();
  };

  return (
    <div className="flex h-full flex-col">
      <div className="space-y-2 border-b border-line p-3">
        <div className="flex items-center justify-between">
          <span className="font-semibold">New alert · {draft?.symbol ?? symbol}</span>
          {draft && (
            <button className="text-[12px] text-muted hover:text-fg" onClick={() => useApp.setState({ alertDraft: null })}>
              clear drawing
            </button>
          )}
        </div>
        {draft?.line && <div className="rounded bg-panel2 p-2 text-[12px] text-muted">Trend-line alert: level follows the line over time (extended both ways).</div>}
        <select className="input" value={condition} onChange={(e) => setCondition(e.target.value as AlertCondition)}>
          {CONDITIONS.map((c) => (
            <option key={c.id} value={c.id}>
              {c.label}
            </option>
          ))}
        </select>
        {!draft?.line && (
          <div className="flex gap-1">
            <input className="input num" type="number" step="any" placeholder="Price" value={price} onChange={(e) => setPrice(e.target.value)} />
            <button className="btn-outline px-2" title="Use last price" onClick={() => ticker && setPrice(ticker.last.toFixed(dec))}>
              Last
            </button>
          </div>
        )}
        <input className="input" placeholder="Message (optional)" value={message} onChange={(e) => setMessage(e.target.value)} />
        <div className="flex flex-wrap items-center gap-3 text-[12px]">
          <label className="flex items-center gap-1.5">
            <input type="radio" className="accent-amber-500" checked={triggerMode === 'once'} onChange={() => setTriggerMode('once')} /> Once
          </label>
          <label className="flex items-center gap-1.5">
            <input type="radio" className="accent-amber-500" checked={triggerMode === 'every'} onChange={() => setTriggerMode('every')} /> Every time (max 1/min)
          </label>
          <label className="flex items-center gap-1.5">
            <input type="checkbox" className="accent-amber-500" checked={telegram} onChange={(e) => setTelegram(e.target.checked)} /> Telegram
          </label>
        </div>
        {error && <div className="text-[12px] text-down">{error}</div>}
        <button className="btn-primary w-full" onClick={create} disabled={!draft?.line && !(Number(price) > 0)}>
          <Icon name="bell" size={14} /> Create alert
        </button>
      </div>
      <div className="flex border-b border-line">
        <button className={`tab ${view === 'alerts' ? 'tab-active' : ''}`} onClick={() => setView('alerts')}>
          Alerts ({alerts.filter((a) => a.active).length})
        </button>
        <button className={`tab ${view === 'log' ? 'tab-active' : ''}`} onClick={() => setView('log')}>
          Log ({events.length})
        </button>
        <button className="ml-auto px-3 text-[12px] text-muted hover:text-fg" onClick={() => useApp.getState().openModal('settings')}>
          Notifications…
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {view === 'alerts' &&
          alerts.map((a) => {
            const d = decimalsFromTick(productMap[a.symbol]?.tickSize ?? 0.01);
            return (
              <div key={a.id} className={`flex items-center gap-2 border-b border-line/60 px-3 py-2 text-[12px] ${a.active ? '' : 'opacity-50'}`}>
                <div className="min-w-0 flex-1">
                  <div className="font-medium">
                    {a.symbol} <span className="font-normal text-muted">{describe(a, d)}</span>
                  </div>
                  <div className="truncate text-[11px] text-muted">
                    {a.message || (a.triggerMode === 'every' ? 'Every time' : 'Once')}
                    {a.lastTriggeredAt ? ` · fired ${new Date(a.lastTriggeredAt).toLocaleString()}` : ''}
                  </div>
                </div>
                <Toggle checked={a.active} onChange={() => toggle(a)} />
                <button className="icon-btn h-7 w-7 hover:text-down" onClick={() => remove(a)} title="Delete alert">
                  <Icon name="trash" size={14} />
                </button>
              </div>
            );
          })}
        {view === 'alerts' && !alerts.length && <div className="p-4 text-center text-[12px] text-muted">No alerts yet. Right-click a line drawing → “Add alert” for line alerts.</div>}
        {view === 'log' && (
          <>
            {events.map((e) => (
              <div key={e.id} className="border-b border-line/60 px-3 py-2 text-[12px]">
                <div>{e.message}</div>
                <div className="text-[11px] text-muted">{new Date(e.createdAt).toLocaleString()}</div>
              </div>
            ))}
            {!!events.length && (
              <button
                className="m-3 text-[12px] text-muted hover:text-down"
                onClick={async () => {
                  await api.del('/api/alerts/events/all');
                  await useApp.getState().loadAlerts();
                }}
              >
                Clear log
              </button>
            )}
            {!events.length && <div className="p-4 text-center text-[12px] text-muted">Nothing fired yet.</div>}
          </>
        )}
      </div>
    </div>
  );
}
