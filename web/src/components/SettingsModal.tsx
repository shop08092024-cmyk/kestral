import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { fmtNum } from '../lib/format';
import { useApp } from '../store/app';
import type { Account, AccountStatus, Balance } from '../types';
import { NotifySettingsForm } from './AlertsPanel';
import { SafetyLimitsForm } from './TradingPanel';
import { Icon } from './ui/Icon';
import { Modal, Spinner } from './ui/Modal';

const STATUS_STYLE: Record<string, string> = {
  connected: 'bg-up/15 text-up',
  invalid: 'bg-down/15 text-down',
  offline: 'bg-amber-500/15 text-amber-500',
  checking: 'bg-panel2 text-muted',
  none: 'bg-panel2 text-muted',
};
const STATUS_TEXT: Record<string, string> = { connected: 'Connected', invalid: 'Invalid keys', offline: 'Offline', checking: 'Checking…', none: 'No keys' };

export function StatusPill({ status }: { status: AccountStatus }) {
  return (
    <span className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${STATUS_STYLE[status.status]}`} title={status.message}>
      {STATUS_TEXT[status.status]}
    </span>
  );
}

interface TestResult {
  ok: boolean;
  status: AccountStatus;
  balances?: Balance[];
}

function TestOutput({ result }: { result: TestResult | null }) {
  if (!result) return null;
  return (
    <div className={`rounded-md border p-3 text-[12px] ${result.ok ? 'border-up/40 bg-up/10' : 'border-down/40 bg-down/10'}`}>
      <div className={`font-semibold ${result.ok ? 'text-up' : 'text-down'}`}>{result.ok ? '✓ Connection successful' : '✗ Connection failed'}</div>
      {!result.ok && <div className="mt-1 break-words font-mono text-fg">{result.status.message}</div>}
      {result.ok && result.balances && (
        <div className="mt-1 text-fg">
          {result.balances.filter((b) => b.balance !== 0).length
            ? result.balances
                .filter((b) => b.balance !== 0)
                .map((b) => `${b.asset}: ${fmtNum(b.balance, 4)}`)
                .join(' · ')
            : 'Wallet is empty (keys are valid).'}
        </div>
      )}
    </div>
  );
}

function AccountForm({ editing, onDone }: { editing: Account | null; onDone: () => void }) {
  const [exchanges, setExchanges] = useState<{ id: string; name: string }[]>([{ id: 'delta', name: 'Delta Exchange India' }]);
  const [exchange, setExchange] = useState(editing?.exchange ?? 'delta');
  const [label, setLabel] = useState(editing?.label ?? 'Main account');
  const [apiKey, setApiKey] = useState('');
  const [apiSecret, setApiSecret] = useState('');
  const [showSecret, setShowSecret] = useState(false);
  const [busy, setBusy] = useState<'test' | 'save' | null>(null);
  const [result, setResult] = useState<TestResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const replacing = !!editing;

  useEffect(() => {
    api.get<{ id: string; name: string }[]>('/api/accounts/exchanges').then(setExchanges).catch(() => {});
  }, []);

  const test = async () => {
    setBusy('test');
    setError(null);
    setResult(null);
    try {
      setResult(await api.post<TestResult>('/api/accounts/test', { exchange, apiKey, apiSecret }));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const save = async () => {
    setBusy('save');
    setError(null);
    try {
      if (editing) await api.put(`/api/accounts/${editing.id}`, { label, apiKey, apiSecret });
      else await api.post('/api/accounts', { exchange, label, apiKey, apiSecret });
      // never keep secrets in memory after saving
      setApiKey('');
      setApiSecret('');
      await useApp.getState().loadAccounts();
      useApp.getState().toast('success', 'API keys saved (encrypted on the server)');
      onDone();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  return (
    <form
      className="space-y-3 rounded-lg border border-line bg-panel2/40 p-4"
      autoComplete="off"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <div className="font-semibold">{replacing ? `Replace keys — ${editing.label}` : 'Connect exchange'}</div>
      <div className="grid gap-3 sm:grid-cols-2">
        <label>
          <span className="label">Exchange</span>
          <select className="input" value={exchange} disabled={replacing} onChange={(e) => setExchange(e.target.value)}>
            {exchanges.map((x) => (
              <option key={x.id} value={x.id}>
                {x.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          <span className="label">Label (optional)</span>
          <input className="input" value={label} onChange={(e) => setLabel(e.target.value)} placeholder="e.g. Main account" />
        </label>
      </div>
      <label className="block">
        <span className="label">API key</span>
        <input className="input font-mono" value={apiKey} onChange={(e) => setApiKey(e.target.value)} placeholder="Paste your API key" spellCheck={false} autoComplete="off" />
      </label>
      <label className="block">
        <span className="label">API secret</span>
        <div className="relative">
          <input
            className="input pr-16 font-mono"
            type={showSecret ? 'text' : 'password'}
            value={apiSecret}
            onChange={(e) => setApiSecret(e.target.value)}
            placeholder="Paste your API secret"
            spellCheck={false}
            autoComplete="new-password"
          />
          <button type="button" className="absolute right-1 top-1/2 -translate-y-1/2 rounded px-2 py-0.5 text-[12px] text-muted hover:text-fg" onClick={() => setShowSecret((v) => !v)}>
            {showSecret ? 'Hide' : 'Show'}
          </button>
        </div>
      </label>
      <TestOutput result={result} />
      {error && <div className="rounded-md border border-down/40 bg-down/10 p-3 font-mono text-[12px] text-down">{error}</div>}
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className="btn-outline" disabled={!apiKey || !apiSecret || !!busy} onClick={test}>
          {busy === 'test' ? <Spinner size={14} /> : <Icon name="check" size={14} />} Test connection
        </button>
        <button type="submit" className="btn-primary" disabled={!apiKey || !apiSecret || !!busy}>
          {busy === 'save' && <Spinner size={14} />} Save
        </button>
        <button type="button" className="btn-ghost" onClick={onDone}>
          Cancel
        </button>
        <span className="ml-auto text-[11px] text-muted">Keys are encrypted (AES-256-GCM) and stored only on your backend.</span>
      </div>
      <p className="text-[11px] text-muted">
        Delta India API keys with trading permission usually require IP whitelisting — add the public IP of the machine running the backend in your Delta API settings.
      </p>
    </form>
  );
}

function AccountRow({ a, onReplace }: { a: Account; onReplace: () => void }) {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<TestResult | null>(null);
  const [editingLabel, setEditingLabel] = useState(false);
  const [label, setLabel] = useState(a.label);
  const [confirmDel, setConfirmDel] = useState(false);
  const reload = () => useApp.getState().loadAccounts();

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      useApp.getState().toast('error', (e as Error).message);
    } finally {
      setBusy(false);
      await reload();
    }
  };

  return (
    <div className={`rounded-lg border p-3 ${a.isActive ? 'border-accent/60 bg-accent/5' : 'border-line'}`}>
      <div className="flex flex-wrap items-center gap-2">
        {editingLabel ? (
          <form
            className="flex items-center gap-1"
            onSubmit={(e) => {
              e.preventDefault();
              void run(() => api.put(`/api/accounts/${a.id}`, { label }));
              setEditingLabel(false);
            }}
          >
            <input className="input w-40 py-1" value={label} onChange={(e) => setLabel(e.target.value)} autoFocus />
            <button className="btn-outline px-2 py-1">Save</button>
          </form>
        ) : (
          <span className="font-semibold">{a.label}</span>
        )}
        {a.isActive && <span className="rounded bg-accent px-1.5 py-0.5 text-[10px] font-bold text-black">ACTIVE</span>}
        <StatusPill status={a.status} />
        <span className="ml-auto font-mono text-[12px] text-muted">{a.keyMask}</span>
      </div>
      <div className="mt-1 text-[11px] text-muted">
        {a.exchange === 'delta' ? 'Delta Exchange India' : a.exchange} · added {new Date(a.createdAt).toLocaleDateString()}
        {a.status.status !== 'connected' && a.status.message && <span className="block break-words text-down/90">{a.status.message}</span>}
      </div>
      <div className="mt-2 flex flex-wrap gap-1.5">
        {!a.isActive && (
          <button className="btn-outline px-2 py-1 text-[12px]" disabled={busy} onClick={() => run(() => api.post(`/api/accounts/${a.id}/activate`))}>
            Use this account
          </button>
        )}
        <button
          className="btn-outline px-2 py-1 text-[12px]"
          disabled={busy}
          onClick={() =>
            run(async () => {
              setResult(await api.post<TestResult>(`/api/accounts/${a.id}/test`));
            })
          }
        >
          {busy ? <Spinner size={12} /> : null} Test connection
        </button>
        <button className="btn-outline px-2 py-1 text-[12px]" onClick={() => setEditingLabel((v) => !v)}>
          Edit label
        </button>
        <button className="btn-outline px-2 py-1 text-[12px]" onClick={onReplace}>
          Replace keys
        </button>
        {confirmDel ? (
          <>
            <button className="btn-danger px-2 py-1 text-[12px]" onClick={() => run(() => api.del(`/api/accounts/${a.id}`))}>
              Confirm delete
            </button>
            <button className="btn-ghost px-2 py-1 text-[12px]" onClick={() => setConfirmDel(false)}>
              Keep
            </button>
          </>
        ) : (
          <button className="btn-ghost px-2 py-1 text-[12px] text-down" onClick={() => setConfirmDel(true)}>
            Delete
          </button>
        )}
      </div>
      {result && (
        <div className="mt-2">
          <TestOutput result={result} />
        </div>
      )}
    </div>
  );
}

export function SettingsModal() {
  const accounts = useApp((s) => s.accounts);
  const [tab, setTab] = useState<'accounts' | 'safety' | 'notify'>('accounts');
  const [form, setForm] = useState<{ editing: Account | null } | null>(null);
  const close = () => useApp.setState({ modal: null });

  useEffect(() => {
    void useApp.getState().loadAccounts();
  }, []);

  useEffect(() => {
    if (!accounts.length && !form) setForm({ editing: null });
  }, [accounts.length]);

  return (
    <Modal title="Settings" onClose={close} width="max-w-2xl">
      <div className="-mt-2 mb-4 flex border-b border-line">
        {(
          [
            ['accounts', 'Exchange accounts'],
            ['safety', 'Trading safety'],
            ['notify', 'Notifications'],
          ] as const
        ).map(([id, label]) => (
          <button key={id} className={`tab ${tab === id ? 'tab-active' : ''}`} onClick={() => setTab(id)}>
            {label}
          </button>
        ))}
      </div>
      {tab === 'accounts' && (
        <div className="space-y-3">
          {accounts.map((a) => (
            <AccountRow key={a.id} a={a} onReplace={() => setForm({ editing: a })} />
          ))}
          {form ? (
            <AccountForm key={form.editing?.id ?? 'new'} editing={form.editing} onDone={() => setForm(null)} />
          ) : (
            <button className="btn-outline w-full" onClick={() => setForm({ editing: null })}>
              <Icon name="plus" size={14} /> Add another account
            </button>
          )}
          <p className="text-[11px] text-muted">
            Public market data (products, tickers, candles, order book) works without any keys. Keys are only needed for balances, positions and orders.
          </p>
        </div>
      )}
      {tab === 'safety' && <SafetyLimitsForm />}
      {tab === 'notify' && <NotifySettingsForm />}
    </Modal>
  );
}
