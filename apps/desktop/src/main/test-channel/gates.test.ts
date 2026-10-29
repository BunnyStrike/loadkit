// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import {
  gateApplyRecipe, gateBenchmarkStart, gateLaunchApp, gateLaunchExternal, gateLaunchGame, gateMinecraftLaunch, gateModsLaunch,
} from './gates';

const yes = vi.fn(() => true);
const no = vi.fn(() => false);

describe('launch lock gates: a blocked gate never runs its action and answers like an ordinary failure', () => {
  it('launchGame', async () => {
    const run = vi.fn(async () => ({ ok: true }));
    expect(await gateLaunchGame(yes, { store: 'steam', appId: '204360' }, run)).toEqual({ ok: false, reason: 'open-failed' });
    expect(run).not.toHaveBeenCalled();
    expect(yes).toHaveBeenLastCalledWith('steam:204360');
    expect(await gateLaunchGame(no, { store: 'steam', appId: '204360' }, run)).toEqual({ ok: true });
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('mods launch: the service is not called, other methods pass through', async () => {
    const mods = { launch: vi.fn(async (_id: string, _modId: string) => ({ ok: true })), list: vi.fn(() => 'list') };
    const blocked = gateModsLaunch(mods, yes);
    expect(await blocked.launch('i', 'they-hunger')).toEqual({ ok: false, reason: 'The mod could not start.' });
    expect(mods.launch).not.toHaveBeenCalled();
    expect(yes).toHaveBeenLastCalledWith('mod:they-hunger');
    expect(blocked.list()).toBe('list');
    expect(await gateModsLaunch(mods, no).launch('i', 'm')).toEqual({ ok: true });
    expect(mods.launch).toHaveBeenCalledWith('i', 'm');
  });

  it('launchExternal and launchApp throw before running', () => {
    for (const gate of [gateLaunchExternal, gateLaunchApp]) {
      const run = vi.fn(() => 'started');
      expect(() => gate(yes, { id: 'kiosk' }, run)).toThrow('The app could not start.');
      expect(run).not.toHaveBeenCalled();
      expect(gate(no, { id: 'kiosk' }, run)).toBe('started');
    }
  });

  it('benchmark start is refused without running', async () => {
    const run = vi.fn(async () => ({ status: 'ran' }));
    expect(await gateBenchmarkStart(yes, 'cyberpunk', run)).toEqual({ status: 'refused', reason: 'runner-unavailable', detail: 'The benchmark could not start.' });
    expect(run).not.toHaveBeenCalled();
    expect(await gateBenchmarkStart(no, 'cyberpunk', run)).toEqual({ status: 'ran' });
  });

  it('recipe apply fails without running', async () => {
    const run = vi.fn(async () => ({ ok: true }));
    expect(await gateApplyRecipe(yes, { recipe: { id: 'r1' } }, run)).toEqual({ ok: false, reason: 'The fix could not be applied.' });
    expect(run).not.toHaveBeenCalled();
    expect(yes).toHaveBeenLastCalledWith('recipe:r1');
    expect(await gateApplyRecipe(no, { recipe: { id: 'r1' } }, run)).toEqual({ ok: true });
  });

  it('minecraft launch does not run', async () => {
    const run = vi.fn(async () => undefined);
    await gateMinecraftLaunch(yes, run);
    expect(run).not.toHaveBeenCalled();
    await gateMinecraftLaunch(no, run);
    expect(run).toHaveBeenCalledTimes(1);
  });
});
