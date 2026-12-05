import { useApp } from '../store/app';

const STYLE = {
  info: 'border-line',
  success: 'border-up/60',
  error: 'border-down/70',
  alert: 'border-accent',
};

export function Toasts() {
  const toasts = useApp((s) => s.toasts);
  return (
    <div className="pointer-events-none fixed bottom-4 left-1/2 z-[60] flex -translate-x-1/2 flex-col items-center gap-2">
      {toasts.map((t) => (
        <div key={t.id} className={`card fx-toast fx-toast-${t.kind} pointer-events-auto max-w-md border-l-4 px-4 py-2.5 text-[13px] shadow-xl ${STYLE[t.kind]}`}>
          {t.kind === 'alert' && <span className="mr-1">🔔</span>}
          {t.text}
        </div>
      ))}
    </div>
  );
}
