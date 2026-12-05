import { toolByOverlay } from '../chart/tools';
import { controllers, useApp } from '../store/app';
import type { DrawingData } from '../types';
import { Icon } from './ui/Icon';

/** one shared empty list: a selector must not return a new array each call (infinite re-render) */
const NONE: DrawingData[] = [];

export function ObjectTree() {
  const active = useApp((s) => s.layout.active);
  const cfg = useApp((s) => s.layout.charts[active]);
  const list = useApp((s) => s.drawings[active] ?? NONE);
  const selected = useApp((s) => s.selected);
  const c = controllers.get(active);

  return (
    <div className="flex h-full flex-col">
      <div className="px-3 py-2 text-[12px] font-semibold uppercase tracking-wide text-muted">
        Drawings · {cfg.symbol} {cfg.tf}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {list.map((d) => {
          const t = toolByOverlay(d.name);
          const isSel = selected?.id === d.id;
          return (
            <div
              key={d.id}
              className={`flex items-center gap-2 px-3 py-1.5 text-[12px] hover:bg-panel2 ${isSel ? 'bg-panel2' : ''} ${d.visible === false ? 'opacity-50' : ''}`}
              onClick={() => c?.selectDrawing(d.id)}
            >
              <span className="text-muted" style={{ color: d.extendData?._style?.color }}>
                <Icon name={t?.icon ?? 'edit'} size={15} />
              </span>
              <span className="flex-1 truncate">
                {t?.label ?? d.name}
                {d.extendData?.text ? <span className="text-muted"> — {String(d.extendData.text).slice(0, 24)}</span> : null}
              </span>
              <button className="text-muted hover:text-fg" title={d.visible === false ? 'Show' : 'Hide'} onClick={(e) => (e.stopPropagation(), c?.updateDrawing(d.id, { visible: d.visible === false }))}>
                <Icon name={d.visible === false ? 'eyeOff' : 'eye'} size={14} />
              </button>
              <button className="text-muted hover:text-fg" title={d.lock ? 'Unlock' : 'Lock'} onClick={(e) => (e.stopPropagation(), c?.updateDrawing(d.id, { lock: !d.lock }))}>
                <Icon name={d.lock ? 'lock' : 'unlock'} size={14} />
              </button>
              <button className="text-muted hover:text-down" title="Delete" onClick={(e) => (e.stopPropagation(), c?.removeDrawing(d.id))}>
                <Icon name="trash" size={14} />
              </button>
            </div>
          );
        })}
        {!list.length && <div className="p-4 text-center text-[12px] text-muted">No drawings on this chart. Pick a tool from the left toolbar.</div>}
      </div>
      <p className="border-t border-line p-3 text-[11px] text-muted">Drawings are saved per symbol + timeframe and restored automatically.</p>
    </div>
  );
}
