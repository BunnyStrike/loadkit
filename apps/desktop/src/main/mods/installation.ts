import { createHash } from 'node:crypto';
import { lstat, readFile, realpath } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';
import type { InstalledGame } from '../../shared/types';
import { parseKeyValues } from '../steam/keyvalues';
import { safeModPath } from './import';
export interface ModInstallation {
  id: string;
  gameKey: 'steam:70';
  canonicalRoot: string;
  directoryIdentity: { device: string; inode: string };
  manifestPath: string;
  buildId: string | null;
}
async function manifest(path: string) {
  const st = await lstat(path);
  if (!st.isFile() || st.isSymbolicLink() || st.size > 1024 * 1024)
    throw new Error('Invalid Half-Life manifest');
  const state = parseKeyValues(await readFile(path, 'utf8')).AppState;
  if (!state || typeof state === 'string' || state.appid !== '70' || typeof state.installdir !== 'string')
    throw new Error('Half-Life manifest changed');
  return state;
}
export async function inspectModInstallation(game: InstalledGame): Promise<ModInstallation> {
  if (game.store !== 'steam' || game.appId !== '70' || !game.libraryPath)
    throw new Error('Select an installed Steam copy of Half-Life');
  const canonicalRoot = await realpath(game.installDir),
    manifestPath = join(await realpath(game.libraryPath), 'steamapps', 'appmanifest_70.acf');
  const state = await manifest(manifestPath),
    base = join(dirname(manifestPath), 'common');
  const expected = resolve(base, state.installdir as string);
  if (!expected.startsWith(base + sep) || (await realpath(expected)) !== canonicalRoot)
    throw new Error('Half-Life install path changed');
  const st = await lstat(canonicalRoot, { bigint: true });
  if (!st.isDirectory() || st.ino === 0n) throw new Error('Cannot identify this game folder');
  const directoryIdentity = { device: String(st.dev), inode: String(st.ino) };
  const id = createHash('sha256')
    .update(JSON.stringify([canonicalRoot, directoryIdentity]))
    .digest('hex');
  return {
    id,
    gameKey: 'steam:70',
    canonicalRoot,
    directoryIdentity,
    manifestPath,
    buildId: typeof state.buildid === 'string' ? state.buildid : null,
  };
}
export async function revalidateInstallation(value: ModInstallation): Promise<void> {
  const st = await lstat(value.canonicalRoot, { bigint: true });
  if (
    !st.isDirectory() ||
    st.isSymbolicLink() ||
    (await realpath(value.canonicalRoot)) !== value.canonicalRoot ||
    String(st.dev) !== value.directoryIdentity.device ||
    String(st.ino) !== value.directoryIdentity.inode
  )
    throw new Error('The installation changed; scan your library again');
  const m = await manifest(value.manifestPath);
  if ((typeof m.buildid === 'string' ? m.buildid : null) !== value.buildId)
    throw new Error('Half-Life changed; refresh the installation before continuing');
  if (
    (await realpath(resolve(dirname(value.manifestPath), 'common', m.installdir as string))) !==
    value.canonicalRoot
  )
    throw new Error('The installation changed');
}
/** Validate every ancestor and refuse multiply linked mutable files. Missing leaf paths are allowed. */
export async function checkedTarget(install: ModInstallation, relative: string): Promise<string> {
  if (!safeModPath(relative)) throw new Error('Unsafe mod target');
  await revalidateInstallation(install);
  const parts = relative.split('/');
  let path = install.canonicalRoot;
  for (let index = 0; index < parts.length; index++) {
    path = join(path, parts[index]);
    try {
      const st = await lstat(path);
      if (
        st.isSymbolicLink() ||
        (await realpath(path)) !== path ||
        (index < parts.length - 1 ? !st.isDirectory() : !st.isFile() || st.nlink !== 1)
      )
        throw new Error('Mod target is not a safe regular file');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
    }
  }
  return path;
}
