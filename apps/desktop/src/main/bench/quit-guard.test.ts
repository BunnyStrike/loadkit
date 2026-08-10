import { describe, it, expect, vi } from 'vitest';
import { createBenchmarkQuitGuard } from './quit-guard';

/** A tiny stand-in for Electron's window bookkeeping: `count` is what
 *  BrowserWindow.getAllWindows().length would report, and the test drives it exactly the way a
 *  real run does (destroy -> 0, recreate -> 1). */
function harness(platform: NodeJS.Platform = 'linux', startingWindows = 1) {
  let windows = startingWindows;
  const quit = vi.fn();
  const guard = createBenchmarkQuitGuard({
    platform,
    getWindowCount: () => windows,
    quit,
  });
  return {
    guard,
    quit,
    destroyAllWindows: () => { windows = 0; },
    createWindow: () => { windows = 1; },
  };
}

describe('createBenchmarkQuitGuard', () => {
  it('quits on window-all-closed when no benchmark is running (stock Electron behaviour is preserved)', () => {
    const h = harness('linux');
    h.destroyAllWindows();
    h.guard.onWindowAllClosed();
    expect(h.quit).toHaveBeenCalledOnce();
  });

  it('never quits on macOS, run or no run', async () => {
    const h = harness('darwin');
    h.destroyAllWindows();
    h.guard.onWindowAllClosed();
    await h.guard.guardRun(async () => 'done');
    expect(h.quit).not.toHaveBeenCalled();
  });

  it('THE CRITICAL PROOF: the window-all-closed a benchmark itself causes does NOT quit the app, and the run still completes', async () => {
    const h = harness('linux');
    let ranToCompletion = false;

    const outcome = await h.guard.guardRun(async () => {
      // Exactly run.ts's sequence: destroy every window, spawn, wait, recreate, read status.
      h.destroyAllWindows();
      // Electron fires this on the next turn of the event loop — the tick that used to kill the
      // app out from under the run.
      h.guard.onWindowAllClosed();
      await Promise.resolve();
      expect(h.quit).not.toHaveBeenCalled(); // still alive, mid-run
      h.createWindow();
      ranToCompletion = true;
      return { kind: 'success' as const };
    });

    expect(ranToCompletion).toBe(true);
    expect(outcome).toEqual({ kind: 'success' });
    // The window is back, so releasing the guard must not quit either.
    expect(h.quit).not.toHaveBeenCalled();
  });

  it('releases the guard on a REJECTED run, so the app can still quit afterwards', async () => {
    const h = harness('linux');
    h.destroyAllWindows();

    await expect(h.guard.guardRun(async () => { throw new Error('boom'); })).rejects.toThrow('boom');

    // The guard is released even though the run threw — a guard that leaks would leave a
    // windowless app that can never quit and holds the single-instance lock forever.
    // Releasing with no window restored quits immediately, which is the same decision the
    // suppressed window-all-closed would have made.
    expect(h.quit).toHaveBeenCalledOnce();
  });

  it('quits once the run ends with no window restored (the windowRestoreFailed case) rather than leaving a headless zombie', async () => {
    const h = harness('linux');
    await h.guard.guardRun(async () => {
      h.destroyAllWindows();
      h.guard.onWindowAllClosed();
      // tryCreateWindow exhausted its retries — no window comes back.
      return { windowRestoreFailed: true };
    });
    expect(h.quit).toHaveBeenCalledOnce();
  });

  it('a second, still-live run keeps the guard held when the first one finishes', async () => {
    const h = harness('linux');
    h.destroyAllWindows();

    let releaseSecond: () => void = () => {};
    const second = h.guard.guardRun(() => new Promise<void>((resolve) => { releaseSecond = resolve; }));
    await h.guard.guardRun(async () => undefined);

    // The first run finished, but the second is still driving — the counter, not a boolean, is
    // what prevents the quit here.
    expect(h.quit).not.toHaveBeenCalled();
    releaseSecond();
    await second;
    expect(h.quit).toHaveBeenCalledOnce();
  });

  it('treats an unreadable window count as "no windows" and still quits rather than leaking a process', () => {
    const quit = vi.fn();
    const guard = createBenchmarkQuitGuard({
      platform: 'win32',
      getWindowCount: () => { throw new Error('electron is gone'); },
      quit,
    });
    guard.onWindowAllClosed();
    expect(quit).toHaveBeenCalledOnce();
  });
});
