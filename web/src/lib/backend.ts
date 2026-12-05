/**
 * Where the Kestrel server is and how to log in to it.
 *
 * On the computer running Kestrel the site is served next to the server, so the
 * base is '' (same origin) and no login is needed. The deployed website (Vercel)
 * reaches the computer through a Cloudflare tunnel whose address changes on every
 * start: it comes from a "?server=" link (sent on Telegram / printed by the server)
 * and is remembered in this browser, together with the login token.
 */

const SERVER_KEY = 'kestrel.server';
const TOKEN_KEY = 'kestrel.token';

function clean(u: string) {
  return u.trim().replace(/\/+$/, '');
}

// a "?server=" link sets the address once and is removed from the address bar
(() => {
  const url = new URL(location.href);
  const s = url.searchParams.get('server');
  if (s && /^https:\/\/[a-z0-9.-]+$/i.test(clean(s))) {
    localStorage.setItem(SERVER_KEY, clean(s));
    url.searchParams.delete('server');
    history.replaceState(null, '', url.toString());
  }
})();

/** true when this page is served by the Kestrel computer itself (dev server or production build) */
export const sameOrigin = ['localhost', '127.0.0.1'].includes(location.hostname);

export function serverBase(): string {
  if (sameOrigin) return '';
  return localStorage.getItem(SERVER_KEY) ?? clean(import.meta.env.VITE_BACKEND_URL ?? '');
}

export function setServerBase(u: string) {
  localStorage.setItem(SERVER_KEY, clean(u));
}

export const getToken = () => localStorage.getItem(TOKEN_KEY);
export const setToken = (t: string | null) => (t ? localStorage.setItem(TOKEN_KEY, t) : localStorage.removeItem(TOKEN_KEY));

export function wsUrl(): string {
  const base = serverBase();
  if (!base) return `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`;
  const token = getToken();
  return `${base.replace(/^http/, 'ws')}/ws${token ? `?token=${encodeURIComponent(token)}` : ''}`;
}

/** called when the server says the login is missing or expired */
let onAuthLost: (() => void) | null = null;
export const setAuthLostHandler = (fn: () => void) => (onAuthLost = fn);
export const authLost = () => onAuthLost?.();
