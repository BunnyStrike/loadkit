import { useEffect, useState } from 'react';
import { useAtomValue, useSetAtom } from 'jotai';
import { useFocusable } from '@noriginmedia/norigin-spatial-navigation';
import type { AppEntry } from '@shared/types';
import { MotionArt } from './MotionArt';
import { focusedEntryAtom } from '../lib/focusedEntry';
import { heroArt } from '../lib/heroArt';
import { heroActionFocusAtom } from '../lib/heroFocus';
import { HOME_HERO_PRIMARY_FOCUS_KEY, HOME_HERO_DETAILS_FOCUS_KEY } from '../lib/focusKeys';

/**
 * Whether the focused entry is already installed via Loadkit's own installer, so the hero's
 * primary action can decide between "Play" (launch directly, no navigation) and "Open" (fall
 * through to Detail — covers not-yet-installed, web-tile/Steam-shortcut, and
 * not-available-on-this-platform entries alike, all of which resolve their real state only
 * inside Detail's own component effects).
 *
 * `window.loadkit.isInstalled` is a single safe IPC call for ANY entry: `createInstaller`'s
 * internal `resolve()` (main/installer/index.ts) returns `undefined` for an entry with no source
 * on this platform, and `isInstalled` short-circuits to `false` in that case rather than
 * throwing. That means this hook can ask the one question the hero needs — "would Play actually
 * do something?" — without first re-deriving Detail's own isInstallable/isWebTile/
 * notAvailableHere branching (subtitle(), resolveSource(), platform threading, Steam/chrome
 * status...). THAT branching is what would have been "duplicating Detail's state machine"; this
 * is one existing, self-contained IPC call reused as-is.
 *
 * Defaults to (and resets to, per entry) `false` — the honest "don't know yet, so don't claim
 * Play" state — rather than caching across entries, so panning quickly across a shelf can never
 * leave a stale "Play" showing for a different, not-actually-installed entry.
 */
function useIsInstalled(entry: AppEntry | null): boolean {
  const [installed, setInstalled] = useState(false);
  useEffect(() => {
    setInstalled(false);
    if (!entry || !window.loadkit) return;
    let cancelled = false;
    window.loadkit.isInstalled(entry).then((v) => { if (!cancelled) setInstalled(v); }).catch(() => {});
    return () => { cancelled = true; };
  }, [entry?.id]);
  return installed;
}

/**
 * One hero quick action. A real Norigin focusable (`.focus-ring`), same shape as Detail's own
 * `Action` button, registered directly under Home's ambient FocusProvider (FeaturedHero opens no
 * FocusProvider of its own — two buttons don't need shelf-style trackChildren/
 * saveLastFocusedChild bookkeeping) so D-pad/keyboard Up from the first shelf reaches it through
 * Norigin's ordinary geometry-based navigation (see Home.tsx's doc comment for why no explicit
 * setFocus wiring is needed for that direction).
 *
 * Publishes its OWN current label (not a fixed per-button tag) to heroActionFocusAtom while
 * focused, via an effect keyed on `[focused, label]` rather than onFocus/onBlur callbacks — the
 * primary action's label can change out from under an already-focused button (useIsInstalled
 * resolving from false to true after the user has already moved onto it), and the effect form
 * re-syncs the hint on that label change too, not only on a focus transition. The cleanup clears
 * the atom only if it's still THIS action's own label, so a Play→Details focus move (blur fires
 * before the next focus) can't have the outgoing button's cleanup clobber the incoming button's
 * value.
 *
 * Deliberately does NOT call useFocusScroll's centerOnFocus: that hook centers a focused node in
 * the space BELOW the sticky hero (it subtracts the hero's own height from the scrollable band).
 * These buttons live INSIDE the sticky hero itself, so the same math would try to scroll the
 * sticky (non-moving) hero into a band that excludes it — centering shelf tiles below the hero is
 * what needs to keep working here (unaffected by this change), not centering the hero's own
 * controls.
 */
function HeroAction({ label, variant, focusKey, onPress }: {
  label: string; variant: 'primary' | 'secondary'; focusKey: string; onPress: () => void;
}) {
  const setHeroAction = useSetAtom(heroActionFocusAtom);
  const { ref, focused } = useFocusable({ focusKey, onEnterPress: onPress });
  useEffect(() => {
    if (!focused) return;
    setHeroAction(label);
    return () => setHeroAction((current) => (current === label ? null : current));
  }, [focused, label, setHeroAction]);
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

export function FeaturedHero({ onOpen, favoriteIds }: {
  // Navigates to the Detail screen for the given entry — the SAME handler Home already passes to
  // every shelf tile (FocusableTile's onSelect). The hero's secondary "Details" action always
  // calls it; the primary action falls through to it too whenever the focused entry isn't (yet)
  // confirmed installed (see useIsInstalled above). Not-yet-installed, web-tile/Steam-shortcut,
  // and not-available-here entries all resolve their real launch/install state only inside
  // Detail's own component state — Home has nothing better to offer them than opening Detail,
  // same as before this task.
  onOpen: (e: AppEntry) => void;
  favoriteIds: string[];
}) {
  const entry = useAtomValue(focusedEntryAtom);
  const art = entry ? heroArt(entry) : null;
  const installed = useIsInstalled(entry);

  function onPrimaryPress() {
    if (!entry) return;
    if (installed && window.loadkit) {
      // The same two calls Detail's own onLaunchApp makes (screens/Detail.tsx): launch, then
      // record it for the Recent shelf — both fire-and-forget from here, same as Detail's own
      // recordLaunch call. A launch failure has nowhere to surface a note in this compact hero
      // (unlike Detail, which has a dedicated notes area); Details/Detail remains the full
      // diagnostic path if a launch silently doesn't work.
      window.loadkit.launchApp(entry).catch(() => {});
      window.loadkit.recordLaunch(entry.id).catch(() => {});
      return;
    }
    onOpen(entry);
  }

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
              <HeroAction label={installed ? 'Play' : 'Open'} variant="primary"
                focusKey={HOME_HERO_PRIMARY_FOCUS_KEY} onPress={onPrimaryPress} />
              <HeroAction label="Details" variant="secondary"
                focusKey={HOME_HERO_DETAILS_FOCUS_KEY} onPress={() => onOpen(entry)} />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
