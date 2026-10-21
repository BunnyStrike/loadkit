import { useEffect, useRef, useState } from 'react';
import { useAtomValue } from 'jotai';
import { useFocusable, setFocus, getCurrentFocusKey } from '@noriginmedia/norigin-spatial-navigation';
import type { GlyphFamily, LibraryGame, RecipeApplyStatus, RecipeEntry } from '@shared/types';
import { FocusProvider } from '../lib/FocusProvider';
import { dismissAll } from '../lib/prelaunch';
import { seenFixes } from '../lib/seenFixes';
import { applyAllThenLaunch, canApplyAll } from '../lib/applyAndPlay';
import { gameArt } from '../lib/gameDisplay';
import { FACE_LABELS } from '../input/glyphs';
import { modalityAtom } from '../input/inputMode';
import { Screen } from '../components/Screen';
import { isEditing } from '../input/navigation';
import { FocusButton } from '../components/FocusButton';
import { CoverArt } from '../components/CoverArt';

const PLAY_FOCUS_KEY = 'pre-launch::play';
const APPLY_FOCUS_KEY = 'pre-launch::apply';
const DETAILS_FOCUS_KEY = 'pre-launch::details';
const DISMISS_FOCUS_KEY = 'pre-launch::dismiss';
const DONE_FOCUS_KEY = 'pre-launch::done';

function Glyph({ label }: { label: string }) {
  return (
    <span aria-hidden className="grid h-[1.6em] w-[1.6em] shrink-0 place-items-center rounded-full bg-black/25 text-[0.75em] font-bold">
      {label}
    </span>
  );
}

function DismissCheckbox({ checked, onToggle }: { checked: boolean; onToggle: () => void }) {
  const { ref, focused } = useFocusable({ focusKey: DISMISS_FOCUS_KEY, onEnterPress: onToggle });
  return (
    <button ref={ref} type="button" role="checkbox" aria-checked={checked} onClick={onToggle}
      data-focusable="true" data-focus-key={DISMISS_FOCUS_KEY}
      className={`focus-ring flex items-center gap-[0.7em] self-start rounded-sm2 px-[0.4em] py-[0.3em] text-[0.85em] text-muted ${focused ? 'is-focused' : ''}`}>
      <span aria-hidden className={`grid h-[1.3em] w-[1.3em] place-items-center rounded-[0.3em] border border-line-strong text-[0.9em] font-bold
        ${checked ? 'border-accent bg-accent text-black' : 'bg-surface'}`}>{checked ? '✓' : ''}</span>
      Don&apos;t ask again for this game
    </button>
  );
}

/** Shown between pressing Play and the game actually starting, when Loadkit knows about fixes the
 *  user has neither applied nor dismissed.
 *
 *  THE DESIGN CONSTRAINT: this is a courtesy, never a gate. "Apply and play" holds default focus
 *  only once Loadkit has confirmed it can run every fix itself; until then (and whenever it cannot)
 *  "Play without" does, so the default action stays "carry on with what I pressed". Fix failures
 *  never stop the launch (see applyAllThenLaunch). X plays without, Y opens the details. */
