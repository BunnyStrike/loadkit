// @vitest-environment node
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { InstallJob } from '../game-install/journal';
import { RunnerDowngradeError, RunnerSwitchError } from '../runtime/service';
import type { RunnerMetadata } from '../runtime/runner-metadata';
import { createLaunchProfileService, LaunchProfileError } from './service';
import { createLaunchProfileStore, type LaunchProfileStore } from './store';

const A = '11111111-1111-4111-8111-111111111111';
const OLD = 'rel:old', NEW = 'rel:new', NATIVE = 'rel:native';
const metadata: RunnerMetadata[] = [
  { releaseId: OLD, label: 'Old 10', protonVersion: '10', order: 1000, capabilities: [] },
  { releaseId: NEW, label: 'New 11', protonVersion: '11', order: 1100, capabilities: ['fsr4-upgrade'], interim: { removeWhen: 'later' } },
  { releaseId: NATIVE, label: 'Native', protonVersion: '', order: 1, capabilities: [] },
];
const host = { os: 'linux', arch: 'x64' }, content = { os: 'windows', arch: 'x64' };
const proton = (size: number) => [{ id: 'launcher', download: { size: 1 } }, { id: 'proton', download: { size } }];
const releases: Record<string, { adapterId: string }> = { [OLD]: { adapterId: 'umu', host, content, components: proton(300_000_000) } as never, [NEW]: { adapterId: 'umu', host, content, components: proton(450_000_000) } as never, [NATIVE]: { adapterId: 'native', host, content, components: [] } as never };
const registry = { byReleaseId: (id: string) => releases[id] as never, defaultFor: () => ({ releaseId: OLD }) as never };

let current: InstallJob;
const gogJob = (releaseId = OLD, extra: Record<string, unknown> = {}): InstallJob => ({
  id: A, state: 'ready', attempt: 1, updatedAt: '2026-10-14T00:00:00.000Z',
  identity: { store: 'gog', gameId: '1207', name: 'Game' }, launch: { kind: 'umu' },
  selection: { installationId: A, releaseId, layout: 'managed' }, ...extra,
} as unknown as InstallJob);
const epicJob = (): InstallJob => ({ ...gogJob(), identity: { store: 'epic', gameId: 'Sugar', name: 'Epic Game' } } as unknown as InstallJob);

let dir: string;
let store: LaunchProfileStore;
let launched = false;
let communityFix: { hasFix: boolean } | undefined;
let switchRunner: ReturnType<typeof vi.fn>;
function make() {
  return createLaunchProfileService({
    store, registry, metadata,
    findJob: async (kind, gameId) => (current.identity.store === kind && current.identity.gameId === gameId ? current : undefined),
    refresh: () => current,
    isLaunched: () => launched,
    communityFix: async () => communityFix,
    switchRunner: switchRunner as never,
  });
}
beforeEach(async () => {
  dir = await realpath(await mkdtemp(path.join(tmpdir(), 'lp-service-')));
  store = createLaunchProfileStore(path.join(dir, 'profiles.json'));
  current = gogJob();
  launched = false;
  communityFix = undefined;
  switchRunner = vi.fn(async (job: InstallJob, releaseId: string) => {
    current = gogJob(releaseId);
    return { job: current, preparedOrder: metadata.find(m => m.releaseId === releaseId)!.order };
  });
});
afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

