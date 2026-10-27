import { randomUUID } from 'node:crypto';
import { lstat, mkdir, readdir, rmdir, statfs, unlink } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { safeModPath, type StagedMod } from '../mods/import';
import { checkedTarget, revalidateInstallation, type ModInstallation } from '../mods/installation';
import { atomicBytes, digest, regularBytes, syncDirectory } from './mod-files';
import { ModLedger, type FileImage, type ModIntent, type ModReceipt } from './mod-ledger';
import { leftoverMatcher, mutableMatcher, planModDelta, receiptMutable, sameImage } from './mod-plan';
async function diskImage(install: ModInstallation, path: string): Promise<FileImage> {
  const target = await checkedTarget(install, path);
  try {
    const bytes = await regularBytes(target);
    return { sha256: digest(bytes), size: bytes.length };
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw e;
  }
}
async function assertImages(
  install: ModInstallation,
  changes: readonly { path: string; before: FileImage }[],
): Promise<void> {
  for (const c of changes)
    if (!sameImage(await diskImage(install, c.path), c.before))
      throw new Error(`Owned file changed: ${c.path}`);
}
/**
 * What is in a mod's folder that Loadkit does not manage: files that are not the game's own (config, saves, sprays,
 * screenshots: leftoverMatcher).
 * Null when the folder does not exist. What a removed mod left behind on purpose does not count, so it can be
 * installed again; anything else means the folder belongs to someone else.
 */
