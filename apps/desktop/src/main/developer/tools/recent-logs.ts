import type { DeveloperExportResult } from '../../../shared/types';

/** How many recent log lines developer mode keeps in memory for the logs tool and the agent. */
export const RECENT_LOG_LIMIT = 500;
/** Longest single line kept, so one huge payload can't fill the ring. */
const LINE_LIMIT = 2000;

/** Said wherever engine logs would appear: the Rust engine is not wired into the app yet. */
export const ENGINE_NOTE = "The Loadkit engine isn't running in this build yet, so there are no engine logs. App logs are below.";

/** An in-memory ring of the app's recent log lines. It is always fed (it costs a few kilobytes) so
 *  that turning the logs tool on shows what just happened, not an empty screen. Nothing here
 *  touches the disk except an export the person asks for. */
export function createRecentLogs(limit = RECENT_LOG_LIMIT) {
  const lines: string[] = [];
  return {
    push(line: string): void {
      const one = line.length > LINE_LIMIT ? `${line.slice(0, LINE_LIMIT)}…` : line;
      lines.push(one);
      if (lines.length > limit) lines.splice(0, lines.length - limit);
    },
    /** Oldest first. A copy, so callers can't change the ring. */
    snapshot(): string[] { return [...lines]; },
    clear(): void { lines.length = 0; },
  };
}
export type RecentLogs = ReturnType<typeof createRecentLogs>;

export interface ExportDeps {
  dir: string;
  now: () => Date;
  mkdirSync: (p: string, o: { recursive: true; mode: number }) => unknown;
  writeFileSync: (p: string, data: string, o: { mode: number }) => void;
  join: (...p: string[]) => string;
}

/** Writes the recent lines to `<logs>/loadkit-export-<time>.log`, readable only by this user. */
export function exportRecentLogs(lines: string[], deps: ExportDeps): DeveloperExportResult {
  try {
    deps.mkdirSync(deps.dir, { recursive: true, mode: 0o700 });
    const stamp = deps.now().toISOString().replace(/[:.]/g, '-');
    const path = deps.join(deps.dir, `loadkit-export-${stamp}.log`);
    deps.writeFileSync(path, `${ENGINE_NOTE}\n\n${lines.join('\n')}\n`, { mode: 0o600 });
    return { ok: true, path };
  } catch {
    return { ok: false, error: "Couldn't write the log file." };
  }
}