describe('view', () => {
  it('describes a managed GOG installation', async () => {
    const view = await make().view('gog', '1207');
    expect(view).toMatchObject({ installationId: A, userLayer: null, editable: true });
    expect(view!.runners).toEqual([
      { id: OLD, label: 'Old 10', capabilities: [], interim: false, current: true, downgrade: false, downloadBytes: 300_000_000 },
      { id: NEW, label: 'New 11', capabilities: ['fsr4-upgrade'], interim: true, current: false, downgrade: false, downloadBytes: 450_000_000 },
    ]);
    expect(view!.toggles.find(t => t.id === 'fsr4-upgrade')).toMatchObject({ supported: false, on: false });
    expect(view!.toggles.find(t => t.id === 'mangohud')).toMatchObject({ supported: true, on: false });
  });

  it('lists community fixes, on by default, only for a game Proton knows, and keeps the choice to turn them off', async () => {
    const of = (v: { toggles: { id: string }[] } | null) => v!.toggles.find(t => t.id === 'community-fixes');
    const unknown = await make().view('gog', '1207');
    expect(of(unknown)).toBeUndefined(); expect(unknown!.communityFix).toBeUndefined();
    communityFix = { hasFix: true };
    const known = await make().view('gog', '1207');
    expect(of(known)).toMatchObject({ supported: true, on: true, source: 'Default' }); expect(known!.communityFix).toEqual({ hasFix: true });
    expect(of(await make().setUser('gog', '1207', { toggles: { 'community-fixes': false } }))).toMatchObject({ on: false, source: 'You' });
    expect((await make().effectiveForLaunch(current))!.toggles['community-fixes']).toMatchObject({ value: false });
  });

  it('offers the community fixes choice while another build is pending, even if the installed one does not know the game', async () => {
    await store.setUserLayer(A, { runner: NEW });
    const view = await make().view('gog', '1207');
    expect(view!.pendingRunner).toBe(NEW); expect(view!.communityFix).toEqual({});
    expect(view!.toggles.find(t => t.id === 'community-fixes')).toMatchObject({ on: true });
  });

  it('describes a managed Epic installation and returns null for an unknown game', async () => {
    current = epicJob();
    expect(await make().view('epic', 'Sugar')).toMatchObject({ installationId: A });
    expect(await make().view('gog', 'Sugar')).toBeNull();
    expect(await make().view('epic', 'Other')).toBeNull();
  });

  it('flags a downgrade against the current runner', async () => {
    current = gogJob(NEW);
    const view = await make().view('gog', '1207');
    expect(view!.runners.find(r => r.id === OLD)!.downgrade).toBe(true);
    expect(view!.runners.find(r => r.id === NEW)).toMatchObject({ current: true, downgrade: false });
  });

  it('flags a downgrade against the last run and the prefix mark', async () => {
    await store.recordPrefixTouched(A, 1100);
    expect((await make().view('gog', '1207'))!.runners.find(r => r.id === NEW)!.downgrade).toBe(false);
    current = gogJob(NEW);
    await store.recordRun(A, { runner: NEW, order: 1100 });
    expect((await make().view('gog', '1207'))!.runners.find(r => r.id === OLD)!.downgrade).toBe(true);
  });

  it('disables the picker for a legacy layout and offers no runners for native', async () => {
    current = gogJob(OLD, { selection: { installationId: A, releaseId: OLD, layout: 'legacy' } });
    const legacy = await make().view('gog', '1207');
    expect(legacy!.runners).toEqual([]);
    expect(legacy!.runnerPickerDisabled).toBe('This installation predates runner choice; reinstall it to choose a Proton build.');
    current = gogJob(NATIVE, { launch: { kind: 'native' } });
    const native = await make().view('gog', '1207');
    expect(native!.runners).toEqual([]);
    expect(native!.runnerPickerDisabled).toBeUndefined();
  });

  it('is not editable while the game runs or the installation is not ready', async () => {
    launched = true;
    expect((await make().view('gog', '1207'))!.editable).toBe(false);
    launched = false;
    current = gogJob(OLD, { state: 'downloading', launch: undefined });
    expect((await make().view('gog', '1207'))!.editable).toBe(false);
  });

  it('shows the stored layers through effectiveProfile with attribution and capability-gated toggles', async () => {
    await store.setUserLayer(A, { runner: NEW, toggles: { 'fsr4-upgrade': true, mangohud: true } });
    const view = await make().view('gog', '1207');
    expect(view!.userLayer).toEqual({ runner: NEW, toggles: { 'fsr4-upgrade': true, mangohud: true } });
    expect(view!.effective.runner?.value).toBe(NEW);
    expect(view!.toggles.find(t => t.id === 'fsr4-upgrade')).toMatchObject({ supported: true, on: true, source: 'You' });
    expect(view!.toggles.find(t => t.id === 'dxvk-hud-fps')).toMatchObject({ on: false, source: 'Default' });
  });

  it('surfaces the corrupt-reset notice exactly once', async () => {
    const wrapped = { ...store, get: vi.fn().mockResolvedValueOnce({ profile: null, notice: 'corrupt-reset' }).mockResolvedValue({ profile: null }) };
    const service = createLaunchProfileService({ store: wrapped as never, registry, metadata, findJob: async () => current, refresh: () => current,
      isLaunched: () => false, switchRunner: switchRunner as never });
    expect((await service.view('gog', '1207'))!.notice).toBe('corrupt-reset');
    expect((await service.view('gog', '1207'))!.notice).toBeUndefined();
  });
});

