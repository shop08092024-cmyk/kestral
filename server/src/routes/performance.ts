import { Router } from 'express';
import { ah } from '../lib/http.js';
import type { PerformanceService } from '../services/performance.js';

export function performanceRouter(service: PerformanceService) {
  const r = Router();
  r.get('/', ah((req) => service.report(req.query.scope === 'all' ? 'all' : 'ai')));
  return r;
}
