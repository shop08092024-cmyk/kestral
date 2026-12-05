const PATHS: Record<string, string> = {
  search: 'M11 4 a7 7 0 1 0 0.01 0 Z M16.5 16.5 L21 21',
  settings:
    'M12 9 a3 3 0 1 0 0.01 0 Z M19.4 15 a1.7 1.7 0 0 0 .3 1.8 l.1.1 a2 2 0 1 1-2.8 2.8 l-.1-.1 a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5 V21 a2 2 0 1 1-4 0 v-.1 a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3 l-.1.1 a2 2 0 1 1-2.8-2.8 l.1-.1 a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1 H3 a2 2 0 1 1 0-4 h.1 a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8 l-.1-.1 a2 2 0 1 1 2.8-2.8 l.1.1 a1.7 1.7 0 0 0 1.8.3 H9 a1.7 1.7 0 0 0 1-1.5 V3 a2 2 0 1 1 4 0 v.1 a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3 l.1-.1 a2 2 0 1 1 2.8 2.8 l-.1.1 a1.7 1.7 0 0 0-.3 1.8 V9 a1.7 1.7 0 0 0 1.5 1 H21 a2 2 0 1 1 0 4 h-.1 a1.7 1.7 0 0 0-1.5 1 Z',
  sun: 'M12 8 a4 4 0 1 0 0.01 0 Z M12 2 v2 M12 20 v2 M4.9 4.9 l1.4 1.4 M17.7 17.7 l1.4 1.4 M2 12 h2 M20 12 h2 M4.9 19.1 l1.4-1.4 M17.7 6.3 l1.4-1.4',
  moon: 'M21 12.8 A9 9 0 1 1 11.2 3 a7 7 0 0 0 9.8 9.8 Z',
  plus: 'M12 5 v14 M5 12 h14',
  x: 'M6 6 L18 18 M18 6 L6 18',
  trash: 'M4 7 h16 M10 11 v6 M14 11 v6 M6 7 l1 13 h10 l1-13 M9 7 V4 h6 v3',
  lock: 'M6 11 h12 v10 H6 Z M8 11 V7 a4 4 0 0 1 8 0 v4',
  unlock: 'M6 11 h12 v10 H6 Z M8 11 V7 a4 4 0 0 1 7.5-2',
  eye: 'M2 12 C5 6 19 6 22 12 C19 18 5 18 2 12 Z M12 9 a3 3 0 1 0 0.01 0 Z',
  eyeOff: 'M2 12 C5 6 19 6 22 12 C19 18 5 18 2 12 Z M4 4 L20 20',
  copy: 'M8 8 h12 v12 H8 Z M4 16 V4 h12',
  undo: 'M9 14 L4 9 L9 4 M4 9 h10 a6 6 0 0 1 0 12 h-3',
  redo: 'M15 14 L20 9 L15 4 M20 9 H10 a6 6 0 0 0 0 12 h3',
  magnet: 'M6 3 v8 a6 6 0 0 0 12 0 V3 h-4 v8 a2 2 0 0 1-4 0 V3 Z M6 7 h4 M14 7 h4',
  cursor: 'M5 3 L19 12 L12 13 L9 20 Z',
  cross: 'M12 3 v18 M3 12 h18',
  indicator: 'M3 17 L9 11 L13 15 L21 7 M17 7 h4 v4',
  bell: 'M6 16 V11 a6 6 0 0 1 12 0 v5 l2 2 H4 Z M10 20 a2 2 0 0 0 4 0',
  wallet: 'M3 7 h16 a2 2 0 0 1 2 2 v9 a2 2 0 0 1-2 2 H3 Z M3 7 l13-4 v4 M16 13 h2',
  list: 'M8 6 h13 M8 12 h13 M8 18 h13 M3 6 h1 M3 12 h1 M3 18 h1',
  layers: 'M12 3 L21 8 L12 13 L3 8 Z M3 13 L12 18 L21 13',
  star: 'M12 3 l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1L3.2 9.5l6.1-.9Z',
  starFill: 'M12 3 l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1L3.2 9.5l6.1-.9Z',
  fit: 'M4 9 V4 h5 M15 4 h5 v5 M20 15 v5 h-5 M9 20 H4 v-5',
  zoomIn: 'M11 4 a7 7 0 1 0 0.01 0 Z M16.5 16.5 L21 21 M8 11 h6 M11 8 v6',
  zoomOut: 'M11 4 a7 7 0 1 0 0.01 0 Z M16.5 16.5 L21 21 M8 11 h6',
  layout1: 'M3 4 h18 v16 H3 Z',
  layout2h: 'M3 4 h18 v16 H3 Z M12 4 v16',
  layout2v: 'M3 4 h18 v16 H3 Z M3 12 h18',
  layout4: 'M3 4 h18 v16 H3 Z M12 4 v16 M3 12 h18',
  link: 'M10 14 a4 4 0 0 0 5.7 0 l3-3 a4 4 0 0 0-5.7-5.7 l-1 1 M14 10 a4 4 0 0 0-5.7 0 l-3 3 a4 4 0 0 0 5.7 5.7 l1-1',
  chevronDown: 'M6 9 l6 6 6-6',
  chevronRight: 'M9 6 l6 6-6 6',
  panelRight: 'M3 4 h18 v16 H3 Z M15 4 v16',
  edit: 'M4 20 h4 L19 9 l-4-4 L4 16 Z M14 6 l4 4',
  code: 'M8 7 L3 12 L8 17 M16 7 L21 12 L16 17',
  camera: 'M4 7 h4 l2-3 h4 l2 3 h4 v12 H4 Z M12 10 a3 3 0 1 0 0.01 0 Z',
  keyboard: 'M3 6 h18 v12 H3 Z M7 10 h.01 M11 10 h.01 M15 10 h.01 M7 14 h10',
  alertTriangle: 'M12 3 L22 20 H2 Z M12 10 v4 M12 17 h.01',
  check: 'M5 12 l5 5 L20 7',
  sparkle: 'M12 3 l1.8 5.2 L19 10 l-5.2 1.8 L12 17 l-1.8-5.2 L5 10 l5.2-1.8 Z M19 15 l.8 2.2 L22 18 l-2.2.8 L19 21 l-.8-2.2 L16 18 l2.2-.8 Z',
  flask: 'M9 3 h6 M10 3 v6 L4 19 a1.5 1.5 0 0 0 1.3 2 h13.4 a1.5 1.5 0 0 0 1.3-2 L14 9 V3 M7 15 h10',
  refresh: 'M20 11 a8 8 0 1 0-2.3 5.7 M20 5 v6 h-6',
};

export function Icon({ name, size = 18, className = '', fill = false }: { name: string; size?: number; className?: string; fill?: boolean }) {
  const d = PATHS[name] ?? name;
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill={fill || name === 'starFill' ? 'currentColor' : 'none'}
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden
    >
      <path d={d} />
    </svg>
  );
}
