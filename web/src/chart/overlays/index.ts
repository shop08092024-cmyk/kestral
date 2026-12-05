import { registerOverlay, type Coordinate, type OverlayFigure, type OverlayTemplate } from 'klinecharts';
import { arrowHead, badge, colorOf, extendRay, FIB_COLORS, fmt, line, poly, text, withAlpha } from './util';
import { fmtDuration } from '../../lib/format';

const POS_UP = '#10b981';
const POS_DOWN = '#f43f5e';

const base = {
  needDefaultPointFigure: true,
  needDefaultXAxisFigure: true,
  needDefaultYAxisFigure: true,
} as const;

// ---------------------------------------------------------------- Fibonacci

export const FIB_RETRACEMENT_LEVELS = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1];
export const FIB_EXTENSION_LEVELS = [0, 0.382, 0.618, 1, 1.272, 1.618, 2, 2.618];

const fibRetracement: OverlayTemplate = {
  name: 'fibRetracement',
  totalStep: 3,
  ...base,
  createPointFigures: ({ overlay, coordinates, bounding, yAxis, precision }) => {
    if (coordinates.length < 2 || !yAxis) return [];
    const [p1, p2] = overlay.points;
    const v1 = p1.value!;
    const v2 = p2.value!;
    const levels: number[] = overlay.extendData?.levels ?? FIB_RETRACEMENT_LEVELS;
    const left = Math.min(coordinates[0].x, coordinates[1].x);
    const right = overlay.extendData?.extendRight === false ? Math.max(coordinates[0].x, coordinates[1].x) : bounding.width;
    const figs: OverlayFigure[] = [];
    const ys = levels.map((lv) => yAxis.convertToPixel(v2 + (v1 - v2) * lv));
    levels.forEach((lv, i) => {
      const c = FIB_COLORS[i % FIB_COLORS.length];
      if (i > 0) {
        figs.push(
          poly(
            [
              { x: left, y: ys[i - 1] },
              { x: right, y: ys[i - 1] },
              { x: right, y: ys[i] },
              { x: left, y: ys[i] },
            ],
            { style: 'fill', color: withAlpha(c, 0.07) },
            true,
          ),
        );
      }
      figs.push(line([{ x: left, y: ys[i] }, { x: right, y: ys[i] }], { color: c, size: 1 }));
      figs.push(text(left + 4, ys[i] - 2, `${lv} (${fmt(v2 + (v1 - v2) * lv, precision.price)})`, { color: c, size: 11 }, 'left', 'bottom', true));
    });
    figs.push(line([coordinates[0], coordinates[1]], { style: 'dashed', dashedValue: [4, 4], size: 1 }));
    return figs;
  },
};

const fibExtension: OverlayTemplate = {
  name: 'fibExtension',
  totalStep: 4,
  ...base,
  createPointFigures: ({ overlay, coordinates, bounding, yAxis, precision }) => {
    const figs: OverlayFigure[] = [];
    if (coordinates.length >= 2) figs.push(line(coordinates.slice(0, 3), { style: 'dashed', dashedValue: [4, 4], size: 1 }));
    if (coordinates.length < 3 || !yAxis) return figs;
    const [a, b, c] = overlay.points.map((p) => p.value!);
    const left = Math.min(coordinates[1].x, coordinates[2].x);
    const right = bounding.width;
    const levels: number[] = overlay.extendData?.levels ?? FIB_EXTENSION_LEVELS;
    levels.forEach((lv, i) => {
      const price = c + (b - a) * lv;
      const y = yAxis.convertToPixel(price);
      const col = FIB_COLORS[i % FIB_COLORS.length];
      figs.push(line([{ x: left, y }, { x: right, y }], { color: col, size: 1 }));
      figs.push(text(left + 4, y - 2, `${lv} (${fmt(price, precision.price)})`, { color: col, size: 11 }, 'left', 'bottom', true));
    });
    return figs;
  },
};

const FIB_SEQ = [0, 1, 2, 3, 5, 8, 13, 21, 34, 55, 89, 144];

