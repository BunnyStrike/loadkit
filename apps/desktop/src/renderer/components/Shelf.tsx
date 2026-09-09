import { useEffect } from 'react';
import { useFocusable } from '@noriginmedia/norigin-spatial-navigation';
import type { FocusableComponentLayout } from '@noriginmedia/norigin-spatial-navigation';
import type { AppEntry } from '@shared/types';
import { FocusableTile } from './FocusableTile';
import { FocusProvider } from '../lib/FocusProvider';
import { horizontalWheelDelta } from '../lib/shelfWheel';

interface ShelfProps {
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
}

/**
 * An empty shelf renders nothing AND registers nothing. The guard lives in this wrapper, above
 * the component that calls `useFocusable`, on purpose: a hook call followed by `return null`
 * still registers a Norigin focusable with no DOM node (Norigin warns: "Component added without
 * a node reference … may cause lost focus"), whose layout is all zeros — i.e. at the top-left
 * corner, "above" every real tile. Measured on a Steam Machine (0.1.20 nav trail, 2026-09-05):
 * pressing UP from the first shelf's tile sent focus to `shelf-recent` (empty), an invisible,
 * childless container, and every press after that bounced between it and the equally empty
 * `shelf-favorites` — the "selector vanished until I hovered something" report. Hooks can't be
 * called conditionally, so the split is the only way to make an empty shelf not exist to Norigin.
 */
export function Shelf(props: ShelfProps) {
  if (props.entries.length === 0) return null;
  return <ShelfBody {...props} />;
}

function ShelfBody({ title, entries, focusKey: focusKeyParam, onSelect, onFocusEntry, favoriteIds, featuredId }: ShelfProps) {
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
      const delta = horizontalWheelDelta(e.deltaX, e.deltaY, {
        scrollLeft: track.scrollLeft, scrollWidth: track.scrollWidth, clientWidth: track.clientWidth,
      });
      if (delta === null) return;
      track.scrollBy({ left: delta, behavior: 'auto' });
      e.preventDefault();
    };
    track.addEventListener('wheel', onWheel, { passive: false });
    return () => track.removeEventListener('wheel', onWheel);
    // ShelfBody only mounts with entries (see Shelf above), so the track exists on the first run;
    // a shelf going 0 -> N mounts a fresh ShelfBody rather than re-running this.
  }, [ref]);
  return (
    <FocusProvider value={focusKey}>
      <section className="mb-8">
        <h2 className="mb-3 px-shell font-display text-[0.9em] font-semibold uppercase tracking-[0.14em] text-muted">{title}</h2>
        {/* paddingBlock/marginBlock, not a `py-*` class: this track is `overflow-x: auto`, and
            CSS computes `overflow-y` to `auto` too whenever the other axis is not `visible`, so
            it CLIPS vertically even though nothing here scrolls that way. The focus ring's
            `scale(1.055) translateY(-3px)` (tokens.css) put ~10px of the focused tile above the
            content box and it was sliced flat across the top — the bottom survived only because
            `pb-2` happened to cover the 4px it needed there. The padding gives the ring room and
            the equal negative margin hands the space straight back, so the shelf's spacing is
            exactly what it was. See --focus-bleed in tokens.css for where the number comes from. */}
        <div ref={ref} data-shelf-track
          style={{ paddingBlock: 'var(--focus-bleed)', marginBlock: 'calc(var(--focus-bleed) * -1)' }}
          className="flex gap-[var(--gap)] overflow-x-auto scroll-smooth px-shell
            [scrollbar-width:none] [&::-webkit-scrollbar]:hidden
            [mask-image:linear-gradient(to_right,transparent,#000_var(--pad-shell),#000_calc(100%-var(--pad-shell)),transparent)]">
          {entries.map((e) => (
            <div key={e.id} className="shrink-0">
              {/* showCategory={false}: this shelf's heading already states the category, so a
                  pill repeating it on every tile is noise laid over the art. */}
              <FocusableTile entry={e} onSelect={onSelect} onFocus={onFocusEntry} showCategory={false}
                favorited={favoriteIds.includes(e.id)} variant={e.id === featuredId ? 'featured' : 'standard'} />
            </div>
          ))}
        </div>
      </section>
    </FocusProvider>
  );
}
