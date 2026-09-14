import { useFocusable } from '@noriginmedia/norigin-spatial-navigation';
import type { FocusableComponentLayout } from '@noriginmedia/norigin-spatial-navigation';
import type { AppEntry } from '@shared/types';
import { MotionArt } from './MotionArt';
import { useFocusScroll } from '../lib/useFocusScroll';
import { useHoverFocus } from '../lib/useHoverFocus';
import { featuredTileArt } from '../lib/featuredTileArt';

export function FocusableTile({ entry, onSelect, onFocus, favorited, showCategory = true, variant = 'standard' }: {
  entry: AppEntry; onSelect: (e: AppEntry) => void;
  onFocus?: (e: AppEntry, layout: FocusableComponentLayout) => void; favorited?: boolean;
  /** Whether to overlay the category pill. Off inside a `Shelf`, whose heading already states
   *  the category — a pill repeating it on every tile is noise laid over the art. On for mixed
   *  lists (Home's Recent/Favorites, search results) where a tile's category is NOT implied by
   *  its surroundings, which is the only place it earns its space. */
  showCategory?: boolean;
  /** 'featured' renders a larger, wide-art lead tile (Home uses this for the first Recent
   *  entry, so the home isn't a flat uniform grid) instead of the standard 2:3 cover tile. Same
   *  Norigin `useFocusable` + `.focus-ring` + `useFocusScroll` wiring either way — only the
   *  size/art kind differs. See featuredTileArt.ts for the art-kind selection. */
  variant?: 'standard' | 'featured';
}) {
  const centerOnFocus = useFocusScroll();
  const { ref, focused, focusKey } = useFocusable({
    onEnterPress: () => onSelect(entry),
    onFocus: (layout) => { centerOnFocus(layout); onFocus?.(entry, layout); },
  });
  const onHoverFocus = useHoverFocus(focusKey);
  const featured = variant === 'featured';
  const artKind = featured ? featuredTileArt(entry).kind : 'cover-2:3';
  return (
    <button ref={ref} data-focusable="true" onClick={() => onSelect(entry)} onMouseEnter={onHoverFocus}
      className={`focus-ring group block overflow-hidden rounded-tile border border-line bg-surface text-left
        transition hover:border-line-strong hover:shadow-[0_14px_34px_-18px_rgba(0,0,0,0.85)] ${focused ? 'is-focused' : ''}`}
      style={{ width: featured ? 'calc(var(--tile) * 2 + var(--gap))' : 'var(--tile)' }}>
      <div className="relative transition duration-200 group-hover:brightness-[1.08]">
        {/* `active={focused}` is what makes "one decoder at a time" true: Norigin's
            SpatialNavigation core tracks a single global current focus key (getCurrentFocusKey),
            so at most one FocusableTile across the whole app — any grid, any screen — ever has
            `focused === true` at once. This isn't "each tile usually only has one focused" by
            convention; it's the one thing Norigin itself guarantees. */}
        <MotionArt name={entry.name} art={entry.art} kind={artKind} active={focused}
          className={featured ? 'aspect-video w-full' : 'aspect-[2/3] w-full'} />
        {favorited && (
          <span data-testid={`tile-fav-${entry.id}`} aria-label="Favorited"
            className="absolute right-2 top-2 rounded-full border border-white/10 bg-[rgba(8,9,12,0.6)] px-1.5 py-0.5 text-[0.7em] text-accent backdrop-blur-xs">
            ★
          </span>
        )}
        <div className="pointer-events-none absolute inset-x-0 bottom-0 h-2/3
          bg-gradient-to-t from-[rgba(8,9,12,0.94)] via-[rgba(8,9,12,0.35)] to-transparent" />
        {showCategory && (
          <span className="absolute left-2 top-2 rounded-full border border-white/10 bg-[rgba(8,9,12,0.55)]
            px-2 py-0.5 text-[0.6em] font-medium uppercase tracking-wider text-white/70 backdrop-blur-xs">
            {entry.category}
          </span>
        )}
        <div className={`absolute inset-x-0 bottom-0 ${featured ? 'p-4' : 'p-2.5'}`}>
          <div className={`truncate font-display font-semibold leading-tight text-fg ${featured ? 'text-[1.35em]' : 'text-[0.92em]'}`}>
            {entry.name}
          </div>
          {entry.subCategory && (
            <div className={`truncate text-muted ${featured ? 'text-[0.85em]' : 'text-[0.72em]'}`}>{entry.subCategory}</div>
          )}
        </div>
      </div>
    </button>
  );
}
