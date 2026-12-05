import { db } from '../db.js';
import { decrypt, encrypt, maskKey } from '../lib/crypto.js';
import { EXCHANGES, getTrading } from '../providers/registry.js';
import { ProviderError, type AccountSnapshot, type Credentials } from '../providers/types.js';

interface AccountRow {
  id: number;
  label: string;
  exchange: string;
  api_key_enc: string;
  api_secret_enc: string;
  key_mask: string;
  is_active: number;
  created_at: number;
  updated_at: number;
}

export type ConnStatus = 'connected' | 'invalid' | 'offline' | 'checking' | 'none';

export interface AccountStatus {
  status: ConnStatus;
  message: string;
  checkedAt: number;
}

/** What the browser is allowed to see. Never includes the key or secret. */
export interface PublicAccount {
  id: number;
  label: string;
  exchange: string;
  keyMask: string;
  isActive: boolean;
  createdAt: number;
  updatedAt: number;
  status: AccountStatus;
}

const statusCache = new Map<number, AccountStatus>();

function toPublic(r: AccountRow): PublicAccount {
  return {
    id: r.id,
    label: r.label,
    exchange: r.exchange,
    keyMask: r.key_mask,
    isActive: r.is_active === 1,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    status: statusCache.get(r.id) ?? { status: 'checking', message: 'Not checked yet', checkedAt: 0 },
  };
}

function row(id: number): AccountRow | undefined {
  return db.prepare('SELECT * FROM accounts WHERE id = ?').get(id) as AccountRow | undefined;
}

export function listAccounts(): PublicAccount[] {
  return (db.prepare('SELECT * FROM accounts ORDER BY id').all() as unknown as AccountRow[]).map(toPublic);
}

export function getAccount(id: number): PublicAccount | null {
  const r = row(id);
  return r ? toPublic(r) : null;
}

export function getActiveAccountRow(): AccountRow | undefined {
  return db.prepare('SELECT * FROM accounts WHERE is_active = 1 LIMIT 1').get() as AccountRow | undefined;
}

export function credsFor(r: AccountRow): Credentials {
  return { apiKey: decrypt(r.api_key_enc), apiSecret: decrypt(r.api_secret_enc) };
}

/** Active account + decrypted credentials, or throws a 400-style error. */
export function requireActive(): { account: AccountRow; creds: Credentials } {
  const account = getActiveAccountRow();
  if (!account) throw new ProviderError('No exchange account connected. Add your API keys in Settings.', 'auth', 400);
  return { account, creds: credsFor(account) };
}

function validateExchange(exchange: string) {
  if (!EXCHANGES.some((e) => e.id === exchange)) throw new ProviderError(`Unsupported exchange "${exchange}"`, 'request', 400);
}

