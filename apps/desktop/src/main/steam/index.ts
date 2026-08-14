import type { AppEntry, SteamStatus, AddResult } from '../../shared/types';
import { buildShortcutEntry, buildTileShortcutEntry, type TileSpec } from './shortcut';
import { gridAppId, bigPictureAppId } from './appid';
import { steamLaunchSpec } from './launch';
import type { ShortcutsObject } from './vdf';
import { parse, serialize, emptyShortcuts, isValid, addEntry, removeEntry, findByName, keyCI, strCI } from './vdf';
import { resolveArt, pushArtwork, removeArtwork, iconGridPath } from './artwork';
import { findSelfShortcuts } from './self';
import { LOADKIT_ART } from './self-art';

export interface SteamServiceDeps {
  platform: NodeJS.Platform;
  loadkitExe: string;
  home: string;
  root: string | null;
  users: import('../../shared/types').SteamUser[];
  chromePresent: boolean;
  readFile: (p: string) => Buffer | null;
  writeFile: (p: string, b: Buffer) => void;
  /** Same-directory atomic swap (fs.renameSync). Injected so writeShortcuts stays testable. */
  rename: (from: string, to: string) => void;
  /** Best-effort delete of a leftover temp file; must not throw when it is already gone. */
  removeFile: (p: string) => void;
  ensureDir: (p: string) => void;
  fetchBuf: (url: string) => Promise<Buffer>;
  toJpeg: (b: Buffer) => Buffer;
  toPng: (b: Buffer) => Buffer;
  writeImage: (p: string, b: Buffer) => void;
  imageExists: (p: string) => boolean;
  removeImage: (p: string) => void;
  /** Resolves symlinks when comparing our own path against what Steam recorded. */
  realpath: (p: string) => string;
}

