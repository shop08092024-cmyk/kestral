import { Router } from 'express';
import { db, kvGet, kvSet } from '../db.js';
import { ah, httpError } from '../lib/http.js';

export const storageRouter = Router();

/** Generic JSON documents the UI persists (layout, watchlist, preferences, custom indicators). */
const KV_KEYS = new Set(['layout', 'watchlist', 'prefs', 'customIndicators', 'indicatorTemplates']);

storageRouter.get(
  '/kv/:key',
  ah((req) => {
    if (!KV_KEYS.has(req.params.key)) throw httpError(400, 'Unknown key');
    return { value: kvGet(req.params.key, null) };
  }),
);

storageRouter.put(
  '/kv/:key',
  ah((req) => {
    if (!KV_KEYS.has(req.params.key)) throw httpError(400, 'Unknown key');
    kvSet(req.params.key, req.body?.value ?? null);
    return { ok: true };
  }),
);

/** Drawings are stored per provider + symbol + timeframe. */
storageRouter.get(
  '/drawings',
  ah((req) => {
    const { provider = 'delta', symbol, tf } = req.query as Record<string, string>;
    if (!symbol || !tf) throw httpError(400, 'symbol and tf are required');
    const row = db.prepare('SELECT data FROM drawings WHERE provider = ? AND symbol = ? AND timeframe = ?').get(provider, symbol, tf) as
      | { data: string }
      | undefined;
    return { drawings: row ? JSON.parse(row.data) : [] };
  }),
);

storageRouter.put(
  '/drawings',
  ah((req) => {
    const { provider = 'delta', symbol, tf, drawings } = req.body ?? {};
    if (!symbol || !tf || !Array.isArray(drawings)) throw httpError(400, 'symbol, tf and drawings[] are required');
    const data = JSON.stringify(drawings);
    if (data.length > 5_000_000) throw httpError(413, 'Too much drawing data');
    db.prepare(
      'INSERT INTO drawings (provider, symbol, timeframe, data, updated_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(provider, symbol, timeframe) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at',
    ).run(provider, symbol, tf, data, Date.now());
    return { ok: true };
  }),
);
