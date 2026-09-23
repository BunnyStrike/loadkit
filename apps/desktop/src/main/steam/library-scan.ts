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
// games — immediately visible and wrong on a Deck.
//
// Two-pronged filter strategy:
//
// 1. TOOL_INSTALLDIR_PREFIXES: installdir starts with 'Proton' or 'SteamLinuxRuntime'.
//    Validated against 170 real Steam library manifests on 2026-07-29: correctly excluded
//    8 tools (4 Proton, 4 SteamLinuxRuntime), zero false positives on real games.
//    Future Proton/runtime families keep the same naming convention, so these prefixes
//    should remain effective. Residual risk: raw startsWith with no word boundary would hide
//    any game whose folder began with 'Proton', but this was not observed in 170 entries.
//
// 2. TOOL_APP_IDS: appid is in the known-tools set. Only add appids that have been
//    observed on a real machine, never infer or guess. Currently: 228980 (Steamworks Shared,
//    observed 2026-07-29).
export const TOOL_INSTALLDIR_PREFIXES = ['Proton', 'SteamLinuxRuntime'];
export const TOOL_APP_IDS = new Set(['228980']);

function isToolInstall(appId: string, installdir: string): boolean {
  if (TOOL_APP_IDS.has(appId)) return true;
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

/** Steam's `LastPlayed` (unix seconds, "0" when never played) as ISO, or undefined for anything
 *  that isn't a plausible time: a malformed or future stamp must not make a game "recent". */
function lastPlayedIso(raw: string | undefined, nowMs: number): string | undefined {
  if (!raw || !/^\d+$/.test(raw)) return undefined;
  const ms = Number(raw) * 1000;
  if (ms <= 0 || ms > nowMs + 24 * 3600 * 1000) return undefined;
  return new Date(ms).toISOString();
}

/** appid + name + installdir (and LastPlayed, when set) from an appmanifest_*.acf, or null if any
 *  of the first three is missing. */
export function parseAppManifest(text: string, nowMs: number = Date.now()): {
  appId: string; name: string; installdir: string; lastPlayedAt?: string;
} | null {
  const state = asNode(parseKeyValues(text).AppState);
  if (!state) return null;
  const appId = asString(state.appid);
  const name = asString(state.name);
  const installdir = asString(state.installdir);
  if (!appId || !name || !installdir) return null;
  const lastPlayedAt = lastPlayedIso(asString(state.LastPlayed) ?? undefined, nowMs);
  return { appId, name, installdir, ...(lastPlayedAt ? { lastPlayedAt } : {}) };
}

/** Enumerate installed Steam games across every library. Never throws — a library or a
 *  manifest that fails to read is skipped, so one corrupt file cannot hide the rest. A manifest
 *  is also skipped (not thrown on) if its installdir escapes steamapps/common, names a known
 *  Steam tool rather than a game (see TOOL_INSTALLDIR_PREFIXES and TOOL_APP_IDS), or points at
 *  a directory that no longer exists on disk. */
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
      if (isToolInstall(manifest.appId, manifest.installdir)) continue;
      const installDir = resolveInstallDir(steamapps, manifest.installdir);
      if (!installDir) continue;
      if (!deps.exists(installDir)) continue;
      games.push({
        appId: manifest.appId,
        name: manifest.name,
        installDir,
        store: 'steam',
        libraryPath,
        ...(manifest.lastPlayedAt ? { lastPlayedAt: manifest.lastPlayedAt } : {}),
      });
    }
  }
  return games;
}
