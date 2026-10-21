import { join, win32, posix } from 'node:path';
import type { SteamUser } from '../../shared/types';

export function getSteamRoot(
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
  home: string,
  exists: (p: string) => boolean,
  selectedRoot?: string,
): string | null {
  if (selectedRoot && exists(selectedRoot)) return selectedRoot;
  if (platform === 'win32') {
    // Use win32.join explicitly: node:path's default join follows the HOST
    // OS's separator, not the `platform` argument, so on a non-Windows dev
    // machine a plain join() would silently produce forward slashes here.
    const p = win32.join(env['PROGRAMFILES(X86)'] ?? '', 'Steam');
    return exists(p) ? p : null;
  }
  if (platform === 'darwin') {
    const p = posix.join(home, 'Library/Application Support/Steam');
    return exists(p) ? p : null;
  }
  const flatpak = posix.join(home, '.var/app/com.valvesoftware.Steam/.steam/steam');
  if (exists(flatpak)) return flatpak;
  const native = posix.join(home, '.steam/steam');
  if (exists(native)) return native;
  const xdg = posix.join(home, '.local/share/Steam');
  return exists(xdg) ? xdg : null;
}

const IGNORE_USERS = new Set(['0', 'ac']);

export function listSteamUsers(
  root: string,
  deps: { readDirs: (p: string) => string[]; exists: (p: string) => boolean },
): SteamUser[] {
  const userdata = join(root, 'userdata');
  let entries: string[];
  try {
    entries = deps.readDirs(userdata);
  } catch {
    return [];
  }
  return entries
    .filter((id) => !IGNORE_USERS.has(id))
    .map((id) => {
      const configDir = join(userdata, id, 'config');
      return { id, configDir, shortcutsVdf: join(configDir, 'shortcuts.vdf'), gridDir: join(configDir, 'grid') };
    });
}
