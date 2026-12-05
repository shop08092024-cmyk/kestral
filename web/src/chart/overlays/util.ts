import type { Coordinate, Overlay, OverlayFigure, OverlayStyle } from 'klinecharts';

export function colorOf(overlay: Overlay, defaults: OverlayStyle): string {
  return (overlay.styles?.line?.color as string | undefined) ?? defaults.line.color;
}

/** '#rrggbb' | '#rgb' | 'rgb(...)' | 'rgba(...)' -> rgba with given alpha */
export function withAlpha(color: string, a: number): string {
  const c = color.trim();
  if (c.startsWith('#')) {
    let hex = c.slice(1);
    if (hex.length === 3) hex = hex.split('').map((h) => h + h).join('');
    const n = parseInt(hex.slice(0, 6), 16);
    return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
  }
  const m = /rgba?\(([^)]+)\)/.exec(c);
  if (m) {
    const [r, g, b] = m[1].split(',').map((s) => s.trim());
    return `rgba(${r},${g},${b},${a})`;
  }
  return c;
}

export function fmt(v: number, decimals: number): string {
  if (!Number.isFinite(v)) return '';
  return v.toFixed(Math.max(0, Math.min(decimals, 10)));
}

export const line = (coordinates: Coordinate[], styles?: Record<string, unknown>, ignoreEvent = false): OverlayFigure => ({
  type: 'line',
  attrs: { coordinates },
  styles,
  ignoreEvent,
});

export const poly = (coordinates: Coordinate[], styles?: Record<string, unknown>, ignoreEvent = false): OverlayFigure => ({
  type: 'polygon',
  attrs: { coordinates },
  styles,
  ignoreEvent,
});

export function text(
  x: number,
  y: number,
  t: string,
  styles: Record<string, unknown> = {},
  align: CanvasTextAlign = 'left',
  baseline: CanvasTextBaseline = 'bottom',
  ignoreEvent = false,
): OverlayFigure {
  return {
    type: 'text',
    attrs: { x, y, text: t, align, baseline },
    styles: { backgroundColor: 'transparent', borderSize: 0, paddingLeft: 0, paddingRight: 0, paddingTop: 0, paddingBottom: 0, ...styles },
    ignoreEvent,
  };
}

/** Filled label box (white text on colored background). */
export function badge(x: number, y: number, t: string, bg: string, align: CanvasTextAlign = 'center', baseline: CanvasTextBaseline = 'middle', fg = '#ffffff', ignoreEvent = false): OverlayFigure {
  return text(
    x,
    y,
    t,
    {
      color: fg,
      size: 11,
      backgroundColor: bg,
      borderColor: bg,
      borderSize: 1,
      borderRadius: 3,
      paddingLeft: 5,
      paddingRight: 5,
      paddingTop: 3,
      paddingBottom: 3,
      style: 'fill',
    },
    align,
    baseline,
    ignoreEvent,
  );
}

export function arrowHead(from: Coordinate, to: Coordinate, size = 10): Coordinate[] {
  const ang = Math.atan2(to.y - from.y, to.x - from.x);
  const a1 = ang + Math.PI - Math.PI / 7;
  const a2 = ang + Math.PI + Math.PI / 7;
  return [
    to,
    { x: to.x + size * Math.cos(a1), y: to.y + size * Math.sin(a1) },
    { x: to.x + size * Math.cos(a2), y: to.y + size * Math.sin(a2) },
  ];
}

/** Extend the ray from a through b to the bounding box edge. */
export function extendRay(a: Coordinate, b: Coordinate, width: number, height: number): Coordinate {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  if (dx === 0 && dy === 0) return b;
  const ts: number[] = [];
  if (dx > 0) ts.push((width - a.x) / dx);
  if (dx < 0) ts.push(-a.x / dx);
  if (dy > 0) ts.push((height - a.y) / dy);
  if (dy < 0) ts.push(-a.y / dy);
  const t = Math.max(1, Math.min(...ts.filter((v) => v > 0)));
  return { x: a.x + dx * t, y: a.y + dy * t };
}

export const FIB_COLORS = ['#94a3b8', '#f43f5e', '#f59e0b', '#22c55e', '#10b981', '#06b6d4', '#3b82f6', '#8b5cf6', '#ec4899', '#a3a3a3'];