describe('installation choice', () => {
  it('hands the named install folder to findJob for view and setUser', async () => {
    const findJob = vi.fn(async () => current);
    const service = createLaunchProfileService({ store, registry, metadata, findJob, refresh: () => current, isLaunched: () => false, switchRunner: switchRunner as never });
    await service.view('gog', '1207', '/games/Two');
    expect(findJob).toHaveBeenLastCalledWith('gog', '1207', '/games/Two');
    await service.setUser('gog', '1207', null, undefined, '/games/Two');
    expect(findJob).toHaveBeenLastCalledWith('gog', '1207', '/games/Two');
  });
});

describe('setUser', () => {
  it('stores a valid layer and returns the new view', async () => {
    const view = await make().setUser('gog', '1207', { env: { DXVK_HUD: 'fps' }, toggles: { mangohud: true } });
    expect(view.userLayer).toEqual({ env: { DXVK_HUD: 'fps' }, toggles: { mangohud: true } });
    expect(view.effective.env.DXVK_HUD.value).toBe('fps');
    expect((await store.peek(A)).profile!.layers).toHaveLength(1);
  });

  it('removes the user layer with null', async () => {
    await store.setUserLayer(A, { toggles: { mangohud: true } });
    const view = await make().setUser('gog', '1207', null);
    expect(view.userLayer).toBeNull();
  });

  it('rejects an invalid layer with data, not thrown text', async () => {
    const error = await make().setUser('gog', '1207', { env: { LD_PRELOAD: '/x' } }).catch(e => e);
    expect(error).toBeInstanceOf(LaunchProfileError);
    expect(error.code).toBe('invalid');
    expect(error.errors).toEqual([{ field: 'env.LD_PRELOAD', message: expect.any(String) }]);
    expect((await store.peek(A)).profile).toBeNull();
  });

  it('ignores a renderer-supplied confirmedDowngrade', async () => {
    const view = await make().setUser('gog', '1207', { toggles: { mangohud: true }, confirmedDowngrade: true } as never);
    expect(view.userLayer).not.toHaveProperty('confirmedDowngrade');
  });

  it('rejects an unknown runner, a native installation and a legacy layout', async () => {
    expect(await make().setUser('gog', '1207', { runner: 'rel:nope' }).catch(e => e)).toMatchObject({ code: 'invalid', errors: [{ field: 'runner' }] });
    expect(await make().setUser('gog', '1207', { runner: NATIVE }).catch(e => e)).toMatchObject({ code: 'invalid', errors: [{ field: 'runner' }] });
    current = gogJob(OLD, { selection: { installationId: A, releaseId: OLD, layout: 'legacy' } });
    expect(await make().setUser('gog', '1207', { runner: NEW }).catch(e => e)).toMatchObject({ code: 'invalid',
      errors: [{ field: 'runner', message: 'This installation predates runner choice; reinstall it to choose a Proton build.' }] });
  });

  it('requires allowDowngrade for a downgrade and persists the confirmation', async () => {
    current = gogJob(NEW);
    const refused = await make().setUser('gog', '1207', { runner: OLD }).catch(e => e);
    expect(refused).toBeInstanceOf(LaunchProfileError);
    expect(refused.code).toBe('downgrade');
    expect(refused.message).toContain('New 11');
    expect((await store.peek(A)).profile).toBeNull();
    const view = await make().setUser('gog', '1207', { runner: OLD }, { allowDowngrade: true });
    expect(view.userLayer).toEqual({ runner: OLD, confirmedDowngrade: true });
  });

  it('does not set a confirmation for a forward runner choice', async () => {
    const view = await make().setUser('gog', '1207', { runner: NEW });
    expect(view.userLayer).toEqual({ runner: NEW });
  });

  it('refuses changes while the game runs and for an unknown game', async () => {
    launched = true;
    expect(await make().setUser('gog', '1207', { toggles: { mangohud: true } }).catch(e => e)).toMatchObject({ code: 'busy' });
    launched = false;
    expect(await make().setUser('gog', '9999', null).catch(e => e)).toMatchObject({ code: 'not-found' });
  });
});

