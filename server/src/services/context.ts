import type { Candle } from '../providers/types.js';
import type { NewsEvent } from './news.js';
import type { FlowSummary } from './orderflow.js';

/** Builds the text blocks (sessions, heatmap, news) that are shown to Claude. */

export const SESSIONS = [
  { id: 'tokyo', name: 'Tokyo', zone: 'Asia/Tokyo', open: 9, close: 18 },
  { id: 'london', name: 'London', zone: 'Europe/London', open: 8, close: 17 },
  { id: 'newyork', name: 'New York', zone: 'America/New_York', open: 8, close: 17 },
] as const;

const formatters = new Map<string, Intl.DateTimeFormat>();

/** local date + hour in a zone (handles daylight saving) */
function local(t: number, zone: string) {
  let f = formatters.get(zone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23', weekday: 'short' });
    formatters.set(zone, f);
  }
  const p = Object.fromEntries(f.formatToParts(t).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, hour: Number(p.hour), weekday: String(p.weekday) };
}

export function openSessions(now: number): string[] {
  return SESSIONS.filter((s) => {
    const l = local(now, s.zone);
    return l.hour >= s.open && l.hour < s.close && l.weekday !== 'Sat' && l.weekday !== 'Sun';
  }).map((s) => s.name);
}

const dec = (v: number) => v.toFixed(2);

function ohlc(cs: Candle[]) {
  return { open: cs[0].open, high: Math.max(...cs.map((c) => c.high)), low: Math.min(...cs.map((c) => c.low)), close: cs[cs.length - 1].close };
}

/** Last two Tokyo / London / New York sessions and previous UTC day, from 15m candles. */
export function sessionText(c15: Candle[], now = Date.now()): string {
  const lines: string[] = [];
  for (const s of SESSIONS) {
    const groups = new Map<string, { cs: Candle[]; weekend: boolean }>();
    for (const c of c15) {
      const l = local(c.time, s.zone);
      if (l.hour < s.open || l.hour >= s.close) continue;
      const g = groups.get(l.date) ?? { cs: [], weekend: l.weekday === 'Sat' || l.weekday === 'Sun' };
      g.cs.push(c);
      groups.set(l.date, g);
    }
    // prefer weekday sessions; weekend windows have thin liquidity
    const all = [...groups];
    const weekdays = all.filter(([, g]) => !g.weekend).slice(-2);
    const latest = all[all.length - 1];
    const picked = latest && latest[1].weekend ? [...weekdays, latest] : weekdays;
    lines.push(`${s.name} (${s.open}:00-${s.close}:00 ${s.zone}):`);
    for (const [date, g] of picked) {
      const o = ohlc(g.cs);
      const end = g.cs[g.cs.length - 1].time + 900_000;
      const l = local(now, s.zone);
      const live = l.date === date && l.hour < s.close && now - end < 1_800_000;
      lines.push(
        `  ${date}${g.weekend ? ' (weekend window, thin liquidity)' : ''}${live ? ' (in progress)' : ''}: O ${dec(o.open)} H ${dec(o.high)} L ${dec(o.low)} C ${dec(o.close)}, move ${dec(o.close - o.open)}, range ${dec(o.high - o.low)}`,
      );
    }
    if (!picked.length) lines.push('  no data');
  }

  const days = new Map<string, Candle[]>();
  for (const c of c15) {
    const d = new Date(c.time).toISOString().slice(0, 10);
    days.set(d, [...(days.get(d) ?? []), c]);
  }
  const list = [...days].slice(-3);
  lines.push('UTC days (the last one is today so far):');
  for (const [d, cs] of list) {
    const o = ohlc(cs);
    lines.push(`  ${d}: O ${dec(o.open)} H ${dec(o.high)} L ${dec(o.low)} C ${dec(o.close)}`);
  }

  const open = openSessions(now);
  const day = new Date(now).getUTCDay();
  lines.push(
    `Open now: ${open.length ? open.join(' + ') : 'no major session'}${day === 0 || day === 6 ? '. It is the WEEKEND: traditional FX/gold markets are closed, liquidity is thin and moves are less reliable.' : ''}`,
  );
  return lines.join('\n');
}

export function flowText(f: FlowSummary | null): string {
  if (!f) return 'Order book data is not available right now. Do not assume anything about liquidity.';
  const walls = (w: FlowSummary['wallsAbove']) =>
    w.length ? w.map((x) => `${dec(x.price)} (${x.avgSize.toLocaleString('en-US')} contracts, ${x.timesMedian}x median, present ${x.presentPct}% of window)`).join('; ') : 'none stand out';
  const flow = (x: FlowSummary['last15m']) => `aggressive buys ${x.buy}, aggressive sells ${x.sell}, delta ${x.buy - x.sell}, mid price change ${x.priceChange}`;
  return `Recorded history: ${f.recordedMinutes} min${f.recordedMinutes < 15 ? ' (SHORT: treat walls as low-confidence)' : ''}.
Resting liquidity walls ABOVE price (15m average): ${walls(f.wallsAbove)}
Resting liquidity walls BELOW price (15m average): ${walls(f.wallsBelow)}
Book within 0.25% of mid right now: bids ${f.bidDepth}, asks ${f.askDepth}.
Last 15 min of trades: ${flow(f.last15m)}.
Last 60 min of trades (limited to recorded history): ${flow(f.last60m)}.
DEPTH MAP - volume traded at price over the recorded history, busiest first (price: aggressive buys / sells): ${f.volumeNodes.map((v) => `${v.price}: ${v.buy}/${v.sell}`).join('; ') || 'no trades yet'}
DEPTH MAP - current order book in $1 rows from high to low price (price:contracts): ${f.bookLadder.map((r) => `${r.price}:${r.size}`).join(' ')}
Note: resting orders can be pulled before price reaches them.`;
}

export function newsText(news: NewsEvent[], now = Date.now()): string {
  if (!news.length) return '- none in the window';
  return news
    .map((n) => {
      const mins = Math.round((n.time - now) / 60_000);
      const when = mins >= 0 ? `in ${mins} min` : `${-mins} min ago`;
      return `- ${new Date(n.time).toISOString().slice(0, 16).replace('T', ' ')} UTC (${when}) [${n.impact}] ${n.country} ${n.title}${n.forecast ? ` forecast ${n.forecast}` : ''}${n.previous ? ` previous ${n.previous}` : ''}`;
    })
    .join('\n');
}
