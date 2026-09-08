import { describe, expect, it, vi } from 'vitest';
import { EXIT_WATCHDOG_MS, armExitWatchdog } from './exit-watchdog';

describe('armExitWatchdog', () => {
  it('forces an exit(0) once the deadline passes, and says why', () => {
    vi.useFakeTimers();
    const exit = vi.fn();
    const log = vi.fn();
    armExitWatchdog('restart to update', { exit, log, setTimeout: (fn, ms) => setTimeout(fn, ms) });
    vi.advanceTimersByTime(EXIT_WATCHDOG_MS - 1);
    expect(exit).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(exit).toHaveBeenCalledTimes(1);
    expect(exit).toHaveBeenCalledWith(0);
    expect(log.mock.calls[0]?.[0]).toMatch(/restart to update/);
    vi.useRealTimers();
  });

  it('honours an explicit deadline', () => {
    const setTimeoutSpy = vi.fn();
    armExitWatchdog('quit', { exit: vi.fn(), setTimeout: setTimeoutSpy, ms: 250 });
    expect(setTimeoutSpy).toHaveBeenCalledWith(expect.any(Function), 250);
  });

  // The relauncher waits for the process to be gone; if it gave up before the watchdog fired
  // its request would land on a still-live process and Steam would only focus it.
  it('fires well inside the Steam relauncher\'s wait', async () => {
    const { RELAUNCH_MAX_WAIT_S } = await import('./steam/relaunch');
    expect(EXIT_WATCHDOG_MS / 1000).toBeLessThan(RELAUNCH_MAX_WAIT_S / 2);
  });
});
