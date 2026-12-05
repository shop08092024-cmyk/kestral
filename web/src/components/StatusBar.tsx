import { useEffect, useState } from 'react';

const format = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Kolkata',
  weekday: 'short',
  day: '2-digit',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
});

/** Live Indian Standard Time clock. */
function IstClock() {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    let timer: number;
    // re-aligned to the second boundary each tick so it never drifts or skips
    const tick = () => {
      setNow(Date.now());
      timer = window.setTimeout(tick, 1000 - (Date.now() % 1000) + 5);
    };
    tick();
    return () => clearTimeout(timer);
  }, []);
  const p = Object.fromEntries(format.formatToParts(now).map((x) => [x.type, x.value]));
  return (
    <span className="num flex items-center gap-2" title="Indian Standard Time (from this computer's clock)">
      <span className="text-muted">
        {p.weekday}, {p.day} {p.month} {p.year}
      </span>
      <span className="font-mono text-[13px] font-semibold text-fg">
        {p.hour}
        <span className="fx-blink">:</span>
        {p.minute}
        <span className="fx-blink">:</span>
        <span key={p.second} className="fx-tick">
          {p.second}
        </span>
      </span>
      <span className="text-[11px] font-semibold text-accent">IST</span>
    </span>
  );
}

export function StatusBar() {
  return (
    <footer className="flex h-6 shrink-0 items-center justify-end border-t border-line bg-panel px-3 text-[12px]">
      <IstClock />
    </footer>
  );
}
