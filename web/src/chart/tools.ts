/** Drawing tool catalog for the left toolbar. `overlay` = klinecharts overlay name. */
export interface ToolDef {
  id: string;
  overlay: string;
  label: string;
  /** SVG path data, 24x24 viewBox, stroke-based */
  icon: string;
  hint?: string;
  /** asks for text right after placing */
  needsText?: boolean;
  /** can be used for drawing-based alerts */
  alertable?: boolean;
}

export interface ToolGroup {
  id: string;
  label: string;
  tools: ToolDef[];
}

export const TOOL_GROUPS: ToolGroup[] = [
  {
    id: 'lines',
    label: 'Lines',
    tools: [
      { id: 'trend', overlay: 'segment', label: 'Trend line', icon: 'M4 19 L20 5 M4 19 m-2 0 a2 2 0 1 0 4 0 a2 2 0 1 0 -4 0 M20 5 m-2 0 a2 2 0 1 0 4 0 a2 2 0 1 0 -4 0', alertable: true },
      { id: 'ray', overlay: 'rayLine', label: 'Ray', icon: 'M5 18 L22 4 M5 18 m-2 0 a2 2 0 1 0 4 0 a2 2 0 1 0 -4 0', alertable: true },
      { id: 'extended', overlay: 'straightLine', label: 'Extended line', icon: 'M2 21 L22 3 M8 15.6 m-2 0 a2 2 0 1 0 4 0 a2 2 0 1 0 -4 0 M16 8.4 m-2 0 a2 2 0 1 0 4 0 a2 2 0 1 0 -4 0', alertable: true },
      { id: 'hline', overlay: 'horizontalStraightLine', label: 'Horizontal line', icon: 'M2 12 L22 12 M12 12 m-2 0 a2 2 0 1 0 4 0 a2 2 0 1 0 -4 0', alertable: true },
      { id: 'hray', overlay: 'horizontalRayLine', label: 'Horizontal ray', icon: 'M6 12 L22 12 M6 12 m-2 0 a2 2 0 1 0 4 0 a2 2 0 1 0 -4 0', alertable: true, hint: 'Click the start point, then the direction' },
      { id: 'vline', overlay: 'verticalStraightLine', label: 'Vertical line', icon: 'M12 2 L12 22 M12 12 m-2 0 a2 2 0 1 0 4 0 a2 2 0 1 0 -4 0' },
      { id: 'channel', overlay: 'parallelStraightLine', label: 'Parallel channel', icon: 'M2 16 L18 4 M6 20 L22 8', hint: 'Click 2 points for the base line, then a 3rd for the channel width' },
      { id: 'priceline', overlay: 'priceLine', label: 'Price line', icon: 'M4 12 L22 12 M4 8 L4 16', alertable: true },
    ],
  },
  {
    id: 'fib',
    label: 'Fibonacci',
    tools: [
      { id: 'fibret', overlay: 'fibRetracement', label: 'Fib retracement', icon: 'M3 4 L21 4 M3 9 L21 9 M3 14 L21 14 M3 20 L21 20 M5 20 L19 4' },
      { id: 'fibext', overlay: 'fibExtension', label: 'Trend-based fib extension', icon: 'M3 20 L9 8 L14 15 M12 4 L22 4 M12 9 L22 9 M12 14 L22 14', hint: 'Click A, B, then C' },
      { id: 'fibtime', overlay: 'fibTimeZones', label: 'Fib time zones', icon: 'M3 3 L3 21 M6 3 L6 21 M10 3 L10 21 M15 3 L15 21 M22 3 L22 21' },
      { id: 'fibfan', overlay: 'fibFan', label: 'Fib fan', icon: 'M3 21 L21 3 M3 21 L21 9 M3 21 L21 15 M3 21 L21 20' },
    ],
  },
  {
    id: 'shapes',
    label: 'Shapes',
    tools: [
      { id: 'rect', overlay: 'rectangle', label: 'Rectangle', icon: 'M4 6 L20 6 L20 18 L4 18 Z' },
      { id: 'ellipse', overlay: 'ellipse', label: 'Circle / ellipse', icon: 'M12 5 C17 5 21 8 21 12 C21 16 17 19 12 19 C7 19 3 16 3 12 C3 8 7 5 12 5 Z' },
      { id: 'triangle', overlay: 'triangle', label: 'Triangle', icon: 'M12 4 L21 20 L3 20 Z' },
      { id: 'path', overlay: 'pathDraft', label: 'Path (polyline)', icon: 'M3 18 L8 8 L13 14 L21 5', hint: 'Click to add points, double-click to finish' },
      { id: 'brush', overlay: 'brush', label: 'Brush', icon: 'M3 17 C6 10 9 20 12 13 C15 6 18 14 21 8', hint: 'Press and drag to draw freehand' },
    ],
  },
  {
    id: 'annotations',
    label: 'Annotations',
    tools: [
      { id: 'text', overlay: 'textLabel', label: 'Text', icon: 'M5 5 L19 5 M12 5 L12 20', needsText: true },
      { id: 'callout', overlay: 'callout', label: 'Callout', icon: 'M4 4 L20 4 L20 14 L11 14 L6 20 L7 14 L4 14 Z', needsText: true, hint: 'Click the anchor, then where the label goes' },
      { id: 'arrow', overlay: 'arrow', label: 'Arrow', icon: 'M4 20 L20 4 M20 4 L12 5 M20 4 L19 12' },
      { id: 'pricelabel', overlay: 'priceLabel', label: 'Price label', icon: 'M3 12 L8 7 L21 7 L21 17 L8 17 Z' },
      { id: 'note', overlay: 'note', label: 'Note', icon: 'M5 4 L19 4 L19 15 L14 20 L5 20 Z M14 20 L14 15 L19 15', needsText: true },
    ],
  },
  {
    id: 'measure',
    label: 'Measure',
    tools: [
      { id: 'pricerange', overlay: 'priceRange', label: 'Price range', icon: 'M12 3 L12 21 M8 7 L12 3 L16 7 M6 3 L18 3 M6 21 L18 21' },
      { id: 'daterange', overlay: 'dateRange', label: 'Date range', icon: 'M3 12 L21 12 M17 8 L21 12 L17 16 M3 6 L3 18 M21 6 L21 18' },
      { id: 'datepricerange', overlay: 'datePriceRange', label: 'Date & price range', icon: 'M4 4 L20 4 L20 20 L4 20 Z M12 4 L12 20 M4 12 L20 12' },
      { id: 'long', overlay: 'longPosition', label: 'Long position', icon: 'M4 4 L20 4 L20 12 L4 12 Z M4 12 L20 12 L20 18 L4 18 Z', hint: 'Click entry, then target, then stop' },
      { id: 'short', overlay: 'shortPosition', label: 'Short position', icon: 'M4 6 L20 6 L20 12 L4 12 Z M4 12 L20 12 L20 20 L4 20 Z', hint: 'Click entry, then target, then stop' },
    ],
  },
  {
    id: 'patterns',
    label: 'Patterns',
    tools: [
      { id: 'xabcd', overlay: 'xabcd', label: 'XABCD pattern', icon: 'M2 18 L7 6 L11 14 L16 4 L22 16', hint: 'Click X, A, B, C, D' },
      { id: 'hs', overlay: 'headShoulders', label: 'Head & shoulders', icon: 'M2 18 L5 10 L8 15 L12 4 L16 15 L19 10 L22 18', hint: 'Click 7 points: start, L-shoulder, neck, head, neck, R-shoulder, end' },
      { id: 'elliott', overlay: 'elliottImpulse', label: 'Elliott impulse (12345)', icon: 'M2 20 L6 10 L9 14 L15 3 L18 9 L22 4', hint: 'Click 6 points: 0-5' },
      { id: 'elliottabc', overlay: 'elliottCorrection', label: 'Elliott correction (ABC)', icon: 'M2 5 L8 16 L13 9 L21 20', hint: 'Click 4 points: 0, A, B, C' },
    ],
  },
];

export const ALL_TOOLS: ToolDef[] = TOOL_GROUPS.flatMap((g) => g.tools);

export function toolByOverlay(overlay: string): ToolDef | undefined {
  if (overlay === 'path') return ALL_TOOLS.find((t) => t.id === 'path');
  return ALL_TOOLS.find((t) => t.overlay === overlay);
}

/** Overlays that are infinite/horizontal lines usable for drawing alerts. */
export const ALERTABLE_OVERLAYS = new Set(ALL_TOOLS.filter((t) => t.alertable).map((t) => t.overlay));
