// The launch lock of the on-device controller test suite (see shared/test-channel.ts). While the suite presses
// buttons on Loadkit's home, one press that lands wrong can start the last game, so the suite asks Loadkit to
// refuse every launch. Inert unless BOTH `<userData>/test-channel` and `<userData>/test-channel-no-launch` exist,
// and the files are read when a launch is attempted, not at startup, so the runner can set and clear the lock
// mid-run. Without them `blocks` is a pair of failed stat calls and a normal install behaves exactly as before.
import { existsSync } from 'node:fs';
import type { TestChannelEmit } from '../../shared/test-channel';

export interface LaunchLockDeps {
  /** `<userData>/test-channel`. */
  flagPath: string;
  /** `<userData>/test-channel-no-launch`. */
  lockPath: string;
  /** False when this Loadkit started without its test channel: it then never blocks, whatever files appear later. */
  enabled?: () => boolean;
  exists?: (path: string) => boolean;
  emit: TestChannelEmit;
}

export interface LaunchLock {
  /** True when the launch of `what` (a game id or a kind) must not go ahead; it has then been reported on the channel. */
  blocks(what: string): boolean;
}

export function createLaunchLock(deps: LaunchLockDeps): LaunchLock {
  const exists = deps.exists ?? existsSync;
  return {
    blocks(what) {
      try {
        if (deps.enabled && !deps.enabled()) return false;
        if (!exists(deps.flagPath) || !exists(deps.lockPath)) return false;
      } catch {
        return false; // a file system that cannot be read is not a lock
      }
      try {
        deps.emit({ t: 'launchBlocked', what });
      } catch {
        /* the refusal matters more than the report */
      }
      return true;
    },
  };
}
