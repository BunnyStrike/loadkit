import type { DeveloperStatus, PlatformInfo } from '../../shared/types';
import type { DeveloperStore } from './store';

/** The developer-mode backend. Later tasks add methods (setAccess, extend, pairing, keys,
 *  devtools, clearLogs); the IPC module only ever talks to this interface. */
export interface DeveloperService {
  getStatus(): DeveloperStatus | Promise<DeveloperStatus>;
  unlock(): void | Promise<void>;
  hide(): void | Promise<void>;
  /** Subscribe to status changes; returns the unsubscribe. */
  onChanged(listener: (status: DeveloperStatus) => void): () => void;
}

export const UNSUPPORTED_REASON = 'Developer mode is only available on Linux.';

/** The status reported wherever developer mode cannot exist. */
export function unavailableStatus(reason: string, user = ''): DeveloperStatus {
  return {
    available: false, unavailableReason: reason, unlocked: false,
    access: { on: false, user, port: 2222 }, keys: [], devtools: { enabled: false, live: false }, history: [],
  };
}

export interface DeveloperServiceDeps {
  platform: PlatformInfo;
  store: DeveloperStore;
  /** The OS account SSH will log in as. */
  user: string;
  now?: () => number;
}

export function createDeveloperService(deps: DeveloperServiceDeps): DeveloperService {
  const listeners = new Set<(s: DeveloperStatus) => void>();
  // Later tasks add more conditions (sshd, systemd-run, a private address).
  const reason = (): string | undefined => (deps.platform.os === 'linux' ? undefined : UNSUPPORTED_REASON);

  const getStatus = (): DeveloperStatus => {
    const why = reason();
    if (why) return unavailableStatus(why, deps.user);
    const file = deps.store.read();
    return {
      available: true, unlocked: file.unlocked,
      access: { on: false, user: deps.user, port: 2222 },
      keys: [], devtools: { enabled: file.devtools, live: false }, history: file.history,
    };
  };
  const emit = (): void => { const s = getStatus(); for (const l of [...listeners]) l(s); };

  return {
    getStatus,
    unlock() {
      if (reason()) return;
      deps.store.write({ unlocked: true });
      emit();
    },
    hide() {
      if (reason()) return;
      deps.store.write({ unlocked: false });
      emit();
    },
    onChanged(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}
