import { Router } from 'express';
import { ah } from '../lib/http.js';
import type { StrategyLab } from '../services/lab.js';
import type { TradeReviewer } from '../services/review.js';
import type { OpportunityScanner } from '../services/scanner.js';

/** Strategy Lab (backtests), opportunity scanner and the trade journal with reviews. */
export function researchRouter(lab: StrategyLab, scanner: OpportunityScanner, reviewer: TradeReviewer) {
  const r = Router();
  r.get('/lab', ah(() => ({ ...lab.status(), runs: lab.list() })));
  r.post('/lab/run', ah((req) => lab.run(req.body ?? {})));
  r.get('/lab/runs/:id', ah((req) => lab.get(Number(req.params.id))));
  r.get('/scanner', ah((req) => scanner.scan(req.query.force === '1')));
  r.get('/journal', ah(() => reviewer.journal()));
  return r;
}
