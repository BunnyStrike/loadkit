import { expect, it } from 'vitest';
import {
  classifyGameProcesses,
  createModLease,
  windowsProcessActivity,
  possibleGameProcess,
} from './activity';
import { inspectModRoute } from './launch';
import { THEY_HUNGER } from './__fixtures__/they-hunger';
import type { ModInstallation } from './installation';
const install = { id: 'test', canonicalRoot: '/games/Half Life' } as ModInstallation;
it('matches the actual installation, not just a process name', () => {
  expect(
    classifyGameProcesses(
      install,
      [{ executable: '/games/Other/hl.exe', command: [], cwd: '/games/Other' }],
      'linux',
    ),
  ).toBe('idle');
  expect(
    classifyGameProcesses(
      install,
      [{ executable: '/usr/bin/wine', command: ['/games/Half Life/hl.exe'] }],
      'linux',
    ),
  ).toBe('running');
  expect(classifyGameProcesses(install, [{ executable: null, command: ['hl.exe'] }], 'linux')).toBe(
    'unknown',
  );
});
it('refuses a mutation when observation is unavailable and prevents concurrent operations', async () => {
  let idle = false;
  const lease = createModLease(async () => (idle ? 'idle' : 'unknown'));
  await expect(lease(install, async () => 42)).rejects.toThrow();
  idle = true;
  await lease(install, async () => {
    await expect(lease(install, async () => 42)).rejects.toThrow(/Another operation/);
  });
});
it.each(['darwin', 'linux', 'win32'] as const)(
  'does not claim an unverified %s launch route',
  async (platform) => {
    expect((await inspectModRoute(install, THEY_HUNGER, platform)).supported).toBe(false);
  },
);

it('does not require inspecting unrelated system daemon executable paths', () => {
  expect(possibleGameProcess(install, ['/usr/sbin/cron'])).toBe(false);
  expect(possibleGameProcess(install, ['./hl_linux'])).toBe(true);
  expect(possibleGameProcess(install, ['/usr/bin/wine64-preloader', 'hl.exe'])).toBe(true);
});

it('accepts PowerShell zero, singleton and array process output without mistaking inaccessible paths for idle', () => {
  const i = { ...install, canonicalRoot: 'D:\\Games\\Half Life' };
  const own = JSON.stringify({ ExecutablePath: 'D:\\Games\\Half Life\\hl.exe' });
  expect(windowsProcessActivity(i, '')).toBe('idle');
  expect(windowsProcessActivity(i, '[]')).toBe('idle');
  expect(windowsProcessActivity(i, own)).toBe('running');
  expect(windowsProcessActivity(i, '[' + own + ']')).toBe('running');
  expect(
    windowsProcessActivity(
      i,
      JSON.stringify([
        { ExecutablePath: 'C:\\Other\\hl.exe' },
        { ExecutablePath: 'D:\\Games\\Half Life\\hl.exe' },
      ]),
    ),
  ).toBe('running');
  expect(windowsProcessActivity(i, '{"ExecutablePath":null}')).toBe('unknown');
  expect(windowsProcessActivity(i, 'broken')).toBe('unknown');
});