const fibTimeZones: OverlayTemplate = {
  name: 'fibTimeZones',
  totalStep: 3,
  ...base,
  needDefaultYAxisFigure: false,
  createPointFigures: ({ coordinates, bounding }) => {
    if (coordinates.length < 2) return [];
    const [p1, p2] = coordinates;
    const unit = p2.x - p1.x;
    const figs: OverlayFigure[] = [];
    if (unit === 0) return [line([{ x: p1.x, y: 0 }, { x: p1.x, y: bounding.height }])];
    FIB_SEQ.forEach((n, i) => {
      const x = p1.x + unit * n;
      if (x < -50 || x > bounding.width + 50) return;
      const col = FIB_COLORS[i % FIB_COLORS.length];
      figs.push(line([{ x, y: 0 }, { x, y: bounding.height }], { color: col, size: 1 }));
      figs.push(text(x + 3, bounding.height - 4, String(n), { color: col, size: 11 }, 'left', 'bottom', true));
    });
    return figs;
  },
};

const FAN_LEVELS = [0.236, 0.382, 0.5, 0.618, 0.786, 1];

const fibFan: OverlayTemplate = {
  name: 'fibFan',
  totalStep: 3,
  ...base,
  createPointFigures: ({ coordinates, bounding }) => {
    if (coordinates.length < 2) return [];
    const [a, b] = coordinates;
    const figs: OverlayFigure[] = [line([a, b], { style: 'dashed', dashedValue: [4, 4], size: 1 })];
    FAN_LEVELS.forEach((lv, i) => {
      const t = { x: b.x, y: a.y + (b.y - a.y) * lv };
      const end = extendRay(a, t, bounding.width, bounding.height);
      const col = FIB_COLORS[(i + 1) % FIB_COLORS.length];
      figs.push(line([a, end], { color: col, size: 1 }));
      figs.push(text(t.x + 4, t.y, String(lv), { color: col, size: 11 }, 'left', 'middle', true));
    });
    return figs;
  },
};

// ---------------------------------------------------------------- Shapes

const rectangle: OverlayTemplate = {
  name: 'rectangle',
  totalStep: 3,
  ...base,
  createPointFigures: ({ coordinates }) => {
    if (coordinates.length < 2) return [];
    const [a, b] = coordinates;
    return [
      poly(
        [
          { x: a.x, y: a.y },
          { x: b.x, y: a.y },
          { x: b.x, y: b.y },
          { x: a.x, y: b.y },
        ],
        { style: 'stroke_fill' },
      ),
    ];
  },
};

const ellipse: OverlayTemplate = {
  name: 'ellipse',
  totalStep: 3,
  ...base,
  createPointFigures: ({ coordinates }) => {
    if (coordinates.length < 2) return [];
    const [a, b] = coordinates;
    const cx = (a.x + b.x) / 2;
    const cy = (a.y + b.y) / 2;
    const rx = Math.abs(b.x - a.x) / 2;
    const ry = Math.abs(b.y - a.y) / 2;
    const pts: Coordinate[] = [];
    for (let i = 0; i < 72; i++) {
      const t = (i / 72) * Math.PI * 2;
      pts.push({ x: cx + rx * Math.cos(t), y: cy + ry * Math.sin(t) });
    }
    return [poly(pts, { style: 'stroke_fill' })];
  },
};

const triangle: OverlayTemplate = {
  name: 'triangle',
  totalStep: 4,
  ...base,
  createPointFigures: ({ coordinates }) => {
    if (coordinates.length < 2) return [];
    if (coordinates.length === 2) return [line(coordinates)];
    return [poly(coordinates, { style: 'stroke_fill' })];
  },
};

/** Multi-click polyline while drawing; double-click finishes (converted to `path`). */
const pathDraft: OverlayTemplate = {
  name: 'pathDraft',
  totalStep: 64,
  ...base,
  createPointFigures: ({ coordinates }) => (coordinates.length < 2 ? [] : [line(coordinates)]),
};

/** Finished polyline with any number of points. */
const path: OverlayTemplate = {
  name: 'path',
  totalStep: 2,
  ...base,
  createPointFigures: ({ coordinates }) => (coordinates.length < 2 ? [] : [line(coordinates)]),
};

/** Freehand stroke (points captured by the brush layer). */
const brush: OverlayTemplate = {
  name: 'brush',
  totalStep: 2,
  needDefaultPointFigure: false,
  needDefaultXAxisFigure: false,
  needDefaultYAxisFigure: false,
  createPointFigures: ({ coordinates }) => (coordinates.length < 2 ? [] : [line(coordinates, { smooth: true })]),
};

