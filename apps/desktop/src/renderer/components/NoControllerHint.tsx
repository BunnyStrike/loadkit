import { useEffect, useMemo, useState } from 'react';
import { useAtomValue } from 'jotai';
import { platformAtom } from '../input/inputMode';
import { GamepadPoller, type GamepadPollerStatus } from '../input/GamepadPoller';
import { selectHintMessageKind, shouldShowNoControllerHint } from '../input/noControllerHint';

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
 *    measured 2026-09-0x: Steam assigns `AllowDesktopConfig = 1` to a non-Steam shortcut and never
 *    clears it for an Electron app (the in-game handshake that would clear it never fires), so
 *    every button/trigger becomes a mouse/keyboard event. Chromium never sees a gamepad
 *    (`connected: false`, same symptom as case 3 below), but the main-process evdev reader's
 *    device nodes for the emulated pads ARE open and simply never receive a button/HAT event —
 *    that's the signature this case names, and it's a more specific, more useful fix ("turn off
 *    Use Desktop Configuration in Launcher") than case 3's generic advice, which an operator tried
 *    with no effect.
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
  const [pastGrace, setPastGrace] = useState(false);
  // Most recent snapshot, used only to word the message (padCount/id/connected) — NOT the
  // show/hide decision, which is the sticky `everInputSeen` below.
  const [status, setStatus] = useState<GamepadPollerStatus>(() => readStatus());
  const [docFocused, setDocFocused] = useState(() => document.hasFocus());
  const [readerStats, setReaderStats] = useState(EMPTY_READER_STATS);

  useEffect(() => {
    setPastGrace(false);
    const t = setTimeout(() => setPastGrace(true), graceMs);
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

  // Separate poll for the main-process reader stats (an async IPC round-trip, unlike readStatus's
  // synchronous Gamepad API read) — same sticky stop-once-input-seen condition, and a stale
  // response arriving after unmount/after input was seen is simply dropped via `cancelled`.
  useEffect(() => {
    if (everInputSeen) return;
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
  }, [everInputSeen, pollIntervalMs, readReaderStats]);

  // Re-check focus on the window's own focus/blur events, not just the poll tick above — a
  // Steam-overlay toggle or alt-tab should update the message right away rather than waiting up
  // to `pollIntervalMs` (or forever, once `everInputSeen` has stopped the poll entirely).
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

  if (!shouldShowNoControllerHint({ platform, everInputSeen, pastGrace })) return null;

  const kind = selectHintMessageKind({
    docFocused,
    connected: status.connected,
    isGameMode: platform.isGameMode,
    readerDevicesOpen: readerStats.devices,
    readerIntentsEmitted: readerStats.intentsEmitted,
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
