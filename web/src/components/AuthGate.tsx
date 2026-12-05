import { useEffect, useState, type ReactNode } from 'react';
import { sameOrigin, serverBase, setAuthLostHandler, setServerBase, setToken, getToken } from '../lib/backend';

type State = 'checking' | 'ok' | 'login' | 'offline';

/**
 * Shown before the app when it is opened away from the Kestrel computer: asks for the
 * server address (only if unknown) and the password. On the computer itself it is invisible.
 */
export default function AuthGate({ children }: { children: ReactNode }) {
  const [state, setState] = useState<State>(sameOrigin ? 'ok' : 'checking');
  const [server, setServer] = useState(serverBase());
  const [password, setPassword] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const check = async () => {
    const base = serverBase();
    if (!base) return setState('offline');
    try {
      const r = await fetch(`${base}/api/auth/status`, { headers: getToken() ? { Authorization: `Bearer ${getToken()}` } : {} });
      const j = await r.json();
      setState(j.authenticated ? 'ok' : 'login');
    } catch {
      setState('offline');
    }
  };

  useEffect(() => {
    setAuthLostHandler(() => {
      setToken(null);
      setState('login');
    });
    if (!sameOrigin) void check();
  }, []);

  if (state === 'ok') return <>{children}</>;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    try {
      if (!/^https:\/\/\S+$/.test(server.trim())) throw new Error('The server address starts with https://');
      setServerBase(server);
      const r = await fetch(`${serverBase()}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error ?? `Login failed (${r.status})`);
      setToken(j.token);
      location.reload(); // start the app and its live connection with the new login
    } catch (e2) {
      const m = (e2 as Error).message;
      setErr(m === 'Failed to fetch' ? 'Cannot reach that address. Is the Kestrel computer on and the tunnel running?' : m);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex h-full items-center justify-center bg-black p-4">
      <form onSubmit={submit} className="w-full max-w-sm rounded-lg border border-line bg-panel p-5">
        <div className="mb-4 flex items-center gap-2">
          <img src="/kestrel.svg" alt="" className="h-7 w-7" />
          <span className="text-[18px] font-bold">
            Kestrel<span className="text-accent">.</span>
          </span>
        </div>
        {state === 'checking' ? (
          <div className="text-[13px] text-muted">Connecting…</div>
        ) : (
          <>
            <p className="mb-3 text-[12px] text-muted">
              {state === 'offline'
                ? 'Kestrel runs on your computer. Open the link it sent you, or paste the tunnel address shown on that computer.'
                : 'Enter the password from APP_PASSWORD in the .env file on the Kestrel computer.'}
            </p>
            <label className="label">Server address</label>
            <input className="input mb-3" placeholder="https://….trycloudflare.com" value={server} onChange={(e) => setServer(e.target.value)} autoComplete="url" />
            <label className="label">Password</label>
            <input className="input mb-3" type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" autoFocus={state === 'login'} />
            {err && <div className="mb-3 text-[12px] text-down">{err}</div>}
            <button className="btn-primary w-full py-2" disabled={busy || !password}>
              {busy ? 'Signing in…' : 'Sign in'}
            </button>
            <p className="mt-3 text-[11px] text-muted">Paper trading and analysis only. The real Delta account can only be used on the Kestrel computer.</p>
          </>
        )}
      </form>
    </div>
  );
}
