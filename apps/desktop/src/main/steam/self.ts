import { basename } from 'node:path';
import type { SteamUser } from '../../shared/types';
import type { ShortcutsObject } from './vdf';
import { gridAppId } from './appid';

export interface SelfShortcut {
  userId: string;
  gridDir: string;
  shortcutsVdf: string;
  /** Grid filename prefix, derived from the ENTRY's stored Exe + AppName. */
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
  return env.APPIMAGE ?? execPath;
}

/** Put a stored Exe and our own path into the same shape before comparing.
 *
 *  Whether Steam quotes the path it writes has NOT been verified - Loadkit writes unquoted, and
 *  RUNBOOK.md carries the same open question from the other side. Normalising both forms is
 *  correct under either answer. */
export function normalizeExe(raw: string, realpath: (p: string) => string): string {
  const unquoted = raw.trim().replace(/^"([\s\S]*)"$/, '$1');
  try {
    return realpath(unquoted);
  } catch {
    return unquoted; // a path that no longer exists is still worth comparing literally
  }
}

export function findSelfShortcuts(
  ownExe: string,
  users: SteamUser[],
  deps: SelfDeps,
): { found: SelfShortcut[]; warnings: string[] } {
  const found: SelfShortcut[] = [];
  const warnings: string[] = [];
  const target = normalizeExe(ownExe, deps.realpath);
  const targetBase = basename(target);

  for (const u of users) {
    const obj = deps.readShortcuts(u.shortcutsVdf);
    if (obj == null) {
      warnings.push(`user ${u.id}: corrupt shortcuts.vdf, skipped`);
      continue;
    }

    const normalised = obj.shortcuts.map((e) => normalizeExe(String(e.Exe ?? ''), deps.realpath));
    let index = normalised.indexOf(target);

    if (index === -1) {
      // The user moved the AppImage after adding it. The stable download name is fixed
      // (Loadkit-x86_64.AppImage - loadkit-site's RUNBOOK forbids renaming it because
      // auto-update overwrites in place), so the basename is a sound secondary signal.
      // Require exactly one candidate: ambiguity must fail safe rather than guess, or we
      // would paint Loadkit art onto somebody else's shortcut.
      const candidates = normalised.reduce<number[]>(
        (acc, p, i) => (basename(p) === targetBase ? [...acc, i] : acc), []);
      if (candidates.length === 1) index = candidates[0];
      else if (candidates.length > 1) {
        warnings.push(`user ${u.id}: ${candidates.length} shortcuts named ${targetBase}, skipped`);
        continue;
      }
    }

    // No match is the NORMAL case before the operator adds Loadkit. Not a warning.
    if (index === -1) continue;

    const entry = obj.shortcuts[index];
    found.push({
      userId: u.id,
      gridDir: u.gridDir,
      shortcutsVdf: u.shortcutsVdf,
      // The RAW stored Exe, never the normalised one: Steam derived its id from the exact
      // bytes it wrote, so normalising here would produce grid files Steam never looks for.
      gridId: gridAppId(String(entry.Exe), entry.AppName),
      index,
      iconIsEmpty: String(entry.icon ?? '').trim() === '',
      appName: String(entry.AppName),
      exe: String(entry.Exe),
    });
  }

  return { found, warnings };
}
