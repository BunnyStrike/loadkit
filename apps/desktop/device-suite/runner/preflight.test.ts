// @vitest-environment node
import { mkdirSync, mkdtempSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { DEVICE, GAME_PROCESS, LOADKIT_PROCESS } from './context';
import { preflight } from './preflight';
import { fakeDevice, fakeHelper, type OpHandler } from './test-support';

const STEAM = '/home/deck/.local/share/Steam';
const gamesInstalled = {
  [`${STEAM}/steamapps/appmanifest_70.acf`]: '',
  [`${STEAM}/steamapps/common/Half-Life/Hunger/liblist.gam`]: '',
  [`${DEVICE.helperDir}/probe_game.py`]: '',
};

function setup(over: { files?: Record<string, string>; helper?: Record<string, OpHandler> } = {}) {
  const parent = mkdtempSync(join(tmpdir(), 'device-suite-out-'));
  const outputRoot = join(parent, 'loadkit-device-suite');
  const device = fakeDevice({ files: { ...gamesInstalled, ...over.files } });
  const h = fakeHelper(over.helper);
  return { parent, outputRoot, device, h, run: (force = false) => preflight(h, { force, ssh: device.ssh, outputRoot }) };
}
const running = (pattern: string, pid: number): OpHandler => (a) => ({ pids: a.pattern === pattern ? [pid] : [] });

it('passes on a quiet device with everything installed, returning the real pads', async () => {
  const pads = [{ node: '/dev/input/event3', name: 'Xbox', uniq: 'aa:bb' }];
  const s = setup({ helper: { 'realpads.list': () => pads } });
  expect(await s.run()).toEqual({ ok: true, realPads: pads });
  expect(existsSync(s.outputRoot)).toBe(true);
});

it('preflight refuses when Loadkit is running', async () => {
  const s = setup({ helper: { 'proc.find': running(LOADKIT_PROCESS, 4242) } });
  const r = await s.run();
  expect(r).toEqual({ ok: false, reason: expect.stringContaining('Loadkit is running') });
  expect((r as { reason: string }).reason).toContain('4242');
});

it('preflight refuses when a game is running', async () => {
  const s = setup({ helper: { 'proc.find': running(GAME_PROCESS, 77) } });
  expect(await s.run()).toEqual({ ok: false, reason: expect.stringContaining('a game is running') });
});

it('preflight refuses when a real-pad button was pressed 2 minutes ago', async () => {
  const s = setup({ helper: { 'realpads.lastButtonAt': () => ({ at: 1_000_000 - 120_000 }) } });
  const r = await s.run();
  expect(r).toEqual({ ok: false, reason: expect.stringContaining('120s ago') });
  expect((r as { reason: string }).reason).toContain('--force');
});

it('accepts a real-pad button pressed more than 5 minutes ago', async () => {
  const s = setup({ helper: { 'realpads.lastButtonAt': () => ({ at: 1_000_000 - 301_000 }) } });
  expect((await s.run()).ok).toBe(true);
});

it('preflight refuses when the lock exists', async () => {
  const s = setup({ files: { [DEVICE.lockFile]: 'run' } });
  const r = await s.run();
  expect(r).toEqual({ ok: false, reason: expect.stringContaining(DEVICE.lockFile) });
});

it('preflight with force ignores only the recent-input check', async () => {
  const recent = { 'realpads.lastButtonAt': () => ({ at: 1_000_000 - 1000 }) };
  expect((await setup({ helper: recent }).run(true)).ok).toBe(true);
  // Still refused for everything else.
  expect((await setup({ helper: { ...recent, 'proc.find': running(LOADKIT_PROCESS, 1) } }).run(true)).ok).toBe(false);
  expect((await setup({ helper: recent, files: { [DEVICE.lockFile]: 'run' } }).run(true)).ok).toBe(false);
});

it('does not even ask the device for its clock when forced', async () => {
  const s = setup({ helper: { 'realpads.lastButtonAt': () => ({ at: 5 }) } });
  await s.run(true);
  expect(s.device.commands.some((c) => c.includes('monotonic'))).toBe(false);
});

it('refuses when the Build drive folder is missing, and does not create anything', async () => {
  const s = setup();
  const missing = join(s.parent, 'gone', 'loadkit-device-suite');
  const r = await preflight(s.h, { force: false, ssh: s.device.ssh, outputRoot: missing });
  expect(r).toEqual({ ok: false, reason: expect.stringContaining('Build drive') });
  expect(existsSync(join(s.parent, 'gone'))).toBe(false);
});

it.each([
  ['Half-Life', `${STEAM}/steamapps/appmanifest_70.acf`],
  ['They Hunger', `${STEAM}/steamapps/common/Half-Life/Hunger/liblist.gam`],
  ['the probe game files', `${DEVICE.helperDir}/probe_game.py`],
])('preflight refuses when %s is not installed', async (name, path) => {
  const s = setup();
  s.device.files.delete(path);
  expect(await s.run()).toEqual({ ok: false, reason: `required game not installed: ${name}` });
});

it('creates the output folder leaf when only its parent exists', async () => {
  const s = setup();
  mkdirSync(join(s.parent, 'a'));
  const r = await preflight(s.h, { force: false, ssh: s.device.ssh, outputRoot: join(s.parent, 'a', 'leaf') });
  expect(r.ok).toBe(true);
  expect(existsSync(join(s.parent, 'a', 'leaf'))).toBe(true);
});
