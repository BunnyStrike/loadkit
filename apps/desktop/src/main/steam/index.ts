import type { AppEntry, SteamStatus, AddResult } from '../../shared/types';
import { buildShortcutEntry } from './shortcut';
import { gridAppId, bigPictureAppId } from './appid';
import { steamLaunchSpec } from './launch';
import { parse, serialize, emptyShortcuts, isValid, addEntry, removeEntry, findByName } from './vdf';
import { resolveArt, pushArtwork, removeArtwork } from './artwork';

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
  writeImage: (p: string, b: Buffer) => void;
  imageExists: (p: string) => boolean;
  removeImage: (p: string) => void;
}

export function createSteamService(deps: SteamServiceDeps) {
  const artDeps = {
    fetchBuf: deps.fetchBuf, toJpeg: deps.toJpeg,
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
        const entryVdf = buildShortcutEntry(entry, deps.loadkitExe, deps.platform);
        deps.writeFile(u.shortcutsVdf, serialize(addEntry(obj, entryVdf)));
        warnings.push(...await pushArtwork(u.gridDir, gid, resolveArt(entry), artDeps));
        added = true;
      }
      return { added, needsSteamRestart: added, warnings };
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
