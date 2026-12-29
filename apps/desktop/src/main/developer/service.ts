import type { DeveloperAccessResult, DeveloperKey, DeveloperStatus, DeveloperToolsStatus, PlatformInfo } from '../../shared/types';
import { FINGERPRINT_RE, MAX_KEYS, fixPermissionsCommand, type KeyStore } from './keys';
import { PAIRING_PORT, type PairingClosedReason, type PairingServer } from './pairing-server';
import type { FirewallStatus } from './firewall';
import type { SshServer } from './ssh-server';
import type { DeveloperStore } from './store';
import { tunnelCommand } from './devtools';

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
  /** Opens the pairing page (Add-a-key screen opened). Fresh code every time. */
  startPairing(): Promise<DeveloperAccessResult>;
  /** Closes the pairing page and discards any unconfirmed key (screen left, Loadkit quitting). */
  stopPairing(): void;
  /** The person's answer on the TV to the fingerprint of the key the laptop sent. */
  confirmPairedKey(accept: boolean): Promise<DeveloperAccessResult>;
  removeKey(fingerprint: string): Promise<DeveloperAccessResult>;
  /** Keys in the person's own ~/.ssh/authorized_keys that could be reused. */
  listExistingKeys(): DeveloperKey[];
  addExistingKey(fingerprint: string): Promise<DeveloperAccessResult>;
  /** Deletes the developer log files (loadkit.log and loadkit.log.1). */
  clearLogs(): Promise<DeveloperAccessResult>;
  /** Allow (or stop allowing) DevTools. Both relaunch Loadkit; the running SSH unit is kept across it. */
  setDevtools(on: boolean): Promise<DeveloperAccessResult>;
  /** True once a DevTools relaunch has begun: the quit must NOT stop the SSH unit. */
  keepsUnitOnQuit(): boolean;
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
  keys: KeyStore;
  /** Valid keys from ~/.ssh/authorized_keys, with the line to copy. */
  existingKeys: () => Array<{ key: DeveloperKey; line: string }>;
  /** Builds the pairing server around the service's callbacks. */
  createPairing: (hooks: { onKey: (key: DeveloperKey, line: string) => void; onClosed: (reason: PairingClosedReason, detail?: string) => void }) => PairingServer;
  /** The private IPv4 address to put in the pairing URL, or null when not on a home network. */
  address: () => string | null;
  /** Read-only firewall verdict for a TCP port (see firewall.ts). */
  firewall: (port: number) => Promise<FirewallStatus>;
  /** Deletes the developer log files. Optional so callers without a log sink keep working. */
  clearLogs?: () => boolean | void;
  /** The full path of the `loadkit-logs` helper, shown while access is on. */
  logScriptPath?: () => string;
  /** True when the remote-debugging switch was applied at this process start. */
  devtoolsLive?: boolean;
  /** Relaunches Loadkit (releases the single-instance lock, `app.relaunch()`, `app.exit(0)`). */
  relaunch?: () => void;
  now?: () => number;
  /** The per-tool switches (tools/service.ts). Optional so older callers and tests keep working. */
  tools?: { status(): DeveloperToolsStatus; onChanged(l: () => void): () => void; allOff(): Promise<void> };
}

