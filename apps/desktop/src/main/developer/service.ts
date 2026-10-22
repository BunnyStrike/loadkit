import type { DeveloperAccessResult, DeveloperStatus, PlatformInfo } from '../../shared/types';
import type { SshServer } from './ssh-server';
import type { DeveloperStore } from './store';

/** The developer-mode backend. Later tasks add methods (setAccess, extend, pairing, keys,
 *  devtools, clearLogs); the IPC module only ever talks to this interface. */
export interface DeveloperService {
  getStatus(): DeveloperStatus | Promise<DeveloperStatus>;
  unlock(): void | Promise<void>;
  hide(): void | Promise<void>;
  /** The access switch. Only the trusted-renderer IPC handler may call this. */
  setAccess(on: boolean): Promise<DeveloperAccessResult>;
  /** "Add an hour". */
  extend(): Promise<DeveloperAccessResult>;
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
  ssh: SshServer;
  /** The OS account SSH will log in as. */
  user: string;
  now?: () => number;
}

export function createDeveloperService(deps: DeveloperServiceDeps): DeveloperService {
  const listeners = new Set<(s: DeveloperStatus) => void>();
  const platformReason = (): string | undefined => (deps.platform.os === 'linux' ? undefined : UNSUPPORTED_REASON);
  // Linux but no sshd / systemd-run: the section still unlocks so the person can read why.
  const capabilityReason = (): string | undefined => deps.ssh.unavailableReason() ?? undefined;

  const getStatus = (): DeveloperStatus => {
    const platformWhy = platformReason();
    if (platformWhy) return unavailableStatus(platformWhy, deps.user);
    const file = deps.store.read();
    const why = capabilityReason();
    if (why) return { ...unavailableStatus(why, deps.user), unlocked: file.unlocked, history: file.history };
    return {
      available: true, unlocked: file.unlocked,
      access: deps.ssh.state(),
      keys: [], devtools: { enabled: file.devtools, live: false }, history: file.history,
    };
  };
  const emit = (): void => { const s = getStatus(); for (const l of [...listeners]) l(s); };
  // Timeouts and failed launches change access without a call from the UI.
  deps.ssh.onChanged(emit);

  return {
    getStatus,
    unlock() {
      if (platformReason()) return;
      deps.store.write({ unlocked: true });
      emit();
    },
    hide() {
      if (platformReason()) return;
      deps.store.write({ unlocked: false });
      emit();
    },
    async setAccess(on) {
      if (platformReason()) return { ok: false, error: UNSUPPORTED_REASON };
      if (!on) {
        await deps.ssh.stop('off');
        const error = deps.ssh.state().on ? deps.ssh.state().error ?? "Couldn't turn the SSH server off" : undefined;
        return error ? { ok: false, error } : { ok: true };
      }
      const why = capabilityReason();
      if (why) return { ok: false, error: why };
      return deps.ssh.start(60);
    },
    async extend() {
      if (platformReason() || capabilityReason()) return { ok: false, error: 'Developer access is not available' };
      return deps.ssh.extend(60);
    },
    onChanged(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}
