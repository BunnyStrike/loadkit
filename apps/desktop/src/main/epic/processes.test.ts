// @vitest-environment node
import { expect, it } from 'vitest';
import { listProcfsProcesses, normaliseCmdline } from './processes';
import { heroicIsRunning, type HeroicInstall } from './heroic-adoption';

const install = { installPath: '/home/deck/Games/Heroic/Alan Wake 2' } as HeroicInstall;
it('turns NULs into spaces and maps Wine Z: paths to POSIX, quoted or not', () => {
  expect(normaliseCmdline('/usr/bin/game\0--flag\0')).toBe('/usr/bin/game --flag');
  expect(normaliseCmdline('C:\\windows\\system32\\start.exe\0Z:\\home\\deck\\Games\\x\\game.exe\0--a')).toBe('C:\\windows\\system32\\start.exe /home/deck/Games/x/game.exe --a');
  expect(normaliseCmdline('"Z:\\home\\deck\\Games\\Heroic\\Alan Wake 2\\AW2.exe" -x')).toBe('"/home/deck/Games/Heroic/Alan Wake 2/AW2.exe" -x');
  expect(normaliseCmdline('size 10:\\not\\wine')).toBe('size 10:\\not\\wine');
});
it('lists numeric /proc entries, skips unreadable ones, and is empty off Linux', () => {
  const files: Record<string, string> = { '/proc/12/cmdline': 'a\0b', '/proc/34/cmdline': '"Z:\\home\\deck\\x"' };
  const deps = { platform: 'linux' as const, readdir: () => ['12', 'self', '34', '56', 'net'],
    readFile: (p: string) => { if (p in files) return files[p]; throw new Error('EACCES'); } };
  expect(listProcfsProcesses(deps)).toEqual([{ pid: 12, cmdline: 'a b' }, { pid: 34, cmdline: '"/home/deck/x"' }]);
  expect(listProcfsProcesses({ ...deps, platform: 'darwin' })).toEqual([]);
  expect(listProcfsProcesses({ ...deps, readdir: () => { throw new Error('ENOENT'); } })).toEqual([]);
});
it('makes heroicIsRunning see a Wine process holding the install folder', () => {
  const wine = (cmdline: string) => ({ listProcesses: () => listProcfsProcesses({ platform: 'linux', readdir: () => ['9'], readFile: () => cmdline }) });
  expect(heroicIsRunning(wine('"Z:\\home\\deck\\Games\\Heroic\\Alan Wake 2\\AW2.exe"\0'), install)).toBe(true);
  expect(heroicIsRunning(wine('Z:\\home\\deck\\Games\\Heroic\\Alan Wake 22\\x.exe'), install)).toBe(false);
});
