// @vitest-environment node
import { expect, it } from 'vitest';
import { cleanup } from './cleanup';
import { DEVICE, GAME_PROCESS, LOADKIT_PROCESS } from './context';
import type { RestorePlan } from './helper-client';
import { probeGame } from './manual-games';
import { fakeDevice, fakeHelper, type OpHandler } from './test-support';

const original = '/home/deck/Applications/Loadkit-0.1.57-x86_64.AppImage';
const suite = '/home/deck/Applications/Loadkit-0.1.58-suite-abcdef123456.AppImage';
const plan: RestorePlan = {
  linkTarget: original,
  flagFile: DEVICE.flagFile,
  manualGamesFile: DEVICE.manualGamesFile,
  probeGameId: probeGame().id,
  lockFile: DEVICE.lockFile,
};
const mine = { id: 'mine', name: 'Mine', exec: '/bin/true' };

// A device as a run leaves it: candidate linked, flag written, probe registered, lock held.
const dirtyDevice = () =>
  fakeDevice({
    files: {
      [DEVICE.flagFile]: '',
      [DEVICE.lockFile]: 'run',
      [DEVICE.manualGamesFile]: JSON.stringify([mine, probeGame()]),
      [suite]: 'candidate',
    },
    links: { [DEVICE.appLink]: suite },
  });
const names = (r: Awaited<ReturnType<typeof cleanup>>) => r.steps.map((s) => s.name);

it('restores the device and reports every step', async () => {
  const d = dirtyDevice();
  const h = fakeHelper();
  const r = await cleanup(h, d.ssh, plan);
  expect(r.ok).toBe(true);
  expect(r.steps.every((s) => s.ok)).toBe(true);
  expect(names(r)).toEqual(['stop-processes', 'restore-app-link', 'remove-flag-file', 'remove-probe-game', 'disarm-watchdog', 'remove-lock']);
  expect(d.links.get(DEVICE.appLink)).toBe(original);
  expect(d.files.has(DEVICE.flagFile)).toBe(false);
  expect(JSON.parse(d.files.get(DEVICE.manualGamesFile)!)).toEqual([mine]);
  expect(d.files.has(DEVICE.lockFile)).toBe(false);
  expect(h.calls.map((c) => c.op)).toContain('watchdog.disarm');
});

it('cleanup runs every step even when one fails, and reports each', async () => {
  const d = dirtyDevice();
  const h = fakeHelper({ 'proc.find': () => { throw new Error('helper timeout: proc.find'); } });
  const realExec = d.ssh.exec.bind(d.ssh);
  d.ssh.exec = async (cmd, opts) => (cmd.startsWith('rm -f') && cmd.includes('test-channel') ? { code: 1, stdout: '', stderr: 'Read-only file system' } : realExec(cmd, opts));
  const r = await cleanup(h, d.ssh, plan);
  expect(r.ok).toBe(false);
  const by = Object.fromEntries(r.steps.map((s) => [s.name, s]));
  expect(by['stop-processes']).toMatchObject({ ok: false, error: expect.stringContaining('helper timeout: proc.find') });
  expect(by['remove-flag-file']).toMatchObject({ ok: false, error: expect.stringContaining('Read-only') });
  // The other restores still ran.
  expect(by['restore-app-link']!.ok).toBe(true);
  expect(by['remove-probe-game']!.ok).toBe(true);
  expect(d.links.get(DEVICE.appLink)).toBe(original);
  expect(JSON.parse(d.files.get(DEVICE.manualGamesFile)!)).toEqual([mine]);
});

it('keeps the lock and the armed watchdog when a restore failed, so the helper tries again', async () => {
  const d = dirtyDevice();
  const h = fakeHelper();
  const realExec = d.ssh.exec.bind(d.ssh);
  d.ssh.exec = async (cmd, opts) => (cmd.startsWith('ln -sfn') ? { code: 1, stdout: '', stderr: 'denied' } : realExec(cmd, opts));
  const r = await cleanup(h, d.ssh, plan);
  expect(r.ok).toBe(false);
  expect(names(r)).toContain('remove-lock');
  expect(r.steps.find((s) => s.name === 'remove-lock')).toMatchObject({ ok: false, error: expect.stringMatching(/kept/) });
  expect(r.steps.find((s) => s.name === 'disarm-watchdog')).toMatchObject({ ok: false, error: expect.stringMatching(/kept armed/) });
  expect(d.files.has(DEVICE.lockFile)).toBe(true);
  expect(h.calls.map((c) => c.op)).not.toContain('watchdog.disarm');
});

it('stops Loadkit and games the run started, asking nicely first', async () => {
  const d = dirtyDevice();
  const alive = new Map([[LOADKIT_PROCESS, [10]], [GAME_PROCESS, [20, 21]]]);
  const kills: string[] = [];
  const handlers: Record<string, OpHandler> = {
    'proc.find': (a) => ({ pids: alive.get(a.pattern as string) ?? [] }),
    'proc.kill': (a) => { kills.push(`${a.signal}:${a.pid}`); return {}; },
    'proc.exited': (a) => ({ at: a.pid }),
  };
  const r = await cleanup(fakeHelper(handlers), d.ssh, plan);
  expect(r.ok).toBe(true);
  expect(kills).toEqual(['SIGTERM:10', 'SIGTERM:20', 'SIGTERM:21']);
});

it('kills a process that ignores SIGTERM, and fails the step if it still will not die', async () => {
  const d = dirtyDevice();
  const kills: string[] = [];
  const stubborn = (diesToKill: boolean): Record<string, OpHandler> => ({
    'proc.find': (a) => ({ pids: a.pattern === LOADKIT_PROCESS ? [10] : [] }),
    'proc.kill': (a) => { kills.push(`${a.signal}:${a.pid}`); return {}; },
    'proc.exited': () => {
      if (kills.at(-1)?.startsWith('SIGKILL') && diesToKill) return { at: 1 };
      throw new Error('helper timeout: proc.exited');
    },
  });
  expect((await cleanup(fakeHelper(stubborn(true)), d.ssh, plan)).ok).toBe(true);
  expect(kills).toEqual(['SIGTERM:10', 'SIGKILL:10']);
  const r = await cleanup(fakeHelper(stubborn(false)), dirtyDevice().ssh, plan);
  expect(r.steps.find((s) => s.name === 'stop-processes')).toMatchObject({ ok: false, error: expect.stringContaining('pid 10') });
});
