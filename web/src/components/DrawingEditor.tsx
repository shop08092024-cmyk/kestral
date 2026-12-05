import { useEffect, useState } from 'react';
import { ALERTABLE_OVERLAYS, toolByOverlay } from '../chart/tools';
import { controllers, useApp } from '../store/app';
import type { DrawingData } from '../types';
import { Icon } from './ui/Icon';
import { Modal } from './ui/Modal';

export const SWATCHES = ['#38bdf8', '#f59e0b', '#10b981', '#f43f5e', '#a78bfa', '#f472b6', '#e2e8f0', '#64748b', '#facc15', '#22d3ee'];

const TEXT_TOOLS = new Set(['textLabel', 'callout', 'note']);

/** Derive the alert definition for a line-type drawing. */
export function alertFromDrawing(d: DrawingData, symbol: string) {
  const horizontal = ['horizontalStraightLine', 'horizontalRayLine', 'priceLine'].includes(d.name);
  if (horizontal) return { symbol, kind: 'drawing' as const, price: d.points[0].value, line: null, drawingId: d.id };
  if (d.points.length >= 2) return { symbol, kind: 'drawing' as const, price: null, line: d.points.slice(0, 2), drawingId: d.id };
  return null;
}

/** Floating style/actions bar for the selected drawing. */
export function DrawingEditor() {
  const sel = useApp((s) => s.selected);
  const [showColors, setShowColors] = useState(false);
  useEffect(() => setShowColors(false), [sel?.id]);
  if (!sel) return null;
  const c = controllers.get(sel.chart);
  if (!c) return null;
  const meta = sel.styleMeta;
  const tool = toolByOverlay(sel.name);
  const isPosition = sel.name === 'longPosition' || sel.name === 'shortPosition';
  const update = (patch: Parameters<typeof c.updateDrawing>[1]) => c.updateDrawing(sel.id, patch);

  return (
    <div className="absolute left-1/2 top-9 z-30 flex -translate-x-1/2 items-center gap-0.5 rounded-lg border border-line bg-panel px-1.5 py-1 shadow-xl">
      <span className="px-1.5 text-[12px] font-medium text-muted">{tool?.label ?? sel.name}</span>
      <div className="relative">
        <button className="icon-btn" title="Color" onClick={() => setShowColors((v) => !v)}>
          <span className="h-4 w-4 rounded-full border border-white/30" style={{ background: meta.color ?? '#38bdf8' }} />
        </button>
        {showColors && (
          <div className="absolute left-0 top-9 grid grid-cols-5 gap-1.5 rounded-md border border-line bg-panel p-2 shadow-xl">
            {SWATCHES.map((col) => (
              <button
                key={col}
                className="h-5 w-5 rounded-full border border-white/20"
                style={{ background: col }}
                onClick={() => {
                  update({ styleMeta: { color: col } });
                  setShowColors(false);
                }}
              />
            ))}
            <input
              type="color"
              className="col-span-5 h-6 w-full cursor-pointer bg-transparent"
              value={meta.color ?? '#38bdf8'}
              onChange={(e) => update({ styleMeta: { color: e.target.value } })}
            />
          </div>
        )}
      </div>
      <select
        className="input w-auto py-1"
        title="Line width"
        value={meta.width ?? 1.5}
        onChange={(e) => update({ styleMeta: { width: Number(e.target.value) } })}
      >
        {[1, 1.5, 2, 3, 4].map((w) => (
          <option key={w} value={w}>
            {w}px
          </option>
        ))}
      </select>
      <select className="input w-auto py-1" title="Line style" value={meta.dash ?? 'solid'} onChange={(e) => update({ styleMeta: { dash: e.target.value as any } })}>
        <option value="solid">Solid</option>
        <option value="dashed">Dashed</option>
        <option value="dotted">Dotted</option>
      </select>
      {TEXT_TOOLS.has(sel.name) && (
        <button className="icon-btn" title="Edit text" onClick={() => useApp.setState({ textEdit: { chart: sel.chart, id: sel.id, text: sel.extendData?.text ?? '' } })}>
          <Icon name="edit" />
        </button>
      )}
      {isPosition && (
        <label className="flex items-center gap-1 px-1 text-[12px] text-muted">
          Qty
          <input
            className="input w-16 py-1"
            type="number"
            min={1}
            defaultValue={sel.extendData?.qty ?? 1}
            onBlur={(e) => update({ extendData: { qty: Math.max(1, Number(e.target.value) || 1) } })}
          />
        </label>
      )}
      {ALERTABLE_OVERLAYS.has(sel.name) && (
        <button
          className="icon-btn"
          title="Create alert on this line"
          onClick={() => {
            const d = c.getDrawing(sel.id);
            const a = d && alertFromDrawing(d, c.symbol);
            if (a) useApp.setState({ alertDraft: { ...a, condition: 'crossing' }, prefs: { ...useApp.getState().prefs, rightTab: 'alerts', rightOpen: true } });
          }}
        >
          <Icon name="bell" />
        </button>
      )}
      {isPosition && (
        <button
          className="icon-btn"
          title="Send to order ticket"
          onClick={() => {
            const d = c.getDrawing(sel.id);
            if (!d) return;
            useApp.setState({
              orderDraft: { symbol: c.symbol, side: sel.name === 'longPosition' ? 'buy' : 'sell', limitPrice: d.points[0].value, size: d.extendData?.qty ?? 1 },
              prefs: { ...useApp.getState().prefs, rightTab: 'trade', rightOpen: true },
            });
          }}
        >
          <Icon name="wallet" />
        </button>
      )}
      <div className="mx-0.5 h-5 w-px bg-line" />
      <button className={`icon-btn ${sel.lock ? 'icon-btn-active' : ''}`} title={sel.lock ? 'Unlock' : 'Lock'} onClick={() => update({ lock: !sel.lock })}>
        <Icon name={sel.lock ? 'lock' : 'unlock'} />
      </button>
      <button className="icon-btn" title="Hide" onClick={() => update({ visible: false })}>
        <Icon name="eyeOff" />
      </button>
      <button className="icon-btn" title="Clone" onClick={() => c.cloneDrawing(sel.id)}>
        <Icon name="copy" />
      </button>
      <button className="icon-btn hover:text-down" title="Delete (Del)" onClick={() => c.removeDrawing(sel.id)}>
        <Icon name="trash" />
      </button>
    </div>
  );
}

