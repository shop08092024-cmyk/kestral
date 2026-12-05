import { config } from '../../config.js';
import { hmacSha256Hex } from '../../lib/crypto.js';
import { ProviderError, type Credentials } from '../types.js';

const AUTH_CODES = new Set([
  'invalid_api_key',
  'unauthorized',
  'signature_mismatch',
  'expired_signature',
  'ip_not_whitelisted_for_api_key',
  'api_key_not_found',
  'invalid_signature',
  'Unauthorized',
]);

export interface DeltaResponse<T> {
  result: T;
  meta?: Record<string, unknown>;
}

function describeError(json: any, status: number, fallbackText: string): { message: string; code?: string } {
  const err = json?.error;
  if (err) {
    const code: string | undefined = typeof err === 'string' ? err : err.code;
    const ctx = typeof err === 'object' && err.context ? err.context : undefined;
    let message = code ?? 'Unknown error';
    if (ctx && typeof ctx === 'object') {
      const parts = Object.entries(ctx).map(([k, v]) => `${k}: ${typeof v === 'object' ? JSON.stringify(v) : v}`);
      if (parts.length) message += ` (${parts.join(', ')})`;
    }
    if (typeof err === 'object' && err.message) message += ` - ${err.message}`;
    return { message: `Delta API error: ${message}`, code };
  }
  if (json?.message) return { message: `Delta API error: ${json.message}` };
  return { message: `Delta API HTTP ${status}: ${fallbackText.slice(0, 300) || 'no body'}` };
}

/**
 * Low-level Delta REST call. Signs with HMAC-SHA256 when credentials are supplied:
 *   signature = HMAC_SHA256(secret, METHOD + timestamp + path + query_string + body)
 */
export async function deltaRequest<T>(
  method: 'GET' | 'POST' | 'PUT' | 'DELETE',
  path: string,
  opts: { query?: Record<string, string | number | undefined>; body?: unknown; creds?: Credentials; timeoutMs?: number } = {},
): Promise<DeltaResponse<T>> {
  const fullPath = `/v2${path}`;
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(opts.query ?? {})) if (v !== undefined && v !== '') params.append(k, String(v));
  const qs = params.toString() ? `?${params.toString()}` : '';
  const bodyStr = opts.body !== undefined ? JSON.stringify(opts.body) : '';

  const headers: Record<string, string> = {
    Accept: 'application/json',
    'User-Agent': 'kestrel-terminal/1.0',
  };
  if (bodyStr) headers['Content-Type'] = 'application/json';
  if (opts.creds) {
    const ts = Math.floor(Date.now() / 1000).toString();
    headers['api-key'] = opts.creds.apiKey;
    headers['timestamp'] = ts;
    headers['signature'] = hmacSha256Hex(opts.creds.apiSecret, method + ts + fullPath + qs + bodyStr);
  }

  let res: Response;
  try {
    res = await fetch(`${config.deltaRestBase}${fullPath}${qs}`, {
      method,
      headers,
      body: bodyStr || undefined,
      signal: AbortSignal.timeout(opts.timeoutMs ?? 15_000),
    });
  } catch (e: any) {
    const reason = e?.cause?.code || e?.cause?.message || e?.message || String(e);
    throw new ProviderError(`Cannot reach Delta Exchange (${reason})`, 'network');
  }

  const text = await res.text();
  let json: any = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    /* non-JSON (e.g. HTML from a gateway) */
  }

  if (!res.ok || json?.success === false || json === null) {
    const { message, code } = describeError(json, res.status, text);
    const isAuth = res.status === 401 || res.status === 403 || (code !== undefined && AUTH_CODES.has(code));
    const kind = isAuth ? 'auth' : res.status >= 500 || res.status === 0 ? 'network' : 'request';
    throw new ProviderError(message, kind, res.status, code);
  }
  return { result: json.result as T, meta: json.meta };
}
