// @vitest-environment node
import { describe, expect, it } from 'vitest';
import type { CheckResult } from '../results';
import type { TestChannelEvent } from '../../../src/shared/test-channel';
import { atNeeded, createModels, MODELS, settingsEntryShown } from './models';
import { World, type WorldOpts } from './test-world';

const FAST = { settleMs: 0, landWaitMs: 0, pollMs: 1, quietMs: 0, connectMs: 50, focusMs: 50, takesPressMs: 0 };

async function run(opts: WorldOpts = {}) {
  const world = new World(opts);
  const ctx = world.context();
  const results = await createModels(FAST, { navWaitMs: 20 }).run(ctx);
  const get = (id: string): CheckResult => {
    const r = results.find((x) => x.id === id);
    if (!r) throw new Error(`no result ${id}; have ${results.map((x) => x.id).join(', ')}`);
    return r;
  };
  return { world, ctx, results, get };
}
const notPass = (results: CheckResult[]) => results.filter((r) => r.status !== 'pass' && r.status !== 'skipped').map((r) => `${r.id}: ${r.status} ${r.detail}`);

describe('atNeeded', () => {
  it('fails closed for settingsEntry: only settingsEntryShown can say it is safe', () => {
    expect(atNeeded('settingsEntry', 'settings')).toBe(false);
    expect(atNeeded('settingsEntry', null)).toBe(false);
    expect(atNeeded('any', null)).toBe(true);
  });
});

