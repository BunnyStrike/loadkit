import { join } from 'node:path';

export type LastUpdate = { from: string; to: string | null; result: 'ok' | 'failed'; at: string };

export function lastUpdatePath(userData: string): string {
  return join(userData, 'loadkit', 'last-update.json');
}

/** Never throws; anything but the exact shape is null. Not cleared after a heartbeat: a failed
 *  update stays visible in every heartbeat until the next update succeeds — that is the signal. */
export function readLastUpdate(readText: (p: string) => string | null, path: string): LastUpdate | null {
  try {
    const raw = readText(path);
    if (raw === null) return null;
    const p = JSON.parse(raw) as Partial<LastUpdate> | null;
    if (!p || typeof p !== 'object') return null;
    if (typeof p.from !== 'string' || (p.to !== null && typeof p.to !== 'string')) return null;
    if (p.result !== 'ok' && p.result !== 'failed') return null;
    if (typeof p.at !== 'string') return null;
    return { from: p.from, to: p.to ?? null, result: p.result, at: p.at };
  } catch {
    return null;
  }
}

export function writeLastUpdate(writeText: (p: string, s: string) => void, path: string, entry: LastUpdate): void {
  try {
    writeText(path, JSON.stringify(entry, null, 2));
  } catch {
    // a lost record costs one heartbeat's lastUpdate; it must not break the updater
  }
}
