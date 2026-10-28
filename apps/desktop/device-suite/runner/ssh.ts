// How the runner reaches the device. Everything goes through the user's ssh/scp and their
// `~/.ssh/config` alias; BatchMode means a missing key fails at once instead of prompting.
import { spawn as nodeSpawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { DEVICE } from './context';

export type ExecResult = { code: number; stdout: string; stderr: string };

export interface Ssh {
  exec(cmd: string, opts?: { timeoutMs?: number }): Promise<ExecResult>;
  /** Copies a file or directory; a remote path ending in `/` is a directory to copy into. */
  copy(local: string, remote: string): Promise<void>;
  /** A long-lived command whose stdin and stdout are the caller's, such as the helper. */
  spawn(cmd: string): ChildProcessWithoutNullStreams;
}

export type SpawnFn = typeof nodeSpawn;

const DEFAULT_EXEC_TIMEOUT_MS = 30_000;
const BASE_OPTS = ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10'];
// A dead link must close the helper's stdin within seconds, so its watchdog restores the device.
const KEEPALIVE_OPTS = ['-o', 'ServerAliveInterval=5', '-o', 'ServerAliveCountMax=3'];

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
        const child = spawn('ssh', [...BASE_OPTS, alias, underSession(cmd)]);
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

    copy(local, remote) {
      return new Promise<void>((resolve, reject) => {
        const child = spawn('scp', ['-q', '-r', ...BASE_OPTS, local, `${alias}:${remote}`]);
        let stderr = '';
        child.stderr.on('data', (d: Buffer) => (stderr += d));
        child.on('error', reject);
        child.on('close', (code) =>
          code === 0 ? resolve() : reject(new Error(`scp failed (${code}): ${stderr.trim()}`)),
        );
      });
    },

    spawn(cmd) {
      return spawn('ssh', [...BASE_OPTS, ...KEEPALIVE_OPTS, alias, underSession(cmd)]) as ChildProcessWithoutNullStreams;
    },
  };
}

/** Runs a command that must succeed, returning its stdout. */
export async function execOk(ssh: Ssh, cmd: string): Promise<string> {
  const r = await ssh.exec(cmd);
  if (r.code !== 0) throw new Error(`${cmd} failed (${r.code}): ${r.stderr.trim()}`);
  return r.stdout;
}
