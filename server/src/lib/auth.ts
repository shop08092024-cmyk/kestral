import crypto from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { NextFunction, Request, Response } from 'express';
import { config } from '../config.js';

/**
 * Password protection for remote access (the Vercel site reaching this PC through a
 * Cloudflare tunnel).
 *
 * - Direct requests from this computer (loopback, no proxy headers) need no login, so
 *   the local app works as before.
 * - Everything else needs a token from POST /api/auth/login (APP_PASSWORD in .env).
 *   Tokens last 30 days and stop working when the password changes.
 * - Remote clients can never reach the real Delta account (/api/trading, /api/accounts):
 *   saved exchange keys are only usable from this computer.
 */

const TOKEN_DAYS = 30;
const REMOTE_BLOCKED = ['/api/trading', '/api/accounts'];

const key = () => crypto.createHmac('sha256', config.encryptionKey).update(`auth:${config.appPassword}`).digest();
const sign = (exp: number) => crypto.createHmac('sha256', key()).update(String(exp)).digest('base64url');

/** loopback socket and no proxy / tunnel headers (cloudflared always adds them) */
export function isLocal(req: IncomingMessage): boolean {
  const ip = req.socket.remoteAddress ?? '';
  const loopback = ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';
  const h = req.headers;
  return loopback && !h['cf-connecting-ip'] && !h['x-forwarded-for'] && !h['cf-ray'];
}

export function issueToken(): string {
  const exp = Date.now() + TOKEN_DAYS * 86_400_000;
  return `${exp}.${sign(exp)}`;
}

export function validToken(token: string | undefined | null): boolean {
  if (!token || !config.appPassword) return false;
  const [expStr, sig] = token.split('.');
  const exp = Number(expStr);
  if (!Number.isFinite(exp) || exp < Date.now() || !sig) return false;
  const want = Buffer.from(sign(exp));
  const got = Buffer.from(sig);
  return want.length === got.length && crypto.timingSafeEqual(want, got);
}

const bearer = (req: IncomingMessage) => /^Bearer (.+)$/.exec(String(req.headers.authorization ?? ''))?.[1];
const clientIp = (req: IncomingMessage) => String(req.headers['cf-connecting-ip'] ?? req.socket.remoteAddress ?? '?');

/** WebSocket upgrade: local, or ?token= in the URL */
export function wsAllowed(req: IncomingMessage): boolean {
  if (isLocal(req)) return true;
  const token = new URL(req.url ?? '/', 'http://x').searchParams.get('token');
  return validToken(token);
}

// ---- login with a simple per-IP lockout against password guessing
const failures = new Map<string, { n: number; until: number }>();

export function login(req: Request, res: Response) {
  const ip = clientIp(req);
  const f = failures.get(ip);
  if (f && f.until > Date.now()) return res.status(429).json({ error: 'Too many wrong passwords. Try again in 15 minutes.' });
  if (!config.appPassword) return res.status(503).json({ error: 'Remote access is off: APP_PASSWORD is not set on the server.' });
  const given = Buffer.from(String(req.body?.password ?? ''));
  const want = Buffer.from(config.appPassword);
  const ok = given.length === want.length && crypto.timingSafeEqual(given, want);
  if (!ok) {
    const n = (f && f.until > Date.now() - 15 * 60_000 ? f.n : 0) + 1;
    failures.set(ip, { n, until: n >= 8 ? Date.now() + 15 * 60_000 : 0 });
    console.warn(`[auth] wrong password from ${ip} (${n})`);
    return res.status(401).json({ error: 'Wrong password' });
  }
  failures.delete(ip);
  console.log(`[auth] login from ${ip}`);
  res.json({ token: issueToken(), days: TOKEN_DAYS });
}

export function authStatus(req: Request, res: Response) {
  const local = isLocal(req);
  res.json({ local, authenticated: local || validToken(bearer(req)), remoteEnabled: Boolean(config.appPassword) });
}

/** Express middleware for /api */
export function requireAuth(req: Request, res: Response, next: NextFunction) {
  const p = req.originalUrl.split('?')[0];
  if (p === '/api/health' || p.startsWith('/api/auth/')) return next();
  if (isLocal(req)) return next();
  if (!validToken(bearer(req))) return res.status(401).json({ error: 'Login required', kind: 'auth' });
  if (REMOTE_BLOCKED.some((b) => p === b || p.startsWith(`${b}/`))) {
    return res.status(403).json({ error: 'The real Delta account is only available on the computer running Kestrel.', kind: 'local-only' });
  }
  next();
}
