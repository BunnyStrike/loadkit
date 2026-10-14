import { spawn } from 'node:child_process';

export interface BackendCommand {
  executable: string; args: string[]; env: NodeJS.ProcessEnv; signal: AbortSignal; timeoutMs: number;
  capture: boolean; started?: (pid: number) => void;
  /** Each complete stderr line (≤4096 chars; longer lines are dropped, never logged). Throwing stops the command. */
  line?: (line: string) => void;
}
export type BackendFailure = 'backend' | 'failed' | 'cancelled' | 'timeout' | 'output' | 'storage';
export class BackendCommandError extends Error {
  constructor(public code: BackendFailure) {
    super({ backend: 'The download component could not be verified.', failed: 'The download component did not finish. Your partial files are kept.',
      cancelled: 'The download component was stopped. Your partial files are kept.', timeout: 'The download component stopped responding. Try again.',
      output: 'The download component returned unexpected information.', storage: 'Could not prepare secure download storage.' }[code]);
  }
}
/** Real subprocess boundary: shell disabled, bounded output, TERM then group KILL on POSIX.
 * Windows is deliberately unqualified until process-tree cancellation is implemented there.
 * Raw stderr is never retained: it can contain tokens or signed URLs. Only whole, bounded lines reach `line`.
 */
export function runBackendCommand(command: BackendCommand): Promise<string> {
  if (process.platform === 'win32') return Promise.reject(new BackendCommandError('backend'));
  return new Promise((resolve, reject) => {
    if (command.signal.aborted) { reject(new BackendCommandError('cancelled')); return; }
    let oversized = false;
    let result = '', pending = '', reason: BackendCommandError | undefined;
    let force: ReturnType<typeof setTimeout> | undefined;
    const child = spawn(command.executable, command.args, { env: command.env, shell: false, detached: true, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    const killGroup = (signal: NodeJS.Signals) => {
      if (!child.pid) return;
      try { process.kill(-child.pid, signal); } catch { /* already exited */ }
    };
    const stop = (code: BackendFailure) => {
      if (reason) return;
      reason = new BackendCommandError(code);
      killGroup('SIGTERM');
      force = setTimeout(() => killGroup('SIGKILL'), 5000);
    };
    const abort = () => stop('cancelled');
    command.signal.addEventListener('abort', abort, { once: true });
    // Covers abort between the initial check and listener registration.
    if (command.signal.aborted) abort();
    const deadline = setTimeout(() => stop('timeout'), command.timeoutMs);
    child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      if (!command.capture || reason) return;
      if (result.length + chunk.length > 4 * 1024 * 1024) { result = ''; stop('output'); return; }
      result += chunk;
    });
    child.stderr.on('data', (chunk: string) => {
      if (reason || !command.line) return;
      for (const char of chunk) {
        if (char === '\n' || char === '\r') {
          const line = oversized ? null : pending;
          pending = ''; oversized = false;
          if (line !== null) { try { command.line(line); } catch { stop('failed'); } }
        } else if (!oversized && pending.length < 4096) pending += char;
        // Oversized lines are discarded, not retained or logged.
        else { pending = ''; oversized = true; }
      }
    });
    const cleanup = () => { clearTimeout(deadline); if (force) clearTimeout(force); command.signal.removeEventListener('abort', abort); };
    child.on('spawn', () => { try { if (child.pid) command.started?.(child.pid); } catch { stop('storage'); } });
    child.on('error', () => { reason ??= new BackendCommandError('backend'); });
    child.on('close', (code, signal) => {
      // Parent may exit before workers: do not leave its process group writing files.
      killGroup('SIGKILL');
      cleanup();
      if (reason) reject(reason);
      else if (code !== 0 || signal) reject(new BackendCommandError('failed'));
      else resolve(result);
    });
  });
}