export function createAccount(input: { label?: string; exchange: string; apiKey: string; apiSecret: string; activate?: boolean }) {
  validateExchange(input.exchange);
  const apiKey = input.apiKey.trim();
  const apiSecret = input.apiSecret.trim();
  if (!apiKey || !apiSecret) throw new ProviderError('API key and secret are required', 'request', 400);
  const now = Date.now();
  const hasAny = (db.prepare('SELECT COUNT(*) AS n FROM accounts').get() as { n: number }).n > 0;
  const activate = input.activate ?? !hasAny;
  if (activate) db.prepare('UPDATE accounts SET is_active = 0').run();
  const res = db
    .prepare(
      'INSERT INTO accounts (label, exchange, api_key_enc, api_secret_enc, key_mask, is_active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    )
    .run(
      (input.label || 'Main account').trim(),
      input.exchange,
      encrypt(apiKey),
      encrypt(apiSecret),
      maskKey(apiKey),
      activate || !hasAny ? 1 : 0,
      now,
      now,
    );
  return Number(res.lastInsertRowid);
}

export function updateAccount(id: number, input: { label?: string; apiKey?: string; apiSecret?: string }) {
  const r = row(id);
  if (!r) throw new ProviderError('Account not found', 'request', 404);
  const sets: string[] = [];
  const vals: (string | number)[] = [];
  if (input.label !== undefined) {
    sets.push('label = ?');
    vals.push(input.label.trim() || r.label);
  }
  // Replacing keys: both must be supplied together
  if (input.apiKey !== undefined || input.apiSecret !== undefined) {
    const k = (input.apiKey ?? '').trim();
    const s = (input.apiSecret ?? '').trim();
    if (!k || !s) throw new ProviderError('To replace keys provide both API key and secret', 'request', 400);
    sets.push('api_key_enc = ?', 'api_secret_enc = ?', 'key_mask = ?');
    vals.push(encrypt(k), encrypt(s), maskKey(k));
    statusCache.delete(id);
  }
  if (!sets.length) return;
  sets.push('updated_at = ?');
  vals.push(Date.now());
  db.prepare(`UPDATE accounts SET ${sets.join(', ')} WHERE id = ?`).run(...vals, id);
}

export function deleteAccount(id: number) {
  const r = row(id);
  if (!r) throw new ProviderError('Account not found', 'request', 404);
  db.prepare('DELETE FROM accounts WHERE id = ?').run(id);
  statusCache.delete(id);
  if (r.is_active === 1) {
    const next = db.prepare('SELECT id FROM accounts ORDER BY id LIMIT 1').get() as { id: number } | undefined;
    if (next) db.prepare('UPDATE accounts SET is_active = 1 WHERE id = ?').run(next.id);
  }
}

export function activateAccount(id: number) {
  if (!row(id)) throw new ProviderError('Account not found', 'request', 404);
  db.prepare('UPDATE accounts SET is_active = CASE WHEN id = ? THEN 1 ELSE 0 END').run(id);
}

function statusFromError(e: unknown): AccountStatus {
  if (e instanceof ProviderError) {
    return { status: e.kind === 'network' ? 'offline' : 'invalid', message: e.message, checkedAt: Date.now() };
  }
  return { status: 'invalid', message: (e as Error)?.message ?? String(e), checkedAt: Date.now() };
}

/** Test raw (unsaved) credentials. */
export async function testCredentials(exchange: string, creds: Credentials): Promise<{ ok: boolean; status: AccountStatus; snapshot?: AccountSnapshot }> {
  validateExchange(exchange);
  try {
    const snapshot = await getTrading(exchange).testConnection(creds);
    return { ok: true, status: { status: 'connected', message: 'Connection successful', checkedAt: Date.now() }, snapshot };
  } catch (e) {
    return { ok: false, status: statusFromError(e) };
  }
}

export async function checkAccount(id: number) {
  const r = row(id);
  if (!r) throw new ProviderError('Account not found', 'request', 404);
  statusCache.set(id, { status: 'checking', message: 'Checking…', checkedAt: Date.now() });
  let result;
  try {
    result = await testCredentials(r.exchange, credsFor(r));
  } catch (e) {
    result = { ok: false, status: statusFromError(e) };
  }
  statusCache.set(id, result.status);
  return result;
}

export function activeStatus(): { account: PublicAccount | null; status: AccountStatus } {
  const r = getActiveAccountRow();
  if (!r) return { account: null, status: { status: 'none', message: 'No API keys saved', checkedAt: Date.now() } };
  const pub = toPublic(r);
  return { account: pub, status: pub.status };
}

/** Auto-connect on start and re-check periodically so the badge reflects reality. */
export function startAccountMonitor() {
  let last = '';
  const tick = async () => {
    const r = getActiveAccountRow();
    if (r) {
      const res = await checkAccount(r.id).catch(() => null);
      const line = res ? `[accounts] "${r.label}" -> ${res.status.status}: ${res.status.message}` : '';
      if (line && line !== last) console.log(line);
      last = line;
    }
  };
  void tick();
  setInterval(() => void tick(), 60_000).unref();
}