export function createDeveloperService(deps: DeveloperServiceDeps): DeveloperService {
  const listeners = new Set<(s: DeveloperStatus) => void>();
  const platformReason = (): string | undefined => (deps.platform.os === 'linux' ? undefined : UNSUPPORTED_REASON);
  // Linux but no sshd / systemd-run: the section still unlocks so the person can read why.
  const capabilityReason = (): string | undefined => deps.ssh.unavailableReason() ?? undefined;

  const now = deps.now ?? Date.now;
  const record = (event: 'key-added' | 'key-removed' | 'mode-on' | 'mode-off', detail?: string): void => {
    try { deps.store.appendHistory({ at: now(), event, ...(detail ? { detail } : {}) }); } catch { /* history is best effort */ }
  };
  const tools = (): Pick<DeveloperStatus, 'tools'> => (deps.tools ? { tools: deps.tools.status() } : {});
  let pairing: { url: string; code: string; pendingKey?: DeveloperKey; pendingLine?: string; firewallBlocked?: boolean; firewallCommand?: string } | undefined;
  let pairingClosed: DeveloperStatus['pairingClosed'];
  let relaunching = false;

  const keyFolderProblems = (): Pick<DeveloperStatus, 'keyFolderProblems'> => {
    let dirs: string[] = [];
    try { dirs = deps.keys.unsafeDirs(); } catch { /* unreadable: nothing to report */ }
    return dirs.length ? { keyFolderProblems: dirs.map(dir => ({ dir, command: fixPermissionsCommand(dir) })) } : {};
  };
  const getStatus = (): DeveloperStatus => {
    const platformWhy = platformReason();
    if (platformWhy) return unavailableStatus(platformWhy, deps.user);
    const file = deps.store.read();
    const why = capabilityReason();
    // No sshd (a SteamOS update can remove it): LAN SSH can't run, but developer mode and every
    // other tool still can. The doctor and the Tailscale helper matter most exactly then.
    if (why) return {
      available: true, unlocked: file.unlocked,
      access: { on: false, user: deps.user, port: 2222, unavailableReason: why },
      keys: [], devtools: { enabled: false, live: deps.devtoolsLive === true }, history: file.history, ...tools(),
    };
    const access = deps.ssh.state();
    const live = deps.devtoolsLive === true;
    return {
      available: true, unlocked: file.unlocked,
      access,
      keys: deps.keys.list(),
      devtools: { enabled: file.devtools, live, ...(live && access.on && access.address ? { tunnelCommand: tunnelCommand(deps.user, access.address) } : {}) },
      history: file.history,
      ...(deps.logScriptPath ? { logScriptPath: deps.logScriptPath() } : {}),
      ...(pairing ? { pairing: {
        url: pairing.url, code: pairing.code,
        ...(pairing.pendingKey ? { pendingKey: pairing.pendingKey } : {}),
        ...(pairing.firewallBlocked ? { firewallBlocked: true, firewallCommand: pairing.firewallCommand } : {}),
      } } : {}),
      ...(pairingClosed ? { pairingClosed } : {}),
      ...keyFolderProblems(),
      ...tools(),
    };
  };
  const emit = (): void => { const s = getStatus(); for (const l of [...listeners]) l(s); };
  // Timeouts and failed launches change access without a call from the UI.
  deps.ssh.onChanged(emit);
  deps.tools?.onChanged(emit);
  // The not-Linux guard is on every method; pairing is also dropped whenever the section is hidden.
  const pairingServer = deps.createPairing({
    onKey(key, line) {
      // One pending key at a time: the server closes after the first, this is the backstop.
      if (!pairing || pairing.pendingKey) return;
      pairing = { ...pairing, pendingKey: key, pendingLine: line };
      emit();
    },
    onClosed(reason, detail) {
      // Closed without a key (wrong codes, timeout, error): the code is dead, clear it. With a
      // pending key the entry stays so the TV can ask for the confirmation. Nothing here ever
      // reopens the page: only an explicit startPairing() from the renderer does.
      if (reason === 'closed') return; // our own stopPairing/confirm, which set their own state
      pairingClosed = reason === 'wrong-codes' ? { reason: 'too-many-codes' }
        : reason === 'error' ? { reason: 'error', error: detail === 'EADDRINUSE' ? `Port ${PAIRING_PORT} is already in use` : `Couldn't listen on port ${PAIRING_PORT}` }
        : { reason };
      if (pairing && !pairing.pendingKey) pairing = undefined;
      emit();
    },
  });
  const stopPairing = (): void => {
    pairingServer.close();
    if (pairing) { pairing = undefined; pairingClosed = { reason: 'cancelled' }; emit(); }
  };
  const addKeyLine = (line: string): { ok: true } | { ok: false; error: string } => {
    try {
      const before = deps.keys.list().length;
      const key = deps.keys.add(line);
      if (deps.keys.list().length > before) record('key-added', key.fingerprint);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : "Couldn't save the key" };
    }
  };

  return {
    getStatus,
    unlock() {
      if (platformReason()) return;
      if (!deps.store.read().unlocked) record('mode-on');
      deps.store.write({ unlocked: true });
      emit();
    },
    async hide() {
      if (platformReason()) return;
      stopPairing();
      // Hidden means off: access (and with it DevTools state) is turned off first. If the unit
      // cannot be stopped, stay unlocked so the person can still see and act on it.
      if (deps.ssh.state().on) {
        await deps.ssh.stop('off');
        if (deps.ssh.state().on) { emit(); return; }
      }
      // Every tool goes off with developer mode, so nothing is left listening or holding sleep off.
      await deps.tools?.allOff();
      const wasOn = deps.store.read().unlocked;
      deps.store.write({ unlocked: false, devtools: false, relaunchKeepUntil: undefined });
      if (wasOn) record('mode-off');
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
    async startPairing() {
      if (platformReason()) return { ok: false, error: UNSUPPORTED_REASON };
      if (pairing?.pendingKey) return { ok: false, error: 'Confirm or discard the key that was sent first' };
      const address = deps.address();
      if (!address) return { ok: false, error: 'Not on a home network' };
      if (deps.keys.list().length >= MAX_KEYS) return { ok: false, error: `At most ${MAX_KEYS} keys. Remove one first` };
      pairingClosed = undefined;
      const opened = pairingServer.open(address);
      const mine = { url: opened.url, code: opened.code } as NonNullable<typeof pairing>;
      pairing = mine;
      emit();
      // The firewall verdict can take a moment; it only decorates the status.
      void deps.firewall(PAIRING_PORT).then(f => {
        if (pairing !== mine || !f.blocked) return;
        mine.firewallBlocked = true;
        mine.firewallCommand = f.command;
        emit();
      }).catch(() => undefined);
      return { ok: true };
    },
    stopPairing,
    async confirmPairedKey(accept) {
      if (platformReason()) return { ok: false, error: UNSUPPORTED_REASON };
      const line = pairing?.pendingLine;
      if (!pairing?.pendingKey || !line) return { ok: false, error: 'No key is waiting for confirmation' };
      pairingServer.close();
      pairing = undefined;
      const result = accept ? addKeyLine(line) : { ok: true as const };
      emit();
      return result;
    },
    async removeKey(fingerprint) {
      if (platformReason()) return { ok: false, error: UNSUPPORTED_REASON };
      if (typeof fingerprint !== 'string' || !FINGERPRINT_RE.test(fingerprint)) return { ok: false, error: 'Unknown key' };
      if (!deps.keys.list().some(k => k.fingerprint === fingerprint)) return { ok: false, error: 'Unknown key' };
      try { deps.keys.remove(fingerprint); } catch { return { ok: false, error: "Couldn't remove the key" }; }
      record('key-removed', fingerprint);
      // sshd reads authorized_keys only at login, so a session opened with the removed key would
      // live on. While access is on: no key left -> turn it off; otherwise restart the unit.
      let result: DeveloperAccessResult = { ok: true };
      if (deps.ssh.state().on) {
        if (deps.keys.list().length === 0) await deps.ssh.stop('off');
        else {
          const r = await deps.ssh.restart();
          if (!r.ok) {
            await deps.ssh.stop('off'); // fail closed
            result = deps.ssh.state().on
              ? { ok: false, error: r.error }
              : { ok: false, error: 'Key removed, but the SSH server could not be restarted, so access was turned off' };
          }
        }
      }
      emit();
      return result;
    },
    listExistingKeys() {
      if (platformReason()) return [];
      const have = new Set(deps.keys.list().map(k => k.fingerprint));
      return deps.existingKeys().map(e => e.key).filter(k => !have.has(k.fingerprint));
    },
    async addExistingKey(fingerprint) {
      if (platformReason()) return { ok: false, error: UNSUPPORTED_REASON };
      if (typeof fingerprint !== 'string' || !FINGERPRINT_RE.test(fingerprint)) return { ok: false, error: 'Unknown key' };
      const found = deps.existingKeys().find(e => e.key.fingerprint === fingerprint);
      if (!found) return { ok: false, error: 'That key is no longer in ~/.ssh/authorized_keys' };
      const result = addKeyLine(found.line);
      emit();
      return result;
    },
    async clearLogs() {
      if (platformReason()) return { ok: false, error: UNSUPPORTED_REASON };
      try { if (deps.clearLogs?.() === false) return { ok: false, error: "Couldn't clear developer logs." }; } catch { return { ok: false, error: "Couldn't clear developer logs." }; }
      return { ok: true };
    },
    async setDevtools(on) {
      if (platformReason()) return { ok: false, error: UNSUPPORTED_REASON };
      if (!deps.relaunch) return { ok: false, error: "DevTools can't be changed right now" };
      const access = deps.ssh.state();
      if (on) {
        if (!access.on || access.endsAt === undefined) return { ok: false, error: 'Turn developer access on first' };
        if (access.error) return { ok: false, error: access.error };
        if (access.endsAt - now() < 120_000) return { ok: false, error: 'Not enough time left — add an hour first' };
      }
      const before = deps.store.read().devtools;
      const restore = async (): Promise<void> => {
        relaunching = false;
        deps.store.write({ devtools: before, relaunchKeepUntil: undefined });
        await deps.ssh.disarmGuard();
      };
      if (access.on) {
        // A guard stops the kept unit if the relaunch never comes back to adopt it.
        if (!(await deps.ssh.armGuard())) {
          await deps.ssh.stop('off');
          if (deps.ssh.state().on) return { ok: false, error: deps.ssh.state().error ?? "Couldn't keep access through the restart" };
          deps.store.write({ devtools: false, relaunchKeepUntil: undefined });
          stopPairing();
          try { deps.relaunch(); } catch { /* the app keeps running with access off */ }
          return { ok: false, error: "Couldn't keep access through the restart" };
        }
      }
      // The relaunch keeps the running unit and its original end time (adoptOrCleanup picks it up).
      // With access off there is nothing to keep, so no keepUntil: the new start is ordinary.
      deps.store.write({ devtools: on, relaunchKeepUntil: access.on ? access.endsAt : undefined });
      stopPairing();
      relaunching = true;
      try {
        deps.relaunch();
      } catch {
        await restore();
        return { ok: false, error: "Couldn't restart Loadkit" };
      }
      return { ok: true };
    },
    keepsUnitOnQuit: () => relaunching,
    onChanged(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}
