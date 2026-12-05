import type { DeepPartial, Styles } from 'klinecharts';

export const UP = '#10b981';
export const DOWN = '#f43f5e';
export const ACCENT = '#f59e0b';
export const DRAW_COLOR = '#38bdf8';

interface Palette {
  bg: string;
  grid: string;
  text: string;
  axis: string;
  crossBg: string;
  tooltipBg: string;
}

// pure black dark theme
const DARK: Palette = { bg: '#000000', grid: '#121212', text: '#8a8a8a', axis: '#222222', crossBg: '#2a2a2a', tooltipBg: 'rgba(0,0,0,0.85)' };
const LIGHT: Palette = { bg: '#ffffff', grid: '#eef0f4', text: '#5d6678', axis: '#d6dae2', crossBg: '#4b5568', tooltipBg: 'rgba(255,255,255,0.9)' };

export function chartStyles(theme: 'dark' | 'light'): DeepPartial<Styles> {
  const p = theme === 'dark' ? DARK : LIGHT;
  return {
    grid: {
      horizontal: { color: p.grid },
      vertical: { color: p.grid },
    },
    candle: {
      bar: {
        upColor: UP,
        downColor: DOWN,
        noChangeColor: p.text,
        upBorderColor: UP,
        downBorderColor: DOWN,
        noChangeBorderColor: p.text,
        upWickColor: UP,
        downWickColor: DOWN,
        noChangeWickColor: p.text,
      },
      priceMark: {
        high: { color: p.text },
        low: { color: p.text },
        last: { upColor: UP, downColor: DOWN, noChangeColor: p.text, line: { show: true } },
      },
      tooltip: {
        text: { color: p.text, size: 11 },
      },
    },
    indicator: {
      tooltip: { text: { color: p.text, size: 11 } },
      ohlc: { upColor: UP, downColor: DOWN },
      bars: [{ upColor: 'rgba(16,185,129,0.55)', downColor: 'rgba(244,63,94,0.55)', noChangeColor: p.text }],
    },
    xAxis: {
      axisLine: { color: p.axis },
      tickLine: { color: p.axis },
      tickText: { color: p.text, size: 11 },
    },
    yAxis: {
      axisLine: { color: p.axis },
      tickLine: { color: p.axis },
      tickText: { color: p.text, size: 11 },
    },
    separator: { color: p.axis, activeBackgroundColor: 'rgba(245,158,11,0.25)' },
    crosshair: {
      horizontal: {
        line: { color: p.text, dashedValue: [4, 3] },
        text: { backgroundColor: p.crossBg, borderColor: p.crossBg, color: '#fff' },
      },
      vertical: {
        line: { color: p.text, dashedValue: [4, 3] },
        text: { backgroundColor: p.crossBg, borderColor: p.crossBg, color: '#fff' },
      },
    },
    overlay: {
      line: { color: DRAW_COLOR, size: 1.5 },
      point: {
        color: DRAW_COLOR,
        borderColor: 'rgba(56,189,248,0.35)',
        activeColor: DRAW_COLOR,
        activeBorderColor: 'rgba(56,189,248,0.35)',
        radius: 4,
        activeRadius: 5,
      },
      polygon: { color: 'rgba(56,189,248,0.12)', borderColor: DRAW_COLOR },
      rect: { color: 'rgba(56,189,248,0.12)', borderColor: DRAW_COLOR },
      circle: { color: 'rgba(56,189,248,0.12)', borderColor: DRAW_COLOR },
      text: { color: theme === 'dark' ? '#e2e6ee' : '#161b26', size: 12, backgroundColor: 'transparent', borderSize: 0 },
      rectText: { color: '#fff', backgroundColor: DRAW_COLOR, borderColor: DRAW_COLOR },
    },
  };
}

export function chartBackground(theme: 'dark' | 'light') {
  return theme === 'dark' ? DARK.bg : LIGHT.bg;
}
