import { useApp, visibleCount } from '../store/app';
import { ChartPane } from './ChartPane';
import { DrawingEditor, DrawingContextMenu, TextEditModal } from './DrawingEditor';

export function ChartGrid() {
  const mode = useApp((s) => s.layout.mode);
  const n = visibleCount(mode);
  const grid =
    mode === '1' ? 'grid-cols-1 grid-rows-1' : mode === '2h' ? 'grid-cols-2 grid-rows-1' : mode === '2v' ? 'grid-cols-1 grid-rows-2' : 'grid-cols-2 grid-rows-2';
  return (
    <div className="relative min-h-0 min-w-0 flex-1">
      <div className={`grid h-full w-full gap-px bg-line ${grid}`}>
        {Array.from({ length: n }, (_, i) => (
          <ChartPane key={i} index={i} />
        ))}
      </div>
      <DrawingEditor />
      <DrawingContextMenu />
      <TextEditModal />
    </div>
  );
}
