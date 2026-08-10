import type { AppEntry, AppSource } from './types';

/** Picks the source (if any) on `entry` that serves `platform`. Returns `undefined` — never
 *  throws — when nothing matches: "not available on this platform" is a STATE (spec §5), not an
 *  error condition, and both the main process and the renderer have to be able to ask the
 *  question without a try/catch.
 *
 *  First match wins when two sources serve the same platform (e.g. flatpak + appimage both list
 *  'linux'); source order is editorial and visible in the admin, so inventing a precedence rule
 *  here would be a hidden policy the operator can't see or control.
 *
 *  Lives in `shared/` rather than `main/installer/` because the RENDERER needs the same answer:
 *  Detail.tsx decides whether an Install button renders at all. It used to hardcode
 *  `s.platform === 'linux'`, which made a Windows or macOS tile claim to be a browser shortcut.
 *  One implementation, so the button the player sees and the dispatch that runs can never
 *  disagree about which source is in play. */
export function resolveSource(entry: AppEntry, platform: NodeJS.Platform): AppSource | undefined {
  return entry.sources?.find((s) => s.platform === platform);
}

/** How a platform is named to a player. Only the three platforms the catalog can author are
 *  spelled out; anything else (a BSD, say) falls back to the raw value rather than being
 *  silently mislabelled as one of the three. */
export function platformLabel(platform: NodeJS.Platform): string {
  if (platform === 'darwin') return 'macOS';
  if (platform === 'win32') return 'Windows';
  if (platform === 'linux') return 'Linux';
  return platform;
}
