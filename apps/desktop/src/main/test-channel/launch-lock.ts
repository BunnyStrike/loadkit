// The launch lock of the on-device controller test suite (see shared/test-channel.ts). While the suite presses
// buttons on Loadkit's home, one press that lands wrong can start the last game, so the suite asks Loadkit to
// refuse every launch. Inert unless BOTH `<userData>/test-channel` and `<userData>/test-channel-no-launch` exist,
// and the files are read when a launch is attempted, not at startup, so the runner can set and clear the lock
// mid-run. Without them `blocks` is a pair of failed stat calls and a normal install behaves exactly as before.
import { statSync } from 'node:fs';
import type { TestChannelEmit } from '../../shared/test-channel';

export interface LaunchLockDeps {
  /** `<userData>/test-channel`. */
  flagPath: string;
  /** `<userData>/test-channel-no-launch`. */
  lockPath: string;
  /** False when this Loadkit started without its test channel: it then never blocks, whatever files appear later. */
  enabled?: () => boolean;
  /** Throws like `statSync`: ENOENT means the file is absent, any other error means it cannot be told. */
  stat?: (path: string) => unknown;
  emit: TestChannelEmit;
}

export interface LaunchLock {
  /** True when the launch of `what` (a game id or a kind) must not go ahead; it has then been reported on the channel. */
  blocks(what: string): boolean;
}

type FileState = 'present' | 'absent' | 'unreadable';

export function createLaunchLock(deps: LaunchLockDeps): LaunchLock {
  const stat = deps.stat ?? statSync;
  const stateOf = (path: string): FileState => {
    try {
      stat(path);
      return 'present';
    } catch (e) {
      return (e as NodeJS.ErrnoException | null)?.code === 'ENOENT' ? 'absent' : 'unreadable';
    }
  };
  const report = (what: string): void => {
    try {
      deps.emit({ t: 'launchBlocked', what });
    } catch {
      /* the refusal matters more than the report */
    }
  };
  return {
    blocks(what) {
      // A normal install (no channel) never reaches the file system.
      if (deps.enabled && !deps.enabled()) return false;
      const states = [stateOf(deps.flagPath), stateOf(deps.lockPath)];
      // Either file missing means no lock. A file that cannot be told either way (permissions, I/O) is not "missing": with
      // the channel on, fail closed, because a launch that slips through is the harm the lock exists to prevent.
      if (states.includes('absent')) return false;
      report(states.includes('unreadable') ? `${what} (lock unreadable)` : what);
      return true;
    },
  };
}
