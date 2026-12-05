import { Router } from 'express';
import { db, kvSet } from '../db.js';
import { ah, httpError } from '../lib/http.js';
import { toAlert, validateAlertInput, type AlertEngine, type AlertRow } from '../services/alerts.js';
import { getNotifySettings, publicNotifySettings, sendTelegram, sendWebhook } from '../services/notify.js';

export function alertsRouter(engine: AlertEngine) {
  const r = Router();

  r.get(
    '/',
    ah(() => (db.prepare('SELECT * FROM alerts ORDER BY id DESC').all() as unknown as AlertRow[]).map(toAlert)),
  );

  r.post(
    '/',
    ah((req) => {
      const a = validateAlertInput(req.body ?? {});
      const res = db
        .prepare(
          `INSERT INTO alerts (provider, symbol, kind, condition, price, line, drawing_id, message, trigger_mode, notify_telegram, active, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          a.provider,
          a.symbol,
          a.kind,
          a.condition,
          a.price,
          a.line ? JSON.stringify(a.line) : null,
          a.drawingId,
          a.message,
          a.triggerMode,
          a.notifyTelegram ? 1 : 0,
          a.active ? 1 : 0,
          Date.now(),
        );
      engine.reload();
      return toAlert(db.prepare('SELECT * FROM alerts WHERE id = ?').get(Number(res.lastInsertRowid)) as unknown as AlertRow);
    }),
  );

  r.put(
    '/:id',
    ah((req) => {
      const id = Number(req.params.id);
      const existing = db.prepare('SELECT * FROM alerts WHERE id = ?').get(id) as unknown as AlertRow | undefined;
      if (!existing) throw httpError(404, 'Alert not found');
      const merged = { ...toAlert(existing), ...(req.body ?? {}) };
      const a = validateAlertInput(merged);
      db.prepare(
        `UPDATE alerts SET symbol = ?, kind = ?, condition = ?, price = ?, line = ?, drawing_id = ?, message = ?, trigger_mode = ?, notify_telegram = ?, active = ? WHERE id = ?`,
      ).run(
        a.symbol,
        a.kind,
        a.condition,
        a.price,
        a.line ? JSON.stringify(a.line) : null,
        a.drawingId,
        a.message,
        a.triggerMode,
        a.notifyTelegram ? 1 : 0,
        a.active ? 1 : 0,
        id,
      );
      engine.reload();
      return toAlert(db.prepare('SELECT * FROM alerts WHERE id = ?').get(id) as unknown as AlertRow);
    }),
  );

  r.delete(
    '/:id',
    ah((req) => {
      db.prepare('DELETE FROM alerts WHERE id = ?').run(Number(req.params.id));
      engine.reload();
      return { ok: true };
    }),
  );

  r.get(
    '/events',
    ah(() =>
      (db.prepare('SELECT * FROM alert_events ORDER BY id DESC LIMIT 100').all() as any[]).map((e) => ({
        id: e.id,
        alertId: e.alert_id,
        symbol: e.symbol,
        price: e.price,
        message: e.message,
        createdAt: e.created_at,
      })),
    ),
  );

  r.delete(
    '/events/all',
    ah(() => {
      db.prepare('DELETE FROM alert_events').run();
      return { ok: true };
    }),
  );

  r.get('/notify', ah(() => publicNotifySettings()));

  r.put(
    '/notify',
    ah((req) => {
      const cur = getNotifySettings();
      const b = req.body ?? {};
      const next = {
        telegramEnabled: Boolean(b.telegramEnabled ?? cur.telegramEnabled),
        // keep the saved token when the UI sends back the masked placeholder
        telegramBotToken: typeof b.telegramBotToken === 'string' && !b.telegramBotToken.includes('••') ? b.telegramBotToken.trim() : cur.telegramBotToken,
        telegramChatId: typeof b.telegramChatId === 'string' ? b.telegramChatId.trim() : cur.telegramChatId,
        webhookEnabled: Boolean(b.webhookEnabled ?? cur.webhookEnabled),
        webhookUrl: typeof b.webhookUrl === 'string' ? b.webhookUrl.trim() : cur.webhookUrl,
      };
      kvSet('notify', next);
      return publicNotifySettings();
    }),
  );

  r.post(
    '/notify/test',
    ah(async (req) => {
      const channel = req.body?.channel;
      if (channel === 'webhook') await sendWebhook({ type: 'test', message: 'Kestrel test notification', at: Date.now() });
      else await sendTelegram('✅ Kestrel test notification');
      return { ok: true };
    }),
  );

  return r;
}