// ---------------------------------------------------------------- Annotations

const textLabel: OverlayTemplate = {
  name: 'textLabel',
  totalStep: 2,
  ...base,
  needDefaultXAxisFigure: false,
  needDefaultYAxisFigure: false,
  createPointFigures: ({ overlay, coordinates, defaultStyles }) => {
    if (!coordinates.length) return [];
    const c = colorOf(overlay, defaultStyles);
    const size = Number(overlay.extendData?.fontSize ?? 14);
    const lines = String(overlay.extendData?.text || 'Text').split('\n');
    return lines.map((t, i) => text(coordinates[0].x, coordinates[0].y + i * (size + 4), t, { color: c, size, weight: 500 }, 'left', 'top'));
  },
};

const callout: OverlayTemplate = {
  name: 'callout',
  totalStep: 3,
  ...base,
  needDefaultXAxisFigure: false,
  needDefaultYAxisFigure: false,
  createPointFigures: ({ overlay, coordinates, defaultStyles }) => {
    if (coordinates.length < 2) return [];
    const c = colorOf(overlay, defaultStyles);
    const [anchor, box] = coordinates;
    const lines = String(overlay.extendData?.text || 'Callout').split('\n');
    const figs: OverlayFigure[] = [line([anchor, box])];
    lines.forEach((t, i) => figs.push(badge(box.x, box.y + i * 20, t, c, 'center', 'middle')));
    return figs;
  },
};

const arrow: OverlayTemplate = {
  name: 'arrow',
  totalStep: 3,
  ...base,
  createPointFigures: ({ coordinates, overlay, defaultStyles }) => {
    if (coordinates.length < 2) return [];
    const c = colorOf(overlay, defaultStyles);
    const [a, b] = coordinates;
    const size = 8 + Number(overlay.styles?.line?.size ?? 1.5) * 2;
    return [line([a, b]), poly(arrowHead(a, b, size), { style: 'fill', color: c })];
  },
};

const priceLabel: OverlayTemplate = {
  name: 'priceLabel',
  totalStep: 2,
  ...base,
  needDefaultXAxisFigure: false,
  createPointFigures: ({ overlay, coordinates, defaultStyles, precision }) => {
    if (!coordinates.length) return [];
    const c = colorOf(overlay, defaultStyles);
    const p = coordinates[0];
    const v = overlay.points[0].value ?? 0;
    return [
      poly(
        [
          { x: p.x, y: p.y },
          { x: p.x + 8, y: p.y - 8 },
          { x: p.x + 8, y: p.y + 8 },
        ],
        { style: 'fill', color: c },
      ),
      badge(p.x + 8, p.y, fmt(v, precision.price), c, 'left', 'middle'),
    ];
  },
};

const note: OverlayTemplate = {
  name: 'note',
  totalStep: 2,
  ...base,
  needDefaultXAxisFigure: false,
  needDefaultYAxisFigure: false,
  createPointFigures: ({ overlay, coordinates }) => {
    if (!coordinates.length) return [];
    const p = coordinates[0];
    const bg = (overlay.extendData?.bg as string) ?? '#fde68a';
    const lines = String(overlay.extendData?.text || 'Note').split('\n');
    const figs: OverlayFigure[] = [
      poly(
        [
          { x: p.x - 7, y: p.y - 7 },
          { x: p.x + 7, y: p.y - 7 },
          { x: p.x + 7, y: p.y + 7 },
          { x: p.x - 7, y: p.y + 7 },
        ],
        { style: 'stroke_fill', color: bg, borderColor: '#b45309', borderSize: 1 },
      ),
    ];
    lines.forEach((t, i) =>
      figs.push(
        text(p.x + 12, p.y - 7 + i * 18, t, {
          color: '#1f2937',
          size: 12,
          backgroundColor: bg,
          paddingLeft: 6,
          paddingRight: 6,
          paddingTop: 3,
          paddingBottom: 3,
          borderRadius: 2,
          style: 'fill',
        }, 'left', 'top'),
      ),
    );
    return figs;
  },
};

