import type { UpdateStatus } from '../../shared/types';

export type UpdaterEvent =
  | { type: 'available'; version: string }
  | { type: 'progress'; version: string; percent: number }
  | { type: 'not-available' }
  | { type: 'downloaded'; version: string }
  | { type: 'manual-only'; version: string }
  | { type: 'error' };

export function nextStatus(current: UpdateStatus, event: UpdaterEvent): UpdateStatus {
  switch (event.type) {
    case 'available':
      return { kind: 'downloading', version: event.version };
    // A progress tick never CREATES the downloading state (only 'available' does) — if we are past
    // it (ready/just-updated) a late tick must not drag the status backwards. Clamp to 0–100.
    case 'progress':
      return current.kind === 'downloading'
        ? { kind: 'downloading', version: current.version, progress: Math.max(0, Math.min(100, Math.round(event.percent))) }
        : current;
    case 'downloaded':
      return { kind: 'ready', version: event.version };
    case 'manual-only':
      return { kind: 'available-manual', version: event.version };
    // A finished check and a just-applied update are independent facts about the same
    // session. Neither "nothing new" nor a failed check may erase the update note.
    case 'not-available':
    case 'error':
      return current.kind === 'just-updated' ? current : { kind: 'idle' };
  }
}

function versionParts(v: string): number[] {
  return v.split('.').map((p) => Number.parseInt(p, 10) || 0);
}

export function isNewer(candidate: string, baseline: string): boolean {
  const a = versionParts(candidate);
  const b = versionParts(baseline);
  for (let i = 0; i < Math.max(a.length, b.length); i += 1) {
    const x = a[i] ?? 0;
    const y = b[i] ?? 0;
    if (x !== y) return x > y;
  }
  return false;
}

/** The version to announce as "just updated", or null if there is nothing honest to say.
 *  `lastSeen` is null on a first-ever launch, which is NOT an update. */
export function justUpdatedVersion(lastSeen: string | null, current: string): string | null {
  if (lastSeen === null) return null;
  return isNewer(current, lastSeen) ? current : null;
}
