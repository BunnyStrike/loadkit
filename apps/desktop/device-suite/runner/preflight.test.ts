// @vitest-environment node
import { mkdirSync, mkdtempSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { DEVICE, GAME_PROCESS, LOADKIT_PROCESS } from './context';
import { preflight, RECENT_INPUT_MS, WATCH_MS } from './preflight';
import { fakeDevice, fakeHelper, type OpHandler } from './test-support';

const STEAM = '/home/deck/.local/share/Steam';
const gamesInstalled = {
  [`${STEAM}/steamapps/appmanifest_70.acf`]: '',
  [`${STEAM}/steamapps/common/Half-Life/Hunger/liblist.gam`]: '',
  [`${DEVICE.helperDir}/probe_game.py`]: '',
};

/** A clock that never really waits: `sleep` moves `now` forward and records how long it was asked for. */
function fakeClock(start = 5_000_000) {
  const c = { t: start, slept: [] as number[], now: () => c.t, sleep: async (ms: number) => void (c.slept.push(ms), (c.t += ms)) };
  return c;
}

function setup(over: { files?: Record<string, string>; helper?: Record<string, OpHandler>; helperStartedAt?: number } = {}) {
  const parent = mkdtempSync(join(tmpdir(), 'device-suite-out-'));
  const outputRoot = join(parent, 'loadkit-device-suite');
  const device = fakeDevice({ files: { ...gamesInstalled, ...over.files } });
  const h = fakeHelper(over.helper);
  const clock = fakeClock();
  const helperStartedAt = over.helperStartedAt ?? clock.t;
  return { parent, outputRoot, device, h, clock, run: (force = false) => preflight(h, { force, ssh: device.ssh, outputRoot, clock, helperStartedAt }) };
}
const running = (pattern: string, pid: number): OpHandler => (a) => ({ pids: a.pattern === pattern ? [pid] : [] });

it('passes on a quiet device with everything installed, returning the real pads', async () => {
  const pads = [{ node: '/dev/input/event3', name: 'Xbox', uniq: 'aa:bb' }];
  const s = setup({ helper: { 'realpads.list': () => pads } });
  expect(await s.run()).toEqual({ ok: true, realPads: pads });
  expect(existsSync(s.outputRoot)).toBe(true);
});

it('clears what an earlier run left behind (stale flags, a probe entry, a link on a suite build) and reports it in the result', async () => {
  const stale = `${DEVICE.applicationsDir}/Loadkit-0.1.58-suite-abcdef123456.AppImage`;
  const original = `${DEVICE.applicationsDir}/Loadkit-0.1.57-x86_64.AppImage`;
  const s = setup({ files: { [DEVICE.flagFile]: 'gone-boot', [DEVICE.noLaunchFile]: 'gone-boot', [stale]: 'x', [original]: 'old', [DEVICE.linkRecord]: original } });
  s.device.links.set(DEVICE.appLink, stale);
  const r = await s.run();
  expect(r.ok).toBe(true);
  expect(s.device.files.has(DEVICE.flagFile)).toBe(false);
  expect(s.device.files.has(DEVICE.noLaunchFile)).toBe(false);
  expect(s.device.links.get(DEVICE.appLink)).toBe(original);
  expect((r as { notes?: string[] }).notes?.length).toBeGreaterThanOrEqual(3);
});

it('refuses when the link is on a suite build and there is no telling what it was, before the wait', async () => {
  const stale = `${DEVICE.applicationsDir}/Loadkit-0.1.58-suite-abcdef123456.AppImage`;
  const s = setup({ files: { [stale]: 'x' } });
  s.device.links.set(DEVICE.appLink, stale);
  const r = await s.run();
  expect(r).toEqual({ ok: false, reason: expect.stringContaining(DEVICE.appLink) });
  expect(s.clock.slept).toEqual([]);
});

it('leaves everything alone when another run holds the lock', async () => {
  const s = setup({ files: { [DEVICE.lockFile]: 'run', [DEVICE.flagFile]: 'this-boot' } });
  expect((await s.run()).ok).toBe(false);
  expect(s.device.files.get(DEVICE.flagFile)).toBe('this-boot');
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

it('preflight refuses when a real-pad button was pressed 20 seconds ago, and says the check covers the last 30 s', async () => {
  const s = setup({ helper: { 'realpads.lastButtonAt': () => ({ at: 1_000_000 - 20_000 }) } });
  const r = await s.run();
  expect(r).toEqual({ ok: false, reason: expect.stringContaining('20s ago') });
  const reason = (r as { reason: string }).reason;
  expect(reason).toContain('last 30 s');
  expect(reason).toContain('--force');
});

it('accepts a real-pad button pressed more than 30 seconds ago', async () => {
  const s = setup({ helper: { 'realpads.lastButtonAt': () => ({ at: 1_000_000 - 31_000 }) } });
  expect((await s.run()).ok).toBe(true);
});

it('watches for 30 s after the helper started before it asks, without a real wait', async () => {
  const order: string[] = [];
  const s = setup({ helper: { 'realpads.lastButtonAt': () => (order.push('ask'), { at: null }) } });
  const sleep = s.clock.sleep;
  s.clock.sleep = async (ms) => (order.push('sleep'), sleep(ms));
  await s.run();
  expect(s.clock.slept).toEqual([WATCH_MS]);
  expect(order).toEqual(['sleep', 'ask']);
  expect(RECENT_INPUT_MS).toBe(WATCH_MS);
});

it('only waits for what is left of the 30 s when the helper has been up a while', async () => {
  const s = setup({ helperStartedAt: 5_000_000 - 22_000 });
  await s.run();
  expect(s.clock.slept).toEqual([8_000]);
});

it('does not wait when the helper has been up for 30 s already', async () => {
  const s = setup({ helperStartedAt: 5_000_000 - 40_000 });
  await s.run();
  expect(s.clock.slept).toEqual([]);
});

it('refuses, and says why, when the helper could not watch every real controller', async () => {
  const s = setup({ helper: { 'realpads.lastButtonAt': () => { throw new Error('could not watch every real controller (/dev/input/event14: PermissionError: denied)'); } } });
  const r = await s.run();
  expect(r).toEqual({ ok: false, reason: expect.stringContaining('could not watch the real controllers') });
  const reason = (r as { reason: string }).reason;
  expect(reason).toContain('event14');
  expect(reason).toContain('--force');
});

it('force still goes ahead when the controllers could not be watched', async () => {
  const s = setup({ helper: { 'realpads.lastButtonAt': () => { throw new Error('denied'); } } });
  expect((await s.run(true)).ok).toBe(true);
});

it('refuses, even with force, when the real controllers cannot be listed', async () => {
  const s = setup({ helper: { 'realpads.list': () => { throw new Error('could not classify every input node (/dev/input/event20: OSError)'); } } });
  for (const force of [false, true]) {
    const r = await s.run(force);
    expect(r).toEqual({ ok: false, reason: expect.stringContaining('could not list the real controllers') });
    expect((r as { reason: string }).reason).toContain('event20');
  }
});

it('force skips the watch entirely', async () => {
  const s = setup();
  await s.run(true);
  expect(s.clock.slept).toEqual([]);
  expect(s.h.calls.map((c) => c.op)).not.toContain('realpads.lastButtonAt');
});

it('refusals that need no watch come before it', async () => {
  const s = setup({ helper: { 'proc.find': running(LOADKIT_PROCESS, 1) } });
  await s.run();
  expect(s.clock.slept).toEqual([]);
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
  const r = await preflight(s.h, { force: false, ssh: s.device.ssh, outputRoot: missing, clock: s.clock, helperStartedAt: s.clock.t });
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
  const r = await preflight(s.h, { force: false, ssh: s.device.ssh, outputRoot: join(s.parent, 'a', 'leaf'), clock: s.clock, helperStartedAt: s.clock.t });
  expect(r.ok).toBe(true);
  expect(existsSync(join(s.parent, 'a', 'leaf'))).toBe(true);
});
