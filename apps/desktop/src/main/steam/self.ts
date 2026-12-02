import { basename } from 'node:path';
import type { SteamUser } from '../../shared/types';
import type { ShortcutsObject } from './vdf';
import { strCI, getCI } from './vdf';
import { gridAppId } from './appid';

export interface SelfShortcut {
  userId: string;
  gridDir: string;
  shortcutsVdf: string;
  /** Grid filename prefix: the entry's OWN appid when it has one, else derived from its stored
   *  Exe + AppName (see gridIdFor). */
  gridId: string;
  /** Position in `shortcuts`, so the caller can patch exactly one entry. */
  index: number;
  iconIsEmpty: boolean;
  /** The matched entry's RAW AppName/Exe at discovery time, so a caller that re-reads
   *  shortcuts.vdf later (after an async gap) can confirm `index` still names the SAME
   *  entry before writing to it - not just that array position, whatever now sits there. */
  appName: string;
  exe: string;
}

export interface SelfDeps {
  readShortcuts: (path: string) => ShortcutsObject | null;
  realpath: (p: string) => string;
}

/** The path Steam would have recorded for us.
 *
 *  Inside an AppImage, `app.getPath('exe')` returns the EXTRACTED binary under
 *  /tmp/.mount_XXXX - not the .AppImage the user pointed Steam at. $APPIMAGE is the real one,
 *  and the updater already depends on it (see isUpdaterActive in src/main/index.ts).
 *
 *  Returns null off Linux: macOS and Windows discovery is out of scope, and their packaging is
 *  not signed or functional yet, so there is nothing to verify against. */
export function resolveOwnExe(
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
  execPath: string,
): string | null {
  if (platform !== 'linux') return null;
  // A BLANK $APPIMAGE is not an answer - some launchers export the variable empty. Falling
  // through to execPath is right, and an empty final value must become null: '' matches every
  // basename and (before the case-insensitive read below) would have matched the first entry
  // outright, painting Loadkit's art onto an unrelated shortcut.
  const exe = env.APPIMAGE?.trim() ? env.APPIMAGE : execPath;
  return exe.trim() === '' ? null : exe;
}

/** The grid filename prefix Steam actually reads for this entry.
 *
 *  `appid` is the id Steam assigned the shortcut and is authoritative. The CRC32 derivation only
 *  reproduces it while Exe and AppName are byte-identical to what they were when the shortcut was
 *  created - and this feature exists precisely to survive a rename or a moved AppImage, both of
 *  which break that. Steam stores appid as a SIGNED int32 (appid.ts's shortcutId is the signed
 *  form of the very same number); grid filenames use the unsigned form, which is `>>> 0`. */
export function gridIdFor(entry: Record<string, unknown>, exe: string, appName: string): string {
  const own = getCI(entry, 'appid');
  const n = typeof own === 'number' ? own : Number(own);
  if (Number.isInteger(n) && n !== 0) return String(n >>> 0);
  return gridAppId(exe, appName);
}

/** Put a stored Exe and our own path into the same shape before comparing.
 *
 *  Whether Steam quotes the path it writes has NOT been verified - Loadkit writes unquoted, and
 *  the release runbook carries the same open question from the other side. Normalising both forms is
 *  correct under either answer. */
export function normalizeExe(raw: string, realpath: (p: string) => string): string {
  const unquoted = raw.trim().replace(/^"([\s\S]*)"$/, '$1');
  try {
    return realpath(unquoted);
  } catch {
    return unquoted; // a path that no longer exists is still worth comparing literally
  }
}

/** A mod's own tile: its launch options start a mod (see mods/steam-tile.ts). */
const MOD_TILE = /(^|\s)--play-mod=/;

// This module only FINDS Loadkit's own shortcut entry (for refreshSelfArtwork's icon/grid-art
// backfill) — it never WRITES one. The operator adds Loadkit to Steam manually (see the release runbook,
// "Loadkit's own Steam tile"), and that manual add is what determines AllowDesktopConfig for the
// entry today. See the longer comment in ./shortcut.ts for why that field matters (measured
// 2026-09-0x: Steam defaults it to true and never clears it for an Electron app, which starves the
// emulated gamepad devices of all input) and why a future self-add-to-Steam feature must set it to
// false directly rather than reusing buildShortcutEntry/buildTileShortcutEntry.
export function findSelfShortcuts(
  ownExe: string,
  users: SteamUser[],
  deps: SelfDeps,
): { found: SelfShortcut[]; warnings: string[] } {
  const found: SelfShortcut[] = [];
  const warnings: string[] = [];
  const target = normalizeExe(ownExe, deps.realpath);
  const targetBase = basename(target);
  if (target === '') return { found, warnings }; // nothing to compare against: match nothing

  for (const u of users) {
    const obj = deps.readShortcuts(u.shortcutsVdf);
    if (obj == null) {
      warnings.push(`user ${u.id}: corrupt shortcuts.vdf, skipped`);
      continue;
    }

    // Read Exe case-insensitively (see keyCI in vdf.ts) and drop entries with no exe at all -
    // an empty string must never be a candidate for either comparison below.
    // A mod's tile runs this same AppImage with `--play-mod=<id>` (mods/steam-tile.ts): it is the mod's, never Loadkit's own.
    const normalised = obj.shortcuts.map((e) => {
      const raw = strCI(e, 'Exe').trim();
      return raw === '' || MOD_TILE.test(strCI(e, 'LaunchOptions')) ? null : normalizeExe(raw, deps.realpath);
    });
    let index = normalised.indexOf(target);

    if (index === -1) {
      // The user moved the AppImage after adding it. The stable download name is fixed
      // (Loadkit-x86_64.AppImage - the site's release runbook forbids renaming it because
      // auto-update overwrites in place), so the basename is a sound secondary signal.
      // Require exactly one candidate: ambiguity must fail safe rather than guess, or we
      // would paint Loadkit art onto somebody else's shortcut.
      const candidates = normalised.reduce<number[]>(
        (acc, p, i) => (p != null && basename(p) === targetBase ? [...acc, i] : acc), []);
      if (candidates.length === 1) index = candidates[0];
      else if (candidates.length > 1) {
        warnings.push(`user ${u.id}: ${candidates.length} shortcuts named ${targetBase}, skipped`);
        continue;
      }
    }

    // No match is the NORMAL case before the operator adds Loadkit. Not a warning.
    if (index === -1) continue;

    const entry = obj.shortcuts[index];
    // The RAW stored values, never the normalised ones: the CRC32 fallback reproduces Steam's id
    // only from the exact bytes it wrote, so normalising here would produce grid files Steam
    // never looks for.
    const rawExe = strCI(entry, 'Exe');
    const rawName = strCI(entry, 'AppName');
    found.push({
      userId: u.id,
      gridDir: u.gridDir,
      shortcutsVdf: u.shortcutsVdf,
      gridId: gridIdFor(entry, rawExe, rawName),
      index,
      iconIsEmpty: strCI(entry, 'icon').trim() === '',
      appName: rawName,
      exe: rawExe,
    });
  }

  return { found, warnings };
}
