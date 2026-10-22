import { join } from 'node:path';

/**
 * Developer-mode log file: JSON lines in `<userData>/logs/loadkit.log`, written ONLY while
 * developer access is on, so a person on an SSH session can `tail -F` Loadkit's own output.
 * It adds no new log statements: callers forward entries the diagnostics logger and `updateLog`
 * already produce. Never throws (a logger that throws takes the app with it).
 */
export const LOG_MAX_BYTES = 5 * 1024 * 1024;
export const LOG_FILE = 'loadkit.log';

export type LogFs = {
  mkdirSync(p: string, opts?: { recursive?: boolean; mode?: number }): unknown;
  chmodSync(p: string, mode: number): void;
  appendFileSync(p: string, data: string, opts?: { mode?: number }): void;
  statSync(p: string): { size: number };
  renameSync(from: string, to: string): void;
  rmSync(p: string, opts?: { force?: boolean }): void;
};

export interface LogSink {
  enable(): void;
  disable(): void;
  write(entry: Record<string, unknown>): void;
  /** False when a file could not be removed. */
  clear(): boolean;
}

export function createLogSink(dir: string, fs: LogFs, now: () => Date, warn: (message: string, err?: unknown) => void = (m, e) => console.warn(m, e)): LogSink {
  const file = join(dir, LOG_FILE);
  const rotated = `${file}.1`;
  let enabled = false;
  let warned = false;
  let size = 0;

  const failed = (what: string, e: unknown): void => {
    if (warned) return;
    warned = true;
    try { warn(`[developer] log sink: ${what} failed; further failures are silent until access is turned on again`, e); } catch { /* never */ }
  };

  const prepare = (): void => {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    try { fs.chmodSync(dir, 0o700); } catch { /* best effort */ }
    try { size = fs.statSync(file).size; } catch { size = 0; }
  };

  const rotate = (): void => {
    fs.rmSync(rotated, { force: true });
    try { fs.renameSync(file, rotated); } catch { /* nothing to rotate */ }
    try { fs.chmodSync(rotated, 0o600); } catch { /* best effort */ }
    size = 0;
  };

  return {
    enable() {
      enabled = true;
      warned = false;
      try { prepare(); } catch (e) { failed('preparing the logs folder', e); }
    },
    disable() { enabled = false; },
    write(entry) {
      if (!enabled) return;
      try {
        const line = `${JSON.stringify({ t: now().toISOString(), ...entry })}\n`;
        const bytes = Buffer.byteLength(line);
        if (size > 0 && size + bytes > LOG_MAX_BYTES) rotate();
        fs.appendFileSync(file, line, { mode: 0o600 });
        size += bytes;
      } catch (e) {
        failed('writing', e);
      }
    },
    clear() {
      let ok = true;
      for (const f of [file, rotated]) {
        try { fs.rmSync(f, { force: true }); } catch (e) { ok = false; failed('clearing', e); }
      }
      size = 0;
      return ok;
    },
  };
}

/** The `loadkit-logs` helper installed in the developer bin dir. The path is double-quoted for
 *  /bin/sh with the four characters that stay special inside double quotes escaped. */
export function logScriptContent(logPath: string): string {
  const quoted = logPath.replace(/[\\"$`]/g, '\\$&');
  return `#!/bin/sh\nexec tail -n 200 -F "${quoted}"\n`;
}