export function PreLaunch({ entry, pending, notice, family = 'generic', loadStatus, applyRecipe, onLaunch, onPlay, onViewFixes, onDismissed, onDone }: {
  entry: LibraryGame;
  pending: RecipeEntry[];
  notice?: string;
  family?: GlyphFamily;
  /** Read-only check of one pending recipe against this install. */
  loadStatus: (recipe: RecipeEntry) => Promise<RecipeApplyStatus>;
  /** User-initiated apply of one recipe. */
  applyRecipe: (recipe: RecipeEntry) => Promise<{ ok: boolean; message?: string }>;
  /** Launch the game and stay on this screen (Apply and play, which may still need to show a notice). */
  onLaunch: () => void;
  /** Launch the game and leave this screen. */
  onPlay: () => void;
  onViewFixes: () => void;
  /** Called after the dismissal is persisted, so the caller can proceed to launch. */
  onDismissed: () => void;
  /** Leave this screen after Apply and play has already launched the game (only used to dismiss the failure notice). */
  onDone: () => void;
}) {
  const gameKey = `${entry.installed.store}:${entry.installed.appId}`;
  const gamepad = useAtomValue(modalityAtom) === 'gamepad';
  const labels = FACE_LABELS[family];
  const [dontAsk, setDontAsk] = useState(false);
  const [canApply, setCanApply] = useState(false);
  const [applying, setApplying] = useState(false);
  const [launchedNotice, setLaunchedNotice] = useState<string | undefined>();
  const busy = useRef(false);
  /** Set once the game has been started from this sheet: nothing here may launch it again. */
  const launched = useRef(false);
  /** Set when this screen unmounts (Back, bumpers, top-bar nav): a still-running Apply and play must not launch afterwards. */
  const abandoned = useRef(false);
  useEffect(() => {
    abandoned.current = false;
    // Capture phase, so App's Back handler never sees Escape while fixes are being applied.
    const onEscape = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || !busy.current) return;
      e.preventDefault(); e.stopImmediatePropagation();
    };
    window.addEventListener('keydown', onEscape, true);
    return () => { abandoned.current = true; window.removeEventListener('keydown', onEscape, true); };
  }, []);

  useEffect(() => {
    let alive = true;
    Promise.all(pending.map((r) => loadStatus(r)))
      .then((statuses) => { if (alive) setCanApply(canApplyAll(statuses)); })
      .catch(() => { if (alive) setCanApply(false); });
    return () => { alive = false; };
    // The pending set is fixed for the life of this screen.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const persistDismissal = () => { if (dontAsk) dismissAll(gameKey, pending.map((r) => r.id)); };
  const playWithout = () => {
    if (busy.current || launched.current) return;
    launched.current = true;
    if (dontAsk) { persistDismissal(); onDismissed(); } else onPlay();
  };
  const details = () => { if (!busy.current && !launched.current) onViewFixes(); };
  const applyAndPlay = async () => {
    if (busy.current || launched.current) return;
    busy.current = true;
    setApplying(true);
    const result = await applyAllThenLaunch(
      { apply: applyRecipe, launch: async () => { if (abandoned.current) return; launched.current = true; onLaunch(); } },
      pending,
    );
    busy.current = false;
    if (abandoned.current) return;
    setApplying(false);
    if (result.notice) setLaunchedNotice(result.notice);
    else { persistDismissal(); onDone(); }
  };

  // X and Y reach this screen as synthetic 'x' keydowns from InputBridge and (for Y) App's onSearch;
  // the same window-listener pattern the Games tiles use for X.
  const handlers = useRef({ playWithout, details });
  useEffect(() => { handlers.current = { playWithout, details }; });
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.repeat || e.isComposing || isEditing(e.target) || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === 'x') { e.preventDefault(); handlers.current.playWithout(); }
      else if (e.key === 'y') { e.preventDefault(); handlers.current.details(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const { ref: rootRef, focusKey: rootKey } = useFocusable({
    focusKey: 'pre-launch-root', trackChildren: true, saveLastFocusedChild: true, forceFocus: true,
    preferredChildFocusKey: PLAY_FOCUS_KEY,
  });

  // The tile that held focus unmounts the instant this screen replaces it, so focus is explicitly
  // re-targeted or every D-pad press no-ops. Play without first; Apply and play takes over once it exists.
  useEffect(() => { setFocus(PLAY_FOCUS_KEY); }, []);
  // Showing the sheet is showing these fixes: they stop counting as new.
  useEffect(() => { seenFixes.markSeen(gameKey, pending.map((r) => r.id)); }, [gameKey, pending]);
  useEffect(() => {
    if (!canApply) return;
    const current = getCurrentFocusKey();
    if (!current || current === PLAY_FOCUS_KEY || current === 'pre-launch-root') setFocus(APPLY_FOCUS_KEY);
  }, [canApply]);
  useEffect(() => { if (launchedNotice) setFocus(DONE_FOCUS_KEY); }, [launchedNotice]);

  const shownNotice = launchedNotice ?? notice;
  const count = pending.length;

  return (
    <FocusProvider value={rootKey}>
      <Screen ref={rootRef} width="sheet" align="center">
        <div className="flex flex-col gap-[1.4em] rounded-[1.5em] border border-line-strong bg-s2 p-[2em] shadow-[0_30px_80px_rgba(0,0,0,0.6)]">
          <div className="flex items-center gap-[1.2em]">
            <CoverArt name={entry.installed.name} art={gameArt(entry)} kind="cover-2:3" className="h-[6em] w-[4em] shrink-0 rounded-[0.7em]" />
            <div className="min-w-0">
              <p className="font-mono text-[0.75em] uppercase tracking-[0.14em] text-accent">Before you play</p>
              <h1 className="mt-1 line-clamp-2 break-words font-display text-[2em] font-extrabold leading-none text-fg">{entry.installed.name}</h1>
              <p className="mt-1.5 text-[0.95em] text-muted">
                {launchedNotice ? 'The game has started.' : count === 1 ? "1 fix for this game isn't applied yet." : `${count} fixes for this game aren't applied yet.`}
              </p>
            </div>
          </div>
          {shownNotice ? <p role="status" className="text-[0.85em] text-muted">{shownNotice}</p> : null}
          {launchedNotice ? null : (
            <ul className="flex flex-col gap-[0.6em]">
              {pending.slice(0, 3).map((r) => (
                <li key={r.id} className="flex items-center gap-[0.9em] rounded-[0.9em] bg-surface px-[1em] py-[0.8em]">
                  <span aria-hidden className="grid h-[1.4em] w-[1.4em] shrink-0 place-items-center rounded-[0.35em] bg-accent text-[0.85em] font-extrabold text-black">✓</span>
                  <span className="min-w-0 truncate text-[0.95em] font-semibold text-fg">{r.title}</span>
                </li>
              ))}
              {/* Never claim a count the list does not show. */}
              {count > 3 ? <li className="px-[1em] text-[0.85em] text-muted-2">and {count - 3} more</li> : null}
            </ul>
          )}
          {launchedNotice ? (
            <div><FocusButton focusKey={DONE_FOCUS_KEY} variant="primary" onPress={onDone}>Back to Games</FocusButton></div>
          ) : (
            <>
              <div data-testid="pre-launch-actions" className="flex flex-row flex-wrap gap-[0.8em]">
                {canApply ? (
                  <FocusButton focusKey={APPLY_FOCUS_KEY} variant="primary" onPress={applyAndPlay} ariaDisabled={applying} className="gap-[0.7em]">
                    {gamepad ? <Glyph label={labels.confirm} /> : null}{applying ? 'Applying…' : 'Apply and play'}
                  </FocusButton>
                ) : null}
                <FocusButton focusKey={PLAY_FOCUS_KEY} variant="secondary" onPress={playWithout} ariaDisabled={applying} className="gap-[0.7em]">
                  {gamepad ? <Glyph label={labels.altAction} /> : null}Play without
                </FocusButton>
                <FocusButton focusKey={DETAILS_FOCUS_KEY} variant="secondary" onPress={details} ariaDisabled={applying} className="gap-[0.7em]">
                  {gamepad ? <Glyph label={labels.north} /> : null}Details
                </FocusButton>
              </div>
              <DismissCheckbox checked={dontAsk} onToggle={() => setDontAsk((v) => !v)} />
            </>
          )}
        </div>
      </Screen>
    </FocusProvider>
  );
}
