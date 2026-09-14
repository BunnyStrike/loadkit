import type { CSSProperties } from 'react';
import { useFocusable } from '@noriginmedia/norigin-spatial-navigation';
import type { AppEntry } from '@shared/types';
import { FocusableTile } from './FocusableTile';
import { FocusProvider } from '../lib/FocusProvider';

export function Grid({ entries, onSelect, onFocusEntry, focusKey: focusKeyParam, renderFavorited }: {
  entries: AppEntry[]; onSelect: (e: AppEntry) => void; onFocusEntry?: (e: AppEntry) => void;
  focusKey?: string; renderFavorited?: (e: AppEntry) => boolean;
}) {
  const { ref, focusKey } = useFocusable({
    focusKey: focusKeyParam, trackChildren: true, saveLastFocusedChild: true,
  });
  return (
    <FocusProvider value={focusKey}>
      <div ref={ref} className="grid gap-[var(--gap)]"
        style={{ gridTemplateColumns: 'repeat(auto-fill, var(--tile))' }}>
        {entries.map((e, i) => (
          <div key={e.id} className="tile-in" style={{ '--stagger': `${Math.min(i, 22) * 26}ms` } as CSSProperties}>
            <FocusableTile entry={e} onSelect={onSelect} onFocus={(entry) => onFocusEntry?.(entry)} favorited={renderFavorited?.(e)} />
          </div>
        ))}
      </div>
    </FocusProvider>
  );
}