describe('effectiveForLaunch', () => {
  it('returns undefined when there is no profile or no layers', async () => {
    expect(await make().effectiveForLaunch(current)).toBeUndefined();
    await store.setUserLayer(A, { toggles: { mangohud: true } });
    await store.setUserLayer(A, null);
    await store.recordRun(A, { runner: OLD, order: 1000 });
    expect(await make().effectiveForLaunch(current)).toBeUndefined();
  });

  it('goes through effectiveProfile (invalid stored layers are ignored, not trusted)', async () => {
    const file = path.join(dir, 'profiles.json');
    const { writeFile } = await import('node:fs/promises');
    await writeFile(file, JSON.stringify({ version: 1, profiles: { [A]: { installationId: A, layers: [
      { source: { kind: 'user' }, env: { LD_PRELOAD: '/evil', DXVK_HUD: 'fps' } }] } } }));
    const effective = await make().effectiveForLaunch(current);
    expect(effective!.env).toEqual({ DXVK_HUD: expect.objectContaining({ value: 'fps' }) });
    expect(effective!.ignored.length).toBeGreaterThan(0);
  });

  it('switches the runner once, records the prefix mark, and is a no-op the next time', async () => {
    await store.setUserLayer(A, { runner: NEW });
    const service = make();
    const first = await service.effectiveForLaunch(current);
    expect(switchRunner).toHaveBeenCalledTimes(1);
    expect(switchRunner).toHaveBeenCalledWith(expect.objectContaining({ id: A }), NEW, { allowDowngrade: false, lastRunOrder: undefined, prefixTouchedOrder: undefined }, undefined);
    expect(first!.runner?.value).toBe(NEW);
    expect((await store.peek(A)).profile!.prefixTouchedOrder).toBe(1100);
    await service.effectiveForLaunch(current);
    expect(switchRunner).toHaveBeenCalledTimes(1);
    expect((await service.view('gog', '1207'))!.notice).toBeUndefined();
  });

  it('passes the last-run and prefix marks into the switch', async () => {
    current = gogJob(NEW);
    await store.recordRun(A, { runner: NEW, order: 1100 });
    await store.recordPrefixTouched(A, 1100);
    await store.setUserLayer(A, { runner: OLD, confirmedDowngrade: true });
    await make().effectiveForLaunch(current);
    expect(switchRunner).toHaveBeenCalledWith(expect.anything(), OLD, { allowDowngrade: true, lastRunOrder: 1100, prefixTouchedOrder: 1100 }, undefined);
  });

  it('never downgrades for a recipe-chosen runner and tells the panel', async () => {
    current = gogJob(NEW);
    await store.putRecipeLayer(A, { source: { kind: 'recipe', recipeId: 'r', journalKey: 'k' }, runner: OLD });
    switchRunner.mockRejectedValueOnce(new RunnerDowngradeError('New 11'));
    const service = make();
    const effective = await service.effectiveForLaunch(current);
    expect(switchRunner).toHaveBeenCalledWith(expect.anything(), OLD, expect.objectContaining({ allowDowngrade: false }), undefined);
    expect(effective!.runner).toBeNull();
    expect((await service.view('gog', '1207'))!.notice).toBe('runner-downgrade-blocked');
  });

  it('does not treat a user runner without a confirmation as permission to downgrade', async () => {
    current = gogJob(NEW);
    await store.setUserLayer(A, { runner: OLD });
    switchRunner.mockRejectedValueOnce(new RunnerDowngradeError('New 11'));
    await make().effectiveForLaunch(current);
    expect(switchRunner).toHaveBeenCalledWith(expect.anything(), OLD, expect.objectContaining({ allowDowngrade: false }), undefined);
  });

  it('FAILS the launch when the chosen build cannot be prepared (no silent fallback), naming the build', async () => {
    await store.setUserLayer(A, { runner: NEW, toggles: { 'fsr4-upgrade': true } });
    switchRunner.mockRejectedValueOnce(new RunnerSwitchError('The Proton build could not be switched.'));
    const service = make();
    await expect(service.effectiveForLaunch(current)).rejects.toMatchObject({ name: 'LaunchBlockedError',
      message: "Couldn't prepare New 11. Check your connection and try again, or pick another Proton build in Launch settings." });
    expect((await store.peek(A)).profile!.prefixTouchedOrder).toBeUndefined();
    expect(current.selection!.releaseId).toBe(OLD);
    expect((await service.view('gog', '1207'))!.notice).toBe('runner-unavailable');
    expect(service.takeLaunchNotice(A)).toBeUndefined();
  });

  it('treats an unknown runner id as unavailable without trying to switch', async () => {
    const file = path.join(dir, 'profiles.json');
    const { writeFile } = await import('node:fs/promises');
    await writeFile(file, JSON.stringify({ version: 1, profiles: { [A]: { installationId: A, layers: [{ source: { kind: 'user' }, runner: 'rel:ghost' }] } } }));
    const service = make();
    const effective = await service.effectiveForLaunch(current);
    expect(switchRunner).not.toHaveBeenCalled();
    expect(effective!.runner).toBeNull();
    expect((await service.view('gog', '1207'))!.notice).toBe('runner-unavailable');
  });

  it('a build that no longer exists falls back to the current build and launches, with a notice naming both', async () => {
    const { writeFile } = await import('node:fs/promises');
    await writeFile(path.join(dir, 'profiles.json'), JSON.stringify({ version: 1, profiles: { [A]: { installationId: A, layers: [{ source: { kind: 'user' }, runner: NATIVE }] } } }));
    const service = make();
    await service.effectiveForLaunch(current);
    expect(switchRunner).not.toHaveBeenCalled();
    // Native is in the table but is not a Proton build: its label is known, so the notice names it.
    expect(service.takeLaunchNotice(A)).toBe("Native isn't available; using Old 10.");
    expect(service.takeLaunchNotice(A)).toBeUndefined();
  });

  it('a recipe-named older build keeps the current one and says so on the launch', async () => {
    current = gogJob(NEW);
    await store.putRecipeLayer(A, { source: { kind: 'recipe', recipeId: 'r', journalKey: 'k' }, runner: OLD });
    switchRunner.mockRejectedValueOnce(new RunnerDowngradeError('New 11'));
    const service = make();
    await service.effectiveForLaunch(current);
    expect(service.takeLaunchNotice(A)).toBe('Kept New 11: Old 10 is older than a build this game already used.');
  });

  it('does not attempt a switch on a legacy layout', async () => {
    current = gogJob(OLD, { selection: { installationId: A, releaseId: OLD, layout: 'legacy' } });
    const file = path.join(dir, 'profiles.json');
    const { writeFile } = await import('node:fs/promises');
    await writeFile(file, JSON.stringify({ version: 1, profiles: { [A]: { installationId: A, layers: [{ source: { kind: 'user' }, runner: NEW }] } } }));
    const service = make();
    await service.effectiveForLaunch(current);
    expect(switchRunner).not.toHaveBeenCalled();
    expect((await service.view('gog', '1207'))!.notice).toBe('runner-unavailable');
  });

  it('rejects on a store failure (the launch fails open) and the next view says so', async () => {
    let fail = true;
    const flaky = { ...store, peek: vi.fn(async (id: string) => { if (fail) throw new Error('Could not read launch profiles.'); return store.peek(id); }) };
    const service = createLaunchProfileService({ store: flaky as never, registry, metadata, findJob: async () => current, refresh: () => current,
      isLaunched: () => false, switchRunner: switchRunner as never });
    await expect(service.effectiveForLaunch(current)).rejects.toThrow('Could not read');
    fail = false;
    expect((await service.view('gog', '1207'))!.notice).toBe('profile-unavailable');
    expect((await service.view('gog', '1207'))!.notice).toBeUndefined();
  });
});

