import { useFocusable } from '@noriginmedia/norigin-spatial-navigation';
import type { FocusableComponentLayout } from '@noriginmedia/norigin-spatial-navigation';
import type { AppEntry } from '@shared/types';
import { FocusableTile } from './FocusableTile';
import { FocusProvider } from '../lib/FocusProvider';

export function Shelf({ title, entries, focusKey: focusKeyParam, onSelect, onFocusEntry, favoriteIds }: {
  title: string; entries: AppEntry[]; focusKey?: string;
  onSelect: (e: AppEntry) => void;
  onFocusEntry: (e: AppEntry, layout: FocusableComponentLayout) => void;
  favoriteIds: string[];
}) {
  const { ref, focusKey } = useFocusable({
    focusKey: focusKeyParam, trackChildren: true, saveLastFocusedChild: true,
  });
  if (entries.length === 0) return null;
  return (
    <FocusProvider value={focusKey}>
      <section className="mb-8">
        <h2 className="mb-3 px-shell font-display text-[0.9em] font-semibold uppercase tracking-[0.14em] text-muted">{title}</h2>
        <div ref={ref} data-shelf-track
          className="flex gap-[var(--gap)] overflow-x-auto scroll-smooth px-shell pb-2
            [scrollbar-width:none] [&::-webkit-scrollbar]:hidden
            [mask-image:linear-gradient(to_right,transparent,#000_var(--pad-shell),#000_calc(100%-var(--pad-shell)),transparent)]">
          {entries.map((e) => (
            <div key={e.id} className="shrink-0">
              <FocusableTile entry={e} onSelect={onSelect}
                onFocus={onFocusEntry} favorited={favoriteIds.includes(e.id)} />
            </div>
          ))}
        </div>
      </section>
    </FocusProvider>
  );
}
