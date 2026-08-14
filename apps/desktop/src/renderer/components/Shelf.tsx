import { useEffect } from 'react';
import { useFocusable } from '@noriginmedia/norigin-spatial-navigation';
import type { FocusableComponentLayout } from '@noriginmedia/norigin-spatial-navigation';
import type { AppEntry } from '@shared/types';
import { FocusableTile } from './FocusableTile';
import { FocusProvider } from '../lib/FocusProvider';
import { horizontalWheelDelta } from '../lib/shelfWheel';

export function Shelf({ title, entries, focusKey: focusKeyParam, onSelect, onFocusEntry, favoriteIds, featuredId }: {
  title: string; entries: AppEntry[]; focusKey?: string;
  onSelect: (e: AppEntry) => void;
  onFocusEntry: (e: AppEntry, layout: FocusableComponentLayout) => void;
  favoriteIds: string[];
  /** When set, the entry with this id renders as FocusableTile's larger 'featured' variant in
   *  this row instead of the standard 2:3 tile — Home passes the lead item's id here for one
   *  shelf (Recent) so the home isn't a flat uniform grid. Every other entry, and every other
   *  Shelf on the screen, is unaffected; the row is still a plain flex track, so a wider first
   *  tile doesn't change Norigin's geometry-based D-pad nav or the center-scroll wiring. */
  featuredId?: string;
}) {
  const { ref, focusKey } = useFocusable({
    focusKey: focusKeyParam, trackChildren: true, saveLastFocusedChild: true,
  });
  // Additive to the controller/keyboard center-scroll (useFocusScroll, focus-driven): the track's
  // native scrollbar is hidden below, so without this a mouse/trackpad's vertical wheel has no
  // horizontal overflow to land on and just does nothing over a shelf. Only claims the event when
  // the gesture is actually vertical-dominant AND the track has horizontal room to spend it on —
  // see shelfWheel.ts for the (unit-tested) axis logic.
  //
  // Attached imperatively as a NON-passive native listener rather than JSX `onWheel` — React
  // registers its synthetic wheel handler as passive, so `preventDefault()` inside it is silently
  // ignored and the page underneath (the visible `[data-scroll-viewport]` scrollbar) double-scrolls
  // vertically at the same time the shelf scrolls horizontally. `{ passive: false }` here is what
  // makes `preventDefault()` actually cancel that.
  //
  // Uses `scrollBy({ left, behavior: 'auto' })` rather than `scrollLeft +=` for the same reason
  // useFocusScroll passes an explicit `behavior` to `scrollTo`: the track carries the
  // `scroll-smooth` class (for D-pad centering), so a bare `scrollLeft +=` has no explicit
  // override and inherits that CSS `smooth` — laggy/rubber-banded under a continuous wheel, and
  // animated even under `prefers-reduced-motion`. The explicit `'auto'` overrides it instantly.
  useEffect(() => {
    const track = ref.current;
    if (!track) return;
    const onWheel = (e: WheelEvent) => {
      const delta = horizontalWheelDelta(e.deltaX, e.deltaY, track.scrollWidth > track.clientWidth);
      if (delta === null) return;
      track.scrollBy({ left: delta, behavior: 'auto' });
      e.preventDefault();
    };
    track.addEventListener('wheel', onWheel, { passive: false });
    return () => track.removeEventListener('wheel', onWheel);
    // `entries.length` is in deps (not just `ref`) because a Shelf whose `entries` starts empty
    // renders no `<div ref={ref}>` at all (the `return null` below) — `ref.current` is null on
    // that first run, so the effect must re-run once the track actually mounts. `ref` itself is a
    // stable object identity across re-renders (Norigin/React ref semantics), so it alone would
    // never re-trigger this effect for that 0 -> N transition (e.g. Home.tsx's Favorites shelf,
    // which starts empty and later gets its first item without remounting — same `key`).
  }, [ref, entries.length]);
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
              <FocusableTile entry={e} onSelect={onSelect} onFocus={onFocusEntry}
                favorited={favoriteIds.includes(e.id)} variant={e.id === featuredId ? 'featured' : 'standard'} />
            </div>
          ))}
        </div>
      </section>
    </FocusProvider>
  );
}