// ---------------------------------------------------------------- Measurement

function rangeInfo(overlay: any, precision: { price: number }) {
  const [p1, p2] = overlay.points;
  const dv = (p2.value ?? 0) - (p1.value ?? 0);
  const pct = p1.value ? (dv / p1.value) * 100 : 0;
  const bars = Math.round((p2.dataIndex ?? 0) - (p1.dataIndex ?? 0));
  const dt = (p2.timestamp ?? 0) - (p1.timestamp ?? 0);
  return {
    dv,
    priceText: `${dv >= 0 ? '+' : ''}${fmt(dv, precision.price)} (${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%)`,
    timeText: `${bars} bars, ${fmtDuration(dt)}`,
  };
}

function rangeBox(coordinates: Coordinate[], col: string): OverlayFigure {
  const [a, b] = coordinates;
  return poly(
    [
      { x: a.x, y: a.y },
      { x: b.x, y: a.y },
      { x: b.x, y: b.y },
      { x: a.x, y: b.y },
    ],
    { style: 'fill', color: withAlpha(col, 0.15) },
  );
}

const priceRange: OverlayTemplate = {
  name: 'priceRange',
  totalStep: 3,
  ...base,
  createPointFigures: ({ overlay, coordinates, precision }) => {
    if (coordinates.length < 2) return [];
    const info = rangeInfo(overlay, precision);
    const col = info.dv >= 0 ? POS_UP : POS_DOWN;
    const [a, b] = coordinates;
    const mx = (a.x + b.x) / 2;
    const from = { x: mx, y: a.y };
    const to = { x: mx, y: b.y };
    return [
      rangeBox(coordinates, col),
      line([from, to], { color: col }),
      poly(arrowHead(from, to, 8), { style: 'fill', color: col }),
      badge(mx, b.y + (b.y < a.y ? -14 : 14), info.priceText, col),
    ];
  },
};

const dateRange: OverlayTemplate = {
  name: 'dateRange',
  totalStep: 3,
  ...base,
  createPointFigures: ({ overlay, coordinates, precision }) => {
    if (coordinates.length < 2) return [];
    const info = rangeInfo(overlay, precision);
    const col = '#3b82f6';
    const [a, b] = coordinates;
    const my = (a.y + b.y) / 2;
    const from = { x: a.x, y: my };
    const to = { x: b.x, y: my };
    return [
      rangeBox(coordinates, col),
      line([from, to], { color: col }),
      poly(arrowHead(from, to, 8), { style: 'fill', color: col }),
      badge((a.x + b.x) / 2, Math.max(a.y, b.y) + 14, info.timeText, col),
    ];
  },
};

const datePriceRange: OverlayTemplate = {
  name: 'datePriceRange',
  totalStep: 3,
  ...base,
  createPointFigures: ({ overlay, coordinates, precision }) => {
    if (coordinates.length < 2) return [];
    const info = rangeInfo(overlay, precision);
    const col = info.dv >= 0 ? POS_UP : POS_DOWN;
    const [a, b] = coordinates;
    const mx = (a.x + b.x) / 2;
    const my = (a.y + b.y) / 2;
    return [
      rangeBox(coordinates, col),
      line([{ x: mx, y: a.y }, { x: mx, y: b.y }], { color: col }),
      poly(arrowHead({ x: mx, y: a.y }, { x: mx, y: b.y }, 8), { style: 'fill', color: col }),
      line([{ x: a.x, y: my }, { x: b.x, y: my }], { color: col }),
      poly(arrowHead({ x: a.x, y: my }, { x: b.x, y: my }, 8), { style: 'fill', color: col }),
      badge(mx, Math.max(a.y, b.y) + 14, info.priceText, col),
      badge(mx, Math.max(a.y, b.y) + 34, info.timeText, col),
    ];
  },
};

// ---------------------------------------------------------------- Long / short position

/**
 * points[0] = entry (left edge), points[1] = target, points[2] = stop.
 * Target and stop share the same timestamp (right edge).
 * extendData: { qty, contractValue }
 */
