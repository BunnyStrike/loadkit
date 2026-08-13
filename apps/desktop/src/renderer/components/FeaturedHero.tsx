import { useAtomValue, useSetAtom } from 'jotai';
import { useFocusable } from '@noriginmedia/norigin-spatial-navigation';
import type { AppEntry } from '@shared/types';
import { MotionArt } from './MotionArt';
import { focusedEntryAtom } from '../lib/focusedEntry';
import { heroArt } from '../lib/heroArt';
import { heroActionFocusAtom } from '../lib/heroFocus';
import { HOME_HERO_PLAY_FOCUS_KEY, HOME_HERO_DETAILS_FOCUS_KEY } from '../lib/focusKeys';

/**
 * A Play/Details quick action inside the hero. A real Norigin focusable (`.focus-ring`), same
 * shape as Detail's own `Action` button, registered directly under Home's ambient FocusProvider
 * (FeaturedHero opens no FocusProvider of its own — two buttons don't need shelf-style
 * trackChildren/saveLastFocusedChild bookkeeping) so D-pad/keyboard Up from the first shelf
 * reaches it via Norigin's ordinary geometry-based navigation (see Home.tsx's doc comment for
 * why no explicit setFocus wiring is needed for that).
 *
 * Deliberately does NOT call useFocusScroll's centerOnFocus: that hook centers a focused node
 * in the space BELOW the sticky hero (it subtracts the hero's own height from the scrollable
 * band). These buttons live INSIDE the sticky hero itself, so the same math would try to scroll
 * the sticky (non-moving) hero into a band that excludes it — centering shelf tiles below the
 * hero is what needs to keep working here (unaffected by this change), not centering the hero's
 * own controls.
 */
function HeroAction({ label, variant, action, focusKey, onPress }: {
  label: string; variant: 'primary' | 'secondary'; action: 'play' | 'details'; focusKey: string; onPress: () => void;
}) {
  const setHeroAction = useSetAtom(heroActionFocusAtom);
  const { ref, focused } = useFocusable({
    focusKey,
    onEnterPress: onPress,
    onFocus: () => setHeroAction(action),
    onBlur: () => setHeroAction((current) => (current === action ? null : current)),
  });
  const styles = variant === 'primary'
    ? 'bg-accent text-accent-ink hover:brightness-110 shadow-[0_0_20px_-4px_var(--accent-glow)]'
    : 'border border-line-strong bg-surface/80 text-fg hover:bg-surface-2';
  return (
    <button ref={ref} data-focusable="true" onClick={onPress}
      className={`focus-ring rounded-sm2 px-6 py-2.5 font-display text-[0.9em] font-semibold uppercase tracking-wider
        transition ${styles} ${focused ? 'is-focused' : ''}`}>
      {label}
    </button>
  );
}

export function FeaturedHero({ onPlay, onDetails, favoriteIds }: {
  // Both resolve to the SAME navigation today (opening the Detail screen for the focused
  // entry) — Home has no separate "launch without navigating" path, and the real
  // install/launch state machine (installed? chrome present? steam running?) lives entirely in
  // Detail's own component state, not anything Home can drive standalone. Two named props
  // (rather than one shared `onOpen`) keep Play and Details free to diverge later without
  // another prop-plumbing pass, while today's wiring stays "reuse what already exists" per the
  // task brief (no new launch/nav path invented).
  onPlay: (e: AppEntry) => void;
  onDetails: (e: AppEntry) => void;
  favoriteIds: string[];
}) {
  const entry = useAtomValue(focusedEntryAtom);
  const art = entry ? heroArt(entry) : null;
  return (
    <div data-hero className="sticky top-0 z-10 overflow-hidden"
      // 38% of the REAL viewport at any --ui-scale (App.tsx/uiScale.ts scales the whole shell
      // up to ~2.5x for a 4K TV panel via CSS `zoom`, which also magnifies any px length
      // resolved from a descendant's own vh — see .app-root's comment in globals.css for the
      // same pre-divide-then-zoom-cancels-out trick). Without dividing back out here, a `zoom:
      // 2` tv-mode hero at "38vh" renders ~76% of the panel and pushes the first shelf off
      // screen, which is exactly the Task-1-review regression this guards against.
      style={{ height: 'calc(38vh / var(--ui-scale, 1))' }}>
      {entry && art && (
        // key={entry.id} remounts this whole layer on every focus change, which is what drives
        // the crossfade below: `.hero-fade` (a ~250ms opacity keyframe, see globals.css) plays on
        // the fresh instance while the previous one is simply gone (no exit animation) — a plain
        // fade-in of the incoming art rather than the old `tile-in` entrance (translateY + scale),
        // which was built for tiles appearing, not for one hero cross-dissolving into the next.
        <div key={entry.id} className="absolute inset-0 hero-fade">
          <div className="absolute inset-0">
            {art.useBlurCoverFallback ? (
              <MotionArt name={entry.name} art={entry.art} kind="cover-2:3" active
                className="h-full w-full scale-110 blur-[2px]" />
            ) : (
              <MotionArt name={entry.name} art={entry.art} kind="hero-wide" active
                className="absolute inset-0 h-full w-full" />
            )}
          </div>
          <div className="absolute inset-0 bg-gradient-to-t from-[rgba(8,9,12,0.96)] via-[rgba(8,9,12,0.55)] to-[rgba(8,9,12,0.25)]" />
          <div className="absolute inset-x-0 bottom-0 flex items-end justify-between gap-6 px-shell pb-6">
            <div className="min-w-0">
              {art.logo ? (
                <img src={art.logo.url} alt={entry.name}
                  className="max-h-[6em] max-w-[70%] object-contain object-left-bottom drop-shadow-[0_6px_22px_rgba(0,0,0,0.6)]" />
              ) : (
                <div className="font-display text-[2.4em] font-bold leading-none tracking-tight text-fg">{entry.name}</div>
              )}
              <div className="mt-2 text-[0.9em] uppercase tracking-wider text-muted">
                {entry.category}{entry.subCategory ? ` · ${entry.subCategory}` : ''}
                {favoriteIds.includes(entry.id) ? ' · ★' : ''}
              </div>
            </div>
            <div className="flex shrink-0 gap-3">
              <HeroAction label="Play" variant="primary" action="play"
                focusKey={HOME_HERO_PLAY_FOCUS_KEY} onPress={() => onPlay(entry)} />
              <HeroAction label="Details" variant="secondary" action="details"
                focusKey={HOME_HERO_DETAILS_FOCUS_KEY} onPress={() => onDetails(entry)} />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
