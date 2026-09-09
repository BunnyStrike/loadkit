import { useEffect, useMemo, useState } from 'react';
import { useAtomValue } from 'jotai';
import { platformAtom, sawNonGamepadInputAtom } from '../input/inputMode';
import { GamepadPoller, type GamepadPollerStatus } from '../input/GamepadPoller';
import { expectsController, selectHintMessageKind, shouldShowNoControllerHint } from '../input/noControllerHint';

const GRACE_MS = 6000;
const POLL_INTERVAL_MS = 500;

// Same "no themed token for this" idiom RecipeView.tsx/Login.tsx use for warning text
// (`var(--danger, #ff5f6d)`) — reused here rather than inventing a new token for one banner.
const WARN = 'text-[color:var(--danger,#ff5f6d)]';
const WARN_BORDER = 'border-[color:var(--danger,#ff5f6d)]';

const EMPTY_READER_STATS = { devices: 0, eventsRead: 0, intentsEmitted: 0 };

/**
 * Non-blocking, on-screen hint for controller failures that look identical to a hang to an
 * operator: keyboard/mouse still work, but the pad does nothing. FOUR different failure modes
 * present this way and need different fixes, so the message distinguishes them (see
 * `selectHintMessageKind` in `../input/noControllerHint`):
 *
 * 1. The document/window isn't focused (`!document.hasFocus()`) — OUR bug, not a Steam config
 *    problem. Measured 2026-07-30 via CDP on a real Valve Steam Machine: `navigator.getGamepads()`
 *    returned four permanent nulls while the OS held a live controller open and fed it 1.1MB of
 *    real input in 45s — Chromium only exposes gamepads to a focused document, full stop. Checked
 *    first because, unaddressed, it would otherwise be misreported as case 2 below and send the
 *    operator to fix a Steam Input setting that was never broken.
 * 2. Steam is feeding the shortcut's DESKTOP layout instead of the gamepad (`desktopLayout`) —
 *    measured 2026-09-04: Steam assigns `AllowDesktopConfig = 1` to a non-Steam shortcut and never
 *    clears it for an Electron app (the in-game handshake that would clear it never fires), so
 *    every button/trigger becomes a mouse/keyboard event. Chromium never sees a gamepad
 *    (`connected: false`, same symptom as case 3 below), but the main-process evdev reader's
 *    device nodes for the emulated pads ARE open and simply never receive a button/HAT event —
 *    that's the signature this case names, and it's a more specific, more useful fix ("turn off
 *    Use Desktop Configuration in Launcher") than case 3's generic advice, which an operator tried
 *    with no effect. This alone is ALSO exactly what a healthy, merely-untouched launch looks like
 *    (the evdev nodes open within a second of any Game Mode launch, and zero intents is true of
 *    every session before the first press), so it additionally requires
 *    `sawNonGamepadInputAtom` — true only once a REAL mouse/keyboard event has been observed since
 *    launch (see `../input/useInput.ts`) — before this case is selected; see the discriminator's
 *    own rationale in `selectHintMessageKind` (`../input/noControllerHint.ts`).
 * 3. No gamepad object visible at all, document IS focused, and the reader signature above does
 *    NOT hold (`noPad`) — the original hit: Steam Input only feeds its emulated pad when the
 *    shortcut's controller layout is a Gamepad template; on a desktop/keyboard-mouse layout the
 *    presses become mouse/keyboard events and the emulated pad never appears.
 * 4. A gamepad IS visible but produces no input (`status.connected === true`, no intent ever
 *    seen) — the Steam Machine measurement: Steam Input can expose several emulated pads at
 *    once (`pad 0`/`1`/`2`), routes the real controller to only one, and which one shifts across
 *    suspend/resume. A fresh launch can correctly bind the live pad and still show this if
 *    Chromium hasn't surfaced it as the reported pad, or Steam simply isn't feeding it.
 *
 * `document.hasFocus()` is read live and re-checked on the window's `focus`/`blur` events (not
 * just the poll interval) so the message never sits stale after a Steam-overlay toggle or
 * alt-tab. This component only ever READS focus state — it never calls `.focus()` itself, which
 * would be an absurd feedback loop for a diagnostic about focus.
 *
 * `getStatus`/`getReaderStats`/`graceMs`/`pollIntervalMs` are injectable for tests; production
 * callers take the defaults (own GamepadPoller instance, `window.loadkit.getGamepadReaderStats`,
 * real interval, 6s grace).
 */