function positionTool(name: 'longPosition' | 'shortPosition'): OverlayTemplate {
  const isLong = name === 'longPosition';
  const syncRight = (points: any[], from: number) => {
    const src = points[from];
    const other = from === 1 ? 2 : 1;
    if (src && points[other] && src.timestamp !== undefined) {
      points[other].timestamp = src.timestamp;
      points[other].dataIndex = src.dataIndex;
    }
  };
  return {
    name,
    totalStep: 4,
    ...base,
    performEventMoveForDrawing: ({ currentStep, points }) => {
      if (currentStep === 3 && points[2] && points[1]) {
        points[2].timestamp = points[1].timestamp;
        points[2].dataIndex = points[1].dataIndex;
      }
    },
    performEventPressedMove: ({ points, performPointIndex }) => {
      if (performPointIndex === 1 || performPointIndex === 2) syncRight(points, performPointIndex);
    },
    createPointFigures: ({ overlay, coordinates, precision }) => {
      if (coordinates.length < 2) return [];
      const entry = overlay.points[0].value ?? 0;
      const target = overlay.points[1]?.value ?? entry;
      const stop = overlay.points[2]?.value ?? entry - (target - entry);
      const left = coordinates[0].x;
      const right = coordinates[1].x === left ? left + 80 : coordinates[1].x;
      const yE = coordinates[0].y;
      const yT = coordinates[1].y;
      const yS = coordinates[2]?.y ?? yE + (yE - yT);
      const qty = Number(overlay.extendData?.qty ?? 1);
      const cv = Number(overlay.extendData?.contractValue ?? 1);
      const dir = isLong ? 1 : -1;
      const reward = (target - entry) * dir;
      const risk = (entry - stop) * dir;
      const rr = risk > 0 ? reward / risk : 0;
      const pnlT = reward * qty * cv;
      const pnlS = -risk * qty * cv;
      const pct = (v: number) => (entry ? ((v - entry) / entry) * 100 : 0);
      const x1 = Math.min(left, right);
      const x2 = Math.max(left, right);
      const box = (y1: number, y2: number, c: string) =>
        poly(
          [
            { x: x1, y: y1 },
            { x: x2, y: y1 },
            { x: x2, y: y2 },
            { x: x1, y: y2 },
          ],
          { style: 'fill', color: withAlpha(c, 0.2) },
        );
      const mx = (x1 + x2) / 2;
      const tLabelY = yT + (yT < yE ? -12 : 12);
      const sLabelY = yS + (yS < yE ? -12 : 12);
      const figs: OverlayFigure[] = [
        box(yE, yT, POS_UP),
        box(yE, yS, POS_DOWN),
        line([{ x: x1, y: yE }, { x: x2, y: yE }], { color: '#94a3b8', size: 1 }),
        badge(mx, tLabelY, `Target ${fmt(target, precision.price)} (${pct(target).toFixed(2)}%)  P&L ${pnlT >= 0 ? '+' : ''}${pnlT.toFixed(2)}`, POS_UP),
        badge(mx, sLabelY, `Stop ${fmt(stop, precision.price)} (${pct(stop).toFixed(2)}%)  P&L ${pnlS.toFixed(2)}`, POS_DOWN),
        badge(mx, yE, `${isLong ? 'Long' : 'Short'} ${fmt(entry, precision.price)} · Qty ${qty} · R:R ${rr.toFixed(2)}`, '#475569'),
      ];
      return figs;
    },
  };
}

// ---------------------------------------------------------------- Patterns

function labelAt(coords: Coordinate[], i: number, t: string, col: string): OverlayFigure {
  const p = coords[i];
  const prev = coords[i - 1];
  const next = coords[i + 1];
  const neighbourY = prev && next ? (prev.y + next.y) / 2 : (prev ?? next)?.y ?? p.y + 1;
  const above = p.y <= neighbourY; // local high -> label above
  return badge(p.x, p.y + (above ? -14 : 14), t, col, 'center', 'middle');
}

const XABCD_NAMES = ['X', 'A', 'B', 'C', 'D'];

