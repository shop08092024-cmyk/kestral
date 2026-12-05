import { Router } from 'express';
import { ah, httpError } from '../lib/http.js';
import { EXCHANGES } from '../providers/registry.js';
import {
  activateAccount,
  activeStatus,
  checkAccount,
  createAccount,
  deleteAccount,
  getAccount,
  listAccounts,
  testCredentials,
  updateAccount,
} from '../services/accounts.js';

export const accountsRouter = Router();

accountsRouter.get('/exchanges', ah(() => EXCHANGES));

accountsRouter.get('/', ah(() => listAccounts()));

accountsRouter.get('/status', ah(() => activeStatus()));

/** Test credentials typed into the form (not saved yet). */
accountsRouter.post(
  '/test',
  ah(async (req) => {
    const { exchange = 'delta', apiKey, apiSecret } = req.body ?? {};
    if (!apiKey || !apiSecret) throw httpError(400, 'API key and secret are required');
    const r = await testCredentials(String(exchange), { apiKey: String(apiKey).trim(), apiSecret: String(apiSecret).trim() });
    return { ok: r.ok, status: r.status, balances: r.snapshot?.balances.map(({ raw, ...b }) => b) };
  }),
);

accountsRouter.post(
  '/',
  ah(async (req) => {
    const { label, exchange = 'delta', apiKey, apiSecret, activate } = req.body ?? {};
    const id = createAccount({ label, exchange, apiKey: String(apiKey ?? ''), apiSecret: String(apiSecret ?? ''), activate });
    await checkAccount(id);
    return getAccount(id);
  }),
);

/** Edit label and/or replace keys. */
accountsRouter.put(
  '/:id',
  ah(async (req) => {
    const id = Number(req.params.id);
    const { label, apiKey, apiSecret } = req.body ?? {};
    updateAccount(id, { label, apiKey: apiKey || undefined, apiSecret: apiSecret || undefined });
    if (apiKey || apiSecret) await checkAccount(id);
    return getAccount(id);
  }),
);

accountsRouter.delete(
  '/:id',
  ah((req) => {
    deleteAccount(Number(req.params.id));
    return { ok: true };
  }),
);

accountsRouter.post(
  '/:id/activate',
  ah(async (req) => {
    const id = Number(req.params.id);
    activateAccount(id);
    await checkAccount(id);
    return getAccount(id);
  }),
);

accountsRouter.post(
  '/:id/test',
  ah(async (req) => {
    const r = await checkAccount(Number(req.params.id));
    return { ok: r.ok, status: r.status, balances: r.snapshot?.balances.map(({ raw, ...b }) => b) };
  }),
);