describe('reset and fallback', () => {
  it('a reset falls back to the default build on the next launch (confirmed downgrade)', async () => {
    const service = make();
    await service.setUser('gog', '1207', { runner: NEW });
    await service.effectiveForLaunch(current);
    expect(current.selection!.releaseId).toBe(NEW);
    // Going back to the default is a downgrade: it needs the same confirmation.
    expect(await service.setUser('gog', '1207', null).catch(e => e)).toMatchObject({ code: 'downgrade' });
    const view = await service.setUser('gog', '1207', null, { allowDowngrade: true });
    expect(view.userLayer).toBeNull();
    await service.effectiveForLaunch(current);
    expect(switchRunner).toHaveBeenLastCalledWith(expect.anything(), OLD, expect.objectContaining({ allowDowngrade: true }), undefined);
    expect(current.selection!.releaseId).toBe(OLD);
    expect((await store.peek(A)).profile!.layers).toEqual([]);
  });

  it('a reset falls back to the recipe runner instead when a recipe names one', async () => {
    const service = make();
    await store.putRecipeLayer(A, { source: { kind: 'recipe', recipeId: 'r', journalKey: 'k' }, runner: NEW });
    await service.setUser('gog', '1207', { runner: OLD });
    await service.effectiveForLaunch(gogJob(NEW));
    await service.setUser('gog', '1207', null);
    current = gogJob(OLD);
    await service.effectiveForLaunch(current);
    expect(switchRunner).toHaveBeenLastCalledWith(expect.anything(), NEW, expect.objectContaining({ allowDowngrade: false }), undefined);
  });

  it('a confirmed reset keeps its confirmation across a later save, and the fallback then succeeds', async () => {
    const service = make();
    await service.setUser('gog', '1207', { runner: NEW });
    await service.effectiveForLaunch(current);
    await service.setUser('gog', '1207', null, { allowDowngrade: true });
    const view = await service.setUser('gog', '1207', { toggles: { mangohud: true } });
    expect(view.userLayer).toEqual({ toggles: { mangohud: true }, confirmedDowngrade: true });
    switchRunner.mockClear();
    const service2 = make();
    await service2.effectiveForLaunch(current);
    expect(switchRunner).toHaveBeenCalledWith(expect.anything(), OLD, expect.objectContaining({ allowDowngrade: true }), undefined);
    expect(current.selection!.releaseId).toBe(OLD);
    expect((await service2.view('gog', '1207'))!.notice).toBeUndefined();
    const profile = (await store.peek(A)).profile!;
    expect(profile.lastSwitchBy).toBeUndefined();
    expect(profile.layers[0]).toEqual({ source: { kind: 'user' }, toggles: { mangohud: true } });
  });

  it('an unconfirmed pending fallback asks on every runner-less save, and stops asking once it has happened', async () => {
    const service = make();
    await service.setUser('gog', '1207', { runner: NEW });
    await service.effectiveForLaunch(current);
    expect(await service.setUser('gog', '1207', { toggles: { mangohud: true } }).catch(e => e)).toMatchObject({ code: 'downgrade' });
    await service.setUser('gog', '1207', { toggles: { mangohud: true } }, { allowDowngrade: true });
    await service.effectiveForLaunch(current);
    expect(current.selection!.releaseId).toBe(OLD);
    const view = await service.setUser('gog', '1207', { toggles: { mangohud: true, 'dxvk-hud-fps': true } });
    expect(view.userLayer).toEqual({ toggles: { mangohud: true, 'dxvk-hud-fps': true } });
  });

  it('a reverted recipe runner leaves the install where it is: no prompt, no switch, no notice', async () => {
    const service = make();
    await store.putRecipeLayer(A, { source: { kind: 'recipe', recipeId: 'r', journalKey: 'k' }, runner: NEW });
    await service.effectiveForLaunch(current);
    expect(current.selection!.releaseId).toBe(NEW);
    expect((await store.peek(A)).profile!.lastSwitchBy).toBe('recipe');
    await store.removeRecipeLayer(A, 'k');
    const view = await service.setUser('gog', '1207', { toggles: { mangohud: true } });
    expect(view.userLayer).toEqual({ toggles: { mangohud: true } });
    switchRunner.mockClear();
    const effective = await service.effectiveForLaunch(current);
    expect(effective).toBeDefined();
    expect(switchRunner).not.toHaveBeenCalled();
    expect((await service.view('gog', '1207'))!.notice).toBeUndefined();
  });

  it('a save that does not change the runner never asks for or attaches a confirmation', async () => {
    const service = make();
    await service.setUser('gog', '1207', { runner: NEW });
    await service.effectiveForLaunch(current);
    const view = await service.setUser('gog', '1207', { runner: NEW, toggles: { mangohud: true } });
    expect(view.userLayer).toEqual({ runner: NEW, toggles: { mangohud: true } });
  });

  it('does not count the hidden confirmation layer as a layer at launch', async () => {
    await store.setUserLayer(A, { confirmedDowngrade: true });
    await store.recordRun(A, { runner: OLD, order: 1000 });
    expect(await make().effectiveForLaunch(current)).toBeUndefined();
  });

  it('reports a distinct notice when the switch is cancelled', async () => {
    await store.setUserLayer(A, { runner: NEW });
    const controller = new AbortController();
    controller.abort();
    switchRunner.mockRejectedValueOnce(new Error('aborted'));
    const service = make();
    await expect(service.effectiveForLaunch(current, controller.signal)).rejects.toMatchObject({ message: 'Switching Proton builds was cancelled.' });
    expect((await service.view('gog', '1207'))!.notice).toBe('runner-switch-cancelled');
  });

  it('never switches an install that no profile has ever switched', async () => {
    await store.recordRun(A, { runner: OLD, order: 1000 });
    current = gogJob(NEW);
    expect(await make().effectiveForLaunch(current)).toBeUndefined();
    expect(switchRunner).not.toHaveBeenCalled();
  });

  it('keeps a stored confirmation for the same runner when unrelated fields change', async () => {
    current = gogJob(NEW);
    const service = make();
    await service.setUser('gog', '1207', { runner: OLD }, { allowDowngrade: true });
    const view = await service.setUser('gog', '1207', { runner: OLD, toggles: { mangohud: true } });
    expect(view.userLayer).toEqual({ runner: OLD, toggles: { mangohud: true }, confirmedDowngrade: true });
  });

  it('does not consume the corrupt-reset notice when saving', async () => {
    const get = vi.fn().mockResolvedValue({ profile: null, notice: 'corrupt-reset' });
    const spy = { ...store, get };
    const service = createLaunchProfileService({ store: spy as never, registry, metadata, findJob: async () => current, refresh: () => current,
      isLaunched: () => false, switchRunner: switchRunner as never });
    await service.setUser('gog', '1207', { toggles: { mangohud: true } });
    expect(get).not.toHaveBeenCalled();
  });

  it('reports a distinct notice when the switch is refused because the game is running', async () => {
    await store.setUserLayer(A, { runner: NEW });
    switchRunner.mockRejectedValueOnce(new RunnerSwitchError('This installation is in use.'));
    const service = make();
    await expect(service.effectiveForLaunch(current)).rejects.toMatchObject({ message: "The Proton build can't change while the game is running." });
    expect((await service.view('gog', '1207'))!.notice).toBe('runner-busy');
  });

  it('passes the launch signal to the switch', async () => {
    await store.setUserLayer(A, { runner: NEW });
    const signal = new AbortController().signal;
    await make().effectiveForLaunch(current, signal);
    expect(switchRunner.mock.calls[0]![3]).toBe(signal);
  });
});

