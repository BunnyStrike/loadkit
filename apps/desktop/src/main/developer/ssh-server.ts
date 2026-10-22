import { join } from 'node:path';
import type { NetworkInterfaceInfo } from 'node:os';
import type { DeveloperAccessResult, DeveloperHistoryEntry, DeveloperStatus } from '../../shared/types';
import type { DeveloperFile } from './store';
import { detectFirewall, type FirewallStatus } from './firewall';
import { privateIPv4 } from './network';
import { SESSION_PATH_TAIL, SSH_PORT, SSH_UNIT, buildRunCommand, buildSshdConfig, findSshd, findSystemdRun } from './sshd-config';

/**
 * The developer SSH server: an `sshd` run as the person's OWN user inside a transient systemd user
 * unit (`loadkit-dev-ssh`), key-only, reachable from private (home) networks only, for at most
 * 60 minutes at a time.
 *
 * Safety properties, in order of importance:
 *  - Nothing here runs unless `start` is called, and the only caller is the trusted-renderer IPC
 *    handler for the switch. Not at startup, not from an update, not from a flag.
 *  - `start` refuses (spawning nothing) with no private IPv4 address, no sshd, no systemd-run or no
 *    saved key. The unit therefore never exists without a way to log in and a network to be on.
 *  - The unit has `RuntimeMaxSec`, so systemd stops it at the deadline even if Loadkit is killed.
 *    Loadkit also stops it from a timer, on quit, and on the next start (leftover cleanup).
 *  - Every command is an injected argument-array exec (no shell). Nothing here edits the firewall,
 *    /etc or any system service.
 */

export type ExecFile = (file: string, args: string[], opts?: { timeout?: number }) => Promise<{ stdout: string; stderr: string }>;

export type SshFs = {
  existsSync(p: string): boolean;
  readFileSync(p: string, enc: 'utf8'): string;
  writeFileSync(p: string, data: string, opts?: { mode?: number }): void;
  mkdirSync(p: string, opts?: { recursive?: boolean; mode?: number }): unknown;
  chmodSync(p: string, mode: number): void;
};

export interface SshServerDeps {
  execFile: ExecFile;
  fs: SshFs;
  now: () => number;
  userDataDir: string;
  user: string;
  uid: number;
  home: string;
  networkInterfaces: () => NodeJS.Dict<NetworkInterfaceInfo[]>;
  /** Appends to the persisted history (on / off / timeout / extended). */
  record?: (entry: DeveloperHistoryEntry) => void;
  /** Waits before the "did it come up" check. Injected so tests do not sleep. */
  pause?: (ms: number) => Promise<void>;
  log?: (message: string) => void;
}

export type SshServer = ReturnType<typeof createSshServer>;
export type AccessState = DeveloperStatus['access'];

export const MAX_MINUTES = 60;
const EXEC_TIMEOUT_MS = 10_000;
const COME_UP_WAIT_MS = 600;
const RETRY_MS = 10_000;
const MAX_STOP_RETRIES = 5;
const MAX_TIMER_MS = 2 ** 31 - 1;

const errText = (e: unknown): string => {
  const x = e as { stderr?: unknown; message?: unknown } | null;
  return `${typeof x?.stderr === 'string' ? x.stderr : ''} ${typeof x?.message === 'string' ? x.message : ''}`.trim();
};

/** `systemctl stop` of a unit that does not exist exits 5 with "not loaded": that is success. */
const unitAbsent = (e: unknown): boolean => {
  const code = (e as { code?: unknown } | null)?.code;
  return code === 5 || /not loaded|not-found|could not be found/i.test(errText(e));
};

