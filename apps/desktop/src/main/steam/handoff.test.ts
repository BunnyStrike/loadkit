// @vitest-environment node
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { EngineCall } from '../gamepad/engine-reader';
import { createSteamInputArbiter } from './force-input';
import { createSteamHandoff, engineHandoffWanted, ENGINE_HANDOFF_FLAG } from './handoff';

const OWN = '3219050300';
const settle = () => new Promise((r) => setTimeout(r, 0));

function setup(appId: string | null = OWN) {
  const steam: string[] = [];
  let focused = true;
  let runner = false;
  const arbiter = createSteamInputArbiter({
    force: () => { steam.push('pin'); }, release: () => { steam.push('release'); }, pinTo: (app) => { steam.push(`pin ${app}`); },
    ownApp: () => appId, otherGameRunning: async () => false, later: () => undefined,
  });
  const watch = { running: 0 };
  const gate = { suspended: vi.fn(async () => true) };
  const onSteamInput = vi.fn();
  const handoff = createSteamHandoff({ arbiter, appId, pid: 42, displays: [':0'], windowFocused: () => focused, onSteamInput, onGate: vi.fn() });
  handoff.ready({ gate, runnerRunning: () => runner, watchFocus: () => { watch.running++; return () => { watch.running--; }; } });
  const session = handoff.session(vi.fn());
  const answers: Record<string, Record<string, unknown> | null> = {};
  const call = vi.fn<EngineCall>(async (method) => (method in answers ? answers[method]! : {}));
  return {
    handoff, session, steam, watch, gate, call, answers, onSteamInput,
    asked: () => call.mock.calls.map(([method]) => method),
    setFocused: (v: boolean) => (focused = v), setRunner: (v: boolean) => (runner = v),
  };
}

describe('engineHandoffWanted', () => {
  it('is off unless asked for, and needs the engine to read the controllers', () => {
    const userData = mkdtempSync(join(tmpdir(), 'loadkit-handoff-'));
    try {
      const wanted = (engineInput: boolean, env = {}) => engineHandoffWanted({ engineInput, env, userData });
      expect(wanted(true)).toBe(false);
      expect(wanted(true, { LOADKIT_ENGINE_HANDOFF: '1' })).toBe(true);
      expect(wanted(false, { LOADKIT_ENGINE_HANDOFF: '1' })).toBe(false);
      writeFileSync(join(userData, ENGINE_HANDOFF_FLAG), '');
      expect(wanted(true)).toBe(true);
      expect(wanted(true, { LOADKIT_ENGINE_HANDOFF: '0' })).toBe(false);
    } finally {
      rmSync(userData, { recursive: true });
    }
  });
});

describe('createSteamHandoff', () => {
  it('does it all in this process without the engine', async () => {
    const t = setup();
    expect(t.watch.running).toBe(1);
    t.handoff.claim();
    await settle();
    await t.handoff.gameLaunching();
    t.handoff.launchFailed();
    await settle();
    expect(t.steam).toEqual(['pin', 'release', 'pin']);
    expect(await t.handoff.suspended()).toBe(true);
    expect(await t.handoff.readerGate.suspended()).toBe(true);
  });

  it('leaves the pin and the gate alone when Steam did not start LoadKit', async () => {
    const t = setup(null);
    t.handoff.claim();
    t.handoff.launchFailed();
    await settle();
    expect(t.steam).toEqual([]);
    expect(t.watch.running).toBe(0);
    expect(t.session.params()).toMatchObject({ appId: null });
  });

  it('hands everything to the engine once it is up, and says what is already pinned', async () => {
    const t = setup();
    t.handoff.claim();
    await settle();
    expect(t.session.params()).toEqual({ appId: Number(OWN), loadkitPid: 42, displays: [':0'], windowFocused: true, runnerRunning: false });
    t.session.onUp(t.call);
    expect(t.watch.running).toBe(0);
    expect(t.call).toHaveBeenNthCalledWith(1, 'v1.session.adopt', { pinned: true, launchedMsAgo: null });
    expect(t.asked().slice(1)).toEqual(['v1.session.window', 'v1.session.runner', 'v1.session.claim']);
    t.call.mockClear();

    await t.handoff.gameLaunching();
    t.handoff.launchFailed();
    t.setFocused(false);
    t.handoff.windowFocusChanged();
    t.setRunner(true);
    t.handoff.runnerChanged();
    expect(t.call.mock.calls).toEqual([
      ['v1.session.launch'], ['v1.session.launchFailed'], ['v1.session.window', { focused: false }], ['v1.session.runner', { running: true }],
    ]);
    expect(t.steam).toEqual(['pin']);
    t.answers['v1.session.held'] = { held: false };
    expect(await t.handoff.suspended()).toBe(false);
    // The engine already held back what is not ours.
    expect(await t.handoff.readerGate.suspended()).toBe(false);
    expect(t.gate.suspended).not.toHaveBeenCalled();
  });

  it('tells the engine what happened while it was starting', async () => {
    const t = setup();
    t.session.params();
    t.handoff.claim();
    await settle();
    await t.handoff.gameLaunching();
    t.session.onUp(t.call);
    const [method, params] = t.call.mock.calls[0]!;
    expect([method, params]).toEqual(['v1.session.adopt', { pinned: false, launchedMsAgo: expect.any(Number) }]);
  });

  it('lets go of the pin itself when the engine does not answer a launch', async () => {
    const t = setup();
    t.setFocused(false);
    t.session.onUp(t.call);
    t.session.onSteamInput({ appId: Number(OWN), url: `steam://forceinputappid/${OWN}`, via: 'steam-pipe', error: null });
    t.answers['v1.session.launch'] = null;
    await t.handoff.gameLaunching();
    expect(t.steam).toEqual(['release']);
  });

  it('uses its own gate when the engine does not answer', async () => {
    const t = setup();
    t.session.onUp(t.call);
    t.answers['v1.session.held'] = null;
    expect(await t.handoff.suspended()).toBe(true);
  });

  it('takes over from an engine that is gone, and knows about the pin it left', async () => {
    const t = setup();
    t.setFocused(false);
    t.session.onUp(t.call);
    t.session.onSteamInput({ appId: Number(OWN), url: `steam://forceinputappid/${OWN}`, via: 'steam-pipe', error: null });
    expect(t.onSteamInput).toHaveBeenCalledOnce();
    t.session.onDown();
    expect(t.watch.running).toBe(1);
    await t.handoff.gameLaunching();
    expect(t.steam).toEqual(['release']);
  });

  it('leaves a game that is still starting its controller when the engine dies', async () => {
    const t = setup();
    t.session.onUp(t.call);
    await t.handoff.gameLaunching();
    t.session.onDown();
    await settle();
    expect(t.steam).toEqual([]);
    t.handoff.launchFailed();
    await settle();
    expect(t.steam).toEqual(['pin']);
  });

  it('never pins again once LoadKit is quitting', async () => {
    const t = setup();
    t.session.onUp(t.call);
    t.handoff.exiting();
    expect(t.asked().at(-1)).toBe('v1.session.quit');
    t.session.onDown();
    t.handoff.claim();
    await settle();
    expect(t.steam).toEqual([]);
    expect(t.watch.running).toBe(0);
  });
});
