import { describe, it, expect } from 'vitest';
import { getSteamRoot, listSteamUsers } from './paths';

describe('getSteamRoot', () => {
  const home = '/home/deck';
  it('linux: prefers flatpak Steam when present', () => {
    const exists = (p: string) => p.includes('.var/app/com.valvesoftware.Steam');
    expect(getSteamRoot('linux', {}, home, exists)).toBe('/home/deck/.var/app/com.valvesoftware.Steam/.steam/steam');
  });
  it('linux: falls back to native ~/.steam/steam', () => {
    const exists = (p: string) => p === '/home/deck/.steam/steam';
    expect(getSteamRoot('linux', {}, home, exists)).toBe('/home/deck/.steam/steam');
  });
  it('linux: returns null when neither exists', () => {
    expect(getSteamRoot('linux', {}, home, () => false)).toBeNull();
  });
  it('darwin: Library path', () => {
    const exists = () => true;
    expect(getSteamRoot('darwin', {}, '/Users/j', exists)).toBe('/Users/j/Library/Application Support/Steam');
  });
  it('win32: PROGRAMFILES(X86)/Steam', () => {
    const exists = () => true;
    expect(getSteamRoot('win32', { 'PROGRAMFILES(X86)': 'C:\\Program Files (x86)' }, 'C:\\Users\\j', exists))
      .toBe('C:\\Program Files (x86)\\Steam');
  });
});

describe('listSteamUsers', () => {
  const deps = { readDirs: () => ['0', 'ac', '123', '456'], exists: () => true };
  it('returns every numeric user except 0 and ac, with config/vdf/grid paths', () => {
    const users = listSteamUsers('/root', deps);
    expect(users.map((u) => u.id)).toEqual(['123', '456']);
    expect(users[0].shortcutsVdf).toBe('/root/userdata/123/config/shortcuts.vdf');
    expect(users[0].gridDir).toBe('/root/userdata/123/config/grid');
    expect(users[0].configDir).toBe('/root/userdata/123/config');
  });
  it('returns [] when userdata missing', () => {
    expect(listSteamUsers('/root', { readDirs: () => { throw new Error('ENOENT'); }, exists: () => false })).toEqual([]);
  });
});

 it('discovers the XDG Steam root and respects a validated selected root', () => {
 expect(getSteamRoot('linux', {}, '/home/deck', p => p === '/home/deck/.local/share/Steam')).toBe('/home/deck/.local/share/Steam');
 expect(getSteamRoot('win32', {}, 'C:\\Users\\deck', p => p === 'D:\\Steam', 'D:\\Steam')).toBe('D:\\Steam');
 });
