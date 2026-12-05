export const PRESET_TIMEFRAMES = ['1m', '3m', '5m', '15m', '30m', '1h', '2h', '4h', '1d', '1w'];

const UNIT: Record<string, number> = { m: 60_000, h: 3_600_000, d: 86_400_000, w: 604_800_000 };

/** '1D' -> '1d', '45' -> '45m'. Returns null when invalid. */
export function normalizeTf(input: string): string | null {
  const s = input.trim();
  if (/^\d+$/.test(s)) {
    const n = Number(s);
    if (!n) return null;
    if (n % 1440 === 0) return `${n / 1440}d`;
    if (n % 60 === 0) return `${n / 60}h`;
    return `${n}m`;
  }
  const m = /^(\d+)\s*([mhdwMHDW])$/.exec(s);
  if (!m || Number(m[1]) <= 0 || Number(m[1]) > 1000) return null;
  return `${Number(m[1])}${m[2] === 'M' ? 'm' : m[2].toLowerCase()}`;
}

export function tfToMs(tf: string): number {
  const n = normalizeTf(tf) ?? '1h';
  return Number(n.slice(0, -1)) * UNIT[n.slice(-1)];
}

export function tfLabel(tf: string): string {
  const n = normalizeTf(tf) ?? tf;
  const unit = n.slice(-1);
  return n.slice(0, -1) + (unit === 'd' ? 'D' : unit === 'w' ? 'W' : unit);
}

/** Bars to load initially – enough for indicators while staying fast. */
export function initialBars(tf: string): number {
  const ms = tfToMs(tf);
  if (ms >= UNIT.w) return 600;
  if (ms >= UNIT.d) return 2000;
  return 3000;
}