describe('models scenario', () => {
  it('lists the seven models', () => {
    expect(MODELS).toEqual(['xbox360', 'xboxone', 'ds4', 'dualsense', 'switchpro', '8bitdo', 'generic']);
  });

  it('every model\'s buttons land as the right action once; nothing is left running or plugged', async () => {
    const { world, results, get } = await run({ steamNode: true });
    expect(notPass(results)).toEqual([]);
    for (const m of MODELS) expect(get(`models.${m}.buttons`)).toMatchObject({ status: 'pass', model: m, scenario: 'models' });
    // Every mapped button was pressed: a, b, x, y, lb, rb, start and the four directions.
    const pressed = new Set(world.presses.map((p) => p.button));
    for (const b of ['a', 'b', 'x', 'y', 'lb', 'rb', 'start', 'up', 'down', 'left', 'right']) expect(pressed.has(b)).toBe(true);
    expect(pressed.has('guide')).toBe(false);
    expect(world.alive()).toEqual([]);
    expect(world.plugged).toBe(false);
  });

  it('a button that maps to the wrong intent fails models.<m>.buttons, naming it, and only that model', async () => {
    const { get } = await run({ wrongIntent: { 'ds4:b': 'confirm' } });
    const bad = get('models.ds4.buttons');
    expect(bad.status).toBe('fail');
    expect(bad.detail).toMatch(/b: expected back, got confirm/);
    expect(bad.evidence?.some((l) => l.endsWith('.png'))).toBe(true);
    expect(get('models.xbox360.buttons').status).toBe('pass');
    expect(get('models.dualsense.buttons').status).toBe('pass');
  });

  it('the first press that does the wrong thing ends the model\'s script: nothing else is pressed on a Loadkit in an unknown state', async () => {
    // b acting as confirm on a tile opens its details; one more such press would launch a game.
    const steam = { steamNode: true, steamModel: 'xbox360', steamModels: ['xbox360'] };
    const { get, world } = await run({ ...steam, wrongIntent: { 'ds4:x': 'confirm' } });
    const bad = get('models.ds4.buttons');
    expect(bad.status).toBe('fail');
    expect(bad.detail).toMatch(/x: expected altAction, got confirm/);
    expect(bad.detail).toMatch(/stopped after x/);
    expect(bad.detail.match(/x: expected altAction, got confirm/g)).toHaveLength(1);
    // The ds4 script is cut at its x: its y, a and the Settings round never go out.
    const healthy = await run(steam);
    const count = (w: typeof world, b: string) => w.presses.filter((p) => p.button === b).length;
    expect(count(world, 'y')).toBe(count(healthy.world, 'y') - 1);
    expect(count(world, 'a')).toBe(count(healthy.world, 'a') - 1);
    expect(count(world, 'start')).toBe(count(healthy.world, 'start') - 2);
  });


  it('Y on a pad Steam takes opens Steam\'s keyboard: B closes it, Loadkit acts on nothing, and the box closes on the next B', async () => {
    const { get, world } = await run({ steamNode: true, steamModel: 'xbox360', steamModels: ['xbox360'] });
    expect(get('models.ds4.buttons').status).toBe('pass');
    expect(world.presses.filter((p) => p.button === 'y').length).toBe(MODELS.length);
  });

  it('a pad Steam does not take skips Y, because it could not close Steam\'s keyboard', async () => {
    const { get, world } = await run();
    expect(get('models.ds4.buttons')).toMatchObject({ status: 'pass', detail: expect.stringMatching(/Y not pressed/) });
    expect(world.presses.some((p) => p.button === 'y')).toBe(false);
  });
  it('a press acted on twice, or not at all, fails and says which', async () => {
    const doubled = await run({ doubleTags: ['suite'] });
    expect(doubled.get('models.xbox360.buttons').detail).toMatch(/up: 2 acted presses/);
    const dropped = await run({ loadkitDelayMs: 1e9 });
    expect(dropped.get('models.xbox360.buttons').status).toBe('fail');
  });

  it('a button the model does not have is skipped, not pressed', async () => {
    const { world, get } = await run({ missingButtons: { generic: ['x'] } });
    expect(get('models.generic.buttons')).toMatchObject({ status: 'pass' });
    expect(get('models.generic.buttons').detail).toMatch(/not on this model: x/);
    // Only the other models pressed x.
    expect(world.presses.filter((p) => p.button === 'x').length).toBe(MODELS.length - 1);
  });

  describe('the safe-state gate around a, x, y and start', () => {
    const buttonsOf = (world: World) => world.presses.map((p) => p.button);

    it('a is only ever pressed on the Settings route, and every model starts from a home route', async () => {
      const { world, results } = await run({ steamNode: true });
      expect(notPass(results)).toEqual([]);
      const as = world.presses.filter((p) => p.button === 'a');
      expect(as).toHaveLength(MODELS.length);
      expect(as.every((p) => p.route === 'settings')).toBe(true);
      // x and y (which open things) only on a home route.
      expect(world.presses.filter((p) => p.button === 'x' || p.button === 'y').every((p) => ['library', 'games', 'apps', 'guides'].includes(p.route))).toBe(true);
    });

    it('start that does not open Settings: a is never pressed, and the check fails saying why', async () => {
      const { world, get } = await run({ dropPress: (b) => b === 'start' });
      expect(buttonsOf(world)).not.toContain('a');
      const r = get('models.xbox360.buttons');
      expect(r.status).toBe('fail');
      expect(r.detail).toMatch(/not pressing a: .*Settings with settings-nav-display focused.*latest report: route library/);
    });

    it('Settings that opens on Quit: a is not pressed', async () => {
      const { world, get } = await run({ settingsOnQuit: true });
      expect(buttonsOf(world)).not.toContain('a');
      expect(get('models.xbox360.buttons').status).toBe('fail');
      expect(get('models.xbox360.buttons').detail).toMatch(/not pressing a: .*settings-nav-display focused.*latest report: route settings, focus settings-nav-quit/);
    });

    it('Settings reported with no focus (focus null): a is not pressed', async () => {
      const { world, get } = await run({ settingsFocus: 'null' });
      expect(buttonsOf(world)).not.toContain('a');
      expect(get('models.xbox360.buttons').detail).toMatch(/not pressing a: .*latest report: route settings, focus null/);
    });

    it('Settings route reported with the previous screen\'s focus (stale): a is not pressed', async () => {
      const { world, get } = await run({ settingsFocus: 'stale' });
      expect(buttonsOf(world)).not.toContain('a');
      expect(get('models.xbox360.buttons').status).toBe('fail');
      expect(get('models.xbox360.buttons').detail).toMatch(/not pressing a: .*latest report: route settings, focus shelf-recent::tile/);
    });

    it('a model without start cannot reach Settings: a (and start) are not pressed and the check fails', async () => {
      const { world, get } = await run({ missingButtons: { generic: ['start'] } });
      const r = get('models.generic.buttons');
      expect(r.status).toBe('fail');
      expect(r.detail).toMatch(/a: not pressed.*no start/);
      expect(world.presses.filter((p) => p.button === 'a')).toHaveLength(MODELS.length - 1);
      expect(get('models.xbox360.buttons').status).toBe('pass');
    });

    it('Settings still open after the closing start: that model fails, nothing more is pressed on it, and the next one backs out first', async () => {
      const { world, get } = await run({ dropPress: (b, n) => b === 'start' && n === 2 });
      expect(get('models.xbox360.buttons').status).toBe('fail');
      expect(get('models.xbox360.buttons').detail).toMatch(/after the closing start Loadkit is on settings, not a home screen/);
      const second = world.presses.findIndex((p) => p.button === 'start' && p.route === 'settings');
      // The next model: warm-up, then a back press to leave Settings, and then its own script from a home route.
      expect(buttonsOf(world).slice(second + 1, second + 4)).toEqual(['down', 'up', 'b']);
      expect(get('models.xboxone.buttons').status).toBe('pass');
      expect(world.presses.filter((p) => p.button === 'a').every((p) => p.route === 'settings')).toBe(true);
    });

    it('cannot get back to a home route: the model fails and only back presses and directions are sent', async () => {
      const { world, get } = await run({ dropPress: (b, n) => b === 'start' && n === 2, backStuck: true });
      expect(get('models.xboxone.buttons').status).toBe('fail');
      expect(get('models.xboxone.buttons').detail).toMatch(/Loadkit is on settings, not a home screen.*nothing else was pressed/);
      const second = world.presses.findIndex((p) => p.button === 'start' && p.route === 'settings');
      expect(buttonsOf(world).slice(second + 1).every((b) => ['down', 'up', 'b'].includes(b))).toBe(true);
      expect(world.presses.filter((p) => p.button === 'a')).toHaveLength(1);
    });
  });

  it('settingsEntryShown: only a Settings report with the first nav item focused, newer than the opening press, counts', async () => {
    const nav = (at: number, route: string, focus: string | null): TestChannelEvent => ({ t: 'nav', at, route, focus, ring: true });
    const ctxOf = (log: TestChannelEvent[]) => ({ h: { channelLog: () => log } }) as never;
    const shown = (log: TestChannelEvent[], openedAt = 200) => settingsEntryShown(ctxOf(log), openedAt, 5, 1);
    // From before the opening press (a previous visit to Settings): stale, however right it looks.
    expect(await shown([nav(100, 'settings', 'settings-nav-display')])).toBe(false);
    expect(await shown([nav(200, 'settings', 'settings-nav-display')])).toBe(false);
    expect(await shown([nav(300, 'settings', 'settings-nav-display')])).toBe(true);
    // Newer but the wrong route, no focus, another item, or the old screen's focus.
    expect(await shown([nav(300, 'library', 'settings-nav-display')])).toBe(false);
    expect(await shown([nav(300, 'settings', null)])).toBe(false);
    expect(await shown([nav(300, 'settings', 'settings-nav-storage')])).toBe(false);
    expect(await shown([nav(300, 'settings', 'sn:focusable-item-4')])).toBe(false);
    // The latest report decides: focus that has moved on is not the entry any more.
    expect(await shown([nav(300, 'settings', 'settings-nav-display'), nav(400, 'settings', 'settings-nav-quit')])).toBe(false);
  });

  it('presses from a real pad are ignored by the button checks', async () => {
    const { results, get } = await run({ realPadNoise: true, steamModel: null });
    expect(notPass(results)).toEqual([]);
    expect(get('models.xbox360.buttons').status).toBe('pass');
  });

  it('steam: skipped as "no fake pad Steam accepts" without a Steam model, and the reason reaches the run', async () => {
    const { get, ctx } = await run({ steamModel: null });
    for (const m of MODELS) expect(get(`models.${m}.steam`)).toMatchObject({ status: 'skipped', detail: 'no fake pad Steam accepts' });
    expect(ctx.extras.skippedModelsReason).toBe('no fake pad Steam accepts: xbox360, xboxone, ds4, dualsense, switchpro, 8bitdo, generic');
  });

  it('steam: only the models in the per-model list are checked; the others are skipped with that reason', async () => {
    const { get, ctx } = await run({ steamModel: 'xbox360', steamModels: ['xbox360', 'ds4'], steamNode: true });
    expect(get('models.xbox360.steam').status).toBe('pass');
    expect(get('models.ds4.steam').status).toBe('pass');
    expect(get('models.switchpro.steam')).toMatchObject({ status: 'skipped', detail: 'Steam does not take this model' });
    expect(ctx.extras.skippedModelsReason).toBe('Steam does not take this model: xboxone, dualsense, switchpro, 8bitdo, generic');
  });

  it('steam: with only steamModel set, that model is the only one checked', async () => {
    const { get } = await run({ steamModel: 'ds4', steamNode: true });
    expect(get('models.ds4.steam').status).toBe('pass');
    expect(get('models.xbox360.steam').status).toBe('skipped');
  });

  it('steam: no virtual pad from Steam fails the model\'s steam check; nothing skipped means no reason', async () => {
    const { get, ctx } = await run({ steamModel: 'xbox360', steamModels: [...['xbox360', 'xboxone', 'ds4', 'dualsense', 'switchpro', '8bitdo', 'generic']] });
    expect(get('models.xbox360.steam')).toMatchObject({ status: 'fail' });
    expect(get('models.xbox360.steam').detail).toMatch(/Steam made no virtual pad for xbox360/);
    expect(ctx.extras.skippedModelsReason).toBeUndefined();
  });

  it('twoPads: both pads drive Loadkit, each press acts once, on its own pad', async () => {
    const { get, world } = await run({ steamNode: true });
    expect(get('models.twoPads')).toMatchObject({ status: 'pass' });
    expect(world.presses.some((p) => p.button === 'down')).toBe(true);
  });

  it('twoPads: a pad whose presses double fails the check', async () => {
    const { get } = await run({ doubleTags: ['suite-2'] });
    const two = get('models.twoPads');
    expect(two.status).toBe('fail');
    expect(two.detail).toMatch(/2 acted presses/);
  });

  it('realDualSense: seen when Loadkit lists it, and the report says it cannot be pressed', async () => {
    const { get, world } = await run({ dualSense: 'seen' });
    const r = get('models.realDualSense.seen');
    expect(r.status).toBe('pass');
    expect(r.detail).toMatch(/cannot be pressed/);
    expect(world.presses.every((p) => !p.button.includes('real'))).toBe(true);
  });

  it('realDualSense: attached but not listed by Loadkit fails; none attached is skipped', async () => {
    const lost = await run({ dualSense: 'unlisted' });
    expect(lost.get('models.realDualSense.seen')).toMatchObject({ status: 'fail' });
    expect(lost.get('models.realDualSense.seen').detail).toMatch(/Loadkit's devices/);
    const none = await run();
    expect(none.get('models.realDualSense.seen')).toMatchObject({ status: 'skipped', detail: 'no real DualSense connected' });
  });

  describe('the launch lock and the tripwire (Task 14b)', () => {
    const ids = (results: CheckResult[]) => results.map((r) => r.id);
    const opsOf = (world: World) => world.lockOps.map((o) => o.op);

    it('sets the lock before the first press and clears it after the last, so the scenario ends with the lock clear', async () => {
      const { world } = await run({ steamNode: true });
      expect(opsOf(world)).toEqual(['set', 'clear']);
      expect(world.lockOps[0]!.presses).toBe(0);
      expect(world.lockOps[1]!.presses).toBe(world.presses.length);
      expect(world.noLaunch).toBe(false);
    });

    it('clears the lock even when the scenario throws', async () => {
      const world = new World({ noChannel: true });
      await expect(createModels(FAST, { navWaitMs: 20 }).run(world.context())).rejects.toThrow(/test channel not reachable/);
      expect(opsOf(world)).toEqual(['set', 'clear']);
      expect(world.presses).toEqual([]);
    });

    it('refuses to run against a Loadkit whose hello lists no launch lock, before any press, and leaves the lock clear', async () => {
      const world = new World({ noLaunchLock: true });
      await expect(createModels(FAST, { navWaitMs: 20 }).run(world.context())).rejects.toThrow(/launch lock/);
      expect(world.presses).toEqual([]);
      expect(world.noLaunch).toBe(false);
      expect(world.alive()).toEqual([]);
      expect(world.plugged).toBe(false);
    });

    it('a launch the lock refuses fails the check that caused it, with the event as evidence, and ends the whole scenario', async () => {
      // ds4's b acts as confirm; the focus is on Home's Resume tile, which launches the last game.
      const { world, results, get } = await run({ resume: 'probe', behavesAs: { 'ds4:b': 'a' }, steamNode: true });
      const bad = get('models.ds4.buttons');
      expect(bad.status).toBe('fail');
      expect(bad.detail).toMatch(/refused a launch/);
      expect(bad.evidence?.some((l) => /launchBlocked/.test(l) && /steam:0/.test(l))).toBe(true);
      // The models before it ran; nothing after it did, and the rest is reported as not run, not left out or passed.
      expect(get('models.xbox360.buttons').status).toBe('pass');
      expect(get('models.xboxone.buttons').status).toBe('pass');
      for (const id of ['models.xbox360.steam', 'models.dualsense.buttons', 'models.switchpro.buttons', 'models.8bitdo.buttons', 'models.generic.buttons', 'models.twoPads', 'models.realDualSense.seen']) {
        expect(get(id)).toMatchObject({ status: 'fail' });
        expect(get(id).detail).toMatch(/not run: models\.ds4\.buttons/);
      }
      expect(new Set(ids(results)).size).toBe(ids(results).length);
      // Nothing launched, and everything is put back.
      expect(world.launched).toEqual([]);
      expect(world.presses.filter((p) => p.button === 'a').every((p) => p.route === 'settings')).toBe(true);
      expect(world.alive()).toEqual([]);
      expect(world.plugged).toBe(false);
      expect(world.noLaunch).toBe(false);
    });

    it('stops pressing at the refusal: the press after the one that was refused is never sent', async () => {
      const { world } = await run({ resume: 'probe', behavesAs: { 'ds4:b': 'a' } });
      const ds4 = world.presses.filter((p) => p.button === 'b');
      // xbox360 and xboxone each pressed b once (no Steam pad here, so no search steps); ds4's b was refused.
      expect(ds4).toHaveLength(1 + 1 + 1);
    });

    it('a launch that goes out although the lock is set is caught by the tripwire: fails with the URL, stops the game, ends the scenario', async () => {
      const { world, results, get } = await run({ resume: 'probe', behavesAs: { 'ds4:b': 'a' }, lockBroken: true });
      const bad = get('models.ds4.buttons');
      expect(bad.status).toBe('fail');
      expect(bad.detail).toMatch(/ExecuteSteamURL steam:\/\/rungameid\/0/);
      expect(bad.detail).toMatch(/stopped/);
      expect(bad.evidence?.some((l) => l.startsWith('steam log:') && /rungameid/.test(l))).toBe(true);
      expect(world.launched).toEqual(['probe']);
      expect(world.alive()).toEqual([]);
      expect(get('models.generic.buttons').detail).toMatch(/not run/);
      expect(ids(results)).toContain('models.twoPads');
      expect(world.noLaunch).toBe(false);
    });

    it('a launch Steam logs no URL for and that has not taken focus yet is caught by its process', async () => {
      const { world, results } = await run({ strayLaunch: { at: 8, game: 'halflife' }, lockBroken: true, silentLaunch: true });
      const failing = results.find((r) => r.status === 'fail' && r.id.endsWith('.buttons'))!;
      expect(failing.detail).toMatch(/a game process is running.*pid 700/);
      expect(failing.detail).toMatch(/stopped/);
      // At once: the very next look, long before the game's window takes focus 600 ms later.
      expect(world.presses.filter((p) => p.button !== 'down' && p.button !== 'up').length).toBeLessThanOrEqual(8);
      expect(world.launched).toEqual(['halflife']);
      expect(world.alive()).toEqual([]);
      expect(world.noLaunch).toBe(false);
    });

    it('a launch with no URL and no process we can see is caught by the focus moving to something that is neither Loadkit nor Steam', async () => {
      const { results } = await run({ strayLaunch: { at: 8, game: 'halflife' }, lockBroken: true, silentLaunch: true, hiddenProc: true });
      const failing = results.find((r) => r.status === 'fail' && r.id.endsWith('.buttons'))!;
      expect(failing.detail).toMatch(/focus is app 70/);
    });

    it('presses that launch nothing leave no trace: a healthy run has no refusal, no stopped game', async () => {
      const { world, results } = await run({ resume: 'probe', steamNode: true });
      expect(notPass(results)).toEqual([]);
      expect(world.launched).toEqual([]);
      expect(results.every((r) => !/refused|tripwire/.test(r.detail))).toBe(true);
    });
  });
});
