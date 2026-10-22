import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { ActivityEntry } from '../shared/types';

// Device-local, append-only record of what Loadkit did on this machine (fixes applied/reverted, installs,
// benchmarks, repairs). Newest first, capped, never leaves the device. Best-effort: a failed write costs
// the history line, never the action that produced it.

export const MAX_ACTIVITY_ENTRIES = 200;

export interface ActivityLogDeps {
  now(): string;
  maxEntries?: number;
}
export interface ActivityLog {
  record(entry: Omit<ActivityEntry, 'id' | 'at'>): void;
  list(limit?: number): ActivityEntry[];
}

const KINDS = new Set(['fix-applied', 'fix-reverted', 'install-finished', 'install-failed', 'benchmark', 'repair-needed']);
const valid = (e: unknown): e is ActivityEntry => !!e && typeof e === 'object'
  && typeof (e as ActivityEntry).id === 'string' && typeof (e as ActivityEntry).at === 'string'
  && KINDS.has((e as ActivityEntry).kind) && typeof (e as ActivityEntry).gameKey === 'string' && typeof (e as ActivityEntry).title === 'string';

export function createActivityLog(path: string, deps: ActivityLogDeps = { now: () => new Date().toISOString() }): ActivityLog {
  const max = deps.maxEntries ?? MAX_ACTIVITY_ENTRIES;
  const read = (): ActivityEntry[] => {
    try {
      const parsed: unknown = JSON.parse(readFileSync(path, 'utf-8'));
      return Array.isArray(parsed) ? parsed.filter(valid) : [];
    } catch { return []; }
  };
  return {
    record(entry) {
      try {
        const next = [{ ...entry, id: randomUUID(), at: deps.now() }, ...read()].slice(0, max);
        mkdirSync(dirname(path), { recursive: true });
        const temp = `${path}.${process.pid}.tmp`;
        try {
          writeFileSync(temp, JSON.stringify(next), { mode: 0o600 });
          renameSync(temp, path);
        } catch (error) {
          try { unlinkSync(temp); } catch { /* nothing to clean up */ }
          throw error;
        }
      } catch { /* best effort */ }
    },
    list(limit) {
      const all = read();
      return limit === undefined ? all : all.slice(0, Math.max(0, limit));
    },
  };
}
