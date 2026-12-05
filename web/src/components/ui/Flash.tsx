import { useEffect, useRef, useState, type ReactNode } from 'react';

/**
 * Display-only wrapper that briefly flashes green / red when `value` goes up / down.
 * It renders the same children; only a CSS animation class is added.
 */
export function Flash({ value, className = '', children }: { value: number | null | undefined; className?: string; children: ReactNode }) {
  const prev = useRef(value);
  const [tick, setTick] = useState<{ n: number; dir: 'up' | 'down' | null }>({ n: 0, dir: null });
  useEffect(() => {
    const p = prev.current;
    prev.current = value;
    if (p == null || value == null || p === value) return;
    setTick((t) => ({ n: t.n + 1, dir: value > p ? 'up' : 'down' }));
  }, [value]);
  // remounting via key restarts the CSS animation on every change
  return (
    <span key={tick.n} className={`${className} ${tick.dir ? `fx-flash-${tick.dir}` : ''}`}>
      {children}
    </span>
  );
}
