import { describe, expect, it, vi } from 'vitest';
import { EXIT_KILL_GRACE_MS, EXIT_WATCHDOG_MS, armExitWatchdog } from './exit-watchdog';

describe('armExitWatchdog', () => {
  it('tries app.exit at the deadline, then SIGKILLs after the grace if still alive', () => {
    vi.useFakeTimers();
    const appExit = vi.fn();
    const hardKill = vi.fn();
    armExitWatchdog('restart to update', { appExit, hardKill, setTimeout: (fn, ms) => setTimeout(fn, ms) });

    vi.advanceTimersByTime(EXIT_WATCHDOG_MS - 1);
    expect(appExit).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(appExit).toHaveBeenCalledWith(0);
    expect(hardKill).not.toHaveBeenCalled();

    // app.exit hung (the hardware failure): the SIGKILL still fires after the grace.
    vi.advanceTimersByTime(EXIT_KILL_GRACE_MS - 1);
    expect(hardKill).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(hardKill).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });

  it('honours explicit deadlines', () => {
    const setTimeoutSpy = vi.fn();
    armExitWatchdog('quit', { appExit: vi.fn(), hardKill: vi.fn(), setTimeout: setTimeoutSpy, ms: 250, killGraceMs: 40 });
    expect(setTimeoutSpy).toHaveBeenCalledWith(expect.any(Function), 250);
  });

  // The relauncher waits for the process to be gone before asking Steam; the whole watchdog
  // (deadline + kill grace) must fit well inside that wait.
  it('completes well inside the Steam relauncher\'s wait', async () => {
    const { RELAUNCH_MAX_WAIT_S } = await import('./steam/relaunch');
    expect((EXIT_WATCHDOG_MS + EXIT_KILL_GRACE_MS) / 1000).toBeLessThan(RELAUNCH_MAX_WAIT_S / 2);
  });
});
