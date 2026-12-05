import { useEffect, useRef, useState } from 'react';
import { TOOL_GROUPS, type ToolDef } from '../chart/tools';
import { activeController, useApp } from '../store/app';
import { SWATCHES } from './DrawingEditor';
import { Icon } from './ui/Icon';

function ToolIcon({ tool, size = 18 }: { tool: ToolDef; size?: number }) {
  return <Icon name={tool.icon} size={size} />;
}

function GroupButton({ groupId }: { groupId: string }) {
  const group = TOOL_GROUPS.find((g) => g.id === groupId)!;
  const tool = useApp((s) => s.tool);
  const [open, setOpen] = useState(false);
  const [current, setCurrent] = useState<ToolDef>(group.tools[0]);
  const ref = useRef<HTMLDivElement>(null);
  const activeInGroup = group.tools.find((t) => t.id === tool);

  useEffect(() => {
    if (activeInGroup) setCurrent(activeInGroup);
  }, [activeInGroup]);

  useEffect(() => {
    if (!open) return;
    const h = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener('mousedown', h);
    return () => window.removeEventListener('mousedown', h);
  }, [open]);

  const pick = (t: ToolDef) => {
    setCurrent(t);
    setOpen(false);
    useApp.getState().setTool(useApp.getState().tool === t.id ? null : t.id);
  };

  return (
    <div ref={ref} className="relative flex items-center">
      <button className={`icon-btn ${activeInGroup ? 'icon-btn-active' : ''}`} title={`${current.label}`} onClick={() => pick(current)}>
        <ToolIcon tool={current} />
      </button>
      <button className="absolute -right-0.5 bottom-0.5 h-3 w-3 text-muted hover:text-fg" title={`More ${group.label}`} onClick={() => setOpen((v) => !v)}>
        <svg viewBox="0 0 8 8" width="8" height="8">
          <path d="M7 1 L7 7 L1 7 Z" fill="currentColor" />
        </svg>
      </button>
      {open && (
        <div className="card absolute left-10 top-0 z-40 w-56 py-1 shadow-xl">
          <div className="px-3 pb-1 pt-1.5 text-[11px] font-semibold uppercase tracking-wide text-muted">{group.label}</div>
          {group.tools.map((t) => (
            <button
              key={t.id}
              className={`flex w-full items-center gap-2.5 px-3 py-1.5 text-left text-[13px] hover:bg-panel2 ${tool === t.id ? 'text-accent' : ''}`}
              onClick={() => pick(t)}
            >
              <ToolIcon tool={t} size={16} />
              {t.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export function DrawingToolbar() {
  const tool = useApp((s) => s.tool);
  const prefs = useApp((s) => s.prefs);
  const setPrefs = useApp((s) => s.setPrefs);
  const active = useApp((s) => s.layout.active);
  const hist = useApp((s) => s.history[active]);
  const count = useApp((s) => s.drawings[active]?.length ?? 0);
  const [colorOpen, setColorOpen] = useState(false);
  const magnetTitle = { normal: 'Magnet: off', weak_magnet: 'Magnet: weak (snap near OHLC)', strong_magnet: 'Magnet: strong (always snap to OHLC)' }[prefs.magnet];
  const nextMagnet = { normal: 'weak_magnet', weak_magnet: 'strong_magnet', strong_magnet: 'normal' } as const;

  return (
    <div className="flex w-11 flex-col items-center gap-0.5 border-r border-line bg-panel py-1.5">
      <button className={`icon-btn ${!tool ? 'icon-btn-active' : ''}`} title="Cursor (Esc)" onClick={() => useApp.getState().setTool(null)}>
        <Icon name="cursor" />
      </button>
      <div className="my-1 h-px w-6 bg-line" />
      {TOOL_GROUPS.map((g) => (
        <GroupButton key={g.id} groupId={g.id} />
      ))}
      <div className="my-1 h-px w-6 bg-line" />
      <div className="relative">
        <button className="icon-btn" title="Color for new drawings" onClick={() => setColorOpen((v) => !v)}>
          <span className="h-4 w-4 rounded-full border border-white/30" style={{ background: prefs.drawColor }} />
        </button>
        {colorOpen && (
          <div className="card absolute left-10 top-0 z-40 grid grid-cols-5 gap-1.5 p-2 shadow-xl" onMouseLeave={() => setColorOpen(false)}>
            {SWATCHES.map((c) => (
              <button
                key={c}
                className="h-5 w-5 rounded-full border border-white/20"
                style={{ background: c }}
                onClick={() => {
                  setPrefs({ drawColor: c });
                  setColorOpen(false);
                }}
              />
            ))}
          </div>
        )}
      </div>
      <button
        className={`icon-btn ${prefs.magnet !== 'normal' ? 'icon-btn-active' : ''}`}
        title={magnetTitle}
        onClick={() => setPrefs({ magnet: nextMagnet[prefs.magnet] })}
      >
        <span className="relative">
          <Icon name="magnet" />
          {prefs.magnet === 'strong_magnet' && <span className="absolute -right-1 -top-1 text-[9px] font-bold">S</span>}
        </span>
      </button>
      <button
        className={`icon-btn ${prefs.stayInDrawMode ? 'icon-btn-active' : ''}`}
        title="Stay in drawing mode"
        onClick={() => setPrefs({ stayInDrawMode: !prefs.stayInDrawMode })}
      >
        <Icon name="edit" />
      </button>
      <button className="icon-btn" title="Lock all drawings" onClick={() => activeController()?.setAllLocked(true)} disabled={!count}>
        <Icon name="lock" />
      </button>
      <button className="icon-btn" title="Unlock all drawings" onClick={() => activeController()?.setAllLocked(false)} disabled={!count}>
        <Icon name="unlock" />
      </button>
      <button className="icon-btn" title="Show all drawings" onClick={() => activeController()?.setAllVisible(true)} disabled={!count}>
        <Icon name="eye" />
      </button>
      <button className="icon-btn" title="Hide all drawings" onClick={() => activeController()?.setAllVisible(false)} disabled={!count}>
        <Icon name="eyeOff" />
      </button>
      <div className="my-1 h-px w-6 bg-line" />
      <button className="icon-btn" title="Undo (Ctrl+Z)" disabled={!hist?.undo} onClick={() => activeController()?.undo()}>
        <Icon name="undo" />
      </button>
      <button className="icon-btn" title="Redo (Ctrl+Y)" disabled={!hist?.redo} onClick={() => activeController()?.redo()}>
        <Icon name="redo" />
      </button>
      <button
        className="icon-btn"
        title="Object tree"
        onClick={() => setPrefs({ rightTab: 'objects', rightOpen: true })}
      >
        <Icon name="layers" />
      </button>
      <div className="flex-1" />
      <RemoveAll disabled={!count} />
    </div>
  );
}

function RemoveAll({ disabled }: { disabled: boolean }) {
  const [confirm, setConfirm] = useState(false);
  useEffect(() => {
    if (!confirm) return;
    const t = setTimeout(() => setConfirm(false), 3000);
    return () => clearTimeout(t);
  }, [confirm]);
  return (
    <button
      className={`icon-btn ${confirm ? 'bg-down text-white hover:bg-down hover:text-white' : 'hover:text-down'}`}
      title={confirm ? 'Click again to remove all drawings' : 'Remove all drawings'}
      disabled={disabled}
      onClick={() => {
        if (!confirm) return setConfirm(true);
        activeController()?.removeAllDrawings();
        setConfirm(false);
      }}
    >
      <Icon name="trash" />
    </button>
  );
}