const xabcd: OverlayTemplate = {
  name: 'xabcd',
  totalStep: 6,
  ...base,
  createPointFigures: ({ overlay, coordinates, defaultStyles }) => {
    const c = colorOf(overlay, defaultStyles);
    const figs: OverlayFigure[] = [];
    const v = overlay.points.map((p) => p.value ?? 0);
    if (coordinates.length >= 3) figs.push(poly([coordinates[0], coordinates[1], coordinates[2]], { style: 'fill', color: withAlpha(c, 0.12) }, true));
    if (coordinates.length >= 5) figs.push(poly([coordinates[2], coordinates[3], coordinates[4]], { style: 'fill', color: withAlpha(c, 0.12) }, true));
    if (coordinates.length >= 2) figs.push(line(coordinates));
    const dashed = { style: 'dashed', dashedValue: [3, 3], size: 1 };
    const ratio = (i: number, j: number, k: number, l: number) => {
      const d = Math.abs(v[j] - v[i]);
      return d ? (Math.abs(v[l] - v[k]) / d).toFixed(3) : '-';
    };
    const mid = (a: Coordinate, b: Coordinate) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
    if (coordinates.length >= 3) {
      figs.push(line([coordinates[0], coordinates[2]], dashed));
      const m = mid(coordinates[0], coordinates[2]);
      figs.push(badge(m.x, m.y, ratio(0, 1, 1, 2), withAlpha(c, 0.85)));
    }
    if (coordinates.length >= 4) {
      figs.push(line([coordinates[1], coordinates[3]], dashed));
      const m = mid(coordinates[1], coordinates[3]);
      figs.push(badge(m.x, m.y, ratio(1, 2, 2, 3), withAlpha(c, 0.85)));
    }
    if (coordinates.length >= 5) {
      figs.push(line([coordinates[2], coordinates[4]], dashed));
      const m = mid(coordinates[2], coordinates[4]);
      figs.push(badge(m.x, m.y, ratio(2, 3, 3, 4), withAlpha(c, 0.85)));
      figs.push(line([coordinates[0], coordinates[4]], dashed));
      const m2 = mid(coordinates[0], coordinates[4]);
      figs.push(badge(m2.x, m2.y, ratio(0, 1, 1, 4), withAlpha(c, 0.85)));
    }
    coordinates.forEach((_, i) => figs.push(labelAt(coordinates, i, XABCD_NAMES[i], c)));
    return figs;
  },
};

const HS_LABELS: Record<number, string> = { 1: 'Left Shoulder', 3: 'Head', 5: 'Right Shoulder' };

const headShoulders: OverlayTemplate = {
  name: 'headShoulders',
  totalStep: 8,
  ...base,
  createPointFigures: ({ overlay, coordinates, defaultStyles }) => {
    const c = colorOf(overlay, defaultStyles);
    const figs: OverlayFigure[] = [];
    if (coordinates.length >= 2) figs.push(line(coordinates));
    for (const [a, b, d] of [
      [0, 1, 2],
      [2, 3, 4],
      [4, 5, 6],
    ]) {
      if (coordinates.length > d) figs.push(poly([coordinates[a], coordinates[b], coordinates[d]], { style: 'fill', color: withAlpha(c, 0.12) }, true));
    }
    if (coordinates.length >= 5) {
      const n1 = coordinates[2];
      const n2 = coordinates[4];
      const k = n2.x !== n1.x ? (n2.y - n1.y) / (n2.x - n1.x) : 0;
      const x0 = coordinates[0].x;
      const x1 = coordinates[coordinates.length - 1].x;
      figs.push(
        line(
          [
            { x: x0, y: n1.y + k * (x0 - n1.x) },
            { x: Math.max(x1, n2.x), y: n1.y + k * (Math.max(x1, n2.x) - n1.x) },
          ],
          { style: 'dashed', dashedValue: [5, 4], color: '#f59e0b' },
        ),
      );
    }
    coordinates.forEach((_, i) => {
      if (HS_LABELS[i]) figs.push(labelAt(coordinates, i, HS_LABELS[i], c));
    });
    return figs;
  },
};

function elliott(name: string, labels: string[]): OverlayTemplate {
  return {
    name,
    totalStep: labels.length + 1,
    ...base,
    createPointFigures: ({ overlay, coordinates, defaultStyles }) => {
      const c = colorOf(overlay, defaultStyles);
      const figs: OverlayFigure[] = [];
      if (coordinates.length >= 2) figs.push(line(coordinates));
      coordinates.forEach((_, i) => figs.push(labelAt(coordinates, i, labels[i], c)));
      return figs;
    },
  };
}

