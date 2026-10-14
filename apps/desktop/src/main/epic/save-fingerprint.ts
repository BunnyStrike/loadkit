import { lstat, readdir } from 'node:fs/promises';
import { join } from 'node:path';

const MAX_ENTRIES = 50_000;

/**
 * A cheap fingerprint of a local save folder: file count, total bytes and newest mtime, walked without
 * following links. Two equal fingerprints mean "unchanged since then" for cloud-save decisions. A missing
 * folder is zero files. Throws only if the folder exists but cannot be read (the caller then treats the
 * local state as unknown, never as unchanged).
 */
export async function saveFingerprint(root: string): Promise<{ files: number; fingerprint: string }> {
  let files = 0, bytes = 0, newest = 0, seen = 0;
  async function walk(dir: string, top: boolean): Promise<void> {
    let names: string[];
    try { names = await readdir(dir); }
    catch (error) { if (top && (error as NodeJS.ErrnoException).code === 'ENOENT') return; throw error; }
    for (const name of names.sort()) {
      if (++seen > MAX_ENTRIES) throw new Error('Save folder is too large to fingerprint.');
      const path = join(dir, name);
      const info = await lstat(path);
      if (info.isSymbolicLink()) continue;
      if (info.isDirectory()) { await walk(path, false); continue; }
      if (!info.isFile()) continue;
      files++; bytes += info.size; newest = Math.max(newest, Math.floor(info.mtimeMs));
    }
  }
  await walk(root, true);
  return { files, fingerprint: `${files}:${bytes}:${newest}` };
}
