// Wraps the evdev reader's per-intent callback (src/main/gamepad/index.ts's `onIntent`) so the
// diagnostics snapshot stays current while a pad is actually in use — kept in its own file, no
// Electron import, so it's unit-testable with vitest fake timers (matching how every other piece
// of this feature — DeviceIntentState, RepeatEmitter, createFocusRefireThrottle — is factored).
import type { NavIntent } from '../../shared/types';
import { createFocusRefireThrottle } from '../steam/force-input';

export interface GamepadIntentForwarderDeps {
  /** Forwards the intent to the renderer (main/index.ts: `activeWebContents.send('loadkit:gamepadIntent', intent)`).
   *  Called for EVERY intent, never throttled — throttling navigation itself would be a real
   *  regression, not a diagnostics nicety. */
  sendToRenderer: (intent: NavIntent) => void;
  /** Rewrites userData/diagnostics-snapshot.json from the last cached renderer payload (main/
   *  index.ts's `onUpdateStatusChange`, which already does exactly this for the updater's `emit`
   *  — reused here rather than duplicated). A no-op if the renderer hasn't written one yet. */
  rewriteSnapshot: () => void;
  /** True while a game in front owns the controller (game-gate.ts): the intent is dropped, not sent. */
  suspended?: () => boolean;
  now?: () => number;
  throttleMs?: number;
}

/**
 * The diagnostics snapshot's `gamepadReader.eventsRead`/`intentsEmitted`/`lastIntent` fields are
 * written only when `loadkit:writeDiagnosticsSnapshot` fires from the renderer, which happens on
 * renderer-side state changes (mode/modality/focus/blur/resize/gamepad connect) — NOT on every
 * intent. Once modality flips to 'gamepad', nothing renderer-side changes on further intents, so
 * without this wrapper those fields freeze at whatever they were at launch even while the reader
 * is streaming ~1k events/s from a pad in active use (see noControllerHint.ts's `desktopLayout`
 * doc comment for why a frozen snapshot misleads a diagnosis).
 *
 * `rewriteSnapshot` is throttled (default 2s, via the same `createFocusRefireThrottle` main/
 * index.ts already uses for the Steam-focus refire) so a burst of real button/HAT-derived intents
 * from active play doesn't turn into a disk write per event — the snapshot only needs to be
 * "current within a couple seconds," not per-intent.
 */
export function createGamepadIntentForwarder(deps: GamepadIntentForwarderDeps): (intent: NavIntent) => void {
  const throttle = createFocusRefireThrottle(deps.now ?? Date.now, deps.throttleMs ?? 2000);
  return (intent) => {
    if (deps.suspended?.()) return;
    deps.sendToRenderer(intent);
    if (throttle.tryFire()) deps.rewriteSnapshot();
  };
}
