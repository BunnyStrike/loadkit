import { join } from 'node:path';
import type { NetworkInterfaceInfo } from 'node:os';
import type { DeveloperAccessResult, DeveloperHistoryEntry, DeveloperStatus } from '../../shared/types';
import type { DeveloperFile } from './store';
import { detectFirewall, type FirewallStatus } from './firewall';
import { privateIPv4 } from './network';
import { LOG_FILE, logScriptContent } from './log-sink';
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
  /** Reads /proc/net/route text for the default-route interface; optional, failures are ignored. */
  readRoute?: () => string;
  /** Appends to the persisted history (on / off / timeout / extended). */
  record?: (entry: DeveloperHistoryEntry) => void;
  /** Waits before the "did it come up" check. Injected so tests do not sleep. */
  pause?: (ms: number) => Promise<void>;
  log?: (message: string) => void;
  /** The live-log sink: on while access is on (start/extend/restart), off otherwise. */
  logs?: { enable(): void; disable(): void };
  /** Electron's powerMonitor: timers can lag across suspend, so 'resume' re-checks the deadline. */
  powerMonitor?: { on(event: 'resume', listener: () => void): unknown };
  /** Called whenever access ends or is found off (so DevTools, which only lives with access, is cleared). */
  onOff?: () => void;
}

export type SshServer = ReturnType<typeof createSshServer>;
export type AccessState = DeveloperStatus['access'];

