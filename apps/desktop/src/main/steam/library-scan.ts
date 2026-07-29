import { join } from 'node:path';
import type { InstalledGame } from '../../shared/types';
import { parseKeyValues, type KVNode } from './keyvalues';

export type { InstalledGame };

export interface ScanDeps {
  readFile: (p: string) => string;
  readDir: (p: string) => string[];
  exists: (p: string) => boolean;
}

function asNode(v: string | KVNode | undefined): KVNode | null {
  return v && typeof v === 'object' ? v : null;
}
function asString(v: string | KVNode | undefined): string | null {
  return typeof v === 'string' ? v : null;
}

/** Every library root declared in libraryfolders.vdf. Never throws. */
export function parseLibraryFolders(text: string): string[] {
  const root = asNode(parseKeyValues(text).libraryfolders);
  if (!root) return [];
  const paths: string[] = [];
  for (const entry of Object.values(root)) {
    const node = asNode(entry);
    const path = node && asString(node.path);
    if (path) paths.push(path);
  }
  return paths;
}

/** appid + name + installdir from an appmanifest_*.acf, or null if any is missing. */
export function parseAppManifest(text: string): { appId: string; name: string; installdir: string } | null {
  const state = asNode(parseKeyValues(text).AppState);
  if (!state) return null;
  const appId = asString(state.appid);
  const name = asString(state.name);
  const installdir = asString(state.installdir);
  if (!appId || !name || !installdir) return null;
  return { appId, name, installdir };
}

/** Enumerate installed Steam games across every library. Never throws — a library or a
 *  manifest that fails to read is skipped, so one corrupt file cannot hide the rest. */
export function scanInstalledGames(root: string, deps: ScanDeps): InstalledGame[] {
  let libraries: string[];
  try {
    libraries = parseLibraryFolders(deps.readFile(join(root, 'steamapps', 'libraryfolders.vdf')));
  } catch {
    return [];
  }

  const games: InstalledGame[] = [];
  for (const libraryPath of libraries) {
    const steamapps = join(libraryPath, 'steamapps');
    let files: string[];
    try {
      files = deps.readDir(steamapps);
    } catch {
      continue;
    }
    for (const file of files) {
      if (!file.startsWith('appmanifest_') || !file.endsWith('.acf')) continue;
      let manifest: ReturnType<typeof parseAppManifest>;
      try {
        manifest = parseAppManifest(deps.readFile(join(steamapps, file)));
      } catch {
        continue;
      }
      if (!manifest) continue;
      games.push({
        appId: manifest.appId,
        name: manifest.name,
        installDir: join(steamapps, 'common', manifest.installdir),
        libraryPath,
      });
    }
  }
  return games;
}
