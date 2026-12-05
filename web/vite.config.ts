import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

const BACKEND = process.env.BACKEND_URL ?? 'http://localhost:4000';

/**
 * klinecharts 9.x swallows a second click that lands within 500ms of the first
 * when it is NOT a double-click (> 5px away). While drawing, fast clicks would
 * silently lose points. Treat such a click as a normal click instead.
 */
function klinechartsClickFix(): Plugin {
  const needle = `if (manhattanDistance < 5 /* ManhattanDistance.DoubleClick */ && !this._cancelClick) {
                this._processEvent(compatEvent, this._handler.mouseDoubleClickEvent);
            }
            this._resetClickTimeout();`;
  // A far "second" click is a normal click that opens a new double-click window anchored at itself.
  const replacement = `if (manhattanDistance < 5 /* ManhattanDistance.DoubleClick */) {
                if (!this._cancelClick) this._processEvent(compatEvent, this._handler.mouseDoubleClickEvent);
                this._resetClickTimeout();
            }
            else {
                if (!this._cancelClick) this._processEvent(compatEvent, this._handler.mouseClickEvent);
                this._resetClickTimeout();
                this._clickCount = 1;
                this._clickTimeoutId = setTimeout(this._resetClickTimeout.bind(this), 500);
                this._clickCoordinate = this._getCoordinate(mouseUpEvent);
            }`;
  // TradingView-style free drag: klinecharts only pans vertically after the price axis
  // was scaled by hand. Unlock it as soon as a drag on the price pane moves vertically.
  const panNeedle = 'if (this._prevYAxisRange !== null && !yAxis.getAutoCalcTickFlag() && yAxis.getScrollZoomEnabled()) {';
  const panReplacement = `if (yAxis.getAutoCalcTickFlag() && yAxis.isInCandle() && Math.abs(event_3.y - this._startScrollCoordinate.y) > 3) {
                            yAxis.setAutoCalcTickFlag(false);
                        }
                        ${panNeedle}`;
  return {
    name: 'klinecharts-click-fix',
    enforce: 'pre',
    transform(code, id) {
      if (!id.replace(/\\/g, '/').includes('/klinecharts/dist/')) return null;
      if (!code.includes(needle) && !code.includes(panNeedle)) return null;
      if (!code.includes(needle)) this.warn('klinecharts click fix: pattern not found (library version changed?)');
      if (!code.includes(panNeedle)) this.warn('klinecharts free-drag fix: pattern not found (library version changed?)');
      return { code: code.replace(needle, replacement).replace(panNeedle, panReplacement), map: null };
    },
  };
}

export default defineConfig({
  plugins: [klinechartsClickFix(), react()],
  // served as plain ESM (not pre-bundled) so the transform above applies in dev
  optimizeDeps: { exclude: ['klinecharts'] },
  server: {
    port: 5173,
    proxy: {
      '/api': { target: BACKEND, changeOrigin: true },
      '/ws': { target: BACKEND.replace(/^http/, 'ws'), ws: true },
    },
  },
  build: { chunkSizeWarningLimit: 1500 },
});
