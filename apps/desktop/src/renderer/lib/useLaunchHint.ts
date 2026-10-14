import { useCallback, useRef, useState } from 'react';

export interface LaunchOutcome { ok: boolean; notice?: string; reason?: string }

/** Failure reasons with their own line; anything else is "Couldn't launch". */
const FAILURE_HINTS: Record<string, string> = {
  busy: 'Epic is busy installing another game. Try again when it finishes.',
};

/** The one line every launch surface shows under its Play/Resume control: "Couldn't launch" when
 *  the launch failed, or the launch's own notice (an automatic fix could not be applied, but the
 *  game launched anyway). Shared so the Games tile, Home's Resume and Game Details' Play all say
 *  the same thing; it used to reach the Games tile only.
 *
 *  `launch` may return nothing (a caller that does not report a result); that shows no line. */
export function launchFailureHint(result: LaunchOutcome): string {
  // A notice on a failed launch is the specific, fixed reason (e.g. a Proton build that could not be prepared).
  return result.notice || (result.reason && FAILURE_HINTS[result.reason]) || "Couldn't launch";
}

/** Shown when Play is pressed and a different Proton build is waiting to be switched to. Fixed wording; the size is rounded. */
export function switchingHint(label: string, downloadBytes?: number): string {
  return downloadBytes && downloadBytes > 0
    ? `Switching to ${label} — the first time downloads about ${Math.max(1, Math.round(downloadBytes / 1_000_000))} MB.`
    : `Switching to ${label}.`;
}

export function useLaunchHint() {
  const [hint, setHint] = useState<string | null>(null);
  // The press that is currently in flight; a newer press supersedes an older one's late result or announcement.
  const flight = useRef(0);
  const settled = useRef(true);
  const run = useCallback((launch: () => Promise<LaunchOutcome> | LaunchOutcome | void) => {
    const mine = ++flight.current;
    settled.current = false;
    setHint(null);
    let started: ReturnType<typeof launch>;
    // Called synchronously: the press itself starts the launch, not a later microtask.
    try { started = launch(); } catch { settled.current = true; setHint("Couldn't launch"); return; }
    const done = () => { if (flight.current === mine) settled.current = true; };
    Promise.resolve(started)
      .then((result) => {
        done();
        if (!result) return;
        if (!result.ok) setHint(launchFailureHint(result));
        else if (result.notice) setHint(result.notice);
      })
      .catch(() => { done(); setHint("Couldn't launch"); });
  }, []);
  /** A line to show while the launch just pressed is still preparing (e.g. a first-time Proton download). Ignored once it finished. */
  const announce = useCallback((text: string) => { if (!settled.current) setHint(text); }, []);
  return { hint, run, announce };
}
