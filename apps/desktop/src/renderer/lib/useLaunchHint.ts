import { useCallback, useState } from 'react';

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
  return (result.reason && FAILURE_HINTS[result.reason]) || "Couldn't launch";
}

export function useLaunchHint() {
  const [hint, setHint] = useState<string | null>(null);
  const run = useCallback((launch: () => Promise<LaunchOutcome> | LaunchOutcome | void) => {
    setHint(null);
    let started: ReturnType<typeof launch>;
    // Called synchronously: the press itself starts the launch, not a later microtask.
    try { started = launch(); } catch { setHint("Couldn't launch"); return; }
    Promise.resolve(started)
      .then((result) => {
        if (!result) return;
        if (!result.ok) setHint(launchFailureHint(result));
        else if (result.notice) setHint(result.notice);
      })
      .catch(() => setHint("Couldn't launch"));
  }, []);
  return { hint, run };
}
