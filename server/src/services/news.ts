import { kvGet, kvSet } from '../db.js';
import { notifyExternal } from './notify.js';
import type { StreamHub } from './stream.js';

/**
 * Forex Factory economic calendar (free weekly export, no account needed).
 *
 * The export is refreshed by Forex Factory about once an hour and is
 * rate-limited (reportedly ~2 requests per 5 minutes across all formats), so
 * we download it at most once an hour and keep the last good copy in SQLite.
 * Note: the export has forecast/previous but no "actual" values.
 */

const FEED_URL = 'https://nfs.faireconomy.media/ff_calendar_thisweek.json';
const REFRESH_MS = 60 * 60_000;
const RETRY_MS = 10 * 60_000;
const WARN_BEFORE_MS = 5 * 60_000;

/** All currencies' high/medium events and holidays (Tokyo, London and New York all matter), plus minor USD events. */
export const NEWS_IMPACTS = ['High', 'Medium', 'Holiday'];
/** high-impact events of these currencies trigger a 5-minute warning */
const WARN_CURRENCIES = ['USD', 'EUR', 'GBP', 'JPY'];

export interface NewsEvent {
  id: string;
  title: string;
  country: string;
  time: number; // epoch ms
  impact: 'High' | 'Medium' | 'Low' | 'Holiday' | string;
  forecast: string;
  previous: string;
}

interface Cache {
  fetchedAt: number;
  events: NewsEvent[];
}

export class NewsService {
  private cache: Cache = kvGet<Cache>('ffCalendar', { fetchedAt: 0, events: [] });
  private warned = new Set<string>();
  lastError: string | null = null;

  constructor(private hub: StreamHub) {
    const age = Date.now() - this.cache.fetchedAt;
    setTimeout(() => void this.refresh(), age >= REFRESH_MS ? 2_000 : REFRESH_MS - age);
    setInterval(() => this.checkWarnings(), 30_000).unref();
  }

  private async refresh() {
    let next = REFRESH_MS;
    try {
      const res = await fetch(FEED_URL, { signal: AbortSignal.timeout(15_000), headers: { Accept: 'application/json' } });
      const body = await res.text();
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      let raw: unknown;
      try {
        raw = JSON.parse(body);
      } catch {
        // rate limited -> an HTML "Request Denied" page instead of JSON
        throw new Error(/denied/i.test(body) ? 'rate limited by Forex Factory (Request Denied)' : 'response was not JSON');
      }
      if (!Array.isArray(raw)) throw new Error('unexpected calendar format');
      const events: NewsEvent[] = [];
      for (const r of raw as any[]) {
        const time = Date.parse(String(r?.date ?? ''));
        if (!Number.isFinite(time) || typeof r?.title !== 'string') continue;
        const country = String(r.country ?? '');
        events.push({
          id: `${country}|${r.title}|${time}`,
          title: r.title.slice(0, 120),
          country,
          time,
          impact: String(r.impact ?? ''),
          forecast: String(r.forecast ?? '').slice(0, 20),
          previous: String(r.previous ?? '').slice(0, 20),
        });
      }
      events.sort((a, b) => a.time - b.time);
      this.cache = { fetchedAt: Date.now(), events };
      kvSet('ffCalendar', this.cache);
      this.lastError = null;
      console.log(`[news] Forex Factory calendar updated: ${events.length} events`);
    } catch (e) {
      this.lastError = (e as Error).message;
      next = RETRY_MS;
      console.warn('[news] calendar refresh failed:', this.lastError);
    }
    setTimeout(() => void this.refresh(), next).unref();
  }

  /** Relevant events, ascending. */
  relevant(): NewsEvent[] {
    return this.cache.events.filter((e) => NEWS_IMPACTS.includes(e.impact) || e.country === 'USD');
  }

  /** Relevant events between now-backMs and now+aheadMs. */
  window(backMs: number, aheadMs: number, now = Date.now()): NewsEvent[] {
    return this.relevant().filter((e) => e.time >= now - backMs && e.time <= now + aheadMs);
  }

  status() {
    return { fetchedAt: this.cache.fetchedAt, lastError: this.lastError, source: 'Forex Factory weekly export', impacts: NEWS_IMPACTS };
  }

  private checkWarnings() {
    const now = Date.now();
    for (const e of this.relevant()) {
      if (e.impact !== 'High' || !WARN_CURRENCIES.includes(e.country) || this.warned.has(e.id)) continue;
      if (e.time > now && e.time - now <= WARN_BEFORE_MS) {
        this.warned.add(e.id);
        const mins = Math.max(1, Math.round((e.time - now) / 60_000));
        const message = `High-impact ${e.country} news in ${mins} min: ${e.title}${e.forecast ? ` (fcst ${e.forecast}, prev ${e.previous})` : ''}`;
        console.log(`[news] ${message}`);
        this.hub.broadcastAll({ type: 'news', event: e, message });
        void notifyExternal(`📰 ${message}`, { type: 'news', ...e }, { telegram: true });
      }
    }
  }
}
