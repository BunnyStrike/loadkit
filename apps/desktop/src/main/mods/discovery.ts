import { lstat, readFile, realpath } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import { parseLibraryFolders } from '../steam/library-scan';
import { parseKeyValues } from '../steam/keyvalues';
import { inspectModInstallation, type ModInstallation } from './installation';
import { regularBytes } from '../apply/mod-files';
export async function validateSteamRoot(root: string): Promise<string> {
  const canonical = await realpath(root);
  const text = (await regularBytes(join(canonical, 'steamapps/libraryfolders.vdf'), 1024 * 1024)).toString();
  if (!parseLibraryFolders(text).length)
    throw new Error('Choose the Steam folder containing its library list');
  return canonical;
}
/** There is no Steam on this device, so there is no Half-Life to manage (as opposed to Steam being there but unreadable). */
export class SteamNotFoundError extends Error {
  constructor() {
    super('Steam could not be found. Choose its folder.');
    this.name = 'SteamNotFoundError';
  }
}
/** Unlike the display scanner, unreadable libraries are not silently skipped for mutations. */
export async function discoverModInstallations(root: string | null): Promise<ModInstallation[]> {
  if (!root) throw new SteamNotFoundError();
  const canonical = await validateSteamRoot(root),
    libraries = parseLibraryFolders(await readFile(join(canonical, 'steamapps/libraryfolders.vdf'), 'utf8'));
  const found = new Map<string, ModInstallation>();
  for (const library of new Set([canonical, ...libraries])) {
    await lstat(library); // A missing removable library is unavailable, not empty.
    const file = join(library, 'steamapps/appmanifest_70.acf');
    let text: string;
    try {
      text = (await regularBytes(file, 1024 * 1024)).toString();
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') continue;
      throw e;
    }
    const state = parseKeyValues(text).AppState;
    if (!state || typeof state === 'string' || state.appid !== '70' || typeof state.installdir !== 'string')
      throw new Error('Half-Life installation information is unreadable');
    const base = join(library, 'steamapps/common'),
      installDir = resolve(base, state.installdir);
    if (!installDir.startsWith(base + sep)) throw new Error('Invalid Half-Life installation path');
    const install = await inspectModInstallation({
      appId: '70',
      name: 'Half-Life',
      store: 'steam',
      libraryPath: library,
      installDir,
    });
    found.set(install.id, install);
  }
  return [...found.values()];
}
