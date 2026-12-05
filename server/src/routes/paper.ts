import { Router } from 'express';
import { ah, httpError } from '../lib/http.js';
import type { PaperEngine } from '../services/paper.js';

export function paperRouter(engine: PaperEngine) {
  const r = Router();
  r.get('/', ah(() => engine.snapshot()));
  r.post('/orders', ah((req) => engine.placeOrder(req.body ?? {})));
  r.delete('/orders/:id', ah((req) => engine.cancelOrder(Number(req.params.id))));
  r.post('/positions/:symbol/close', ah((req) => engine.closePosition(req.params.symbol)));
  r.put('/positions/:symbol', ah((req) => engine.setProtection(req.params.symbol, req.body)));
  r.put('/settings', ah((req) => engine.setSettings(req.body)));
  r.post(
    '/reset',
    ah((req) => {
      if (req.body?.confirmed !== true) throw httpError(400, 'confirmed: true is required');
      engine.reset(Number(req.body.startBalance));
    }),
  );
  return r;
}
