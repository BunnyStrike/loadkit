// The launch lock of the on-device controller test suite (see shared/test-channel.ts). While the suite presses
// buttons on Loadkit's home, one press that lands wrong can start the last game, so the suite asks Loadkit to
// refuse every launch. Inert unless BOTH `<userData>/test-channel` and `<userData>/test-channel-no-launch` exist
// AND hold this boot's id (boot-id.ts), and the files are read when a launch is attempted, not at startup, so the runner
// can set and clear the lock mid-run. Without them `blocks` is a pair of failed reads and a normal install behaves exactly
// as before.
//
// Deliberately NOT fail-closed on a file that cannot be read or that holds another boot's id: only a matching boot id locks.
// A lock left by a device that lost power mid-run must not make James's own Loadkit refuse every launch after the reboot.
import type { TestChannelEmit } from '../../shared/test-channel';
import { flagState } from './boot-id';

export interface LaunchLockDeps {
  /** `<userData>/test-channel`. */
  flagPath: string;
  /** `<userData>/test-channel-no-launch`. */
  lockPath: string;
  /** False when this Loadkit started without its test channel: it then never blocks, whatever files appear later. */
  enabled?: () => boolean;
  /** The file's text; throws like `readFileSync` (ENOENT: absent; anything else: cannot be read, which does not lock). */
  readFile?: (path: string) => string;
  /** This boot's id (null: unknown, which never locks). */
  bootId?: () => string | null;
  emit: TestChannelEmit;
}

export interface LaunchLock {
  /** True when the launch of `what` (a game id or a kind) must not go ahead; it has then been reported on the channel. */
  blocks(what: string): boolean;
}

export function createLaunchLock(deps: LaunchLockDeps): LaunchLock {
  const opts = { readFile: deps.readFile, bootId: deps.bootId };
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
      if (flagState(deps.flagPath, opts) !== 'current' || flagState(deps.lockPath, opts) !== 'current') return false;
      report(what);
      return true;
    },
  };
}