describe('launch-time extras', () => {
  it('always heals an interrupted switch at launch, even with no profile and nothing to switch', async () => {
    const reconcile = vi.fn(async () => undefined);
    const service = createLaunchProfileService({ store, registry, metadata, findJob: async () => current, refresh: () => current,
      isLaunched: () => false, switchRunner: switchRunner as never, reconcile });
    expect(await service.effectiveForLaunch(current)).toBeUndefined();
    expect(reconcile).toHaveBeenCalledTimes(1);
    expect(switchRunner).not.toHaveBeenCalled();
    // A native or legacy install has nothing to heal.
    current = gogJob(OLD, { selection: { installationId: A, releaseId: OLD, layout: 'legacy' } });
    await service.effectiveForLaunch(current);
    expect(reconcile).toHaveBeenCalledTimes(1);
  });

  it('a failing reconcile never stops the launch', async () => {
    const service = createLaunchProfileService({ store, registry, metadata, findJob: async () => current, refresh: () => current,
      isLaunched: () => false, switchRunner: switchRunner as never, reconcile: async () => { throw new Error('in use'); } });
    await expect(service.effectiveForLaunch(current)).resolves.toBeUndefined();
  });

  it('mentions a reset settings file once per session at launch without consuming the panel notice', async () => {
    const { writeFile } = await import('node:fs/promises');
    await writeFile(path.join(dir, 'profiles.json'), '{ not json');
    const fresh = createLaunchProfileStore(path.join(dir, 'profiles.json'));
    const service = createLaunchProfileService({ store: fresh, registry, metadata, findJob: async () => current, refresh: () => current,
      isLaunched: () => false, switchRunner: switchRunner as never });
    await service.effectiveForLaunch(current);
    expect(service.takeLaunchNotice(A)).toBe('Your launch settings file was damaged and has been reset.');
    await service.effectiveForLaunch(current);
    expect(service.takeLaunchNotice(A)).toBeUndefined();
    // The panel is still the consumer of its own notice.
    expect((await service.view('gog', '1207'))!.notice).toBe('corrupt-reset');
    expect((await service.view('gog', '1207'))!.notice).toBeUndefined();
  });
});

