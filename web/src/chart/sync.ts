type Listener = (source: number, timestamp: number | null, price: number | null, symbol: string) => void;

/** Tiny event bus used to mirror the crosshair across charts in a multi-chart layout. */
const listeners = new Set<Listener>();

export const crosshairBus = {
  emit(source: number, timestamp: number | null, price: number | null, symbol: string) {
    listeners.forEach((l) => l(source, timestamp, price, symbol));
  },
  on(l: Listener) {
    listeners.add(l);
    return () => listeners.delete(l);
  },
};