// ---------------------------------------------------------------- AI signals (read-only, not saved as drawings)

const AI_COLOR = '#38bdf8';

/** Arrow below (long) / above (short) the signal candle. Point value = candle low (long) or high (short). */
const aiSignal: OverlayTemplate = {
  name: 'aiSignal',
  totalStep: 2,
  needDefaultPointFigure: false,
  needDefaultXAxisFigure: false,
  needDefaultYAxisFigure: false,
  createPointFigures: ({ overlay, coordinates }) => {
    if (!coordinates.length) return [];
    const { x, y } = coordinates[0];
    const long = overlay.extendData?.side === 'long';
    const col = long ? POS_UP : POS_DOWN;
    const dir = long ? 1 : -1; // long: draw below the low
    const tip = y + dir * 6;
    const base = tip + dir * 9;
    return [
      poly([{ x, y: tip }, { x: x - 6, y: base }, { x: x + 6, y: base }], { style: 'fill', color: col }, true),
      badge(x, base + dir * 4, String(overlay.extendData?.label ?? ''), col, 'center', long ? 'top' : 'bottom', '#ffffff', true),
    ];
  },
};

/** Entry / stop / target lines for an open AI signal, from the signal candle to the right edge. */
const aiSignalLevels: OverlayTemplate = {
  name: 'aiSignalLevels',
  totalStep: 2,
  needDefaultPointFigure: false,
  needDefaultXAxisFigure: false,
  needDefaultYAxisFigure: false,
  createPointFigures: ({ overlay, coordinates, bounding, yAxis, precision }) => {
    if (!coordinates.length || !yAxis) return [];
    const { entry, stop, target } = overlay.extendData ?? {};
    const x0 = Math.max(0, coordinates[0].x);
    const right = bounding.width;
    const yE = yAxis.convertToPixel(entry);
    const yS = yAxis.convertToPixel(stop);
    const yT = yAxis.convertToPixel(target);
    const zone = (y1: number, y2: number, c: string) =>
      poly([{ x: x0, y: y1 }, { x: right, y: y1 }, { x: right, y: y2 }, { x: x0, y: y2 }], { style: 'fill', color: withAlpha(c, 0.08) }, true);
    const lvl = (y: number, c: string, label: string, v: number) => [
      line([{ x: x0, y }, { x: right, y }], { color: c, size: 1, style: 'dashed', dashedValue: [4, 3] }, true),
      text(right - 6, y - 2, `AI ${label} ${fmt(v, precision.price)}`, { color: c, size: 11 }, 'right', 'bottom', true),
    ];
    return [
      zone(yE, yT, POS_UP),
      zone(yE, yS, POS_DOWN),
      ...lvl(yE, AI_COLOR, 'entry', entry),
      ...lvl(yS, POS_DOWN, 'SL', stop),
      ...lvl(yT, POS_UP, 'TP', target),
    ];
  },
};

/** Full-width labelled level for paper-trading positions and pending orders. */
const paperLine: OverlayTemplate = {
  name: 'paperLine',
  totalStep: 2,
  needDefaultPointFigure: false,
  needDefaultXAxisFigure: false,
  needDefaultYAxisFigure: false,
  createPointFigures: ({ overlay, bounding, yAxis }) => {
    if (!yAxis) return [];
    const { price, color, label } = overlay.extendData ?? {};
    const y = yAxis.convertToPixel(price);
    return [
      line([{ x: 0, y }, { x: bounding.width, y }], { color, size: 1, style: 'dashed', dashedValue: [2, 3] }, true),
      badge(8, y, label, color, 'left', 'middle', '#000000', true),
    ];
  },
};

const LEVEL_COLORS: Record<string, string> = { support: '#22c55e', resistance: '#ef4444', pivot: '#eab308' };