export function NoControllerHint({
  getStatus,
  getReaderStats,
  graceMs = GRACE_MS,
  pollIntervalMs = POLL_INTERVAL_MS,
}: {
  getStatus?: () => GamepadPollerStatus;
  getReaderStats?: () => Promise<{ devices: number; eventsRead: number; intentsEmitted: number }>;
  graceMs?: number;
  pollIntervalMs?: number;
} = {}) {
  const platform = useAtomValue(platformAtom);
  const sawNonGamepadInputSinceLaunch = useAtomValue(sawNonGamepadInputAtom);
  // Own poller instance: getStatus() is documented as a pure, side-effect-free read (see
  // GamepadPoller.ts), safe to call from an independent instance rather than threading the
  // one useInput() already owns through props.
  const poller = useMemo(() => new GamepadPoller(), []);
  const readStatus = useMemo(() => getStatus ?? (() => poller.getStatus()), [getStatus, poller]);
  const readReaderStats = useMemo(
    () => getReaderStats ?? (() => window.loadkit.getGamepadReaderStats()),
    [getReaderStats],
  );

  const [everInputSeen, setEverInputSeen] = useState(false);
  // Stored WITH the graceMs the timer was armed for, so a changed graceMs makes the old verdict
  // stale by derivation instead of by a `setPastGrace(false)` write at the top of the effect. That
  // write ran a render LATE (effects run after the render that changed the prop), so for one frame
  // the banner still reflected the previous grace window, and it cost a cascading re-render
  // (react-hooks/set-state-in-effect).
  const [grace, setGrace] = useState<{ ms: number; past: boolean }>({ ms: graceMs, past: false });
  const pastGrace = grace.ms === graceMs && grace.past;
  // Most recent snapshot, used only to word the message (padCount/id/connected) — NOT the
  // show/hide decision, which is the sticky `everInputSeen` below.
  const [status, setStatus] = useState<GamepadPollerStatus>(() => readStatus());
  const [docFocused, setDocFocused] = useState(() => document.hasFocus());
  const [pageHidden, setPageHidden] = useState(() => document.hidden);
  const [readerStats, setReaderStats] = useState(EMPTY_READER_STATS);

  // Whether this render will actually put the banner on screen — the same call the early return
  // below makes.
  const hintWillRender = shouldShowNoControllerHint({ platform, everInputSeen, pastGrace });
  // Whether this device class could EVER show the banner this session — a coarser, session-long
  // version of `hintWillRender` that deliberately does NOT flip false during the grace window.
  // Used only to gate the reader-stats poll below: on a device class that never expects a
  // controller (a plain desktop dev machine, say), `hintWillRender` is false for the component's
  // entire lifetime and this poll would otherwise run its 2Hz IPC round-trip forever for a banner
  // that can structurally never appear. Gating on the finer `hintWillRender` instead (i.e. also
  // pausing through the grace window) would race the very first eligible tick: `pastGrace` and
  // this poll's restart would land on the same timer tick, and the poll's own interval doesn't
  // fire until one MORE `pollIntervalMs` after it (re)starts — so the reader-derived message
  // would be one full pollIntervalMs stale exactly when the banner first appears.
  const controllerExpected = expectsController(platform);

  useEffect(() => {
    const t = setTimeout(() => setGrace({ ms: graceMs, past: true }), graceMs);
    return () => clearTimeout(t);
  }, [graceMs]);

  useEffect(() => {
    if (everInputSeen) return; // sticky — stop polling once real input has driven the UI
    const id = setInterval(() => {
      const s = readStatus();
      setStatus(s);
      if (s.hasInput) setEverInputSeen(true);
    }, pollIntervalMs);
    return () => clearInterval(id);
  }, [everInputSeen, pollIntervalMs, readStatus]);

  // Fix (2026-09-04): an intent delivered through the main-process evdev reader is controller
  // input too, and must flip `everInputSeen` the same as a Chromium-visible pad does above.
  // `readStatus`'s `hasInput` comes ONLY from `navigator.getGamepads()` (GamepadPoller), which is
  // exactly the source Steam Game Mode's Chromium build never populates for the desktop layout's
  // successor state — see this file's class-level doc comment and useInput.ts, which bypasses
  // the Gamepad API on purpose for that reason. Measured on hardware (Loadkit 0.1.18): the
  // operator navigated and opened items with the evdev-delivered intents (`intentsEmitted: 1`,
  // `padCount: 0`), yet this banner stayed on screen forever because `hasInput` never went true.
  // Guarded the same way useInput.ts guards `window.loadkit?.onGamepadIntent` — undefined in
  // test/harness contexts where the preload script never ran.
  useEffect(() => {
    const unsub = window.loadkit?.onGamepadIntent?.(() => setEverInputSeen(true));
    return () => unsub?.();
  }, []);

  // Separate poll for the main-process reader stats (an async IPC round-trip, unlike readStatus's
  // synchronous Gamepad API read). Stops on the same sticky stop-once-input-seen condition, AND
  // when this device class could never show the banner at all (`controllerExpected`), AND while
  // the window is blurred/hidden (`docFocused`/`pageHidden`, re-checked live below) — this is a
  // couch app; an unbounded 2Hz IPC round-trip for a banner that can never appear (or that nobody
  // can currently see) is not acceptable long-term. A stale response arriving after unmount/after
  // any of these flip is simply dropped via `cancelled`. Safe to pause on blur: an unfocused
  // document always renders the 'unfocused' message (see `selectHintMessageKind`'s focus
  // short-circuit), which never reads `readerStats` anyway, so pausing here can never leave a
  // stale reader-derived message on screen.
  useEffect(() => {
    if (everInputSeen || !controllerExpected || !docFocused || pageHidden) return;
    let cancelled = false;
    const id = setInterval(() => {
      readReaderStats()
        .then((s) => { if (!cancelled) setReaderStats(s); })
        .catch(() => { /* diagnostic-only: a failed read just keeps the last known stats */ });
    }, pollIntervalMs);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [everInputSeen, controllerExpected, docFocused, pageHidden, pollIntervalMs, readReaderStats]);

  // Re-check focus on the window's own focus/blur events, not just the poll tick above — a
  // Steam-overlay toggle or alt-tab should update the message right away rather than waiting up
  // to `pollIntervalMs` (or forever, once `everInputSeen` has stopped the poll entirely). Also
  // what pauses/resumes the reader-stats poll above.
  useEffect(() => {
    const onFocus = () => setDocFocused(true);
    const onBlur = () => setDocFocused(false);
    window.addEventListener('focus', onFocus);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('blur', onBlur);
    };
  }, []);

  // Minimized/occluded is a distinct signal from blur (a Steam overlay can blur without hiding),
  // and is the other half of what pauses the reader-stats poll above.
  useEffect(() => {
    const onVisibility = () => setPageHidden(document.hidden);
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, []);

  if (!hintWillRender) return null;

  const kind = selectHintMessageKind({
    docFocused,
    connected: status.connected,
    isGameMode: platform.isGameMode,
    readerDevicesOpen: readerStats.devices,
    readerIntentsEmitted: readerStats.intentsEmitted,
    sawNonGamepadInputSinceLaunch,
  });

  return (
    <div
      role="status"
      data-testid="no-controller-hint"
      className={`mx-1 mt-2 rounded-sm2 border ${WARN_BORDER} bg-surface/80 p-2.5 text-[0.85em] ${WARN} backdrop-blur-xl`}
    >
      {kind === 'unfocused' ? (
        <>
          This window doesn't have input focus, so the controller can't be seen — Chromium only
          reports gamepads to a focused window. This is a Loadkit bug, not a Steam setting; try
          alt-tabbing back to Loadkit or restarting it. Keyboard and mouse work in the meantime.
        </>
      ) : kind === 'silentPad' ? (
        <>
          Controller detected ({status.padCount} pad{status.padCount === 1 ? '' : 's'}, e.g. "
          {status.id}") but it isn't sending input. Steam may be routing the real controller to a
          different emulated pad — try reconnecting it, or in Steam: press the Steam button →
          Controller Settings. Keyboard and mouse work in the meantime.
        </>
      ) : kind === 'desktopLayout' ? (
        <>
          Steam is sending Loadkit its Desktop layout, so the controller acts as a mouse. In
          Steam: Loadkit → Properties → Controller → turn off "Use Desktop Configuration in
          Launcher", then relaunch Loadkit.
        </>
      ) : (
        <>
          No controller detected. In Steam: press the Steam button → Controller Settings, and
          choose a Gamepad template. Keyboard and mouse work in the meantime.
        </>
      )}
    </div>
  );
}