export const GUARD_UNIT = 'loadkit-dev-ssh-guard';
export const GUARD_SECONDS = 120;
export const LOG_SCRIPT_NAME = 'loadkit-logs';
export const MAX_MINUTES = 60;
/** Remaining time is never allowed past this, however often "Add an hour" is pressed. */
export const MAX_REMAINING_MS = 4 * 3_600_000;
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
  const logScriptPath = join(binDir, LOG_SCRIPT_NAME);
  const logPath = join(deps.userDataDir, 'logs', LOG_FILE);
  const logs = (on: boolean): void => { try { if (on) deps.logs?.enable(); else deps.logs?.disable(); } catch { /* log forwarding must not break the action */ } };
  const configPath = join(sshDir, 'sshd_config');
  const hostKeyPath = join(sshDir, 'ssh_host_ed25519_key');
  const authorizedKeysPath = join(sshDir, 'authorized_keys');
  const pause = deps.pause ?? (ms => new Promise<void>(r => setTimeout(r, ms)));
  const log = (m: string): void => { try { deps.log?.(`[developer] ${m}`); } catch { /* logging must not break the action */ } };

  let stuck = false;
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

  /** A transient timer that stops the SSH unit if the DevTools relaunch never comes back to adopt it. */
  const armGuard = async (): Promise<boolean> => {
    try {
      await exec('systemd-run', ['--user', '--collect', '--quiet', `--unit=${GUARD_UNIT}`, `--on-active=${GUARD_SECONDS}`, 'systemctl', '--user', 'stop', SSH_UNIT]);
      return true;
    } catch (e) {
      log(`guard failed: ${errText(e)}`);
      return false;
    }
  };
  const disarmGuard = async (): Promise<void> => {
    try {
      await exec('systemctl', ['--user', 'stop', `${GUARD_UNIT}.timer`, `${GUARD_UNIT}.service`]);
    } catch (e) {
      if (!unitAbsent(e)) log(`guard stop failed: ${errText(e)}`);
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
    const address = privateIPv4(deps.networkInterfaces(), deps.readRoute);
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
    // The `loadkit-logs` helper lives in binDir, which the sshd config puts first on PATH. Written
    // every start so it always names the current log path; the file is tiny and idempotent.
    fs.mkdirSync(binDir, { recursive: true, mode: 0o700 });
    fs.writeFileSync(logScriptPath, logScriptContent(logPath), { mode: 0o755 });
    try { fs.chmodSync(logScriptPath, 0o755); } catch { /* best effort */ }
    fs.writeFileSync(configPath, buildSshdConfig({
      user: deps.user, uid: deps.uid, dir: sshDir, authorizedKeysPath, hostKeyPath, binDir,
    }), { mode: 0o600 });
  };

  /** Launches the unit for `secondsLeft` and checks it is really running. On failure it tries to
   *  tear the unit down; `stuck` means that teardown itself failed, so a unit may still be
   *  running and the caller must NOT report off. */
  const launch = async (sshdPath: string, secondsLeft: number): Promise<{ error: string; stuck: boolean } | null> => {
    const run = buildRunCommand({
      sshdPath, configPath, secondsLeft, home: deps.home, user: deps.user, path: SESSION_PATH_TAIL,
    });
    try {
      await exec(run.cmd, run.args);
    } catch (e) {
      log(`systemd-run failed: ${errText(e)}`);
      return { error: "Couldn't start the SSH server", stuck: !(await stopUnit()) };
    }
    await pause(COME_UP_WAIT_MS);
    let active = false;
    try {
      active = (await exec('systemctl', ['--user', 'is-active', SSH_UNIT])).stdout.trim() === 'active';
    } catch { /* inactive/failed exits non-zero */ }
    if (!active) {
      log('unit is not active after launch');
      return { error: "The SSH server didn't stay running. Port 2222 may already be in use", stuck: !(await stopUnit()) };
    }
    return null;
  };

  const setOn = (endsAt: number, address: string | undefined, firewall: FirewallStatus): void => {
    stuck = false;
    access = {
      on: true, endsAt, user: deps.user, port: SSH_PORT,
      ...(address ? { address, command: `ssh -p ${SSH_PORT} ${deps.user}@${address}` } : {}),
      ...(firewall.blocked ? { firewallBlocked: true, firewallCommand: firewall.command } : {}),
    };
    logs(true);
    arm(endsAt);
  };
  const setOff = (error?: string): void => {
    stuck = false;
    clearTimers();
    logs(false);
    access = { on: false, user: deps.user, port: SSH_PORT, ...(error ? { error } : {}) };
    try { deps.onOff?.(); } catch { /* clearing DevTools must not break turning access off */ }
  };
  /** A stop failed, so a unit might still be running: report ON (expiring now) with the reason and
   *  keep retrying the stop. Never claim off while we cannot prove the unit is gone. */
  const stuckOn = (error: string, address?: string): void => {
    stuck = true;
    logs(false); // expiring now: nothing new should be written for a session that is ending
    access = {
      on: true, endsAt: deps.now(), user: deps.user, port: SSH_PORT,
      ...(address ? { address, command: `ssh -p ${SSH_PORT} ${deps.user}@${address}` } : {}), error,
    };
    if (timer) clearTimeout(timer);
    timer = undefined;
    scheduleRetry('off', 0, true);
    emit();
  };
  const scheduleRetry = (reason: 'off' | 'timeout', attempt: number, quiet: boolean): void => {
    if (attempt >= MAX_STOP_RETRIES) return;
    if (retryTimer) clearTimeout(retryTimer);
    retryTimer = setTimeout(() => { retryTimer = undefined; void serial(() => doStop(reason, attempt + 1, quiet)); }, RETRY_MS);
    retryTimer.unref?.();
  };
  const fail = (error: string): DeveloperAccessResult => {
    access = { ...access, error };
    emit();
    return { ok: false, error };
  };

  const api = {
    unavailableReason,
    logScriptPath,
    armGuard,
    disarmGuard,
    state: (): AccessState => ({ ...access }),
    onChanged(listener: () => void): () => void {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },

    start(minutes: number): Promise<DeveloperAccessResult> {
      return serial(async () => {
        if (!Number.isInteger(minutes) || minutes < 1 || minutes > MAX_MINUTES) return fail('Invalid duration');
        if (access.on) return stuck && access.error ? { ok: false, error: access.error } : { ok: true };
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
        if (!(await stopUnit())) {
          const error = "Couldn't clear the previous SSH server";
          stuckOn(`${error}, and couldn't stop it. Retrying`, pre.address);
          return { ok: false, error };
        }
        const err = await launch(pre.sshdPath, minutes * 60);
        if (err) {
          if (err.stuck) stuckOn(`${err.error}, and couldn't stop it. Retrying`, pre.address);
          else { setOff(err.error); emit(); }
          return { ok: false, error: err.error };
        }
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
        const cap = deps.now() + MAX_REMAINING_MS;
        if (cap - Math.max(access.endsAt, deps.now()) < 60_000) return fail('Already at the 4-hour limit');
        const endsAt = Math.min(Math.max(access.endsAt, deps.now()) + minutes * 60_000, cap);
        if (!(await stopUnit())) return fail("Couldn't restart the SSH server");
        const err = await launch(pre.sshdPath, Math.ceil((endsAt - deps.now()) / 1000));
        if (err) {
          if (err.stuck) stuckOn(`${err.error}, and couldn't stop it. Retrying`, pre.address);
          else {
            setOff(err.error);
            record({ at: deps.now(), event: 'off', detail: 'restart failed' });
            emit();
          }
          return { ok: false, error: err.error };
        }
        setOn(endsAt, pre.address, { blocked: access.firewallBlocked === true, command: access.firewallCommand });
        record({ at: deps.now(), event: 'extended' });
        emit();
        return { ok: true };
      });
    },

    /** Relaunches the unit with the SAME end time, so every open session ends (used when a key is
     *  removed: sshd only reads authorized_keys at login). Does nothing while off. */
    restart(): Promise<DeveloperAccessResult> {
      return serial(async () => {
        if (!access.on || access.endsAt === undefined) return { ok: true };
        const left = access.endsAt - deps.now();
        if (left <= 0) return { ok: true }; // the timeout is about to stop it anyway
        const pre = preflight();
        if (!pre.ok) return fail(pre.error);
        const endsAt = access.endsAt;
        if (!(await stopUnit())) return fail("Couldn't restart the SSH server");
        const err = await launch(pre.sshdPath, Math.ceil(left / 1000));
        if (err) {
          if (err.stuck) stuckOn(`${err.error}, and couldn't stop it. Retrying`, pre.address);
          else { setOff(err.error); record({ at: deps.now(), event: 'off', detail: 'restart failed' }); emit(); }
          return { ok: false, error: err.error };
        }
        setOn(endsAt, pre.address, { blocked: access.firewallBlocked === true, command: access.firewallCommand });
        emit();
        return { ok: true };
      });
    },

    stop(reason: 'off' | 'timeout' | 'quit'): Promise<void> {
      return serial(() => doStop(reason, 0));
    },

    /** Called once at Loadkit start (Linux). A unit that outlived the last Loadkit is stopped and
     *  access reports off, with one exception: the relaunch Loadkit performs itself when DevTools
     *  is turned on leaves `relaunchKeepUntil` in the file. If that is still in the future and the
     *  unit is active, it is adopted: access is on again with its ORIGINAL end time, and the log
     *  sink, timeout timer and resume handling are armed exactly as for a normal start. */
    adoptOrCleanup(file: DeveloperFile): Promise<void> {
      return serial(async () => {
        const keepUntil = file.relaunchKeepUntil;
        if (keepUntil !== undefined && keepUntil > deps.now()) {
          let active = false;
          try {
            active = (await exec('systemctl', ['--user', 'is-active', SSH_UNIT])).stdout.trim() === 'active';
          } catch { /* inactive/failed exits non-zero */ }
          if (active) {
            // Never trust the file past the cap, whatever it says.
            const endsAt = Math.min(keepUntil, deps.now() + MAX_REMAINING_MS);
            let firewall: FirewallStatus = { blocked: false };
            try { firewall = await detectFirewall((f, a) => exec(f, a)); } catch { /* informational only */ }
            setOn(endsAt, privateIPv4(deps.networkInterfaces(), deps.readRoute) ?? undefined, firewall);
            await disarmGuard();
            emit();
            return;
          }
        }
        if (await stopUnit()) { await disarmGuard(); setOff(); emit(); return; }
        stuckOn("Couldn't stop a leftover SSH server. Retrying", privateIPv4(deps.networkInterfaces(), deps.readRoute) ?? undefined);
      });
    },
  };

  async function doStop(reason: 'off' | 'timeout' | 'quit', attempt: number, quiet = false): Promise<void> {
    if (reason === 'timeout' && access.on && access.endsAt !== undefined && access.endsAt > deps.now()) {
      arm(access.endsAt); // an extend landed first: this timeout is stale
      return;
    }
    if (reason === 'quit') logs(false);
    const wasOn = access.on;
    if (!(await stopUnit())) {
      if (reason === 'quit') return;
      access = { ...access, error: "Couldn't turn the SSH server off. Try again" };
      emit();
      scheduleRetry(reason, attempt, quiet);
      return;
    }
    await disarmGuard();
    setOff();
    if (wasOn && reason !== 'quit' && !quiet) record({ at: deps.now(), event: reason });
    emit();
  }

  deps.powerMonitor?.on('resume', () => {
    if (!access.on || access.endsAt === undefined) return;
    if (access.endsAt <= deps.now()) void api.stop('timeout');
    else arm(access.endsAt);
  });

  return api;
}