export function createSshServer(deps: SshServerDeps) {
  const { fs } = deps;
  const sshDir = join(deps.userDataDir, 'developer', 'ssh');
  const binDir = join(deps.userDataDir, 'developer', 'bin');
  const configPath = join(sshDir, 'sshd_config');
  const hostKeyPath = join(sshDir, 'ssh_host_ed25519_key');
  const authorizedKeysPath = join(sshDir, 'authorized_keys');
  const logPath = join(sshDir, 'sshd.log');
  const pause = deps.pause ?? (ms => new Promise<void>(r => setTimeout(r, ms)));
  const log = (m: string): void => { try { deps.log?.(`[developer] ${m}`); } catch { /* logging must not break the action */ } };

  let access: AccessState = { on: false, user: deps.user, port: SSH_PORT };
  let timer: ReturnType<typeof setTimeout> | undefined;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  const listeners = new Set<() => void>();
  const emit = (): void => { for (const l of [...listeners]) { try { l(); } catch { /* a listener must not break the action */ } } };
  const record = (entry: DeveloperHistoryEntry): void => { try { deps.record?.(entry); } catch { /* history is best effort */ } };

  // All state-changing operations run one at a time, so a timer firing during a start/extend (or
  // two quick presses) can never interleave two unit launches.
  let queue: Promise<unknown> = Promise.resolve();
  const serial = <T>(job: () => Promise<T>): Promise<T> => {
    const run = queue.then(job, job);
    queue = run.catch(() => undefined);
    return run;
  };

  const exec = (file: string, args: string[], timeout = EXEC_TIMEOUT_MS) => deps.execFile(file, args, { timeout });
  const stopUnit = async (): Promise<boolean> => {
    try {
      await exec('systemctl', ['--user', 'stop', SSH_UNIT]);
      return true;
    } catch (e) {
      if (unitAbsent(e)) return true;
      log(`systemctl stop failed: ${errText(e)}`);
      return false;
    }
  };

  const unavailableReason = (): string | null => {
    if (!findSshd(fs.existsSync)) return "The OpenSSH server (sshd) isn't installed on this device.";
    if (!findSystemdRun(fs.existsSync)) return "systemd-run isn't available on this device.";
    return null;
  };

  const hasKey = (): boolean => {
    try {
      return fs.readFileSync(authorizedKeysPath, 'utf8').split('\n').some(l => { const t = l.trim(); return t !== '' && !t.startsWith('#'); });
    } catch {
      return false;
    }
  };

  const clearTimers = (): void => {
    if (timer) clearTimeout(timer);
    if (retryTimer) clearTimeout(retryTimer);
    timer = retryTimer = undefined;
  };
  const arm = (endsAt: number): void => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => { void api.stop('timeout'); }, Math.min(Math.max(0, endsAt - deps.now()), MAX_TIMER_MS));
    timer.unref?.();
  };

  /** Everything `start` and `extend` need before touching the unit. Spawns nothing. */
  const preflight = (): { ok: true; sshdPath: string; address: string } | { ok: false; error: string } => {
    const address = privateIPv4(deps.networkInterfaces());
    if (!address) return { ok: false, error: 'Not on a home network' };
    const sshdPath = findSshd(fs.existsSync);
    if (!sshdPath) return { ok: false, error: "The OpenSSH server (sshd) isn't installed on this device" };
    if (!findSystemdRun(fs.existsSync)) return { ok: false, error: "systemd-run isn't available on this device" };
    if (!hasKey()) return { ok: false, error: 'Add a key first' };
    return { ok: true, sshdPath, address };
  };

  const prepareFiles = async (): Promise<void> => {
    fs.mkdirSync(sshDir, { recursive: true, mode: 0o700 });
    try { fs.chmodSync(sshDir, 0o700); } catch { /* best effort; sshd StrictModes is the real check */ }
    if (!fs.existsSync(hostKeyPath)) {
      await exec('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', 'loadkit-developer', '-f', hostKeyPath], 15_000);
      if (!fs.existsSync(hostKeyPath)) throw new Error('host key was not created');
    }
    fs.writeFileSync(configPath, buildSshdConfig({
      user: deps.user, uid: deps.uid, dir: sshDir, authorizedKeysPath, hostKeyPath, logPath, binDir,
    }), { mode: 0o600 });
  };

  /** Launches the unit for `secondsLeft` and checks it is really running. Leaves no unit behind on
   *  failure. Returns an error string, or null. */
  const launch = async (sshdPath: string, secondsLeft: number): Promise<string | null> => {
    const run = buildRunCommand({
      sshdPath, configPath, secondsLeft, home: deps.home, user: deps.user, path: SESSION_PATH_TAIL,
    });
    try {
      await exec(run.cmd, run.args);
    } catch (e) {
      log(`systemd-run failed: ${errText(e)}`);
      await stopUnit();
      return "Couldn't start the SSH server";
    }
    await pause(COME_UP_WAIT_MS);
    let active = false;
    try {
      active = (await exec('systemctl', ['--user', 'is-active', SSH_UNIT])).stdout.trim() === 'active';
    } catch { /* inactive/failed exits non-zero */ }
    if (!active) {
      log('unit is not active after launch');
      await stopUnit();
      return "The SSH server didn't stay running. Port 2222 may already be in use";
    }
    return null;
  };

  const setOn = (endsAt: number, address: string, firewall: FirewallStatus): void => {
    access = {
      on: true, endsAt, user: deps.user, port: SSH_PORT, address, command: `ssh -p ${SSH_PORT} ${deps.user}@${address}`,
      ...(firewall.blocked ? { firewallBlocked: true, firewallCommand: firewall.command } : {}),
    };
    arm(endsAt);
  };
  const setOff = (error?: string): void => {
    clearTimers();
    access = { on: false, user: deps.user, port: SSH_PORT, ...(error ? { error } : {}) };
  };
  const fail = (error: string): DeveloperAccessResult => {
    access = { ...access, error };
    emit();
    return { ok: false, error };
  };

  const api = {
    unavailableReason,
    state: (): AccessState => ({ ...access }),
    onChanged(listener: () => void): () => void {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },

    start(minutes: number): Promise<DeveloperAccessResult> {
      return serial(async () => {
        if (!Number.isInteger(minutes) || minutes < 1 || minutes > MAX_MINUTES) return fail('Invalid duration');
        if (access.on) return { ok: true };
        const pre = preflight();
        if (!pre.ok) { setOff(pre.error); emit(); return pre; }
        try {
          await prepareFiles();
        } catch (e) {
          log(`prepare failed: ${errText(e)}`);
          setOff("Couldn't set up the SSH server"); emit();
          return { ok: false, error: "Couldn't set up the SSH server" };
        }
        // A leftover unit of the same name would make systemd-run fail, or keep an old deadline.
        if (!(await stopUnit())) { setOff("Couldn't clear the previous SSH server"); emit(); return { ok: false, error: "Couldn't clear the previous SSH server" }; }
        const err = await launch(pre.sshdPath, minutes * 60);
        if (err) { setOff(err); emit(); return { ok: false, error: err }; }
        let firewall: FirewallStatus = { blocked: false };
        try { firewall = await detectFirewall((f, a) => exec(f, a)); } catch { /* informational only */ }
        const endsAt = deps.now() + minutes * 60_000;
        setOn(endsAt, pre.address, firewall);
        record({ at: deps.now(), event: 'on' });
        emit();
        return { ok: true };
      });
    },

    /** Adds `minutes` to the time left. This RESTARTS the unit with a fresh `RuntimeMaxSec`, which
     *  drops any open SSH sessions (acceptable; the person reconnects). systemd's runtime-property
     *  semantics for RuntimeMaxSec on a running service were not relied on. */
    extend(minutes: number): Promise<DeveloperAccessResult> {
      return serial(async () => {
        if (!Number.isInteger(minutes) || minutes < 1 || minutes > MAX_MINUTES) return fail('Invalid duration');
        if (!access.on || access.endsAt === undefined) return { ok: false, error: 'Developer access is off' };
        const pre = preflight();
        if (!pre.ok) return fail(pre.error);
        const endsAt = Math.max(access.endsAt, deps.now()) + minutes * 60_000;
        if (!(await stopUnit())) return fail("Couldn't restart the SSH server");
        const err = await launch(pre.sshdPath, Math.ceil((endsAt - deps.now()) / 1000));
        if (err) {
          setOff(err);
          record({ at: deps.now(), event: 'off', detail: 'restart failed' });
          emit();
          return { ok: false, error: err };
        }
        setOn(endsAt, pre.address, { blocked: access.firewallBlocked === true, command: access.firewallCommand });
        record({ at: deps.now(), event: 'extended' });
        emit();
        return { ok: true };
      });
    },

    stop(reason: 'off' | 'timeout' | 'quit'): Promise<void> {
      return serial(() => doStop(reason, 0));
    },

    /** Called once at Loadkit start (Linux): a unit that outlived the last Loadkit is stopped and
     *  access reports off. `file` is accepted for the DevTools-relaunch adoption added in a later
     *  task; until then a leftover unit is ALWAYS stopped, whatever the file says. */
    adoptOrCleanup(file: DeveloperFile): Promise<void> {
      void file;
      return serial(async () => {
        await stopUnit(); // failure is logged; there is nothing more we can do and access still reports off
        setOff();
        emit();
      });
    },
  };

  async function doStop(reason: 'off' | 'timeout' | 'quit', attempt: number): Promise<void> {
    if (reason === 'timeout' && access.on && access.endsAt !== undefined && access.endsAt > deps.now()) {
      arm(access.endsAt); // an extend landed first: this timeout is stale
      return;
    }
    const wasOn = access.on;
    if (!(await stopUnit())) {
      if (reason === 'quit') return;
      access = { ...access, error: "Couldn't turn the SSH server off. Try again" };
      emit();
      if (reason === 'timeout' && attempt < MAX_STOP_RETRIES) {
        retryTimer = setTimeout(() => { retryTimer = undefined; void serial(() => doStop('timeout', attempt + 1)); }, RETRY_MS);
        retryTimer.unref?.();
      }
      return;
    }
    setOff();
    if (wasOn && reason !== 'quit') record({ at: deps.now(), event: reason });
    emit();
  }

  return api;
}