describe('pendingRunner', () => {
  it('names the build the next Play switches to, only when it differs from the installed one', async () => {
    const service = make();
    expect((await service.view('gog', '1207'))!.pendingRunner).toBeUndefined();
    const picked = await service.setUser('gog', '1207', { runner: NEW });
    expect(picked.pendingRunner).toBe(NEW);
    expect(picked.runners.find(r => r.id === NEW)!.downloadBytes).toBe(450_000_000);
    await service.effectiveForLaunch(current);
    expect((await service.view('gog', '1207'))!.pendingRunner).toBeUndefined();
  });

  it('pinning the installed build cancels a pending switch without a downgrade prompt, and the next launch switches nothing', async () => {
    current = gogJob(NEW);
    await store.recordRun(A, { runner: NEW, order: 1100 });
    const service = make();
    const picked = await service.setUser('gog', '1207', { runner: OLD }, { allowDowngrade: true });
    expect(picked.pendingRunner).toBe(OLD);
    const cancelled = await service.setUser('gog', '1207', { runner: NEW });
    expect(cancelled.pendingRunner).toBeUndefined();
    await service.effectiveForLaunch(current);
    expect(switchRunner).not.toHaveBeenCalled();
  });

  it('shows the default build as pending after the user clears a switched choice', async () => {
    const service = make();
    await service.setUser('gog', '1207', { runner: NEW });
    await service.effectiveForLaunch(current);
    const reset = await service.setUser('gog', '1207', null, { allowDowngrade: true });
    expect(reset.pendingRunner).toBe(OLD);
  });

  it('is absent for an installation that cannot choose a runner', async () => {
    current = gogJob(OLD, { selection: { installationId: A, releaseId: OLD, layout: 'legacy' } });
    expect((await make().view('gog', '1207'))!.pendingRunner).toBeUndefined();
  });
});

describe('recordRun', () => {
  it('stores lastRunBy for the runner the job is on', async () => {
    current = gogJob(NEW);
    await make().recordRun(current);
    expect((await store.peek(A)).profile!.lastRunBy).toMatchObject({ runner: NEW, order: 1100 });
  });

  it('records the refreshed runner after a switch', async () => {
    await store.setUserLayer(A, { runner: NEW });
    const service = make();
    await service.effectiveForLaunch(current);
    await service.recordRun(gogJob(OLD));
    expect((await store.peek(A)).profile!.lastRunBy).toMatchObject({ runner: NEW });
  });
});
