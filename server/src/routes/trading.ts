import { Router } from 'express';
import { db } from '../db.js';
import { ah, httpError } from '../lib/http.js';
import { getMarket, getTrading } from '../providers/registry.js';
import type { OrderType, PlaceOrderRequest } from '../providers/types.js';
import { requireActive } from '../services/accounts.js';
import { checkOrder, getLimits, setLimits, trackDailyEquity } from '../services/safety.js';

export const tradingRouter = Router();

const ORDER_TYPES: OrderType[] = ['market', 'limit', 'stop_market', 'stop_limit'];

tradingRouter.get(
  '/account',
  ah(async () => {
    const { account, creds } = requireActive();
    const snap = await getTrading(account.exchange).getAccount(creds);
    const daily = trackDailyEquity(account.id, snap.equity);
    return { balances: snap.balances.map(({ raw, ...b }) => b), equity: snap.equity, daily, limits: getLimits() };
  }),
);

tradingRouter.get(
  '/positions',
  ah(async () => {
    const { account, creds } = requireActive();
    return getTrading(account.exchange).getPositions(creds);
  }),
);

tradingRouter.get(
  '/orders',
  ah(async () => {
    const { account, creds } = requireActive();
    return getTrading(account.exchange).getOpenOrders(creds);
  }),
);

tradingRouter.get('/limits', ah(() => getLimits()));
tradingRouter.put('/limits', ah((req) => setLimits(req.body ?? {})));

function parseOrder(body: any): PlaceOrderRequest {
  const type = body.type as OrderType;
  if (!ORDER_TYPES.includes(type)) throw httpError(400, `type must be one of ${ORDER_TYPES.join(', ')}`);
  if (body.side !== 'buy' && body.side !== 'sell') throw httpError(400, 'side must be buy or sell');
  const n = (v: unknown) => (v === undefined || v === null || v === '' ? undefined : Number(v));
  return {
    symbol: String(body.symbol ?? ''),
    productId: body.productId,
    side: body.side,
    type,
    size: Number(body.size),
    limitPrice: n(body.limitPrice),
    stopPrice: n(body.stopPrice),
    reduceOnly: Boolean(body.reduceOnly),
    postOnly: Boolean(body.postOnly),
    timeInForce: body.timeInForce,
  };
}

async function evaluate(req: PlaceOrderRequest) {
  const { account, creds } = requireActive();
  const market = getMarket(account.exchange);
  const products = await market.getProducts();
  const product = products.find((p) => p.symbol === req.symbol);
  if (!product) throw httpError(400, `Unknown symbol ${req.symbol}`);
  req.productId = product.id;
  const ticker = (await market.getTickers()).find((t) => t.symbol === req.symbol);
  const snap = await getTrading(account.exchange).getAccount(creds);
  const daily = trackDailyEquity(account.id, snap.equity);
  const check = checkOrder(req, product, ticker?.markPrice ?? ticker?.last ?? null, daily.pnl);
  return { account, creds, product, check, daily, refPrice: ticker?.last ?? null };
}

/** Dry-run: validates against safety limits without sending anything to the exchange. */
tradingRouter.post(
  '/orders/preview',
  ah(async (req) => {
    const order = parseOrder(req.body ?? {});
    const { check, daily, refPrice, product } = await evaluate(order);
    return { order, check, daily, refPrice, contractValue: product.contractValue, limits: getLimits() };
  }),
);

/**
 * Places an order. Requires `confirmed: true`, which the UI only sends after the
 * user clicks the confirmation dialog. Nothing in the app places orders automatically.
 */
tradingRouter.post(
  '/orders',
  ah(async (req, res) => {
    if (req.body?.confirmed !== true) throw httpError(400, 'Order not confirmed. Orders require explicit user confirmation.');
    const order = parseOrder(req.body);
    const { account, creds, check } = await evaluate(order);
    if (!check.ok) {
      db.prepare('INSERT INTO order_log (account_id, request, response, ok, created_at) VALUES (?, ?, ?, 0, ?)').run(
        account.id,
        JSON.stringify(order),
        JSON.stringify({ blocked: check.reasons }),
        Date.now(),
      );
      res.status(422).json({ error: `Blocked by safety limits: ${check.reasons.join('; ')}`, kind: 'safety', reasons: check.reasons });
      return;
    }
    try {
      const result = await getTrading(account.exchange).placeOrder(creds, order);
      db.prepare('INSERT INTO order_log (account_id, request, response, ok, created_at) VALUES (?, ?, ?, 1, ?)').run(
        account.id,
        JSON.stringify(order),
        JSON.stringify(result),
        Date.now(),
      );
      return { ok: true, order: result };
    } catch (e) {
      db.prepare('INSERT INTO order_log (account_id, request, response, ok, created_at) VALUES (?, ?, ?, 0, ?)').run(
        account.id,
        JSON.stringify(order),
        JSON.stringify({ error: (e as Error).message }),
        Date.now(),
      );
      throw e;
    }
  }),
);

tradingRouter.delete(
  '/orders/:id',
  ah(async (req) => {
    const { account, creds } = requireActive();
    const productId = req.query.productId;
    if (!productId) throw httpError(400, 'productId is required');
    await getTrading(account.exchange).cancelOrder(creds, req.params.id, String(productId));
    return { ok: true };
  }),
);

tradingRouter.get(
  '/log',
  ah(() =>
    (db.prepare('SELECT * FROM order_log ORDER BY id DESC LIMIT 50').all() as any[]).map((r) => ({
      ...r,
      request: JSON.parse(r.request),
      response: r.response ? JSON.parse(r.response) : null,
    })),
  ),
);
