import { Router } from 'express';
import { ah, httpError } from '../lib/http.js';
import { FLOW_SYMBOLS, type OrderFlowRecorder } from '../services/orderflow.js';

export function flowRouter(recorder: OrderFlowRecorder) {
  const r = Router();
  r.get(
    '/:symbol',
    ah((req) => {
      const minutes = Math.min(1440,Math.max(1, Number(req.query.minutes ?? 60) || 60));
      const h = recorder.history(req.params.symbol, minutes);
      if (!h) throw httpError(400, `The heatmap records only ${Object.keys(FLOW_SYMBOLS).join(', ')}`);
      return h;
    }),
  );
  return r;
}
