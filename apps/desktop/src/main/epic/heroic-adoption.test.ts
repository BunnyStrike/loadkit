// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { findHeroicInstall, heroicIsRunning } from './heroic-adoption';
const home = '/home/deck';
const flatpak = `${home}/.var/app/com.heroicgameslauncher.hgl/config/heroic`;
const app = 'dc9d2e595d0e4650b35d659f90d41059';
function deps(files: Record<string, string>, dirs: string[] = []) {
  return { readFile: (p: string) => { if (!(p in files)) throw new Error('ENOENT'); return files[p]; },
    exists: (p: string) => p in files || dirs.includes(p) || p === '/home/deck/Games/Heroic/AlanWake2',
    isDirectory: (p: string) => dirs.includes(p), homeDir: () => home, env: () => undefined };
}
const installed = JSON.stringify({ [app]: { app_name: app, title: 'Alan Wake 2', install_path: '/home/deck/Games/Heroic/AlanWake2',
  executable: 'AlanWake2.exe', version: '1.2.10', platform: 'Windows' } });
const installedFile = `${flatpak}/legendaryConfig/legendary/installed.json`;

describe('findHeroicInstall', () => {
  it('reads the Flatpak record and the GamesConfig prefix', () => {
    const result = findHeroicInstall(deps({ [installedFile]: installed,
      [`${flatpak}/GamesConfig/${app}.json`]: JSON.stringify({ [app]: { winePrefix: '/home/deck/Games/Heroic/Prefixes/Alan Wake 2' } }) },
      ['/home/deck/Games/Heroic/Prefixes/Alan Wake 2']), app);
    expect(result).toMatchObject({ installPath: '/home/deck/Games/Heroic/AlanWake2', prefix: '/home/deck/Games/Heroic/Prefixes/Alan Wake 2', version: '1.2.10' });
  });
  it('falls back to the title-named prefix when GamesConfig is empty', () => {
    const result = findHeroicInstall(deps({ [installedFile]: installed, [`${flatpak}/GamesConfig/${app}.json`]: '{}' },
      ['/home/deck/Games/Heroic/Prefixes/Alan Wake 2']), app);
    expect(result?.prefix).toBe('/home/deck/Games/Heroic/Prefixes/Alan Wake 2');
  });
  it('falls back when the GamesConfig winePrefix is relative or missing on disk', () => {
    const pre = '/home/deck/Games/Heroic/Prefixes/Alan Wake 2';
    const cfg = (v: string) => ({ [installedFile]: installed, [`${flatpak}/GamesConfig/${app}.json`]: JSON.stringify({ [app]: { winePrefix: v } }) });
    expect(findHeroicInstall(deps(cfg('relative/prefix'), [pre]), app)?.prefix).toBe(pre);
    expect(findHeroicInstall(deps(cfg('/nowhere/prefix'), []), app)?.prefix).toBeNull();
  });
  it('keeps the install when isDirectory throws', () => {
    const d = { ...deps({ [installedFile]: installed }), isDirectory: () => { throw new Error('EACCES'); } };
    expect(findHeroicInstall(d, app)).toMatchObject({ version: '1.2.10', prefix: null });
  });
  it('has a null prefix when none exists', () => {
    expect(findHeroicInstall(deps({ [installedFile]: installed }), app)?.prefix).toBeNull();
  });
  it('ignores standalone Legendary installs', () => {
    expect(findHeroicInstall(deps({ [`${home}/.config/legendary/installed.json`]: installed }), app)).toBeNull();
  });
  it('rejects invalid app names and non-Windows or malformed records without throwing', () => {
    expect(findHeroicInstall(deps({ [installedFile]: installed }), '../x')).toBeNull();
    expect(findHeroicInstall(deps({ [installedFile]: installed.replace('Windows', 'Mac') }), app)).toBeNull();
    expect(findHeroicInstall(deps({ [installedFile]: '{not json' }), app)).toBeNull();
    expect(findHeroicInstall(deps({ [installedFile]: JSON.stringify({ [app]: null }) }), app)).toBeNull();
  });
});
describe('heroicIsRunning', () => {
  const install = { installPath: '/home/deck/Games/Heroic/AlanWake2' } as never;
  it('detects a process running from the install folder', () => {
    expect(heroicIsRunning({ listProcesses: () => [{ pid: 1, cmdline: 'wine /home/deck/Games/Heroic/AlanWake2/AlanWake2.exe' }] }, install)).toBe(true);
    expect(heroicIsRunning({ listProcesses: () => [{ pid: 1, cmdline: 'bash' }] }, install)).toBe(false);
  });
  it('detects Heroic\'s own Legendary update, repair or verify, which name the app rather than the folder', () => {
    const named = { installPath: '/home/deck/Games/Heroic/AlanWake2', appName: app };
    for (const cmdline of [
      `/opt/Heroic/resources/app.asar.unpacked/build/bin/x64/linux/legendary update ${app} --base-path /x`,
      `/app/bin/heroic/resources/app.asar.unpacked/build/bin/x64/linux/legendary repair ${app} -y`,
      `python3 -m legendary verify ${app}`,
    ]) expect(heroicIsRunning({ listProcesses: () => [{ pid: 2, cmdline }] }, named)).toBe(true);
    // The app name alone, or Legendary working on another game, is not this game.
    expect(heroicIsRunning({ listProcesses: () => [{ pid: 2, cmdline: `/opt/Heroic/legendary update other${app.slice(5)}` }] }, named)).toBe(false);
    expect(heroicIsRunning({ listProcesses: () => [{ pid: 2, cmdline: `grep ${app}` }] }, named)).toBe(false);
  });
  it('skips processes that belong to Loadkit (its own prefix or Legendary)', () => {
    const named = { installPath: '/home/deck/Games/Heroic/AlanWake2', appName: app };
    const exclude = ['/home/deck/Games/Heroic/AlanWake2.loadkit-prefix', '/home/deck/.config/Loadkit/loadkit/backends'];
    expect(heroicIsRunning({ listProcesses: () => [{ pid: 3,
      cmdline: 'umu-run /home/deck/Games/Heroic/AlanWake2/AlanWake2.exe WINEPREFIX=/home/deck/Games/Heroic/AlanWake2.loadkit-prefix' }] }, named, { exclude })).toBe(false);
    expect(heroicIsRunning({ listProcesses: () => [{ pid: 4, cmdline: `/usr/bin/python3 -I /home/deck/.config/Loadkit/loadkit/backends/legendary/legendary install ${app}` }] }, named, { exclude })).toBe(false);
    expect(heroicIsRunning({ listProcesses: () => [{ pid: 5, cmdline: 'wine /home/deck/Games/Heroic/AlanWake2/AlanWake2.exe' }] }, named, { exclude })).toBe(true);
  });
  it('does not match a sibling folder sharing the prefix', () => {
    expect(heroicIsRunning({ listProcesses: () => [{ pid: 1, cmdline: 'wine /home/deck/Games/Heroic/AlanWake2Old/a.exe' }] }, install)).toBe(false);
  });
});
