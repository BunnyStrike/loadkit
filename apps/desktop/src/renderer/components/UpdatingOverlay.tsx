/**
 * The full-screen "we are updating and coming back" screen, shown from the instant the user
 * presses Restart to update until the process exits (~4s later, when the exit watchdog fires).
 *
 * WHY IT EXISTS. On a TV in Game Mode the old behaviour was: press the button, the app vanishes,
 * black screen, and — when the self-relaunch through Steam misfires — it never comes back with no
 * word to the user (Steam Machine, 2026-09-07/08). This makes the process visible and, crucially,
 * always tells the user what to do if the automatic relaunch does not land: the relaunch can never
 * be guaranteed from a dying process, so the honest UI names the one-button fallback rather than
 * pretending it is certain. The "Updated to X" banner on the next launch closes the loop.
 *
 * It is deliberately NOT a focusable/interactive surface: the app is quitting, there is nothing to
 * press here, and registering a focusable while tearing down would only risk a stray node-less
 * focusable. It just paints over everything.
 */
export function UpdatingOverlay({ version }: { version: string }) {
  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="updating-overlay"
      className="fixed inset-0 z-[100] flex flex-col items-center justify-center gap-6 bg-bg text-center"
    >
      <div
        aria-hidden="true"
        className="h-12 w-12 animate-spin rounded-full border-4 border-line-strong border-t-accent"
      />
      <div className="flex flex-col gap-2">
        <p className="font-display text-[1.4em] font-semibold uppercase tracking-wider text-fg">
          Updating to {version}
        </p>
        <p className="text-[0.95em] text-muted">Installing the update and restarting Loadkit…</p>
      </div>
      <p className="max-w-[28ch] text-[0.8em] leading-snug text-muted-2">
        If Loadkit doesn’t come back on its own in a few seconds, press A on your controller or pick
        Loadkit from your Steam library.
      </p>
    </div>
  );
}
