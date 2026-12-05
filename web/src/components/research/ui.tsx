import type { ReactNode } from 'react';

export const GOLD = '#f5b301';
export const INR = 85;

export const num = (v: number | null | undefined, d = 2) => (v === null || v === undefined || !Number.isFinite(v) ? '—' : v.toFixed(d));
export const pct = (v: number | null | undefined, d = 0) => (v === null || v === undefined || !Number.isFinite(v) ? '—' : `${(v * 100).toFixed(d)}%`);
export const tone = (v: number | null | undefined) => (v === null || v === undefined || v === 0 || !Number.isFinite(v) ? '' : v > 0 ? 'text-up' : 'text-down');
export const signedR = (v: number | null | undefined) => (v === null || v === undefined || !Number.isFinite(v) ? '—' : `${v > 0 ? '+' : ''}${v.toFixed(2)}R`);
export const rs = (usd: number) => `${usd < 0 ? '-' : ''}₹${Math.abs(usd * INR).toLocaleString('en-IN', { maximumFractionDigits: 0 })}`;
export const ist = (t: number) =>
  new Date(t).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false });

export function Panel({ title, right, className = '', children }: { title: string; right?: ReactNode; className?: string; children: ReactNode }) {
  return (
    <section className={`flex min-w-0 flex-col rounded-md border border-line bg-black/60 ${className}`}>
      <header className="flex items-center gap-2 border-b border-line/70 px-3 py-1.5 text-[11px] font-bold uppercase tracking-wider">
        <span>{title}</span>
        <span className="ml-auto font-normal normal-case tracking-normal text-muted">{right}</span>
      </header>
      <div className="min-h-0 flex-1 p-3">{children}</div>
    </section>
  );
}

export function Stat({ label, value, cls = '', hint }: { label: string; value: ReactNode; cls?: string; hint?: string }) {
  return (
    <div title={hint}>
      <div className="text-[10px] uppercase tracking-wide text-muted">{label}</div>
      <div className={`num text-[14px] font-semibold ${cls}`}>{value}</div>
    </div>
  );
}

export function Badge({ kind, children, title }: { kind: 'up' | 'down' | 'warn' | 'muted' | 'info'; children: ReactNode; title?: string }) {
  const cls = {
    up: 'bg-up/15 text-up',
    down: 'bg-down/15 text-down',
    warn: 'bg-amber-500/15 text-amber-400',
    muted: 'bg-zinc-500/15 text-muted',
    info: 'bg-sky-500/15 text-sky-400',
  }[kind];
  return (
    <span title={title} className={`whitespace-nowrap rounded px-1.5 py-px text-[10px] font-bold uppercase tracking-wide ${cls}`}>
      {children}
    </span>
  );
}

/** Step line of equity over time; dashed line at the start value. */
export function Curve({ points, start, height = 120 }: { points: { t: number; equity: number }[]; start: number; height?: number }) {
  if (points.length < 2) return <div className="flex items-center justify-center text-[12px] text-muted" style={{ height }}>Not enough trades for a curve.</div>;
  const W = 600;
  const H = height;
  const pts = [{ t: points[0].t, equity: start }, ...points];
  const t0 = pts[0].t;
  const t1 = pts[pts.length - 1].t;
  const lo = Math.min(...pts.map((p) => p.equity));
  const hi = Math.max(...pts.map((p) => p.equity));
  const x = (t: number) => ((t - t0) / Math.max(1, t1 - t0)) * W;
  const y = (v: number) => H - 6 - ((v - lo) / Math.max(1e-9, hi - lo)) * (H - 12);
  let d = `M${x(pts[0].t)},${y(pts[0].equity)}`;
  for (let i = 1; i < pts.length; i++) d += ` H${x(pts[i].t)} V${y(pts[i].equity)}`;
  const end = pts[pts.length - 1].equity;
  const col = end >= start ? 'rgb(var(--up))' : 'rgb(var(--down))';
  return (
    <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="w-full" style={{ height }}>
      <line x1="0" x2={W} y1={y(start)} y2={y(start)} stroke="#555" strokeDasharray="4 4" vectorEffect="non-scaling-stroke" />
      <path d={d} fill="none" stroke={col} strokeWidth="1.8" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}
