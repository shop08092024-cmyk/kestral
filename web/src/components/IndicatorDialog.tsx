import { useState } from 'react';
import { BUILTIN_INDICATORS, metaFor } from '../chart/indicators';
import { CUSTOM_PREFIX, CUSTOM_TEMPLATE, registerCustomIndicator, testCustom } from '../chart/indicators/custom';
import { controllers, useApp } from '../store/app';
import type { CustomIndicatorDef, IndicatorConfig } from '../types';
import { Icon } from './ui/Icon';
import { Modal } from './ui/Modal';

function labelFor(name: string, customs: CustomIndicatorDef[]) {
  if (name.startsWith(CUSTOM_PREFIX)) return customs.find((c) => CUSTOM_PREFIX + c.id === name)?.name ?? 'Custom';
  return metaFor(name)?.label ?? name;
}

export function IndicatorDialog() {
  const active = useApp((s) => s.layout.active);
  const cfg = useApp((s) => s.layout.charts[active]);
  const product = useApp((s) => s.productMap[cfg.symbol]);
  const customs = useApp((s) => s.customIndicators);
  const [q, setQ] = useState('');
  const close = () => useApp.setState({ modal: null });
  const setList = (indicators: IndicatorConfig[]) => useApp.getState().updateChart(active, { indicators });
  const list = cfg.indicators;
  const isDerivative = product && product.kind !== 'spot';

  const add = (ind: IndicatorConfig) => setList([...list, ind]);
  const patch = (i: number, p: Partial<IndicatorConfig>) => setList(list.map((x, j) => (j === i ? { ...x, ...p } : x)));

  const available = BUILTIN_INDICATORS.filter((m) => m.label.toLowerCase().includes(q.toLowerCase()) || m.name.toLowerCase().includes(q.toLowerCase()));

  return (
    <Modal title="Indicators" onClose={close} width="max-w-3xl">
      <div className="grid gap-4 md:grid-cols-[1fr_1.2fr]">
        <div>
          <input className="input mb-2" placeholder="Search indicators" value={q} onChange={(e) => setQ(e.target.value)} autoFocus />
          <div className="max-h-[52vh] space-y-0.5 overflow-y-auto">
            {available.map((m) => {
              const disabled = m.derivativesOnly && !isDerivative;
              return (
                <button
                  key={m.name}
                  disabled={disabled}
                  className="flex w-full items-center justify-between rounded px-2 py-1.5 text-left hover:bg-panel2 disabled:opacity-40"
                  onClick={() => add({ name: m.name, params: m.params.map((p) => p.default), overlay: m.overlay, colors: [...m.colors] })}
                >
                  <span>{m.label}</span>
                  <span className="text-[11px] text-muted">{m.overlay ? 'overlay' : 'pane'}</span>
                </button>
              );
            })}
            <div className="mt-3 flex items-center justify-between px-2 text-[11px] font-semibold uppercase tracking-wide text-muted">
              Custom
              <button className="text-accent hover:underline" onClick={() => useApp.setState({ modal: 'customIndicator' })}>
                + New / edit
              </button>
            </div>
            {customs.map((c) => (
              <button
                key={c.id}
                className="flex w-full items-center justify-between rounded px-2 py-1.5 text-left hover:bg-panel2"
                onClick={() => add({ name: CUSTOM_PREFIX + c.id, params: [...c.params], overlay: c.overlay })}
              >
                <span>{c.name}</span>
                <span className="text-[11px] text-muted">{c.overlay ? 'overlay' : 'pane'}</span>
              </button>
            ))}
            {!customs.length && <div className="px-2 py-1 text-[12px] text-muted">No custom indicators yet.</div>}
          </div>
        </div>
        <div>
          <div className="label">On {cfg.symbol}</div>
          {!list.length && <div className="rounded border border-dashed border-line p-4 text-center text-muted">No indicators. Pick one on the left.</div>}
          <div className="max-h-[56vh] space-y-2 overflow-y-auto pr-1">
            {list.map((ind, i) => {
              const meta = metaFor(ind.name);
              const custom = ind.name.startsWith(CUSTOM_PREFIX);
              const paramLabels = meta?.params.map((p) => p.label) ?? ind.params.map((_, j) => `Param ${j + 1}`);
              const colors = ind.colors ?? meta?.colors ?? [];
              return (
                <div key={`${i}-${ind.name}-${list.length}`} className="rounded-md border border-line bg-panel2/50 p-2.5">
                  <div className="mb-2 flex items-center gap-2">
                    <span className="flex-1 font-medium">{labelFor(ind.name, customs)}</span>
                    <button className="icon-btn h-7 w-7" title={ind.visible === false ? 'Show' : 'Hide'} onClick={() => patch(i, { visible: ind.visible === false })}>
                      <Icon name={ind.visible === false ? 'eyeOff' : 'eye'} size={15} />
                    </button>
                    <button className="icon-btn h-7 w-7 hover:text-down" title="Remove" onClick={() => setList(list.filter((_, j) => j !== i))}>
                      <Icon name="trash" size={15} />
                    </button>
                  </div>
                  <div className="flex flex-wrap items-end gap-2">
                    {ind.params.map((v, j) => (
                      <label key={j} className="w-24">
                        <span className="label">{paramLabels[j] ?? `Param ${j + 1}`}</span>
                        <input
                          className="input py-1"
                          type="number"
                          step="any"
                          defaultValue={v}
                          onBlur={(e) => {
                            const n = Number(e.target.value);
                            if (!Number.isFinite(n) || n <= 0) return;
                            const params = [...ind.params];
                            params[j] = n;
                            patch(i, { params });
                          }}
                        />
                      </label>
                    ))}
                    {colors.map((c, j) => (
                      <label key={`c${j}`} className="flex flex-col">
                        <span className="label">Color {colors.length > 1 ? j + 1 : ''}</span>
                        <input
                          type="color"
                          className="h-[30px] w-10 cursor-pointer rounded border border-line bg-transparent"
                          value={c}
                          onChange={(e) => {
                            const next = [...colors];
                            next[j] = e.target.value;
                            patch(i, { colors: next });
                          }}
                        />
                      </label>
                    ))}
                    {!custom && meta && ind.name !== 'K_VOL' && (
                      <label className="mb-1 flex items-center gap-1.5 text-[12px]">
                        <input type="checkbox" className="accent-amber-500" checked={ind.overlay} onChange={(e) => patch(i, { overlay: e.target.checked })} />
                        On price pane
                      </label>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
          <p className="mt-2 text-[11px] text-muted">Tip: drag the separator between panes to resize them.</p>
        </div>
      </div>
    </Modal>
  );
}

export function CustomIndicatorEditor() {
  const customs = useApp((s) => s.customIndicators);
  const [editing, setEditing] = useState<CustomIndicatorDef>(() => customs[0] ?? newDef());
  const [error, setError] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  const close = () => useApp.setState({ modal: 'indicators' });

  function newDef(): CustomIndicatorDef {
    return { id: Math.random().toString(36).slice(2, 9), name: 'My indicator', code: CUSTOM_TEMPLATE, overlay: true, params: [9, 21] };
  }

  const save = () => {
    try {
      const keys = testCustom(editing.code, editing.params);
      registerCustomIndicator(editing);
      const exists = customs.some((c) => c.id === editing.id);
      useApp.getState().setCustomIndicators(exists ? customs.map((c) => (c.id === editing.id ? editing : c)) : [...customs, editing]);
      // rebuild charts that use it
      const st = useApp.getState();
      st.layout.charts.forEach((c, i) => {
        if (c.indicators.some((x) => x.name === CUSTOM_PREFIX + editing.id)) controllers.get(i)?.setIndicators(c.indicators);
      });
      setError(null);
      setOk(`Saved. Outputs: ${keys.join(', ')}`);
    } catch (e) {
      setOk(null);
      setError((e as Error).message);
    }
  };

  const remove = () => {
    useApp.getState().setCustomIndicators(customs.filter((c) => c.id !== editing.id));
    const st = useApp.getState();
    st.layout.charts.forEach((c, i) => {
      const next = c.indicators.filter((x) => x.name !== CUSTOM_PREFIX + editing.id);
      if (next.length !== c.indicators.length) st.updateChart(i, { indicators: next });
    });
    setEditing(newDef());
  };

  return (
    <Modal
      title="Custom indicator editor"
      onClose={close}
      width="max-w-4xl"
      footer={
        <>
          {customs.some((c) => c.id === editing.id) && (
            <button className="btn-ghost mr-auto text-down" onClick={remove}>
              Delete
            </button>
          )}
          <button className="btn-ghost" onClick={close}>
            Back
          </button>
          <button className="btn-primary" onClick={save}>
            Test & save
          </button>
        </>
      }
    >
      <div className="grid gap-4 md:grid-cols-[180px_1fr]">
        <div className="space-y-1">
          {customs.map((c) => (
            <button key={c.id} className={`block w-full truncate rounded px-2 py-1.5 text-left ${c.id === editing.id ? 'bg-panel2 text-accent' : 'hover:bg-panel2'}`} onClick={() => setEditing(c)}>
              {c.name}
            </button>
          ))}
          <button className="btn-outline w-full" onClick={() => setEditing(newDef())}>
            <Icon name="plus" size={14} /> New
          </button>
        </div>
        <div className="space-y-3">
          <div className="flex flex-wrap gap-3">
            <label className="flex-1">
              <span className="label">Name</span>
              <input className="input" value={editing.name} onChange={(e) => setEditing({ ...editing, name: e.target.value })} />
            </label>
            <label className="w-40">
              <span className="label">Params (comma separated)</span>
              <input
                className="input"
                defaultValue={editing.params.join(', ')}
                key={editing.id}
                onBlur={(e) => setEditing({ ...editing, params: e.target.value.split(',').map((s) => Number(s.trim())).filter((n) => Number.isFinite(n)) })}
              />
            </label>
            <label className="mt-5 flex items-center gap-2">
              <input type="checkbox" className="accent-amber-500" checked={editing.overlay} onChange={(e) => setEditing({ ...editing, overlay: e.target.checked })} />
              Overlay on price
            </label>
          </div>
          <textarea
            className="input h-72 font-mono text-[12px] leading-5"
            spellCheck={false}
            value={editing.code}
            onChange={(e) => setEditing({ ...editing, code: e.target.value })}
            onKeyDown={(e) => {
              if (e.key === 'Tab') {
                e.preventDefault();
                const t = e.currentTarget;
                const s = t.selectionStart;
                const v = editing.code;
                setEditing({ ...editing, code: v.slice(0, s) + '  ' + v.slice(t.selectionEnd) });
                requestAnimationFrame(() => t.setSelectionRange(s + 2, s + 2));
              }
            }}
          />
          {error && <div className="rounded bg-down/10 p-2 font-mono text-[12px] text-down">{error}</div>}
          {ok && <div className="rounded bg-up/10 p-2 text-[12px] text-up">{ok}</div>}
          <p className="text-[11px] text-muted">
            The function body runs in your browser with <code>candles</code>, <code>params</code> and helper functions. It is stored in the local database and only
            executes on your machine.
          </p>
        </div>
      </div>
    </Modal>
  );
}
