import { kvGet } from '../db.js';

export interface NotifySettings {
  telegramEnabled: boolean;
  telegramBotToken: string;
  telegramChatId: string;
  webhookEnabled: boolean;
  webhookUrl: string;
}

export const DEFAULT_NOTIFY: NotifySettings = {
  telegramEnabled: false,
  telegramBotToken: '',
  telegramChatId: '',
  webhookEnabled: false,
  webhookUrl: '',
};

export function getNotifySettings(): NotifySettings {
  return { ...DEFAULT_NOTIFY, ...kvGet<Partial<NotifySettings>>('notify', {}) };
}

/** Settings safe to send to the browser (bot token masked). */
export function publicNotifySettings() {
  const s = getNotifySettings();
  return {
    ...s,
    telegramBotToken: s.telegramBotToken ? `${s.telegramBotToken.slice(0, 6)}••••••` : '',
    hasTelegramToken: Boolean(s.telegramBotToken),
  };
}

export async function sendTelegram(text: string, s = getNotifySettings()): Promise<void> {
  if (!s.telegramBotToken || !s.telegramChatId) throw new Error('Telegram bot token and chat id are required');
  const res = await fetch(`https://api.telegram.org/bot${s.telegramBotToken}/sendMessage`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chat_id: s.telegramChatId, text, disable_web_page_preview: true }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`Telegram error ${res.status}: ${body.slice(0, 200)}`);
  }
}

export async function sendWebhook(payload: unknown, s = getNotifySettings()): Promise<void> {
  if (!s.webhookUrl) throw new Error('Webhook URL is empty');
  const res = await fetch(s.webhookUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`Webhook HTTP ${res.status}`);
}

/** Fire-and-forget fan-out to all enabled external channels. */
export async function notifyExternal(text: string, payload: unknown, opts: { telegram: boolean }) {
  const s = getNotifySettings();
  const jobs: Promise<void>[] = [];
  if (opts.telegram && s.telegramEnabled) jobs.push(sendTelegram(text, s));
  if (s.webhookEnabled && s.webhookUrl) jobs.push(sendWebhook(payload, s));
  const results = await Promise.allSettled(jobs);
  for (const r of results) if (r.status === 'rejected') console.warn('[notify]', (r.reason as Error).message);
}
