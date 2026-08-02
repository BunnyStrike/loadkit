import type { AppEntry, SteamStatus, AddResult } from '../../shared/types';
import { buildShortcutEntry } from './shortcut';
import { gridAppId, bigPictureAppId } from './appid';
import { steamLaunchSpec } from './launch';
import { parse, serialize, emptyShortcuts, isValid, addEntry, removeEntry, findByName } from './vdf';
import { resolveArt, pushArtwork, removeArtwork, iconGridPath } from './artwork';

export interface SteamServiceDeps {
  platform: NodeJS.Platform;
  loadkitExe: string;
  root: string | null;
  users: import('../../shared/types').SteamUser[];
  chromePresent: boolean;
  readFile: (p: string) => Buffer | null;
  writeFile: (p: string, b: Buffer) => void;
  ensureDir: (p: string) => void;
  fetchBuf: (url: string) => Promise<Buffer>;
  toJpeg: (b: Buffer) => Buffer;
  toPng: (b: Buffer) => Buffer;
  writeImage: (p: string, b: Buffer) => void;
  imageExists: (p: string) => boolean;
  removeImage: (p: string) => void;
}

export function createSteamService(deps: SteamServiceDeps) {
  const artDeps = {
    fetchBuf: deps.fetchBuf, toJpeg: deps.toJpeg, toPng: deps.toPng,
    write: deps.writeImage, exists: deps.imageExists, remove: deps.removeImage,
  };
  const exeFor = (entry: AppEntry) => steamLaunchSpec(entry, deps.platform).exe;

  function readUserShortcuts(path: string) {
    try {
      const buf = deps.readFile(path);
      if (!buf) return emptyShortcuts();
      const obj = parse(buf);
      return isValid(obj) ? obj : null; // null = corrupt (or a read/parse throw)
    } catch {
      return null;
    }
  }

  return {
    getStatus(): SteamStatus {
      return {
        steamInstalled: !!deps.root,
        userCount: deps.users.length,
        chrome: deps.platform === 'linux' ? (deps.chromePresent ? 'present' : 'missing') : 'n/a',
      };
    },
    isAdded(entry: AppEntry): boolean {
      return deps.users.some((u) => {
        const obj = readUserShortcuts(u.shortcutsVdf);
        return obj != null && findByName(obj, entry.name) !== -1;
      });
    },
    async addToSteam(entry: AppEntry): Promise<AddResult> {
      const warnings: string[] = [];
      let added = false;
      const gid = gridAppId(exeFor(entry), entry.name);
      for (const u of deps.users) {
        const obj = readUserShortcuts(u.shortcutsVdf);
        if (obj == null) { warnings.push(`user ${u.id}: corrupt shortcuts.vdf, skipped`); continue; }
        deps.ensureDir(u.configDir);
        deps.ensureDir(u.gridDir);
        // Push artwork BEFORE building the shortcut entry: the icon slot's path is only valid
        // to hand to Steam once the file is actually on disk (see iconPath below).
        warnings.push(...await pushArtwork(u.gridDir, gid, resolveArt(entry), artDeps));
        const iconPath = iconGridPath(u.gridDir, gid);
        const entryVdf = buildShortcutEntry(entry, deps.loadkitExe, deps.platform, {
          iconPath: deps.imageExists(iconPath) ? iconPath : undefined,
        });
        deps.writeFile(u.shortcutsVdf, serialize(addEntry(obj, entryVdf)));
        added = true;
      }
      return { added, needsSteamRestart: added, warnings };
    },
    // Repairs art for shortcuts the user ALREADY chose to add — it must never enroll anything.
    // addToSteam is the only writer of shortcuts.vdf; this only ever reads it. That matters
    // because Detail.tsx hides "Add to Steam" behind "Remove from Steam" once a shortcut
    // exists, so this is the only path that can re-push corrected art (see ART_VERSION in
    // artwork.ts) onto a machine that added its shortcut before the fix. Safe to call
    // unconditionally at startup: pushArtwork's stamp makes an already-current grid dir free.
    async refreshArtwork(entries: AppEntry[]): Promise<string[]> {
      const warnings: string[] = [];
      for (const u of deps.users) {
        const obj = readUserShortcuts(u.shortcutsVdf);
        if (obj == null) { warnings.push(`user ${u.id}: corrupt shortcuts.vdf, skipped`); continue; }
        for (const entry of entries) {
          if (findByName(obj, entry.name) === -1) continue; // not an existing shortcut: skip, never enroll
          deps.ensureDir(u.gridDir);
          const gid = gridAppId(exeFor(entry), entry.name);
          warnings.push(...await pushArtwork(u.gridDir, gid, resolveArt(entry), artDeps));
        }
      }
      return warnings;
    },
    async removeFromSteam(entry: AppEntry): Promise<void> {
      const gid = gridAppId(exeFor(entry), entry.name);
      const bid = bigPictureAppId(exeFor(entry), entry.name);
      for (const u of deps.users) {
        const obj = readUserShortcuts(u.shortcutsVdf);
        if (obj == null) continue;
        deps.writeFile(u.shortcutsVdf, serialize(removeEntry(obj, entry.name)));
        removeArtwork(u.gridDir, gid, bid, artDeps);
      }
    },
  };
}
