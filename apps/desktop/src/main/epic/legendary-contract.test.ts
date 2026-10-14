// src/main/epic/legendary-contract.test.ts
import { describe, expect, it } from 'vitest';
import { isVerifySuccess, legendaryArgs, launchParametersSchema, parseLegendaryProgress, parseSaveStatus,
  readRotatedSession, sessionFile, legendaryInfoSchema } from './legendary-contract';

const app = 'dc9d2e595d0e4650b35d659f90d41059';
const account = '0123456789abcdef0123456789abcdef';

describe('legendaryArgs', () => {
  it('puts -y before the subcommand and never uses a shell string', () => {
    expect(legendaryArgs.install(app, '/games', 'AlanWake2')).toEqual(['-y', 'install', app, '--base-path', '/games',
      '--game-folder', 'AlanWake2', '--platform', 'Windows', '--skip-sdl', '--skip-dlcs']);
    expect(legendaryArgs.importGame(app, '/home/deck/Games/Heroic/AlanWake2')).toEqual(['-y', 'import', app,
      '/home/deck/Games/Heroic/AlanWake2', '--platform', 'Windows', '--skip-dlcs']);
    expect(legendaryArgs.repair(app)).toEqual(['-y', 'repair', app]);
    expect(legendaryArgs.repairAndUpdate(app)).toEqual(['-y', 'repair', app, '--repair-and-update']);
    expect(legendaryArgs.uninstallKeepFiles(app)).toEqual(['-y', 'uninstall', app, '--keep-files']);
    expect(() => legendaryArgs.uninstallKeepFiles('-x')).toThrow();
    expect(legendaryArgs.launchParams(app, false)).toEqual(['launch', app, '--json', '--skip-version-check']);
    expect(legendaryArgs.launchParams(app, true)).toEqual(['launch', app, '--json', '--skip-version-check', '--offline']);
    expect(legendaryArgs.syncSaves(app, '/p/s', 'report')).toEqual(['-y', 'sync-saves', app, '--save-path', '/p/s', '--skip-upload', '--skip-download']);
    expect(legendaryArgs.syncSaves(app, '/p/s', 'download')).toEqual(['-y', 'sync-saves', app, '--save-path', '/p/s', '--skip-upload']);
    expect(legendaryArgs.syncSaves(app, '/p/s', 'upload')).toEqual(['-y', 'sync-saves', app, '--save-path', '/p/s', '--skip-download']);
    expect(legendaryArgs.syncSaves(app, '/p/s', 'force-upload')).toEqual(['-y', 'sync-saves', app, '--save-path', '/p/s', '--force-upload']);
  });
  it('rejects app names, folders and paths that could become flags or escape', () => {
    expect(() => legendaryArgs.info('-x')).toThrow();
    expect(() => legendaryArgs.install(app, 'relative', 'AlanWake2')).toThrow();
    expect(() => legendaryArgs.install(app, '/games', '../up')).toThrow();
    expect(() => legendaryArgs.syncSaves(app, '/p/\0', 'report')).toThrow();
  });
});

describe('parsers', () => {
  it('reads download progress as percent-of-chunks scaled to 10000', () => {
    expect(parseLegendaryProgress('[DLManager] INFO: = Progress: 12.34% (123/1000), Running for 00:00:10, ETA: 00:01:00'))
      .toEqual({ writtenBytes: 123, totalBytes: 1000 });
    expect(parseLegendaryProgress('[DLManager] INFO: = Progress: 1.00% (0/0),')).toBeNull();
    expect(parseLegendaryProgress('anything else')).toBeNull();
  });
  it('recognizes only the exact verify success line', () => {
    expect(isVerifySuccess('[cli] INFO: Verification finished successfully.')).toBe(true);
    expect(isVerifySuccess('[cli] ERROR: Verification failed, 1 file(s) corrupted, 0 file(s) are missing.')).toBe(false);
  });
  it('maps sync-saves status lines', () => {
    expect(parseSaveStatus('[cli] INFO: Save game for "Alan Wake 2" is up to date, skipping...')).toBe('same');
    expect(parseSaveStatus('[cli] INFO: Cloud save for "Alan Wake 2" is newer:')).toBe('remote-newer');
    expect(parseSaveStatus('[cli] INFO: Local save for "Alan Wake 2" is newer')).toBe('local-newer');
    expect(parseSaveStatus('[cli] INFO: No cloud or local savegame found.')).toBe('none');
    expect(parseSaveStatus('[cli] INFO: Got 1 remote save game(s)')).toBeNull();
  });
  it('validates info and launch JSON', () => {
    expect(legendaryInfoSchema.parse({ game: { app_name: app, title: 'Alan Wake 2', version: '1.2.10',
      cloud_saves_supported: true, cloud_save_folder: '{AppData}/Remedy/AlanWake2/' }, install: null,
      manifest: { disk_size: 1, download_size: 2, launch_exe: 'AlanWake2.exe', build_version: '1.2.10' } }).game.app_name).toBe(app);
    const params = launchParametersSchema.parse({ game_parameters: [], game_executable: 'AlanWake2.exe', game_directory: '/g',
      egl_parameters: ['-AUTH_PASSWORD=x', '-EpicPortal'], launch_command: [], working_directory: '/g', user_parameters: [],
      environment: {}, pre_launch_command: '', pre_launch_wait: false });
    expect(params.egl_parameters).toContain('-EpicPortal');
  });
});

describe('session file', () => {
  it('writes only what Legendary needs to refresh, with no access token', () => {
    const text = sessionFile({ userId: account, accessToken: 'A', refreshToken: 'R', expiresAt: 0 }, 'Player');
    expect(JSON.parse(text)).toEqual({ refresh_token: 'R', expires_at: null, account_id: account, displayName: 'Player' });
  });
  it('reads a rotated session back as Loadkit credentials', () => {
    const raw = JSON.stringify({ access_token: 'A2', refresh_token: 'R2', expires_at: '2026-10-13T20:00:00.000Z',
      account_id: account, displayName: 'Player' });
    expect(readRotatedSession(raw, account)).toEqual({ userId: account, accessToken: 'A2', refreshToken: 'R2',
      expiresAt: Date.parse('2026-10-13T20:00:00.000Z') });
  });
  it('refuses a session for another account', () => {
    const raw = JSON.stringify({ access_token: 'A', refresh_token: 'R', expires_at: '2026-10-13T20:00:00.000Z',
      account_id: 'f'.repeat(32), displayName: 'X' });
    expect(() => readRotatedSession(raw, account)).toThrow();
  });
});
