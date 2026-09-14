// Keeps Electron alive across a benchmark's deliberate window-destruction window (final review,
// Critical 1).
//
// run.ts's required sequence destroys EVERY BrowserWindow before spawning rigbench — a live
// Chromium renderer competing for the same GPU/CPU budget would bias the very measurement being
// taken (see run.ts's module header). But "every BrowserWindow is gone" is also precisely the
// condition Electron's stock `app.on('window-all-closed', () => app.quit())` handler exists to
// catch, and on Linux/Windows — the ONLY two platforms rigbench has builds for (see runner.ts's
// toRunnerPlatform) — that handler fires on the next turn of the event loop, quitting the app out
// from under the run.
//
// What that cost, before this module existed: `await waitForChild` never resolved, tryCreateWindow
// never ran, service.ts's post-run safeWriteLastResult was never reached, and
// BenchmarkOutcome.windowRestoreFailed was unreachable by construction. Loadkit simply vanished
// for the duration of every UI-triggered run, contradicting the Benchmark screen's own promise
// that "Loadkit reopens automatically once the run finishes". Provenance survived only because a
// relaunch fell into run.ts's crash-recovery path — which has no channel to carry preflight's
// `unverified` flag, so every run silently degraded to an outcome that could not say whether the
// build it measured was confirmed.
//
// The guard is deliberately its own tiny, Electron-free module rather than a `let` in index.ts:
// index.ts imports `electron` at the top level and cannot be unit-tested, which is exactly why the
// original defect was invisible to a 558-test suite — `destroyWindow` is injected in every test,
// so no test ever exercised the real handler. This module IS testable, and quit-guard.test.ts
// pins every branch.
//
// The release path matters as much as the guard itself. A guard that is never released does not
// fix a quit-too-early bug, it trades it for an app that can never quit — and a windowless,
// never-quitting Loadkit is strictly worse than a quitting one, because it keeps holding
// `app.requestSingleInstanceLock()`, so every relaunch attempt quits itself immediately and the
// user cannot get their launcher back without killing the process by hand. So the guard is
// released in a `finally` (covering resolution, rejection, and any throw from the wrapped call),
// and on release it re-evaluates the quit decision the suppressed event would have made: if the
// run finished and there is still no window (i.e. tryCreateWindow exhausted its retries — the
// windowRestoreFailed case), quitting is the right answer, and the run's outcome is already safely
// persisted to disk for the next launch to show.

export interface BenchmarkQuitGuardDeps {
  /** process.platform. macOS keeps Electron's stock "stay alive with no windows" behaviour — no
   *  rigbench darwin build exists, so a benchmark can never be what closed the last window there
   *  anyway. */
  platform: NodeJS.Platform;
  /** BrowserWindow.getAllWindows().length. Consulted (rather than assumed to be 0) because the
   *  release path also runs on the ordinary success case, where run.ts has already recreated the
   *  window synchronously before its promise resolved. */
  getWindowCount: () => number;
  /** app.quit(). */
  quit: () => void;
}

export interface BenchmarkQuitGuard {
  /** Wire straight to `app.on('window-all-closed', ...)`. Quits exactly when Electron's stock
   *  handler would have — except while a benchmark run is in flight, where the missing windows are
   *  the measurement, not the user leaving. */
  onWindowAllClosed(): void;
  /** Wrap the whole benchmark run — from before the window is destroyed until after it has been
   *  recreated. Returns whatever `run` returns; re-throws whatever it throws (this must never
   *  change a run's outcome, only whether the app is still alive to receive it). */
  guardRun<T>(run: () => Promise<T>): Promise<T>;
}

export function createBenchmarkQuitGuard(deps: BenchmarkQuitGuardDeps): BenchmarkQuitGuard {
  // A counter, not a boolean: service.ts's start() re-checks reattach() and refuses a concurrent
  // run, so two overlapping runs should be impossible — but if one ever slipped through, a boolean
  // would be cleared by whichever run finished FIRST, re-arming the quit while the other run is
  // still mid-flight. A counter cannot un-guard a run that is still going.
  let inFlight = 0;

  function quitIfIdle(): void {
    if (deps.platform === 'darwin') return;
    if (inFlight > 0) return;
    let windows: number;
    try {
      windows = deps.getWindowCount();
    } catch {
      // Fail toward the stock behaviour: if we cannot tell whether a window exists, treat it as
      // "none" and quit, rather than leaking a process that holds the single-instance lock
      // forever.
      windows = 0;
    }
    if (windows > 0) return;
    deps.quit();
  }

  return {
    onWindowAllClosed: quitIfIdle,

    async guardRun<T>(run: () => Promise<T>): Promise<T> {
      inFlight += 1;
      try {
        return await run();
      } finally {
        inFlight -= 1;
        quitIfIdle();
      }
    },
  };
}
