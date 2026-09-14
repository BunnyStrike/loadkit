import { readdirSync } from 'node:fs';
import { join } from 'node:path';

/** All FILES under `dir`, recursively, as absolute paths. The real implementation `readLibraryCache`
 *  (steam/librarycache.ts) is injected with — that function is pure and unit-tested against a
 *  fake `walk`; this is the concrete disk-reading half.
 *
 *  Returns `[]` for a directory that doesn't exist, rather than throwing: a machine with no
 *  Steam install has no `appcache/librarycache` at all, and that is the normal case, not an
 *  error condition for a caller to handle.
 *
 *  Symlinked directories are deliberately NOT followed — `readdirSync(..., { withFileTypes: true })`
 *  reports a symlink's own Dirent type (neither `isDirectory()` nor `isFile()` true for it), so a
 *  link is silently skipped rather than recursed into. That avoids both an infinite loop on a
 *  self-referential link and walking into a tree outside `dir` that a caller never asked for. */
export function walk(dir: string): string[] {
  let entries: import('node:fs').Dirent[];
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }

  const out: string[] = [];
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walk(full));
    } else if (entry.isFile()) {
      out.push(full);
    }
  }
  return out;
}
