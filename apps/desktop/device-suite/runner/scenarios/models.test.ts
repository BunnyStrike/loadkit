// @vitest-environment node
import { describe, expect, it } from 'vitest';
import type { CheckResult } from '../results';
import { createModels, MODELS } from './models';
import { World, type WorldOpts } from './test-world';

const FAST = { settleMs: 0, landWaitMs: 0, pollMs: 1, quietMs: 0, connectMs: 50, focusMs: 50 };

async function run(opts: WorldOpts = {}) {
  const world = new World(opts);
  const ctx = world.context();
  const results = await createModels(FAST).run(ctx);
  const get = (id: string): CheckResult => {
    const r = results.find((x) => x.id === id);
    if (!r) throw new Error(`no result ${id}; have ${results.map((x) => x.id).join(', ')}`);
    return r;
  };
  return { world, ctx, results, get };
}
const notPass = (results: CheckResult[]) => results.filter((r) => r.status !== 'pass' && r.status !== 'skipped').map((r) => `${r.id}: ${r.status} ${r.detail}`);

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
});
