import { Router } from 'express';
import { ah, httpError } from '../lib/http.js';
import type { AutoTrader } from '../services/autotrade.js';
import type { LevelsEngine } from '../services/levels.js';
import type { NewsService } from '../services/news.js';
import { SIGNAL_SYMBOLS, type SignalEngine } from '../services/signals.js';

export function signalsRouter(engine: SignalEngine, news: NewsService, levels: LevelsEngine, auto: AutoTrader) {
  const r = Router();

  r.get('/levels', ah(() => levels.all()));

  r.post(
    '/levels/run',
    ah((req) => {
      const symbol = String(req.body?.symbol ?? '');
      if (!SIGNAL_SYMBOLS.includes(symbol)) throw httpError(400, `symbol must be one of ${SIGNAL_SYMBOLS.join(', ')}`);
      return levels.generate(symbol);
    }),
  );

  r.get('/autotrade', ah(() => auto.settings()));
  r.put('/autotrade', ah((req) => auto.update(req.body)));

  r.get(
    '/',
    ah((req) => {
      const symbol = req.query.symbol ? String(req.query.symbol) : undefined;
      const limit = Number(req.query.limit ?? 100);
      return engine.list(symbol, Number.isFinite(limit) ? limit : 100, req.query.all !== '0');
    }),
  );

  r.get('/status', ah(() => engine.status()));

  r.put(
    '/settings',
    ah((req) => {
      const resumeAt = req.body?.resumeAt;
      if (resumeAt !== undefined) {
        const at = Number(resumeAt);
        if (!Number.isFinite(at) || at <= Date.now()) throw httpError(400, 'resumeAt must be a future time in milliseconds');
        engine.pauseUntil(at);
      } else {
        engine.setEnabled(req.body?.enabled !== false);
      }
      return engine.status();
    }),
  );

  /** Manual "analyze now" for one symbol (re-analyses the last closed bar). */
  r.post(
    '/run',
    ah(async (req) => {
      const symbol = String(req.body?.symbol ?? '');
      if (!SIGNAL_SYMBOLS.includes(symbol)) throw httpError(400, `symbol must be one of ${SIGNAL_SYMBOLS.join(', ')}`);
      if (engine.status().running) throw httpError(409, 'An analysis is already running');
      await engine.enqueue(symbol, true);
      return engine.list(symbol, 1)[0] ?? null;
    }),
  );

  r.get(
    '/news',
    ah(() => ({
      ...news.status(),
      events: news.window(6 * 3_600_000, 7 * 86_400_000),
    })),
  );

  return r;
}
