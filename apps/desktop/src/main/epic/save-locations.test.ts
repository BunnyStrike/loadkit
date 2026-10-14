// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { FALLBACK_SAVE_FOLDERS, resolveSaveFolder } from './save-locations';
const ctx = { userDir: '/pfx/drive_c/users/steamuser', installDir: '/games/AW2', accountId: 'a'.repeat(32) };
describe('resolveSaveFolder', () => {
  it('expands Epic variables case-insensitively', () => {
    expect(resolveSaveFolder('{AppData}/Remedy/AlanWake2/', ctx)).toBe('/pfx/drive_c/users/steamuser/AppData/Local/Remedy/AlanWake2');
    expect(resolveSaveFolder('{userdir}\\My Games\\X', ctx)).toBe('/pfx/drive_c/users/steamuser/Documents/My Games/X');
    expect(resolveSaveFolder('{UserSavedGames}/X', ctx)).toBe('/pfx/drive_c/users/steamuser/Saved Games/X');
    expect(resolveSaveFolder('{InstallDir}/saves/{EpicID}', ctx)).toBe(`/games/AW2/saves/${'a'.repeat(32)}`);
  });
  it('refuses unknown variables, drive letters and escapes', () => {
    expect(resolveSaveFolder('{Weird}/x', ctx)).toBeNull();
    expect(resolveSaveFolder('C:\\x', ctx)).toBeNull();
    expect(resolveSaveFolder('{AppData}/../../../etc', ctx)).toBeNull();
  });
  it('ships the Alan Wake 2 fallback', () => {
    expect(FALLBACK_SAVE_FOLDERS.dc9d2e595d0e4650b35d659f90d41059).toEqual(['{AppData}/Remedy/AlanWake2']);
  });
});
