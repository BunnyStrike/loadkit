import { useEffect, useMemo, useState } from 'react';
import { useAtomValue } from 'jotai';
import { platformAtom } from '../input/inputMode';
import { GamepadPoller, type GamepadPollerStatus } from '../input/GamepadPoller';
import { shouldShowNoControllerHint } from '../input/noControllerHint';

const GRACE_MS = 6000;
const POLL_INTERVAL_MS = 500;

// Same "no themed token for this" idiom RecipeView.tsx/Login.tsx use for warning text
// (`var(--danger, #ff5f6d)`) — reused here rather than inventing a new token for one banner.
const WARN = 'text-[color:var(--danger,#ff5f6d)]';
const WARN_BORDER = 'border-[color:var(--danger,#ff5f6d)]';

/**
 * Non-blocking, on-screen hint for the failure mode a real Steam Machine session hit tonight:
 * Loadkit launched as a non-Steam shortcut, the controller did nothing, and the operator's
 * verbatim reaction was "it looks like the program is just frozen." It was not frozen —
 * keyboard input drove it fine. The measured cause: Steam Input creates an emulated Xbox pad
 * but only feeds it when the shortcut's controller layout is a Gamepad template; on a
 * desktop/keyboard-mouse layout the presses become mouse/keyboard events and the emulated pad
 * gets nothing (confirmed: reading the device raw for 12s while pressing buttons returned 0
 * bytes). For a controller-only device, silence is indistinguishable from a hang — so we say so.
 *
 * `getStatus`/`graceMs`/`pollIntervalMs` are injectable for tests; production callers take the
 * defaults (own GamepadPoller instance, real interval, 6s grace).
 */
export function NoControllerHint({
  getStatus,
  graceMs = GRACE_MS,
  pollIntervalMs = POLL_INTERVAL_MS,
}: {
  getStatus?: () => GamepadPollerStatus;
  graceMs?: number;
  pollIntervalMs?: number;
} = {}) {
  const platform = useAtomValue(platformAtom);
  // Own poller instance: getStatus() is documented as a pure, side-effect-free read (see
  // GamepadPoller.ts), safe to call from an independent instance rather than threading the
  // one useInput() already owns through props.
  const poller = useMemo(() => new GamepadPoller(), []);
  const readStatus = useMemo(() => getStatus ?? (() => poller.getStatus()), [getStatus, poller]);

  const [everConnected, setEverConnected] = useState(false);
  const [pastGrace, setPastGrace] = useState(false);

  useEffect(() => {
    setPastGrace(false);
    const t = setTimeout(() => setPastGrace(true), graceMs);
    return () => clearTimeout(t);
  }, [graceMs]);

  useEffect(() => {
    if (everConnected) return; // sticky — stop polling once we've seen real input
    const id = setInterval(() => {
      if (readStatus().connected) setEverConnected(true);
    }, pollIntervalMs);
    return () => clearInterval(id);
  }, [everConnected, pollIntervalMs, readStatus]);

  if (!shouldShowNoControllerHint({ platform, everConnected, pastGrace })) return null;

  return (
    <div
      role="status"
      data-testid="no-controller-hint"
      className={`mx-1 mt-2 rounded-sm2 border ${WARN_BORDER} bg-surface/80 p-2.5 text-[0.85em] ${WARN} backdrop-blur-xl`}
    >
      No controller input detected. In Steam: press the Steam button → Controller Settings, and
      choose a Gamepad template. Keyboard and mouse work in the meantime.
    </div>
  );
}
