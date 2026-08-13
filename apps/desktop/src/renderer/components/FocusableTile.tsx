import { useFocusable } from '@noriginmedia/norigin-spatial-navigation';
import type { FocusableComponentLayout } from '@noriginmedia/norigin-spatial-navigation';
import type { AppEntry } from '@shared/types';
import { MotionArt } from './MotionArt';
import { useFocusScroll } from '../lib/useFocusScroll';

export function FocusableTile({ entry, onSelect, onFocus, favorited }: {
  entry: AppEntry; onSelect: (e: AppEntry) => void;
  onFocus?: (e: AppEntry, layout: FocusableComponentLayout) => void; favorited?: boolean;
}) {
  const centerOnFocus = useFocusScroll();
  const { ref, focused } = useFocusable({
    onEnterPress: () => onSelect(entry),
    onFocus: (layout) => { centerOnFocus(layout); onFocus?.(entry, layout); },
  });
  return (
    <button ref={ref} data-focusable="true" onClick={() => onSelect(entry)}
      className={`focus-ring group block overflow-hidden rounded-tile border border-line bg-surface text-left
        transition hover:border-line-strong hover:shadow-[0_14px_34px_-18px_rgba(0,0,0,0.85)] ${focused ? 'is-focused' : ''}`}
      style={{ width: 'var(--tile)' }}>
      <div className="relative transition duration-200 group-hover:brightness-[1.08]">
        {/* `active={focused}` is what makes "one decoder at a time" true: Norigin's
            SpatialNavigation core tracks a single global current focus key (getCurrentFocusKey),
            so at most one FocusableTile across the whole app — any grid, any screen — ever has
            `focused === true` at once. This isn't "each tile usually only has one focused" by
            convention; it's the one thing Norigin itself guarantees. */}
        <MotionArt name={entry.name} art={entry.art} kind="cover-2:3" active={focused} className="aspect-[2/3] w-full" />
        {favorited && (
          <span data-testid={`tile-fav-${entry.id}`} aria-label="Favorited"
            className="absolute right-2 top-2 rounded-full border border-white/10 bg-[rgba(8,9,12,0.6)] px-1.5 py-0.5 text-[0.7em] text-accent backdrop-blur-xs">
            ★
          </span>
        )}
        <div className="pointer-events-none absolute inset-x-0 bottom-0 h-2/3
          bg-gradient-to-t from-[rgba(8,9,12,0.94)] via-[rgba(8,9,12,0.35)] to-transparent" />
        <span className="absolute left-2 top-2 rounded-full border border-white/10 bg-[rgba(8,9,12,0.55)]
          px-2 py-0.5 text-[0.6em] font-medium uppercase tracking-wider text-white/70 backdrop-blur-xs">
          {entry.category}
        </span>
        <div className="absolute inset-x-0 bottom-0 p-2.5">
          <div className="truncate font-display text-[0.92em] font-semibold leading-tight text-fg">{entry.name}</div>
          {entry.subCategory && <div className="truncate text-[0.72em] text-muted">{entry.subCategory}</div>}
        </div>
      </div>
    </button>
  );
}
