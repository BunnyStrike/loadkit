// How the runner reaches the device. Everything goes through the user's ssh/scp and their
// `~/.ssh/config` alias; BatchMode means a missing key fails at once instead of prompting.
import { spawn as nodeSpawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { DEVICE } from './context';

export type ExecResult = { code: number; stdout: string; stderr: string };

export interface Ssh {
  exec(cmd: string, opts?: { timeoutMs?: number }): Promise<ExecResult>;
  /** Copies a file or directory; a remote path ending in `/` is a directory to copy into. Fails if it takes longer than `timeoutMs` (default 10 minutes). */
  copy(local: string, remote: string, opts?: { timeoutMs?: number }): Promise<void>;
  /** A long-lived command whose stdin and stdout are the caller's, such as the helper. */
  spawn(cmd: string): ChildProcessWithoutNullStreams;
}

export type SpawnFn = typeof nodeSpawn;

const DEFAULT_EXEC_TIMEOUT_MS = 30_000;
const DEFAULT_COPY_TIMEOUT_MS = 10 * 60_000;
const BASE_OPTS = ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10'];
// A dead link must end the connection within seconds: for the helper that closes its stdin, so its
// watchdog restores the device; for scp it stops a stalled copy from hanging the runner.
const KEEPALIVE_OPTS = ['-o', 'ServerAliveInterval=5', '-o', 'ServerAliveCountMax=3'];
// Own process group, so the terminal's Ctrl-C reaches the runner only. The runner then restores the
// device through the helper's ssh, which would otherwise die with the same SIGINT before cleanup.
// If the runner is stopped for good, its exit closes these pipes, which ends the ssh and arms the watchdog.
const OWN_GROUP = { detached: true } as const;

/** Single-quotes a string for the device's shell. */
export const shq = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

/**
 * Runs `cmd` under the live desktop session's environment (display, auth cookie, runtime dir), the
 * way `superbench/tools/session-env.sh` does for the benchmark. The runner copies that script into
 * the helper dir; before it is there (the very first commands) the command just runs as it is.
 */
export function underSession(cmd: string): string {
  const script = shq(DEVICE.sessionEnvScript);
  return `if [ -f ${script} ]; then eval "$(bash ${script} 2>/dev/null)"; fi; ${cmd}`;
}

export function createSsh(alias: string, spawn: SpawnFn = nodeSpawn): Ssh {
  return {
    exec(cmd, opts = {}) {
      const timeoutMs = opts.timeoutMs ?? DEFAULT_EXEC_TIMEOUT_MS;
      return new Promise<ExecResult>((resolve, reject) => {
        const child = spawn('ssh', [...BASE_OPTS, ...KEEPALIVE_OPTS, alias, underSession(cmd)], OWN_GROUP);
        let stdout = '';
        let stderr = '';
        child.stdout.on('data', (d: Buffer) => (stdout += d));
        child.stderr.on('data', (d: Buffer) => (stderr += d));
        const timer = setTimeout(() => {
          reject(new Error(`ssh timeout after ${timeoutMs}ms: ${cmd.slice(0, 80)}`));
          child.kill('SIGKILL');
        }, timeoutMs);
        child.on('error', (e) => (clearTimeout(timer), reject(e)));
        child.on('close', (code) => {
          clearTimeout(timer);
          resolve({ code: code ?? 1, stdout, stderr });
        });
      });
    },

    copy(local, remote, opts = {}) {
      const timeoutMs = opts.timeoutMs ?? DEFAULT_COPY_TIMEOUT_MS;
      return new Promise<void>((resolve, reject) => {
        const child = spawn('scp', ['-q', '-r', ...BASE_OPTS, ...KEEPALIVE_OPTS, local, `${alias}:${remote}`], OWN_GROUP);
        let stderr = '';
        child.stderr.on('data', (d: Buffer) => (stderr += d));
        const timer = setTimeout(() => {
          reject(new Error(`scp timeout after ${timeoutMs}ms: ${local}`));
          child.kill('SIGKILL');
        }, timeoutMs);
        child.on('error', (e) => (clearTimeout(timer), reject(e)));
        child.on('close', (code) => {
          clearTimeout(timer);
          if (code === 0) resolve();
          else reject(new Error(`scp failed (${code}): ${stderr.trim()}`));
        });
      });
    },

    spawn(cmd) {
      return spawn('ssh', [...BASE_OPTS, ...KEEPALIVE_OPTS, alias, underSession(cmd)], OWN_GROUP) as ChildProcessWithoutNullStreams;
    },
  };
}

/** Runs a command that must succeed, returning its stdout. */
export async function execOk(ssh: Ssh, cmd: string): Promise<string> {
  const r = await ssh.exec(cmd);
  if (r.code !== 0) throw new Error(`${cmd} failed (${r.code}): ${r.stderr.trim()}`);
  return r.stdout;
}