export function createSteamService(deps: SteamServiceDeps) {
  const artDeps = {
    fetchBuf: deps.fetchBuf, toJpeg: deps.toJpeg, toPng: deps.toPng,
    write: deps.writeImage, exists: deps.imageExists, remove: deps.removeImage,
  };
  const exeFor = (entry: AppEntry) => steamLaunchSpec(entry, deps.platform, deps.home).exe;
  // steamLaunchSpec fails closed on an entry it can't build a command for (e.g. a flatpak
  // entry whose installSource the operator left blank — the catalog does not enforce it).
  // Failing closed is right when ADDING, but the read-only paths must degrade instead:
  // refreshArtwork runs over the whole catalog at startup, and removeFromSteam is the user's
  // only way out of a broken shortcut.
  const exeForOrNull = (entry: AppEntry): string | null => {
    try {
      return exeFor(entry);
    } catch {
      return null;
    }
  };

  /** Replace a user's shortcuts.vdf ATOMICALLY: temp file in the same directory, then rename.
   *
   *  That file holds the user's ENTIRE non-Steam library. A truncating write that dies partway
   *  (crash, full disk) leaves it half-written and the library is gone; a same-directory rename
   *  is atomic on every filesystem we ship to, so the old file survives intact until the new one
   *  is complete. refreshSelfArtwork runs unattended on every launch, which is what makes this
   *  worth the extra syscall - but addToSteam and removeFromSteam get it too. */
  function writeShortcuts(path: string, obj: ShortcutsObject) {
    const buf = serialize(obj);
    const tmp = `${path}.loadkit-tmp`;
    deps.writeFile(tmp, buf);
    try {
      deps.rename(tmp, path);
    } catch (err) {
      try { deps.removeFile(tmp); } catch { /* the stale temp is harmless; the real error wins */ }
      throw err;
    }
  }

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
        const entryVdf = buildShortcutEntry(entry, deps.loadkitExe, deps.platform, deps.home, {
          iconPath: deps.imageExists(iconPath) ? iconPath : undefined,
        });
        writeShortcuts(u.shortcutsVdf, addEntry(obj, entryVdf));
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
          const exe = exeForOrNull(entry);
          if (exe == null) { warnings.push(`${entry.name}: no launch command, art not refreshed`); continue; }
          deps.ensureDir(u.gridDir);
          const gid = gridAppId(exe, entry.name);
          warnings.push(...await pushArtwork(u.gridDir, gid, resolveArt(entry), artDeps));
        }
      }
      return warnings;
    },
    /** Give Loadkit's OWN Steam shortcut its artwork.
     *
     *  Steam creates that shortcut, not us, so the grid id cannot be computed from anything we
     *  assume - discovery reads shortcuts.vdf and takes the entry's own appid (falling back to
     *  the Exe + AppName derivation only when the entry has none). See gridIdFor in self.ts.
     *
     *  This is the ONE path besides addToSteam that writes shortcuts.vdf, and it does so under
     *  three rules: fill only an EMPTY icon field, never add/remove/reorder entries, and touch
     *  no other field. The icon needs the write because Steam reads it from a path field on the
     *  entry, not from the grid dir like the other four slots.
     *
     *  Safe on every launch: pushArtwork's ART_VERSION stamp makes a current grid dir free, and
     *  the empty-only icon guard makes the vdf write idempotent. */
    async refreshSelfArtwork(ownExe: string | null): Promise<string[]> {
      if (ownExe == null) return []; // not Linux, or no path to compare
      const { found, warnings } = findSelfShortcuts(ownExe, deps.users, {
        readShortcuts: readUserShortcuts,
        realpath: deps.realpath,
      });

      for (const self of found) {
        deps.ensureDir(self.gridDir);
        warnings.push(...await pushArtwork(self.gridDir, self.gridId, LOADKIT_ART, artDeps));
        if (!self.iconIsEmpty) continue;

        const iconPath = iconGridPath(self.gridDir, self.gridId);
        // Only point Steam at a file that is actually there - same ordering addToSteam uses.
        if (!deps.imageExists(iconPath)) continue;

        // Re-read rather than reuse the discovery snapshot: Steam may have rewritten the file
        // since, and writing a stale copy back would drop whatever it changed.
        const obj = readUserShortcuts(self.shortcutsVdf);
        const entry = obj?.shortcuts[self.index];
        if (obj == null || entry == null) {
          warnings.push(`user ${self.userId}: shortcuts.vdf changed under us (entry gone), icon not set`);
          continue;
        }
        // pushArtwork's await is a real async gap (network fetches) during which the file on
        // disk can change. `self.index` alone only names an array POSITION - confirm the entry
        // still sitting there is the SAME one discovery matched (same AppName + Exe) before
        // writing, so a reorder/insert/delete during that gap can never redirect the write onto
        // an unrelated shortcut.
        if (strCI(entry, 'AppName') !== self.appName || strCI(entry, 'Exe') !== self.exe) {
          warnings.push(`user ${self.userId}: shortcuts.vdf changed under us (different entry at that index), icon not set`);
          continue;
        }
        if (strCI(entry, 'icon').trim() !== '') continue; // re-check: never overwrite

        // Write back through the entry's EXISTING icon key. Steam has been seen using both
        // `icon` and `Icon`; adding a second key would leave the entry carrying both, and only
        // one of them is the one Steam reads.
        const iconKey = keyCI(entry, 'icon') ?? 'icon';
        const next = {
          shortcuts: obj.shortcuts.map((e, i) => (i === self.index ? { ...e, [iconKey]: iconPath } : e)),
        };
        try {
          writeShortcuts(self.shortcutsVdf, next);
        } catch (err) {
          warnings.push(`user ${self.userId}: icon not set: ${String(err)}`);
        }
      }

      return warnings;
    },
    /** Add a pinned Minecraft tile, whose exe/args are already resolved by `tileShortcutSpec`.
     *
     *  Separate from `addToSteam` because that one derives its launch spec from a catalog entry
     *  and cannot express per-tile `--launch`/`--world` arguments. It still goes through the same
     *  `addEntry` + `writeShortcuts` pair, so shortcuts.vdf keeps exactly one write path.
     *
     *  No artwork is pushed: a tile has no catalog entry to resolve art from, so Steam shows its
     *  default. Deliberate and recorded — a tile that launches with a plain icon beats no tile. */
    addTileToSteam(spec: TileSpec): AddResult {
      const warnings: string[] = [];
      let added = false;
      for (const u of deps.users) {
        const obj = readUserShortcuts(u.shortcutsVdf);
        if (obj == null) { warnings.push(`user ${u.id}: corrupt shortcuts.vdf, skipped`); continue; }
        deps.ensureDir(u.configDir);
        writeShortcuts(u.shortcutsVdf, addEntry(obj, buildTileShortcutEntry(spec)));
        added = true;
      }
      return { added, needsSteamRestart: added, warnings };
    },
    /** Remove a pinned tile by its display name, mirroring removeFromSteam's name-keyed removal. */
    removeTileFromSteam(name: string): void {
      for (const u of deps.users) {
        const obj = readUserShortcuts(u.shortcutsVdf);
        if (obj == null) continue;
        writeShortcuts(u.shortcutsVdf, removeEntry(obj, name));
      }
    },
    async removeFromSteam(entry: AppEntry): Promise<void> {
      // Removal keys off the AppName, so it works without a launch spec. Only the art
      // cleanup needs the exe-derived ids; if they can't be computed we still remove the
      // shortcut and leave the grid files behind, rather than stranding the user with an
      // entry they cannot delete.
      const exe = exeForOrNull(entry);
      for (const u of deps.users) {
        const obj = readUserShortcuts(u.shortcutsVdf);
        if (obj == null) continue;
        writeShortcuts(u.shortcutsVdf, removeEntry(obj, entry.name));
        if (exe != null) {
          removeArtwork(u.gridDir, gridAppId(exe, entry.name), bigPictureAppId(exe, entry.name), artDeps);
        }
      }
    },
  };
}
