// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import {
  gateAddToSteam, gateApplyRecipe, gateBenchmarkStart, gateInstallApp, gateInstallChrome, gateLaunchApp, gateLaunchBattleNet, gateLaunchExternal,
  gateLaunchGame, gateMinecraftLaunch, gateModsExternal, gateModsLaunch, gateOpenPage, gateRemoveApp, gateRemoveFromSteam, gateSteamInstall,
  gateSteamStartLink,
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

  it('Battle.net start is a launch: it fails like a failed start and does not run', async () => {
    const run = vi.fn(async () => ({ ok: true }));
    expect(await gateLaunchBattleNet(yes, run)).toEqual({ ok: false, reason: 'Battle.net could not start.' });
    expect(run).not.toHaveBeenCalled();
    expect(yes).toHaveBeenLastCalledWith('battlenet');
    expect(await gateLaunchBattleNet(no, run)).toEqual({ ok: true });
  });
});

describe('the lock also holds back what changes Steam or the system, or opens a page, and answers like an ordinary failure', () => {
  it('Steam install of a game (steam://install) is refused with an ordinary failure', async () => {
    const run = vi.fn(async () => ({ ok: true }));
    expect(await gateSteamInstall(yes, '204360', run)).toEqual({ ok: false, reason: 'Steam could not be asked to install it.' });
    expect(run).not.toHaveBeenCalled();
    expect(yes).toHaveBeenLastCalledWith('steamInstall:204360');
    expect(await gateSteamInstall(no, '204360', run)).toEqual({ ok: true });
  });

  it('linking Steam still starts the link but never opens the browser while locked', async () => {
    const run = vi.fn(async (open: boolean) => ({ id: 'l1', opened: open }));
    expect(await gateSteamStartLink(yes, true, run)).toEqual({ id: 'l1', opened: false });
    expect(yes).toHaveBeenLastCalledWith('browser:steamLink');
    expect(await gateSteamStartLink(no, true, run)).toEqual({ id: 'l1', opened: true });
    // Nothing to hold back, nothing reported, when no browser was asked for.
    const quiet = vi.fn(() => true);
    expect(await gateSteamStartLink(quiet, false, run)).toEqual({ id: 'l1', opened: false });
    expect(quiet).not.toHaveBeenCalled();
  });

  it('add to Steam and remove from Steam change nothing and answer as a failed change', async () => {
    const add = vi.fn(async () => ({ added: true, needsSteamRestart: true, warnings: [] }));
    expect(await gateAddToSteam(yes, { id: 'kiosk' }, add)).toEqual({ added: false, needsSteamRestart: false, warnings: ['Steam could not be changed.'] });
    expect(add).not.toHaveBeenCalled();
    expect(yes).toHaveBeenLastCalledWith('addToSteam:kiosk');
    expect((await gateAddToSteam(no, { id: 'kiosk' }, add)).added).toBe(true);
    const remove = vi.fn(async () => undefined);
    await gateRemoveFromSteam(yes, { id: 'kiosk' }, remove);
    expect(remove).not.toHaveBeenCalled();
    expect(yes).toHaveBeenLastCalledWith('removeFromSteam:kiosk');
    await gateRemoveFromSteam(no, { id: 'kiosk' }, remove);
    expect(remove).toHaveBeenCalledTimes(1);
  });

  it('installing Chrome, installing or updating an app fail without running; removing one does nothing', async () => {
    const run = vi.fn(async () => ({ ok: true }));
    expect(await gateInstallChrome(yes, run)).toEqual({ ok: false, error: 'Chrome could not be installed.' });
    expect(yes).toHaveBeenLastCalledWith('installChrome');
    expect(await gateInstallApp(yes, 'install', { id: 'kiosk' }, run)).toEqual({ ok: false, error: 'The app could not be installed.' });
    expect(yes).toHaveBeenLastCalledWith('installApp:kiosk');
    expect(await gateInstallApp(yes, 'update', { id: 'kiosk' }, run)).toEqual({ ok: false, error: 'The app could not be updated.' });
    expect(yes).toHaveBeenLastCalledWith('updateApp:kiosk');
    expect(run).not.toHaveBeenCalled();
    const remove = vi.fn(async () => undefined);
    await gateRemoveApp(yes, { id: 'kiosk' }, remove);
    expect(remove).not.toHaveBeenCalled();
    expect(yes).toHaveBeenLastCalledWith('uninstallApp:kiosk');
    expect(await gateInstallChrome(no, run)).toEqual({ ok: true });
    expect(await gateInstallApp(no, 'install', { id: 'kiosk' }, run)).toEqual({ ok: true });
    await gateRemoveApp(no, { id: 'kiosk' }, remove);
    expect(remove).toHaveBeenCalledTimes(1);
  });

  it('opening a page (account page, Battle.net download, links, the site) does not run and resolves with nothing', async () => {
    const run = vi.fn(async () => 'opened');
    expect(await gateOpenPage(yes, 'accountPage', run)).toBeUndefined();
    expect(run).not.toHaveBeenCalled();
    expect(yes).toHaveBeenLastCalledWith('browser:accountPage');
    expect(await gateOpenPage(no, 'accountPage', run)).toBe('opened');
  });

  it('mods: add/remove Steam tile and Steam settings answer as failures, the page opener throws its ordinary error, the rest passes through', async () => {
    const mods = {
      addToSteam: vi.fn(async (_m: string, _o?: object) => ({ ok: true })),
      removeFromSteam: vi.fn(async (_m: string, _o?: object) => ({ ok: true })),
      configureSteam: vi.fn(async (_i: string, _m: string, _r?: boolean) => ({ ok: true })),
      openSource: vi.fn(async (_m: string) => undefined),
      list: vi.fn(() => 'list'),
    };
    const blocked = gateModsExternal(mods, yes);
    expect(await blocked.addToSteam('they-hunger')).toEqual({ ok: false, reason: 'The tile could not be added to Steam.' });
    expect(await blocked.removeFromSteam('they-hunger')).toEqual({ ok: false, reason: 'The tile could not be removed from Steam.' });
    expect(await blocked.configureSteam('i', 'they-hunger', true)).toEqual({ ok: false, reason: 'Steam settings could not be changed.' });
    await expect(blocked.openSource('they-hunger')).rejects.toThrow('This mod has no web page to open.');
    for (const fn of [mods.addToSteam, mods.removeFromSteam, mods.configureSteam, mods.openSource]) expect(fn).not.toHaveBeenCalled();
    expect(yes.mock.calls.map((c) => (c as unknown as string[])[0])).toEqual(expect.arrayContaining(['mod:addToSteam:they-hunger', 'mod:removeFromSteam:they-hunger', 'mod:configureSteam:they-hunger', 'mod:openSource:they-hunger']));
    expect(blocked.list()).toBe('list');
    const open = gateModsExternal(mods, no);
    await open.addToSteam('m', { allowRestart: true });
    expect(mods.addToSteam).toHaveBeenCalledWith('m', { allowRestart: true });
    await open.configureSteam('i', 'm', true);
    expect(mods.configureSteam).toHaveBeenCalledWith('i', 'm', true);
  });
});
