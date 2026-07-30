import { join, resolve, sep } from 'node:path';
import type { InstalledGame } from '../../shared/types';
import { parseKeyValues, type KVNode } from './keyvalues';

export type { InstalledGame };

export interface ScanDeps {
  readFile: (p: string) => string;
  readDir: (p: string) => string[];
  exists: (p: string) => boolean;
}

// Steam runtimes and Proton builds are installed as ordinary appmanifest_*.acf files carrying
// the same required fields as a real game, so an unfiltered scan lists them as if they were
// games — immediately visible and wrong on a Deck. Filtered by installdir prefix rather than
// appid: we don't have verified appid values for these, and a prefix is checkable against a
// real Steam library, a guessed appid list is not. Best-effort — pending validation against a
// real Steam library on hardware in Task 13.
export const TOOL_INSTALLDIR_PREFIXES = ['Proton', 'SteamLinuxRuntime'];

function isToolInstall(installdir: string): boolean {
  return TOOL_INSTALLDIR_PREFIXES.some((prefix) => installdir.startsWith(prefix));
}

function asNode(v: string | KVNode | undefined): KVNode | null {
  return v && typeof v === 'object' ? v : null;
}
function asString(v: string | KVNode | undefined): string | null {
  return typeof v === 'string' ? v : null;
}

// Guards against path traversal: `installdir` comes from a manifest on disk, which — corrupted,
// or on a compromised library — could contain something like `../../../../home/deck/.ssh` and
// resolve outside `<library>/steamapps/common`. Mirrors the containment check in
// installer/appimage.ts (appImagePath): resolve both the base and the candidate, then require
// the candidate to still be inside the base. Unlike appImagePath, we don't sanitize the input —
// `installdir` must match the real on-disk folder name exactly (it can legitimately contain a
// path separator, e.g. a game shipping nested subfolders), so a nested-but-contained path is
// accepted and only an actual escape is rejected.
function resolveInstallDir(steamapps: string, installdir: string): string | null {
  const base = resolve(join(steamapps, 'common'));
  const full = resolve(join(base, installdir));
  if (full !== base && !full.startsWith(base + sep)) return null;
  return full;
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
 *  manifest that fails to read is skipped, so one corrupt file cannot hide the rest. A manifest
 *  is also skipped (not thrown on) if its installdir escapes steamapps/common, names a known
 *  Steam tool rather than a game (see TOOL_INSTALLDIR_PREFIXES), or points at a directory that
 *  no longer exists on disk. */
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
      if (isToolInstall(manifest.installdir)) continue;
      const installDir = resolveInstallDir(steamapps, manifest.installdir);
      if (!installDir) continue;
      if (!deps.exists(installDir)) continue;
      games.push({
        appId: manifest.appId,
        name: manifest.name,
        installDir,
        store: 'steam',
        libraryPath,
      });
    }
  }
  return games;
}
