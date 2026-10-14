// src/main/epic/legendary-contract.ts
import { isAbsolute } from 'node:path';
import { z } from 'zod';
import { credentialSchema, epicAppId, epicId, type EpicCredentials } from './provider';

/** Legendary 0.21.1 CLI contract. Every value here was read from the tagged source; see the
 *  plan's contract table. Inputs are validated so no value can become a flag or a relative path. */
const app = (value: string) => {
  if (!epicAppId.safeParse(value).success || value.startsWith('-')) throw new Error('Invalid Epic game.');
  return value;
};
const absolute = (value: string) => {
  if (!isAbsolute(value) || /[\0\r\n]/.test(value)) throw new Error('Invalid path.');
  return value;
};
const folder = (value: string) => {
  if (!/^[A-Za-z0-9][A-Za-z0-9 ._()-]{0,199}$/.test(value) || value.includes('..') || /[. ]$/.test(value)) throw new Error('Invalid folder.');
  return value;
};
const common = ['--platform', 'Windows', '--skip-sdl', '--skip-dlcs'];
export const legendaryArgs = {
  info: (a: string) => ['info', app(a), '--json'],
  install: (a: string, libraryRoot: string, gameFolder: string) =>
    ['-y', 'install', app(a), '--base-path', absolute(libraryRoot), '--game-folder', folder(gameFolder), ...common],
  update: (a: string) => ['-y', 'install', app(a), '--update-only', ...common],
  importGame: (a: string, installDir: string) => ['-y', 'import', app(a), absolute(installDir), '--platform', 'Windows', '--skip-dlcs'],
  verify: (a: string) => ['verify', app(a)],
  repair: (a: string) => ['-y', 'repair', app(a)],
  /** Repairs to Epic's LATEST build instead of the recorded one (cli.py: repair_online / repair_use_latest). */
  repairAndUpdate: (a: string) => ['-y', 'repair', app(a), '--repair-and-update'],
  /** Drops only Loadkit's own record (LEGENDARY_CONFIG_PATH); the game files stay (cli.py --keep-files). */
  uninstallKeepFiles: (a: string) => ['-y', 'uninstall', app(a), '--keep-files'],
  launchParams: (a: string, offline: boolean) => ['launch', app(a), '--json', '--skip-version-check', ...(offline ? ['--offline'] : [])],
  syncSaves: (a: string, savePath: string, mode: 'report' | 'download' | 'upload' | 'force-upload') =>
    ['-y', 'sync-saves', app(a), '--save-path', absolute(savePath),
      ...(mode === 'force-upload' ? ['--force-upload']
        : [...(mode === 'upload' ? [] : ['--skip-upload']), ...(mode === 'download' ? [] : ['--skip-download'])])],
};

export const legendaryInfoSchema = z.object({
  game: z.object({ app_name: epicAppId, title: z.string().min(1).max(512), version: z.string().max(200).nullish(),
    cloud_saves_supported: z.boolean().nullish(), cloud_save_folder: z.string().max(1024).nullish() }).passthrough(),
  install: z.object({ install_path: z.string().max(4096).nullish(), version: z.string().max(200).nullish() }).passthrough().nullish(),
  manifest: z.object({ disk_size: z.number().int().nonnegative(), download_size: z.number().int().nonnegative(),
    launch_exe: z.string().min(1).max(4096), build_version: z.string().min(1).max(200) }).passthrough().nullish(),
}).passthrough();
export type LegendaryInfo = z.infer<typeof legendaryInfoSchema>;

const argList = z.array(z.string().max(8192)).max(256);
export const launchParametersSchema = z.object({
  game_parameters: argList, game_executable: z.string().min(1).max(4096), game_directory: z.string().min(1).max(4096),
  egl_parameters: argList, launch_command: argList, working_directory: z.string().min(1).max(4096),
  user_parameters: argList, environment: z.record(z.string(), z.string().max(8192)), pre_launch_command: z.string().max(8192),
  pre_launch_wait: z.boolean(),
});
export type LaunchParameters = z.infer<typeof launchParametersSchema>;

/** Chunk counts, not bytes: Legendary only reports byte totals as rounded MiB. */
export function parseLegendaryProgress(line: string) {
  const match = /= Progress: [\d.]+% \((\d+)\/(\d+)\),/.exec(line);
  if (!match) return null;
  const writtenBytes = Number(match[1]), totalBytes = Number(match[2]);
  return Number.isSafeInteger(writtenBytes) && Number.isSafeInteger(totalBytes) && totalBytes > 0 && writtenBytes <= totalBytes
    ? { writtenBytes, totalBytes } : null;
}
export const isVerifySuccess = (line: string) => /\] INFO: Verification finished successfully\.$/.test(line);
export function parseSaveStatus(line: string): 'same' | 'remote-newer' | 'local-newer' | 'none' | null {
  if (/INFO: Save game for ".*" is up to date/.test(line)) return 'same';
  if (/INFO: Cloud save for ".*" is newer:/.test(line)) return 'remote-newer';
  if (/INFO: Local save for ".*" is newer/.test(line)) return 'local-newer';
  if (/INFO: No cloud or local savegame found\./.test(line)) return 'none';
  return null;
}

/** `expires_at: null` makes Legendary skip session resume and refresh with the token (core._login). */
export function sessionFile(credentials: EpicCredentials, displayName: string) {
  const c = credentialSchema.parse(credentials);
  return JSON.stringify({ refresh_token: c.refreshToken, expires_at: null, account_id: c.userId, displayName });
}
const rotatedSchema = z.object({ access_token: z.string().min(1), refresh_token: z.string().min(1),
  expires_at: z.string().regex(/Z$/), account_id: epicId }).passthrough();
export function readRotatedSession(raw: string, accountId: string): EpicCredentials {
  if (raw.length > 128 * 1024) throw new Error('Session too large.');
  const rotated = rotatedSchema.parse(JSON.parse(raw));
  if (rotated.account_id !== accountId) throw new Error('Session belongs to another account.');
  return credentialSchema.parse({ userId: rotated.account_id, accessToken: rotated.access_token,
    refreshToken: rotated.refresh_token, expiresAt: Date.parse(rotated.expires_at) });
}
/** Loadkit owns updates of its pinned binary; Legendary must not nag or self-check. */
export const LEGENDARY_CONFIG_INI = '[Legendary]\ndisable_update_notice = true\n';
