import { useFocusable } from '@noriginmedia/norigin-spatial-navigation';
import type { AppEntry } from '@shared/types';
import { FocusableTile } from './FocusableTile';
import { FocusProvider } from '../lib/FocusProvider';

export function Grid({ entries, onSelect, onFocusEntry }: {
  entries: AppEntry[]; onSelect: (e: AppEntry) => void; onFocusEntry?: (e: AppEntry) => void;
}) {
  const { ref, focusKey } = useFocusable({ trackChildren: true, saveLastFocusedChild: true });
  return (
    <FocusProvider value={focusKey}>
      <div ref={ref} className="grid gap-[var(--gap)]"
        style={{ gridTemplateColumns: 'repeat(auto-fill, var(--tile))' }}>
        {entries.map((e) => (
          <FocusableTile key={e.id} entry={e} onSelect={onSelect} onFocus={onFocusEntry} />
        ))}
      </div>
    </FocusProvider>
  );
}