export async function foreignFiles(
  install: ModInstallation,
  folder: string,
  mutablePaths: readonly string[],
): Promise<string[] | null> {
  const mutable = leftoverMatcher(folder, mutablePaths);
  const foreign: string[] = [];
  async function walk(path: string): Promise<void> {
    for (const name of await readdir(join(install.canonicalRoot, path))) {
      const child = `${path}/${name}`;
      const st = await lstat(join(install.canonicalRoot, child));
      if (st.isDirectory() && !st.isSymbolicLink()) await walk(child);
      else if (!st.isFile() || st.isSymbolicLink() || !mutable(child)) foreign.push(child);
    }
  }
  try {
    const top = await lstat(join(install.canonicalRoot, folder));
    if (!top.isDirectory() || top.isSymbolicLink()) return [folder];
    await walk(folder);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw e;
  }
  return foreign;
}
/** Preparation snapshots all inputs, but does not change game files. The intent is main-process only. */
export async function prepareModTransaction(
  install: ModInstallation,
  ledger: ModLedger,
  staged: StagedMod | null,
  otherOwned: ReadonlySet<string> = new Set(),
): Promise<ModIntent> {
  await revalidateInstallation(install);
  const state = await ledger.read();
  if (state.intent) throw new Error('An interrupted mod operation needs recovery');
  const prior = state.receipt;
  if (!prior && !staged) throw new Error('No managed mod is installed');
  const folder = (staged?.release.root ?? prior?.folder)!;
  if (staged && prior && (prior.modId !== staged.release.modId || prior.folder !== folder))
    throw new Error('The installed mod changed; refresh before continuing');
  if (staged && (ledger.modId !== staged.release.modId || !staged.files.every((f) => safeModPath(f.path, folder))))
    throw new Error('Staged files are not inside the mod folder');
  if (!prior && staged && (await foreignFiles(install, folder, staged.release.mutablePaths))?.length)
    throw new Error(`Existing ${folder} folder is unmanaged; move it aside first`);
  // What is on disk was installed under the receipt's rules, so those decide; a fresh install has only the release's (each plus Half-Life's own).
  const mutable = mutableMatcher(folder, prior ? (prior.snapshot?.mutablePaths ?? []) : (staged?.release.mutablePaths ?? []));
  const current = new Map<string, FileImage>();
  for (const path of new Set([
    ...(prior?.files.map((f) => f.path) ?? []),
    ...(staged?.files.map((f) => f.path) ?? []),
  ]))
    current.set(path, await diskImage(install, path));
  const delta = planModDelta(prior, staged?.files ?? null, current, otherOwned, mutable);
  if (delta.conflicts.length)
    throw new Error(delta.conflicts.map((c) => `${c.reason}: ${c.path}`).join('\n'));
  await ledger.ensureCapacity(
    (staged?.files.reduce((sum, f) => sum + f.size, 0) ?? 0) +
      [...current.values()].reduce((sum, f) => sum + (f?.size ?? 0), 0),
  );
  const incoming = new Map<string, NonNullable<FileImage>>();
  if (staged)
    for (const f of staged.files) {
      const bytes = await regularBytes(join(staged.stagingRoot, f.path));
      if (bytes.length !== f.size || digest(bytes) !== f.sha256) throw new Error('Staged file changed');
      incoming.set(f.path, await ledger.put(bytes));
    }
  const old = new Map(prior?.files.map((f) => [f.path, f]) ?? []);
  const changes: ModIntent['changes'] = [];
  for (const path of [...delta.writes.map((w) => w.path), ...delta.deletes]) {
    const before = current.get(path)!;
    if (before) {
      const snapshot = await ledger.put(await regularBytes(await checkedTarget(install, path)));
      if (!sameImage(snapshot, before)) throw new Error('File changed while preparing backup');
    }
    const after = incoming.get(path) ?? old.get(path)?.original ?? null;
    changes.push({ path, before, after });
  }
  const directories = new Set(prior?.ownedDirectories ?? []);
  if (staged)
    for (const f of staged.files) {
      let dir = dirname(f.path);
      while (dir !== '.') {
        try {
          const st = await lstat(join(install.canonicalRoot, dir));
          if (!st.isDirectory() || st.isSymbolicLink()) throw new Error('Unsafe mod directory');
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
          directories.add(dir);
        }
        dir = dirname(dir);
      }
    }
  const next: ModReceipt | null = staged
    ? {
        schemaVersion: 2,
        installationId: install.id,
        modId: staged.release.modId,
        folder,
        releaseId: staged.release.releaseId,
        files: staged.files.map((f) => ({
          path: f.path,
          original: old.get(f.path)?.original ?? null,
          installed: incoming.get(f.path)!,
        })),
        ownedDirectories: [...directories],
        snapshot: {
          title: staged.release.title,
          archiveSha256: staged.release.archive.sha256,
          sourceUrl: staged.release.sourceUrl,
          launchArgs: staged.release.launchArgs,
          ...(staged.release.display ? { display: staged.release.display } : {}),
          ...(staged.release.input ? { input: staged.release.input } : {}),
          mutablePaths: staged.release.mutablePaths,
        },
      }
    : null;
  const needed = changes.reduce((sum, c) => sum + (c.after?.size ?? 0), 0) + 16 * 1024 * 1024;
  const disk = await statfs(install.canonicalRoot);
  if (disk.bavail * disk.bsize < needed) throw new Error('Not enough free space for the mod operation');
  return { id: randomUUID(), prior, next, changes, directories: [...directories] };
}
async function writeImage(
  install: ModInstallation,
  ledger: ModLedger,
  path: string,
  value: FileImage,
): Promise<void> {
  const target = await checkedTarget(install, path);
  if (value) {
    const bytes = await ledger.bytes(value);
    await mkdir(dirname(target), { recursive: true });
    await checkedTarget(install, path);
    await atomicBytes(target, bytes);
  } else {
    await unlink(target);
    await syncDirectory(dirname(target));
  }
  if (!sameImage(await diskImage(install, path), value)) throw new Error('Mod write verification failed');
}
async function removeEmptyDirectories(install: ModInstallation, dirs: string[]): Promise<void> {
  for (const dir of [...dirs].sort((a, b) => b.length - a.length)) {
    // Check directory ancestors through a synthetic regular leaf, then remove only an empty directory.
    await checkedTarget(install, `${dir}/.loadkit-directory-check`);
    try {
      await rmdir(join(install.canonicalRoot, dir));
    } catch (e) {
      if (!['ENOENT', 'ENOTEMPTY', 'EEXIST'].includes((e as NodeJS.ErrnoException).code ?? '')) throw e;
    }
  }
}
export async function commitModTransaction(
  install: ModInstallation,
  ledger: ModLedger,
  intent: ModIntent,
  afterWrite?: (count: number) => Promise<void>,
  assertIdle: () => Promise<void> = async () => {},
): Promise<void> {
  const current = await ledger.read();
  if (current.intent || JSON.stringify(current.receipt) !== JSON.stringify(intent.prior))
    throw new Error('Mod state changed; prepare again');
  await assertIdle();
  await assertImages(install, intent.changes);
  // Also protect unchanged owned files between preview and commit. The game's own files (config, saves) are
  // the person's to change and are never part of that check.
  if (intent.prior) {
    const mutable = receiptMutable(intent.prior);
    await assertImages(
      install,
      intent.prior.files.filter((f) => !mutable(f.path)).map((f) => ({ path: f.path, before: f.installed })),
    );
  }
  for (const c of intent.changes) {
    if (c.before) await ledger.bytes(c.before);
    if (c.after) await ledger.bytes(c.after);
  }
  await ledger.save({ receipt: intent.prior, intent });
  let count = 0;
  for (const c of intent.changes) {
    await assertIdle();
    await assertImages(install, [c]);
    await writeImage(install, ledger, c.path, c.after);
    await afterWrite?.(++count);
  }
  if (!intent.next) await removeEmptyDirectories(install, intent.directories);
  await ledger.save({ receipt: intent.next, intent: null });
}
/** Roll back to the immediately preceding release. Unknown bytes are never overwritten. */
export async function recoverModTransaction(
  install: ModInstallation,
  ledger: ModLedger,
  assertIdle: () => Promise<void> = async () => {},
): Promise<void> {
  const { intent } = await ledger.read();
  if (!intent) return;
  await assertIdle();
  await revalidateInstallation(install);
  for (const c of intent.changes) {
    const disk = await diskImage(install, c.path);
    if (!sameImage(disk, c.before) && !sameImage(disk, c.after))
      throw new Error(`Owned file changed during recovery: ${c.path}`);
  }
  for (const c of [...intent.changes].reverse()) {
    await assertIdle();
    const disk = await diskImage(install, c.path);
    if (sameImage(disk, c.before)) continue;
    if (!sameImage(disk, c.after)) throw new Error(`Owned file changed during recovery: ${c.path}`);
    await writeImage(install, ledger, c.path, c.before);
  }
  await removeEmptyDirectories(
    install,
    intent.directories.filter((d) => !intent.prior?.ownedDirectories.includes(d)),
  );
  await ledger.save({ receipt: intent.prior, intent: null });
}
