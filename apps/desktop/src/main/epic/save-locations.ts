import { isAbsolute, join, normalize, relative } from 'node:path';

export const FALLBACK_SAVE_FOLDERS: Record<string, string[]> = {
  // PCGamingWiki: {{P|localappdata}}\Remedy\AlanWake2\ (docs/research/2026-07-29-alan-wake-2-epic-steamos.md)
  dc9d2e595d0e4650b35d659f90d41059: ['{AppData}/Remedy/AlanWake2'],
};

const inside = (root: string, path: string) => {
  const r = relative(root, path);
  return r === '' || (!r.startsWith('..') && !isAbsolute(r));
};

/** Expand an Epic cloud-save folder template to an absolute host path, or null if it is unknown or escapes its root. */
export function resolveSaveFolder(template: string, c: { userDir: string; installDir: string; accountId: string }): string | null {
  if (/^[a-zA-Z]:[\\/]/.test(template) || template.includes('\0')) return null;
  const vars: Record<string, [string, string]> = {
    appdata: [c.userDir, 'AppData/Local'], userdir: [c.userDir, 'Documents'], userprofile: [c.userDir, ''],
    usersavedgames: [c.userDir, 'Saved Games'], installdir: [c.installDir, ''],
  };
  const match = /^\{([A-Za-z]+)\}(.*)$/.exec(template.replaceAll('\\', '/'));
  if (!match) return null;
  const key = match[1].toLowerCase(), rest = match[2].replace(/\{epicid\}/gi, () => c.accountId);
  if (!vars[key] || /\{[^}]*\}/.test(rest)) return null;
  const [root, base] = vars[key];
  const path = normalize(join(root, base, rest)).replace(/\/$/, '');
  return inside(root, path) ? path : null;
}
