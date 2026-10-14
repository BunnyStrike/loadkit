import { constants } from 'node:fs';
import { copyFile, lstat, mkdir, readdir, realpath } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative } from 'node:path';
import { resolveSaveFolder } from './save-locations';

export interface MigrationInput { templates: string[]; sourcePrefix: string; targetPrefix: string; installDir: string; accountId: string }
export type MigrationResult =
  | { status: 'copied'; copied: { from: string; to: string; files: number }[]; extra: { from: string; to: string }[] }
  | { status: 'nothing-found'; checked: string[] }
  | { status: 'collision'; path: string };

class CollisionError extends Error { constructor(readonly path: string) { super('collision'); } }

const contained = (root: string, path: string) => {
  const r = relative(root, path);
  return r === '' || (!r.startsWith('..') && !isAbsolute(r));
};
const real = (path: string) => realpath(path).catch(() => null);

/** Existing `drive_c/users/*` directories (symlinks and `Public` excluded), `steamuser` first, then `deck`, then alphabetical. */
export async function prefixUserDirs(prefix: string): Promise<string[]> {
  const root = join(prefix, 'drive_c', 'users');
  const entries = await readdir(root, { withFileTypes: true }).catch(() => []);
  const rank = (n: string) => (n === 'steamuser' ? 0 : n === 'deck' ? 1 : 2);
  return entries.filter(e => e.isDirectory() && e.name !== 'Public')
    .map(e => e.name).sort((a, b) => rank(a) - rank(b) || a.localeCompare(b)).map(n => join(root, n));
}

/** Newest regular-file mtime and file count under `dir`; symlinks are never followed or counted. */
async function scan(dir: string): Promise<{ newest: number; files: number }> {
  let newest = 0, files = 0;
  for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    const path = join(dir, entry.name);
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) { const s = await scan(path); newest = Math.max(newest, s.newest); files += s.files; }
    else if (entry.isFile()) { const s = await lstat(path).catch(() => null); if (s) { newest = Math.max(newest, s.mtimeMs); files++; } }
  }
  return { newest, files };
}

/** Make sure `dir` (not yet created) would land inside `root` once the deepest existing ancestor is resolved. */
async function destinationSafe(root: string, dir: string): Promise<boolean> {
  if (!contained(root, dir)) return false;
  let existing = dir;
  for (;;) {
    const resolved = await real(existing);
    if (resolved) return contained(root, resolved);
    const parent = dirname(existing);
    if (parent === existing) return false;
    existing = parent;
  }
}

async function copyTree(from: string, to: string): Promise<number> {
  const existing = await lstat(to).catch(() => null);
  if (existing && !existing.isDirectory()) throw new CollisionError(to);
  await mkdir(to, { recursive: true });
  let files = 0;
  for (const entry of await readdir(from, { withFileTypes: true })) {
    const src = join(from, entry.name), dst = join(to, entry.name);
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) files += await copyTree(src, dst);
    else if (entry.isFile()) {
      try { await copyFile(src, dst, constants.COPYFILE_EXCL); }
      catch (error) { throw (error as NodeJS.ErrnoException).code === 'EEXIST' ? new CollisionError(dst) : error; }
      files++;
    }
  }
  return files;
}

/**
 * Copy saves from a Heroic prefix into a Loadkit prefix (target user is always `steamuser`).
 * Never overwrites, never writes to the source prefix, never follows symlinks.
 * On a collision the migration stops and reports it; files copied before that point are left in place
 * (nothing is deleted to roll back).
 */
export async function migrateSaves(input: MigrationInput): Promise<MigrationResult> {
  const sourceRoot = await real(input.sourcePrefix), targetRoot = await real(input.targetPrefix);
  const checked: string[] = [];
  if (!targetRoot) return { status: 'nothing-found', checked };
  const targetUser = join(targetRoot, 'drive_c', 'users', 'steamuser');
  const copied: { from: string; to: string; files: number }[] = [];
  const extra: { from: string; to: string }[] = [];
  try {
    for (const template of input.templates) {
      const dest = resolveSaveFolder(template, { userDir: targetUser, installDir: input.installDir, accountId: input.accountId });
      const found: { user: string; path: string; newest: number }[] = [];
      for (const userDir of sourceRoot ? await prefixUserDirs(sourceRoot) : []) {
        const resolved = resolveSaveFolder(template, { userDir, installDir: input.installDir, accountId: input.accountId });
        if (!resolved) continue;
        checked.push(resolved);
        const stat = await lstat(resolved).catch(() => null);
        if (!stat?.isDirectory()) continue;
        const canonical = await real(resolved);
        if (!canonical || !contained(sourceRoot!, canonical)) continue;
        const { newest, files } = await scan(canonical);
        if (files > 0) found.push({ user: userDir.split(/[\\/]/).pop()!, path: canonical, newest });
      }
      if (!found.length || !dest) continue;
      found.sort((a, b) => b.newest - a.newest);
      for (const [index, source] of found.entries()) {
        const to = index === 0 ? dest : `${dest}.from-heroic-${source.user}`;
        if (!(await destinationSafe(targetRoot, to))) continue;
        const files = await copyTree(source.path, to);
        if (index === 0) copied.push({ from: source.path, to, files }); else extra.push({ from: source.path, to });
      }
    }
  } catch (error) {
    if (error instanceof CollisionError) return { status: 'collision', path: error.path };
    throw new Error('Could not copy saves.');
  }
  return copied.length ? { status: 'copied', copied, extra } : { status: 'nothing-found', checked };
}
