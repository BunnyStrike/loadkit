import { useEffect } from 'react';
import { useFocusable, setFocus } from '@noriginmedia/norigin-spatial-navigation';
import type { LibraryGame, RecipeEntry } from '@shared/types';
import { FocusProvider } from '../lib/FocusProvider';
import { dismissAll, pendingSummary } from '../lib/prelaunch';
import { Screen } from '../components/Screen';

const PLAY_FOCUS_KEY = 'pre-launch::play';

/** Shown between pressing Play and the game actually starting, when Loadkit knows about fixes the
 *  user has neither applied nor dismissed.
 *
 *  THE DESIGN CONSTRAINT: this is a courtesy, never a gate. On a couch/TV device an interstitial
 *  that can wedge is worse than no interstitial at all, so **Play Anyway holds default focus** —
 *  the default action of a screen the user did not ask for must be "carry on with what I pressed".
 *  Everything that decides whether to show this at all fails toward launching (see App.tsx).
 *
 *  It is deliberately NOT shown when Play is pressed on the game's own details screen: the whole
 *  point is "you might not know these exist", and there the user is looking straight at them. */
export function PreLaunch({ entry, pending, onPlay, onViewFixes, onDismissed }: {
  entry: LibraryGame;
  pending: RecipeEntry[];
  onPlay: () => void;
  onViewFixes: () => void;
  /** Called after the dismissal is persisted, so the caller can proceed to launch. */
  onDismissed: () => void;
}) {
  const gameKey = `${entry.installed.store}:${entry.installed.appId}`;

  const play = () => onPlay();
  const dismissAndPlay = () => {
    dismissAll(gameKey, pending.map((r) => r.id));
    onDismissed();
  };

  // A registered root with forceFocus, so the D-pad safety net's fallback has somewhere to land
  // on this screen too (the FocusProvider used to name an unregistered key — see GameDetails).
  // Play anyway still takes mount focus explicitly below; the root never steals it.
  const { ref: rootRef, focusKey: rootKey } = useFocusable({
    focusKey: 'pre-launch-root', trackChildren: true, saveLastFocusedChild: true, forceFocus: true,
    preferredChildFocusKey: PLAY_FOCUS_KEY,
  });
  const { ref: playRef, focused: playFocused } = useFocusable({
    focusKey: PLAY_FOCUS_KEY, onEnterPress: play,
  });
  const { ref: viewRef, focused: viewFocused } = useFocusable({ onEnterPress: onViewFixes });
  const { ref: neverRef, focused: neverFocused } = useFocusable({ onEnterPress: dismissAndPlay });

  // The tile that held focus unmounts the instant this screen replaces it, so focus has to be
  // explicitly re-targeted or it falls off the focus tree and every D-pad press no-ops — the same
  // trap the manual-add name field documents. Targeting Play specifically is what makes
  // "press Enter again to just play" true.
  useEffect(() => { setFocus(PLAY_FOCUS_KEY); }, []);

  const btn = (focused: boolean, primary = false) =>
    `focus-ring w-full rounded-sm2 border px-4 py-2.5 text-left text-[0.9em] transition-colors ${
      focused ? 'border-info bg-surface-2 text-fg is-focused' : 'border-line bg-surface text-muted'
    } ${primary ? 'font-semibold' : ''}`;

  return (
    <FocusProvider value={rootKey}>
      <Screen ref={rootRef} width="narrow" align="center" className="max-w-[34rem] p-6 pt-6">
        <h1 className="font-display text-[1.15em] font-semibold leading-tight text-fg">
          {pendingSummary(entry.installed.name, pending.length)}
        </h1>
        <ul className="mt-3 space-y-1">
          {pending.slice(0, 3).map((r) => (
            <li key={r.id} className="truncate text-[0.85em] text-muted">• {r.title}</li>
          ))}
          {/* Never claim a count the list does not show. */}
          {pending.length > 3 ? (
            <li className="text-[0.85em] text-muted-2">and {pending.length - 3} more</li>
          ) : null}
        </ul>

        <div className="mt-5 space-y-2">
          <button ref={playRef as React.RefObject<HTMLButtonElement>} type="button"
            onClick={play} className={btn(playFocused, true)}>
            Play anyway
          </button>
          <button ref={viewRef as React.RefObject<HTMLButtonElement>} type="button"
            onClick={onViewFixes} className={btn(viewFocused)}>
            View fixes
          </button>
          <button ref={neverRef as React.RefObject<HTMLButtonElement>} type="button"
            onClick={dismissAndPlay} className={btn(neverFocused)}>
            Don&apos;t show this again for {entry.installed.name}
          </button>
        </div>
      </Screen>
    </FocusProvider>
  );
}
