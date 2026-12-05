import { Router } from 'express';
import { ah, httpError } from '../lib/http.js';
import { normalizeTf, tfToMs } from '../lib/timeframe.js';
import { getMarket, marketProviders } from '../providers/registry.js';
import { getCandlesAnyTf } from '../services/market.js';

export const marketRouter = Router();

const MAX_BARS = 20_000;

marketRouter.get(
  '/providers',
  ah(() =>
    [...marketProviders.values()].map((p) => ({
      id: p.id,
      name: p.name,
      nativeTimeframes: p.nativeTimeframes,
      streamStatus: p.stream.status,
    })),
  ),
);

marketRouter.get('/products', ah((req) => getMarket(req.query.provider as string).getProducts()));

marketRouter.get('/tickers', ah((req) => getMarket(req.query.provider as string).getTickers()));

/**
 * GET /api/market/candles?symbol=BTCUSD&tf=5m&limit=2000[&to=ms][&from=ms]
 * Returns ascending candles with `time` in ms. `to` defaults to now.
 */
marketRouter.get(
  '/candles',
  ah(async (req) => {
    const p = getMarket(req.query.provider as string);
    const symbol = String(req.query.symbol ?? '');
    if (!symbol) throw httpError(400, 'symbol is required');
    const tf = normalizeTf(String(req.query.tf ?? '1h'));
    const to = req.query.to ? Number(req.query.to) : Date.now();
    const limit = Math.min(Number(req.query.limit ?? 1000), MAX_BARS);
    const from = req.query.from ? Number(req.query.from) : to - tfToMs(tf) * limit;
    if (!Number.isFinite(from) || !Number.isFinite(to) || from >= to) throw httpError(400, 'invalid from/to');
    if ((to - from) / tfToMs(tf) > MAX_BARS) throw httpError(400, `range too large (max ${MAX_BARS} bars)`);
    const candles = await getCandlesAnyTf(p, symbol, tf, from, to);
    return { symbol, tf, candles };
  }),
);

marketRouter.get(
  '/oi',
  ah(async (req) => {
    const p = getMarket(req.query.provider as string);
    if (!p.getOpenInterest) return { points: [] };
    const symbol = String(req.query.symbol ?? '');
    const tf = normalizeTf(String(req.query.tf ?? '1h'));
    const to = req.query.to ? Number(req.query.to) : Date.now();
    const from = req.query.from ? Number(req.query.from) : to - tfToMs(tf) * 1000;
    // OI is only offered for native timeframes; fall back to 1h for custom ones
    const native = p.nativeTimeframes.includes(tf) ? tf : '1h';
    return { points: await p.getOpenInterest(symbol, native, from, to), tf: native };
  }),
);

marketRouter.get(
  '/orderbook/:symbol',
  ah((req) => getMarket(req.query.provider as string).getOrderBook(req.params.symbol, Math.min(Number(req.query.depth ?? 20), 100))),
);
