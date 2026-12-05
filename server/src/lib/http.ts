import type { NextFunction, Request, Response } from 'express';
import { ProviderError } from '../providers/types.js';

/** Wrap async handlers so thrown errors become JSON responses. */
export const ah =
  (fn: (req: Request, res: Response) => Promise<unknown> | unknown) =>
  (req: Request, res: Response, next: NextFunction) => {
    Promise.resolve(fn(req, res))
      .then((data) => {
        if (!res.headersSent) res.json(data ?? { ok: true });
      })
      .catch(next);
  };

export function errorHandler(err: any, _req: Request, res: Response, _next: NextFunction) {
  let status = 500;
  let kind = 'server';
  if (err instanceof ProviderError) {
    kind = err.kind;
    status = err.status >= 400 && err.status < 600 ? err.status : err.kind === 'network' ? 502 : err.kind === 'auth' ? 401 : 400;
  } else if (err?.status) {
    status = err.status;
  } else if (err instanceof Error && /required|invalid|must be|Unknown|Invalid/.test(err.message)) {
    status = 400;
    kind = 'request';
  }
  if (status >= 500 && kind === 'server') console.error('[http]', err);
  res.status(status).json({ error: err?.message ?? String(err), kind, code: err?.code });
}

export function httpError(status: number, message: string) {
  return Object.assign(new Error(message), { status });
}
