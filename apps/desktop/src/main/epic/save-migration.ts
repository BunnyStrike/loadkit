import { constants } from 'node:fs';
import { copyFile, lstat, mkdir, readdir, realpath, utimes } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative } from 'node:path';
import { resolveSaveFolder } from './save-locations';

export interface MigrationInput { templates: string[]; sourcePrefix: string; targetPrefix: string; installDir: string; accountId: string }
export type MigrationResult =
  | { status: 'copied'; copied: { from: string; to: string; files: number }[]; extra: { from: string; to: string }[] }
  | { status: 'nothing-found'; checked: string[] }
  /** `path` is the existing/unsafe destination, or `targetPrefix` itself when the prefixes overlap (equal or nested). Nothing is written. */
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

/** Read-only walk: throws CollisionError if copying `from` into `to` would touch any existing destination entry. */
async function preflight(from: string, to: string): Promise<void> {
  const existing = await lstat(to).catch(() => null);
  if (!existing) return; // everything beneath a missing folder is new
  if (!existing.isDirectory()) throw new CollisionError(to);
  for (const entry of await readdir(from, { withFileTypes: true })) {
    if (entry.isSymbolicLink()) continue;
    const src = join(from, entry.name), dst = join(to, entry.name);
    if (entry.isDirectory()) await preflight(src, dst);
    else if (entry.isFile() && await lstat(dst).catch(() => null)) throw new CollisionError(dst);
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
      try { await copyFile(src, dst, constants.COPYFILE_EXCL); const st = await lstat(src); await utimes(dst, st.atime, st.mtime); }
      catch (error) { throw (error as NodeJS.ErrnoException).code === 'EEXIST' ? new CollisionError(dst) : error; }
      files++;
    }
  }
  return files;
}

/**
 * Copy saves from a Heroic prefix into a Loadkit prefix (target user is always `steamuser`).
 * Never overwrites, never writes to the source prefix, never follows symlinks.
 * All planned copies are checked for collisions before the first write, so a collision leaves the
 * target untouched (COPYFILE_EXCL remains as a backstop against races). Overlapping prefixes and
 * unsafe destinations are reported as collisions too.
 */
export async function migrateSaves(input: MigrationInput): Promise<MigrationResult> {
  const sourceRoot = await real(input.sourcePrefix), targetRoot = await real(input.targetPrefix);
  const checked: string[] = [];
  if (!targetRoot) return { status: 'nothing-found', checked };
  if (sourceRoot && (contained(sourceRoot, targetRoot) || contained(targetRoot, sourceRoot))) return { status: 'collision', path: input.targetPrefix };
  const targetUser = join(targetRoot, 'drive_c', 'users', 'steamuser');
  const ctx = { installDir: input.installDir, accountId: input.accountId };
  const plans: { template: string; dest: string; found: { user: string; path: string; newest: number }[] }[] = [];
  for (const template of input.templates) {
    const dest = resolveSaveFolder(template, { userDir: targetUser, ...ctx });
    const found: { user: string; path: string; newest: number }[] = [];
    for (const userDir of sourceRoot ? await prefixUserDirs(sourceRoot) : []) {
      const resolved = resolveSaveFolder(template, { userDir, ...ctx });
      if (!resolved) continue;
      checked.push(resolved);
      const stat = await lstat(resolved).catch(() => null);
      if (!stat?.isDirectory()) continue;
      const canonical = await real(resolved);
      if (!canonical || !contained(sourceRoot!, canonical)) continue;
      const { newest, files } = await scan(canonical);
      if (files > 0) found.push({ user: userDir.split(/[\\/]/).pop()!, path: canonical, newest });
    }
    if (!found.length) continue;
    if (!dest) return { status: 'collision', path: targetUser };
    found.sort((a, b) => b.newest - a.newest);
    plans.push({ template, dest, found });
  }
  // Drop duplicate destinations and any destination nested under (or above) one already kept: shortest path wins.
  const kept: typeof plans = [];
  for (const plan of [...plans].sort((a, b) => a.dest.length - b.dest.length))
    if (!kept.some(k => contained(k.dest, plan.dest) || contained(plan.dest, k.dest))) kept.push(plan);
  const jobs: { from: string; to: string; primary: boolean }[] = [];
  for (const plan of kept) for (const [index, source] of plan.found.entries())
    jobs.push({ from: source.path, to: index === 0 ? plan.dest : `${plan.dest}.from-heroic-${source.user}`, primary: index === 0 });
  const copied: { from: string; to: string; files: number }[] = [];
  const extra: { from: string; to: string }[] = [];
  try {
    for (const job of jobs) {
      if (!(await destinationSafe(targetRoot, job.to))) throw new CollisionError(job.to);
      await preflight(job.from, job.to);
    }
    for (const job of jobs) {
      const files = await copyTree(job.from, job.to);
      if (job.primary) copied.push({ from: job.from, to: job.to, files }); else extra.push({ from: job.from, to: job.to });
    }
  } catch (error) {
    if (error instanceof CollisionError) return { status: 'collision', path: error.path };
    throw new Error('Could not copy saves.');
  }
  return copied.length ? { status: 'copied', copied, extra } : { status: 'nothing-found', checked };
}