export function DrawingContextMenu() {
  const menu = useApp((s) => s.contextMenu);
  useEffect(() => {
    if (!menu) return;
    const close = () => useApp.setState({ contextMenu: null });
    window.addEventListener('mousedown', close);
    return () => window.removeEventListener('mousedown', close);
  }, [menu]);
  if (!menu) return null;
  const c = controllers.get(menu.chart);
  const d = c?.getDrawing(menu.id);
  if (!c || !d) return null;
  const item = (label: string, fn: () => void, danger = false) => (
    <button
      className={`block w-full px-3 py-1.5 text-left text-[13px] hover:bg-panel2 ${danger ? 'text-down' : ''}`}
      onMouseDown={(e) => {
        e.stopPropagation();
        fn();
        useApp.setState({ contextMenu: null });
      }}
    >
      {label}
    </button>
  );
  const alert = alertFromDrawing(d, c.symbol);
  return (
    <div className="card fixed z-50 min-w-[170px] py-1 shadow-xl" style={{ left: menu.x, top: menu.y }} onMouseDown={(e) => e.stopPropagation()}>
      {item(d.lock ? 'Unlock' : 'Lock', () => c.updateDrawing(d.id, { lock: !d.lock }))}
      {item('Hide', () => c.updateDrawing(d.id, { visible: false }))}
      {item('Clone', () => c.cloneDrawing(d.id))}
      {TEXT_TOOLS.has(d.name) && item('Edit text…', () => useApp.setState({ textEdit: { chart: menu.chart, id: d.id, text: d.extendData?.text ?? '' } }))}
      {ALERTABLE_OVERLAYS.has(d.name) &&
        alert &&
        item('Add alert…', () =>
          useApp.setState({ alertDraft: { ...alert, condition: 'crossing' }, prefs: { ...useApp.getState().prefs, rightTab: 'alerts', rightOpen: true } }),
        )}
      <div className="my-1 h-px bg-line" />
      {item('Delete', () => c.removeDrawing(d.id), true)}
    </div>
  );
}

export function TextEditModal() {
  const te = useApp((s) => s.textEdit);
  const [text, setText] = useState('');
  useEffect(() => setText(te?.text ?? ''), [te]);
  if (!te) return null;
  const close = () => useApp.setState({ textEdit: null });
  const save = () => {
    controllers.get(te.chart)?.updateDrawing(te.id, { extendData: { text: text || ' ' } });
    close();
  };
  return (
    <Modal
      title="Edit text"
      onClose={close}
      width="max-w-md"
      footer={
        <>
          <button className="btn-ghost" onClick={close}>
            Cancel
          </button>
          <button className="btn-primary" onClick={save}>
            Save
          </button>
        </>
      }
    >
      <textarea
        autoFocus
        className="input h-28 resize-none"
        value={text}
        placeholder="Type your text (Enter = new line, Ctrl+Enter = save)"
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) save();
        }}
      />
    </Modal>
  );
}