/** Hourly AI key level: full-width line (thicker = stronger) labelled at the right edge. */
const aiLevel: OverlayTemplate = {
  name: 'aiLevel',
  totalStep: 2,
  needDefaultPointFigure: false,
  needDefaultXAxisFigure: false,
  needDefaultYAxisFigure: false,
  createPointFigures: ({ overlay, bounding, yAxis, precision }) => {
    if (!yAxis) return [];
    const { price, type, strength, label } = overlay.extendData ?? {};
    const y = yAxis.convertToPixel(price);
    const color = LEVEL_COLORS[type] ?? '#eab308';
    return [
      line([{ x: 0, y }, { x: bounding.width, y }], { color: withAlpha(color, strength >= 3 ? 0.95 : strength === 2 ? 0.75 : 0.5), size: strength >= 3 ? 2 : 1 }, true),
      text(bounding.width - 6, y - 2, `${label}  ${fmt(price, precision.price)}`, { color, size: 11 }, 'right', 'bottom', true),
    ];
  },
};

// ---------------------------------------------------------------- Smart Money Concepts (automatic, read-only)

const SMC_BULL = '#14b8a6';
const SMC_BEAR = '#f97316';

/** Order block / fair value gap: a box from its candle to the right edge. */
const smcZone: OverlayTemplate = {
  name: 'smcZone',
  totalStep: 3,
  needDefaultPointFigure: false,
  needDefaultXAxisFigure: false,
  needDefaultYAxisFigure: false,
  createPointFigures: ({ overlay, coordinates, bounding }) => {
    if (coordinates.length < 2) return [];
    const { kind, bull, label } = overlay.extendData ?? {};
    const color = bull ? SMC_BULL : SMC_BEAR;
    const x0 = Math.max(0, coordinates[0].x);
    const yTop = coordinates[0].y;
    const yBottom = coordinates[1].y;
    const block = kind === 'orderBlock';
    const corners = [{ x: x0, y: yTop }, { x: bounding.width, y: yTop }, { x: bounding.width, y: yBottom }, { x: x0, y: yBottom }];
    return [
      poly(corners, { style: 'fill', color: withAlpha(color, block ? 0.16 : 0.09) }, true),
      line([corners[0], corners[1]], { color: withAlpha(color, block ? 0.7 : 0.35), size: 1, style: block ? 'solid' : 'dashed', dashedValue: [3, 3] }, true),
      line([corners[3], corners[2]], { color: withAlpha(color, block ? 0.7 : 0.35), size: 1, style: block ? 'solid' : 'dashed', dashedValue: [3, 3] }, true),
      text(x0 + 4, (yTop + yBottom) / 2, label, { color, size: 10 }, 'left', 'middle', true),
    ];
  },
};

/** BOS / CHoCH, liquidity and range lines between two candles. */
const smcLine: OverlayTemplate = {
  name: 'smcLine',
  totalStep: 3,
  needDefaultPointFigure: false,
  needDefaultXAxisFigure: false,
  needDefaultYAxisFigure: false,
  createPointFigures: ({ overlay, coordinates }) => {
    if (coordinates.length < 2) return [];
    const { kind, bull, label } = overlay.extendData ?? {};
    const color = kind === 'equilibrium' ? '#94a3b8' : kind === 'liquidity' ? '#c084fc' : bull ? SMC_BULL : SMC_BEAR;
    const [a, b] = coordinates;
    const dashed = kind !== 'structure';
    const atEnd = kind !== 'structure';
    return [
      line([a, b], { color, size: 1, style: dashed ? 'dashed' : 'solid', dashedValue: [5, 4] }, true),
      text(atEnd ? b.x : (a.x + b.x) / 2, a.y - 2, label, { color, size: 10, weight: 'bold' }, atEnd ? 'right' : 'center', 'bottom', true),
    ];
  },
};

let registered = false;
export function registerOverlays() {
  if (registered) return;
  registered = true;
  [
    fibRetracement,
    fibExtension,
    fibTimeZones,
    fibFan,
    rectangle,
    ellipse,
    triangle,
    pathDraft,
    path,
    brush,
    textLabel,
    callout,
    arrow,
    priceLabel,
    note,
    priceRange,
    dateRange,
    datePriceRange,
    positionTool('longPosition'),
    positionTool('shortPosition'),
    xabcd,
    headShoulders,
    elliott('elliottImpulse', ['(0)', '(1)', '(2)', '(3)', '(4)', '(5)']),
    elliott('elliottCorrection', ['(0)', '(A)', '(B)', '(C)']),
    aiSignal,
    aiSignalLevels,
    paperLine,
    aiLevel,
    smcZone,
    smcLine,
  ].forEach((t) => registerOverlay(t));
}
