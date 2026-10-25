import { closeSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeSync } from 'node:fs';
import { dirname } from 'node:path';

// Which accounts already had the mods installed on this device added to their library (library-sync.ts). It decides
// whether a mod a person removed from their library is added back, so it is written durably and a marker that cannot
// be read is never taken for "not done".

export interface BackfillMarker {
  done(owner: string): boolean;
  mark(owner: string): void;
}

function writeDurably(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  const temp = `${path}.${process.pid}.tmp`;
  try {
    const fd = openSync(temp, 'w', 0o600);
    try {
      writeSync(fd, text);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(temp, path);
  } catch (e) {
    rmSync(temp, { force: true });
    throw e;
  }
  try { // the rename is only durable once its folder is; best effort where a folder cannot be opened (Windows)
    const dir = openSync(dirname(path), 'r');
    try { fsyncSync(dir); } finally { closeSync(dir); }
  } catch { /* nothing more can be done */ }
}

/** A missing file means nothing was backfilled yet. A file that is there but unreadable is logged and counts as done for
 *  every owner (the backfill is skipped rather than risk re-adding what was removed on purpose); it is left as it is. */
export function createBackfillMarker(path: string, warn: (message: string) => void): BackfillMarker {
  let owners: Set<string> | null = null;
  let unreadable = false;
  function load(): Set<string> {
    if (owners) return owners;
    owners = new Set();
    let text: string;
    try {
      text = readFileSync(path, 'utf8');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') {
        unreadable = true;
        warn(`the mod library backfill marker could not be read, so no mods will be added to a library on this device: ${e instanceof Error ? e.message : String(e)}`);
      }
      return owners;
    }
    try {
      const parsed: unknown = JSON.parse(text);
      if (!Array.isArray(parsed) || !parsed.every((o): o is string => typeof o === 'string')) throw new Error('not a list of owners');
      for (const o of parsed) owners.add(o);
    } catch (e) {
      unreadable = true;
      warn(`the mod library backfill marker is corrupt, so no mods will be added to a library on this device: ${e instanceof Error ? e.message : String(e)}`);
    }
    return owners;
  }
  return {
    done: owner => load().has(owner) || unreadable,
    mark(owner) {
      const known = load();
      if (unreadable) return;
      known.add(owner);
      try {
        writeDurably(path, JSON.stringify([...known]));
      } catch (e) {
        warn(`could not save the mod library backfill marker (it will not repeat until Loadkit restarts): ${e instanceof Error ? e.message : String(e)}`);
      }
    },
  };
}
