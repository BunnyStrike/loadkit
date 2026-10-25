// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest';
import { mkdtemp, mkdir, realpath, writeFile, readFile, rm, rename, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { ModRelease, ModsCatalogStatus, SteamTileResult } from '../../shared/mods';
import { inspectModInstallation } from './installation';
import { createModService } from './service';
import { discoverModInstallations } from './discovery';
import { THEY_HUNGER } from './__fixtures__/they-hunger';
import { FAKE_MOD, FAKE_MOD_FILES } from './__fixtures__/fake-mod';
import { digest } from '../apply/mod-files';
import { ModLedger } from '../apply/mod-ledger';
import { createModsCatalog } from './catalog';
import { createModsCacheStore } from './catalog-store';
import { DOWNLOAD_REFUSAL, ModDownloadError } from './download';
import type { ModRouteStatus } from './launch';
// Recovery here always undoes an interrupted change. `carryThrough` stands in for one that finishes it, which the
// service must treat like any other install.
const recovery = vi.hoisted(() => ({ carryThrough: false }));
vi.mock('../apply/mod-transaction', async (importOriginal) => {
  const real = await importOriginal<typeof import('../apply/mod-transaction')>();
  return {
    ...real,
    recoverModTransaction: async (...args: Parameters<typeof real.recoverModTransaction>) => {
      if (!recovery.carryThrough) return real.recoverModTransaction(...args);
      const ledger = args[1];
      const { intent } = await ledger.read();
      await ledger.save({ receipt: intent!.next, intent: null });
    },
  };
});
const roots: string[] = [];
afterEach(async () => {
  for (const p of roots.splice(0)) await rm(p, { recursive: true, force: true });
});
const HUNGER_FILES = { 'Hunger/a': 'mod' };
const filesOf = (release: ModRelease): Record<string, string> => (release.root === 'Hunger' ? HUNGER_FILES : FAKE_MOD_FILES);
async function fixture(extra: Partial<Parameters<typeof createModService>[0]> = {}, releases: ModRelease[] = [THEY_HUNGER]) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'mod-service-')));
  roots.push(root);
  const game = join(root, 'steamapps/common/Half Life');
  await mkdir(game, { recursive: true });
  await writeFile(
    join(root, 'steamapps/appmanifest_70.acf'),
    '"AppState" { "appid" "70" "installdir" "Half Life" }',
  );
  const install = await inspectModInstallation({
    store: 'steam',
    appId: '70',
    name: 'Half-Life',
    installDir: game,
    libraryPath: root,
  });
  let supported = true,
    tested: Extract<ModRouteStatus, { supported: true }>['tested'] = { tested: true, evidenceId: 'fixture-only' },
    time = 0,
    listed = releases;
  const stage = async (release: ModRelease, files = filesOf(release), token = 'stage') => {
    const dir = await mkdtemp(join(root, 'stage-'));
    for (const [path, bytes] of Object.entries(files)) {
      await mkdir(dirname(join(dir, path)), { recursive: true });
      await writeFile(join(dir, path), bytes);
    }
    return {
      token,
      release,
      stagingRoot: dir,
      files: Object.entries(files).map(([path, bytes]) => ({ path, size: Buffer.byteLength(bytes), sha256: digest(Buffer.from(bytes)) })),
    };
  };
  const pickArchive = vi.fn(async (release: ModRelease) => stage(release));
  const launch = vi.fn<(...args: unknown[]) => Promise<{ ok: boolean }>>(async () => ({ ok: true }));
  const route = vi.fn<(...args: [unknown, ModRelease]) => Promise<ModRouteStatus>>(
    async () =>
      supported
        ? {
            supported: true,
            tested,
            engineSha256: 'f'.repeat(64),
            kind: 'windows-goldsrc',
          }
        : { supported: false, reason: 'Unverified' },
  );
  const catalog = {
    current: vi.fn(async () => listed),
    status: vi.fn(async (): Promise<ModsCatalogStatus> => ({ failing: false })),
    reset: vi.fn(async () => {}),
    refresh: vi.fn(async () => {}),
  };
  const api = createModService({
    storage: join(root, 'ledger'),
    catalog,
    scan: async () => [install],
    pickArchive,
    route,
    activity: async () => 'idle',
    launch,
    otherOwned: async () => new Set(),
    openSource: async () => {},
    chooseSteamRoot: async () => false,
    now: () => time,
    ...extra,
  });
  const ledger = (modId: string) => new ModLedger(join(root, 'ledger'), install.id, modId);
  return {
    root,
    game,
    install,
    api,
    pickArchive,
    launch,
    route,
    catalog,
    stage,
    ledger,
    list: () => api.list('steam:70'),
    setCatalog: (next: ModRelease[]) => {
      listed = next;
    },
    unsupported: () => {
      supported = false;
    },
    setTested: (next: typeof tested) => {
      tested = next;
    },
    expire: () => {
      time += 600001;
    },
  };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;
async function installMod(f: Fixture, modId: string, source?: 'download' | 'file') {
  const p = await f.api.prepare(f.install.id, modId, 'install', source);
  expect(p).toMatchObject({ token: expect.any(String) });
  const result = await f.api.commit((p as { token: string }).token);
  expect(result.ok).toBe(true);
}
const preview = async (promise: ReturnType<Fixture['api']['prepare']>) => {
  const value = await promise;
  if (!value || 'ok' in value) throw new Error('Expected a preview');
  return value;
};
it('keeps safe removal available after a game update invalidates launch qualification', async () => {
  const f = await fixture();
  const p = await preview(f.api.prepare(f.install.id, 'they-hunger', 'install'));
  expect(p.add).toBe(1);
  expect((await f.api.commit(p.token)).ok).toBe(true);
  f.unsupported();
  const [view] = await f.list();
  expect(view.canRemove).toBe(true);
  expect(view.canImport).toBe(false);
  expect(view.canLaunch).toBe(false);
  const remove = await preview(f.api.prepare(f.install.id, 'they-hunger', 'remove'));
  expect((await f.api.commit(remove.token)).state).toBe('removed');
});
it('refuses unsupported installs before opening a picker and rejects unknown IDs', async () => {
  const f = await fixture();
  f.unsupported();
  await expect(f.api.prepare(f.install.id, 'they-hunger', 'install')).rejects.toThrow('Unverified');
  expect(f.pickArchive).not.toHaveBeenCalled();
  await expect(f.api.prepare('b'.repeat(64), 'they-hunger', 'install')).rejects.toThrow();
});
it('rejects a mod that is neither in the catalog nor installed, for every action, and creates nothing for it', async () => {
  const f = await fixture({ configureSteam: async () => {} });
  for (const run of [
    () => f.api.prepare(f.install.id, 'no-such-mod', 'install'),
    () => f.api.prepare(f.install.id, 'no-such-mod', 'remove'),
    () => f.api.launch(f.install.id, 'no-such-mod'),
    () => f.api.recover(f.install.id, 'no-such-mod'),
    () => f.api.configureSteam(f.install.id, 'no-such-mod'),
    () => f.api.openSource('no-such-mod'),
  ])
    await expect(run()).rejects.toThrow('Unknown mod');
  expect(f.pickArchive).not.toHaveBeenCalled();
  expect(await ModLedger.modIds(join(f.root, 'ledger'), f.install.id)).toEqual([]);
});
it('expires previews, rejects reuse, and rechecks file conflicts after preview', async () => {
  const f = await fixture();
  const expired = await preview(f.api.prepare(f.install.id, 'they-hunger', 'install'));
  f.expire();
  await expect(f.api.commit(expired.token)).rejects.toThrow(/expired/);
  const p = await preview(f.api.prepare(f.install.id, 'they-hunger', 'install'));
  await mkdir(join(f.game, 'Hunger'));
  await writeFile(join(f.game, 'Hunger/a'), 'mine');
  expect((await f.api.commit(p.token)).ok).toBe(false);
  expect(await readFile(join(f.game, 'Hunger/a'), 'utf8')).toBe('mine');
  await expect(f.api.commit(p.token)).rejects.toThrow(/already used/);
});
it('rejects replacement of the game folder between preview and commit', async () => {
  const f = await fixture();
  const p = await preview(f.api.prepare(f.install.id, 'they-hunger', 'install'));
  await rename(f.game, f.game + '-old');
  await mkdir(f.game);
  await expect(f.api.commit(p.token)).rejects.toThrow(/changed/);
});
it('prevents legacy recipes from writing while a managed mod is installed', async () => {
  const f = await fixture();
  await installMod(f, 'they-hunger');
  const action = vi.fn();
  await expect(f.api.withGameMutation(action)).rejects.toThrow(/Remove or recover/);
  expect(action).not.toHaveBeenCalled();
});
it('prevents legacy recipes while any one of several managed mods is installed', async () => {
  const f = await fixture({}, [THEY_HUNGER, FAKE_MOD]);
  const action = vi.fn(async () => 'ran');
  expect(await f.api.withGameMutation(action)).toBe('ran');
  await installMod(f, 'fake-mod');
  await expect(f.api.withGameMutation(action)).rejects.toThrow(/Remove or recover/);
  expect(action).toHaveBeenCalledOnce();
});

it('launches only verified installed bytes and refuses later edits', async () => {
  const f = await fixture();
  await installMod(f, 'they-hunger');
  expect((await f.api.launch(f.install.id, 'they-hunger')).ok).toBe(true);
  expect(f.launch).toHaveBeenCalledOnce();
  await writeFile(join(f.game, 'Hunger/a'), 'mine');
  await expect(f.api.launch(f.install.id, 'they-hunger')).rejects.toThrow(/changed/);
  expect(f.launch).toHaveBeenCalledOnce();
});

it('installs from the publisher download when offered, without opening a picker', async () => {
  const f0 = await fixture();
  const downloadArchive = vi.fn(async (release: ModRelease) => f0.stage(release, HUNGER_FILES, 'dl'));
  const f = await fixture({ downloadArchive });
  const [view] = await f.list();
  expect(view.canDownload).toBe(true);
  const p = await preview(f.api.prepare(f.install.id, 'they-hunger', 'install', 'download'));
  expect(downloadArchive).toHaveBeenCalledWith(expect.objectContaining({ modId: 'they-hunger' }));
  expect(f.pickArchive).not.toHaveBeenCalled();
  expect((await f.api.commit(p.token)).ok).toBe(true);
  expect(await readFile(join(f.game, 'Hunger/a'), 'utf8')).toBe('mod');
});
it('does not offer a download where none is configured, and refuses one', async () => {
  const f = await fixture();
  expect((await f.list())[0].canDownload).toBe(false);
  await expect(f.api.prepare(f.install.id, 'they-hunger', 'install', 'download')).rejects.toThrow(/not available/);
  await expect(f.api.prepare(f.install.id, 'they-hunger', 'install', 'web' as never)).rejects.toThrow(/Invalid mod source/);
});
it.each([
  ['a missing file (404)', new ModDownloadError(DOWNLOAD_REFUSAL, 'unavailable')],
  ['a file that is not the signed one (HTML, wrong size or wrong hash)', new ModDownloadError(DOWNLOAD_REFUSAL, 'changed')],
])('says plainly that nothing was installed when the download is %s', async (_label, failure) => {
  const downloadArchive = vi.fn(async () => {
    throw failure;
  });
  const f = await fixture({ downloadArchive });
  expect(await f.api.prepare(f.install.id, 'they-hunger', 'install', 'download')).toEqual({
    ok: false,
    state: 'conflict',
    reason: "The download changed or isn't available. Loadkit didn't install anything.",
  });
  await expect(access(join(f.game, 'Hunger'))).rejects.toThrow();
  expect(await ModLedger.modIds(join(f.root, 'ledger'), f.install.id)).toEqual([]);
  expect(f.pickArchive).not.toHaveBeenCalled();
});
it('lets a canceled or failed download surface as itself, not as a refusal', async () => {
  const f = await fixture({ downloadArchive: vi.fn(async () => { throw new ModDownloadError('Download canceled.', 'canceled'); }) });
  await expect(f.api.prepare(f.install.id, 'they-hunger', 'install', 'download')).rejects.toThrow('Download canceled.');
});
it('shows outstanding Steam setup on an unready route and passes configuration through', async () => {
  const setup = { steps: [{ id: 'proton' as const, done: false, label: 'Choose Proton' }], canConfigure: true, steamRunning: false };
  const configureSteam = vi.fn(async (...args: unknown[]): Promise<{ restarting: boolean; needsRestart?: boolean } | void> => { void args; });
  const f = await fixture({ setup: async () => setup, configureSteam });
  f.unsupported();
  const [view] = await f.list();
  expect(view.setup).toEqual(setup);
  expect(await f.api.configureSteam(f.install.id, 'they-hunger')).toEqual({ ok: true });
  expect(configureSteam).toHaveBeenCalledWith(expect.objectContaining({ id: f.install.id }), expect.objectContaining({ modId: 'they-hunger' }), false);
  configureSteam.mockRejectedValueOnce(new Error('Close Steam first'));
  expect(await f.api.configureSteam(f.install.id, 'they-hunger')).toEqual({ ok: false, reason: 'Close Steam first' });
  configureSteam.mockResolvedValueOnce({ restarting: true });
  expect(await f.api.configureSteam(f.install.id, 'they-hunger', true)).toEqual({ ok: true, restarting: true });
  expect(configureSteam).toHaveBeenLastCalledWith(expect.anything(), expect.anything(), true);
  configureSteam.mockResolvedValueOnce({ restarting: false, needsRestart: true });
  expect(await f.api.configureSteam(f.install.id, 'they-hunger')).toEqual({ ok: false, needsRestart: true, reason: 'Steam will restart for a few seconds to finish this.' });
  expect(configureSteam).toHaveBeenLastCalledWith(expect.anything(), expect.anything(), false); // consent is never assumed
});
it('puts Steam’s setting back only when the last mod is removed, and says so when that restarts Steam or fails', async () => {
  const afterLastModRemoved = vi.fn<(i: unknown, allow: boolean) => Promise<{ restarting: boolean; needsRestart?: boolean } | void>>(async () => undefined);
  const f = await fixture({ afterLastModRemoved }, [THEY_HUNGER, FAKE_MOD]);
  await installMod(f, 'they-hunger');
  await installMod(f, 'fake-mod');
  const first = await preview(f.api.prepare(f.install.id, 'they-hunger', 'remove'));
  expect(await f.api.commit(first.token)).toEqual({ ok: true, state: 'removed' });
  expect(afterLastModRemoved).not.toHaveBeenCalled(); // another mod still needs it
  afterLastModRemoved.mockResolvedValueOnce({ restarting: true });
  const last = await preview(f.api.prepare(f.install.id, 'fake-mod', 'remove'));
  expect(await f.api.commit(last.token, true)).toEqual({ ok: true, state: 'removed', restarting: true });
  expect(afterLastModRemoved).toHaveBeenCalledWith(expect.anything(), true, 'fake-mod'); // told whose removal it is, so the mod's tile goes in the same batch
  await installMod(f, 'fake-mod');
  afterLastModRemoved.mockRejectedValueOnce(new Error('Loadkit could not find the steam command.'));
  const again = await preview(f.api.prepare(f.install.id, 'fake-mod', 'remove'));
  expect(await f.api.commit(again.token)).toMatchObject({ ok: true, state: 'removed', notice: expect.stringContaining('steam command') });
  await installMod(f, 'fake-mod');
  afterLastModRemoved.mockResolvedValueOnce({ restarting: false, needsRestart: true });
  const raced = await preview(f.api.prepare(f.install.id, 'fake-mod', 'remove'));
  expect(await f.api.commit(raced.token)).toMatchObject({ ok: true, state: 'removed', notice: expect.stringContaining('still set to use Proton') });
});
it('asks before a removal restarts Steam, and removes nothing until the person has agreed', async () => {
  const restoreWouldRestartSteam = vi.fn(async () => true);
  const afterLastModRemoved = vi.fn(async () => ({ restarting: true }));
  const f = await fixture({ restoreWouldRestartSteam, afterLastModRemoved }, [THEY_HUNGER, FAKE_MOD]);
  await installMod(f, 'they-hunger');
  await installMod(f, 'fake-mod');
  const notLast = await preview(f.api.prepare(f.install.id, 'they-hunger', 'remove'));
  expect(notLast.restartsSteam).toBeFalsy(); // another mod still needs the setting
  await f.api.cancel(notLast.token);
  await f.api.commit((await preview(f.api.prepare(f.install.id, 'they-hunger', 'remove'))).token);
  const last = await preview(f.api.prepare(f.install.id, 'fake-mod', 'remove'));
  expect(last.restartsSteam).toBe(true);
  // A stale or hostile caller that did not agree: told to ask, nothing removed or queued, the preview still usable.
  expect(await f.api.commit(last.token)).toEqual({ ok: false, state: 'conflict', needsRestart: true, reason: 'Steam will restart for a few seconds to finish this.' });
  expect(afterLastModRemoved).not.toHaveBeenCalled();
  expect((await f.list()).find((v) => v.modId === 'fake-mod')?.status).toBe('installed');
  expect(await f.api.commit(last.token, true)).toEqual({ ok: true, state: 'removed', restarting: true });
  expect(afterLastModRemoved).toHaveBeenCalledWith(expect.anything(), true, 'fake-mod');
});
it('does not ask when Steam is closed (the restore is made in place), and never for an install or update', async () => {
  const restoreWouldRestartSteam = vi.fn(async () => false);
  const f = await fixture({ restoreWouldRestartSteam }, [THEY_HUNGER]);
  const install = await preview(f.api.prepare(f.install.id, 'they-hunger', 'install'));
  expect(install.restartsSteam).toBeFalsy();
  await f.api.commit(install.token);
  const remove = await preview(f.api.prepare(f.install.id, 'they-hunger', 'remove'));
  expect(remove.restartsSteam).toBeFalsy();
  expect(await f.api.commit(remove.token)).toEqual({ ok: true, state: 'removed' });
});
it('hands the Steam change outcome to the window once and lets it be dismissed', async () => {
  const dismiss = vi.fn(async () => {});
  const f = await fixture({ steamChange: { result: async () => ({ ok: true }), dismiss } });
  expect(await f.api.steamChangeResult()).toEqual({ ok: true });
  await f.api.dismissSteamChangeResult();
  expect(dismiss).toHaveBeenCalledOnce();
  expect(await (await fixture()).api.steamChangeResult()).toBeNull();
});
it('hides setup once every step is done or the route is ready', async () => {
  const done = { steps: [{ id: 'proton' as const, done: true, label: 'x' }], canConfigure: false, steamRunning: true };
  const f = await fixture({ setup: async () => done });
  f.unsupported();
  expect((await f.list())[0].setup).toBeUndefined();
});
it('lets Play retry after a Steam handoff that never started, but keeps file changes blocked', async () => {
  let activity: 'idle' | 'running' | 'unknown' = 'idle';
  let processes: 'idle' | 'running' | 'unknown' = 'idle';
  const f = await fixture({ activity: async () => activity, processActivity: async () => processes });
  await installMod(f, 'they-hunger');
  activity = 'unknown'; // remembered handoff from a launch canceled at a Steam prompt
  expect(await f.api.launch(f.install.id, 'they-hunger')).toEqual({ ok: true });
  expect(f.launch).toHaveBeenCalledOnce();
  await expect(f.api.prepare(f.install.id, 'they-hunger', 'remove')).rejects.toThrow(/Cannot confirm/);
  processes = 'unknown';
  expect((await f.api.launch(f.install.id, 'they-hunger')).ok).toBe(false);
  activity = 'running';
  expect(await f.api.launch(f.install.id, 'they-hunger')).toMatchObject({ ok: false, reason: expect.stringMatching(/already running/) });
  expect(f.launch).toHaveBeenCalledOnce();
});

it('remembers display state before Play and restores it once Half-Life is idle', async () => {
  const beforeLaunch = vi.fn(async () => {}), afterExit = vi.fn(async () => {});
  let activity: 'idle' | 'running' = 'idle';
  const f = await fixture({ beforeLaunch, afterExit, activity: async () => activity });
  await installMod(f, 'they-hunger');
  await f.api.launch(f.install.id, 'they-hunger');
  expect(beforeLaunch).toHaveBeenCalledOnce();
  expect(beforeLaunch).toHaveBeenCalledWith(expect.anything(), expect.anything(), expect.objectContaining({ modId: 'they-hunger' }));
  expect(beforeLaunch.mock.invocationCallOrder[0]).toBeLessThan(f.launch.mock.invocationCallOrder[0]);
  activity = 'running';
  afterExit.mockClear();
  await f.list();
  expect(afterExit).not.toHaveBeenCalled();
  activity = 'idle';
  await f.list();
  expect(afterExit).toHaveBeenCalledOnce();
  await f.api.withBaseLaunch(f.install, async () => 'played');
  expect(afterExit).toHaveBeenCalledTimes(2);
});

// --- any mod from the catalog ---------------------------------------------------------------------------

it('lists every catalogued mod for the installation, with its own title, input and listed state', async () => {
  const f = await fixture({}, [THEY_HUNGER, FAKE_MOD]);
  const views = await f.list();
  expect(views.map((v) => [v.modId, v.title, v.input, v.status, v.catalogState])).toEqual([
    ['they-hunger', 'They Hunger', 'keyboard-mouse', 'absent', 'listed'],
    ['fake-mod', 'Fake Mod', 'gamepad', 'absent', 'listed'],
  ]);
  expect(await f.api.list('steam:999')).toEqual([]);
});
it('installs, launches, updates and removes two mods side by side, each in its own folder', async () => {
  const f = await fixture({}, [THEY_HUNGER, FAKE_MOD]);
  await installMod(f, 'they-hunger');
  await installMod(f, 'fake-mod');
  expect(await readFile(join(f.game, 'fakemod/cl_dlls/client.dll'), 'utf8')).toBe('client-dll-bytes');
  expect((await f.list()).map((v) => [v.modId, v.status, v.canLaunch, v.canRemove])).toEqual([
    ['they-hunger', 'installed', true, true],
    ['fake-mod', 'installed', true, true],
  ]);
  expect((await f.api.launch(f.install.id, 'fake-mod')).ok).toBe(true);
  expect(f.launch).toHaveBeenLastCalledWith(expect.anything(), expect.anything(), expect.objectContaining({ modId: 'fake-mod', launchArgs: ['-console'] }));
  // Update only the second mod.
  const v2: ModRelease = { ...FAKE_MOD, releaseId: 'fake-mod-2' };
  f.setCatalog([THEY_HUNGER, v2]);
  f.pickArchive.mockImplementationOnce(async (release) => f.stage(release, { ...FAKE_MOD_FILES, 'fakemod/cl_dlls/client.dll': 'client-v2' }));
  const update = await preview(f.api.prepare(f.install.id, 'fake-mod', 'update'));
  expect(update.replace).toBe(1);
  expect((await f.api.commit(update.token)).ok).toBe(true);
  expect(await readFile(join(f.game, 'fakemod/cl_dlls/client.dll'), 'utf8')).toBe('client-v2');
  expect(await readFile(join(f.game, 'Hunger/a'), 'utf8')).toBe('mod');
  // Remove the first; the second stays.
  const remove = await preview(f.api.prepare(f.install.id, 'they-hunger', 'remove'));
  expect((await f.api.commit(remove.token)).state).toBe('removed');
  await expect(access(join(f.game, 'Hunger'))).rejects.toThrow();
  expect((await f.list()).map((v) => [v.modId, v.status])).toEqual([['they-hunger', 'absent'], ['fake-mod', 'installed']]);
});
it('recovers an interrupted change for the mod it belongs to and leaves the other mod alone', async () => {
  const f = await fixture({}, [THEY_HUNGER, FAKE_MOD]);
  await installMod(f, 'they-hunger');
  const l = f.ledger('fake-mod');
  // Simulate power loss mid-install: the intent was saved and one file written.
  const { prepareModTransaction, commitModTransaction } = await import('../apply/mod-transaction');
  const staged = await f.stage(FAKE_MOD);
  const intent = await prepareModTransaction(f.install, l, staged);
  await expect(commitModTransaction(f.install, l, intent, async () => { throw new Error('power loss'); })).rejects.toThrow('power loss');
  const views = await f.list();
  expect(views.find((v) => v.modId === 'fake-mod')).toMatchObject({ status: 'recovery-needed', canRecover: true });
  expect(views.find((v) => v.modId === 'they-hunger')).toMatchObject({ status: 'installed', canLaunch: true });
  await expect(f.api.launch(f.install.id, 'fake-mod')).rejects.toThrow(/recovery/);
  expect(await f.api.recover(f.install.id, 'fake-mod')).toEqual({ ok: true, state: 'removed' });
  expect((await f.list()).find((v) => v.modId === 'fake-mod')?.status).toBe('absent');
  await expect(f.api.withBaseLaunch(f.install, async () => 'played')).resolves.toBe('played');
});
it('asks for Repair, and refuses to play, when a file that is not the game\'s own changes; config and saves are free to change', async () => {
  const f = await fixture({}, [FAKE_MOD]);
  await installMod(f, 'fake-mod');
  await writeFile(join(f.game, 'fakemod/config.cfg'), 'sensitivity 9\n');
  await mkdir(join(f.game, 'fakemod/SAVE'), { recursive: true });
  await writeFile(join(f.game, 'fakemod/SAVE/x'), 'my save');
  expect((await f.list())[0]).toMatchObject({ status: 'installed', canLaunch: true, canRemove: true });
  expect((await f.api.launch(f.install.id, 'fake-mod')).ok).toBe(true);
  await writeFile(join(f.game, 'fakemod/cl_dlls/client.dll'), 'patched');
  expect((await f.list())[0]).toMatchObject({ status: 'recovery-needed', canLaunch: false, reason: expect.stringMatching(/changed: fakemod\/cl_dlls\/client\.dll/) });
  await expect(f.api.launch(f.install.id, 'fake-mod')).rejects.toThrow(/changed/);
  await rm(join(f.game, 'fakemod/cl_dlls/client.dll'));
  expect((await f.list())[0]).toMatchObject({ status: 'recovery-needed', reason: expect.stringMatching(/missing: fakemod\/cl_dlls\/client\.dll/) });
  expect(f.launch).toHaveBeenCalledOnce();
});
it('keeps the game\'s config and saves through update and remove at the service level', async () => {
  const f = await fixture({}, [FAKE_MOD]);
  await installMod(f, 'fake-mod');
  await writeFile(join(f.game, 'fakemod/config.cfg'), 'mine\n');
  await mkdir(join(f.game, 'fakemod/SAVE'));
  await writeFile(join(f.game, 'fakemod/SAVE/x'), 'save');
  f.setCatalog([{ ...FAKE_MOD, releaseId: 'fake-mod-2' }]);
  f.pickArchive.mockImplementationOnce(async (release) => f.stage(release, { ...FAKE_MOD_FILES, 'fakemod/config.cfg': 'default v2\n' }));
  const update = await preview(f.api.prepare(f.install.id, 'fake-mod', 'update'));
  expect(update.paths).not.toContain('fakemod/config.cfg');
  await f.api.commit(update.token);
  const remove = await preview(f.api.prepare(f.install.id, 'fake-mod', 'remove'));
  expect(remove.paths).not.toContain('fakemod/config.cfg');
  await f.api.commit(remove.token);
  expect(await readFile(join(f.game, 'fakemod/config.cfg'), 'utf8')).toBe('mine\n');
  expect(await readFile(join(f.game, 'fakemod/SAVE/x'), 'utf8')).toBe('save');
});
it('They Hunger: what the game writes (config.cfg, SAVE/, custom.hpk) keeps Play, survives remove and is kept by a reinstall', async () => {
  const f = await fixture({}, [THEY_HUNGER]);
  // The archive's own default config is one of them too.
  f.pickArchive.mockImplementation(async (release) => f.stage(release, { ...HUNGER_FILES, 'Hunger/config.cfg': 'default\n' }));
  await installMod(f, 'they-hunger');
  await writeFile(join(f.game, 'Hunger/config.cfg'), 'sensitivity 9\n');
  await mkdir(join(f.game, 'Hunger/SAVE'));
  await writeFile(join(f.game, 'Hunger/SAVE/x.sav'), 'my save');
  await writeFile(join(f.game, 'Hunger/custom.hpk'), 'my spray');
  expect((await f.list())[0]).toMatchObject({ status: 'installed', canLaunch: true, canRemove: true });
  const remove = await preview(f.api.prepare(f.install.id, 'they-hunger', 'remove'));
  expect(remove.paths).toEqual(['Hunger/a']);
  expect((await f.api.commit(remove.token)).state).toBe('removed');
  const kept = async () => [
    await readFile(join(f.game, 'Hunger/config.cfg'), 'utf8'), await readFile(join(f.game, 'Hunger/SAVE/x.sav'), 'utf8'), await readFile(join(f.game, 'Hunger/custom.hpk'), 'utf8'),
  ];
  expect(await kept()).toEqual(['sensitivity 9\n', 'my save', 'my spray']);
  expect((await f.list())[0]).toMatchObject({ status: 'absent', canImport: true });
  await installMod(f, 'they-hunger');
  expect(await kept()).toEqual(['sensitivity 9\n', 'my save', 'my spray']);
  expect((await f.list())[0]).toMatchObject({ status: 'installed', canLaunch: true });
});
it('treats a folder that only holds what a removed copy left for the game as free, and any other folder as not Loadkit\'s', async () => {
  const f = await fixture({}, [FAKE_MOD]);
  await mkdir(join(f.game, 'fakemod'));
  await writeFile(join(f.game, 'fakemod/config.cfg'), 'left behind');
  expect((await f.list())[0]).toMatchObject({ status: 'absent', canImport: true });
  await writeFile(join(f.game, 'fakemod/other.dll'), 'someone else');
  expect((await f.list())[0]).toMatchObject({ status: 'external', canImport: false, reason: expect.stringMatching(/existing fakemod folder/i) });
});
it('says a newer catalog version needs an update before it can be played', async () => {
  const f = await fixture({}, [FAKE_MOD]);
  await installMod(f, 'fake-mod');
  f.setCatalog([{ ...FAKE_MOD, releaseId: 'fake-mod-2' }]);
  expect((await f.list())[0]).toMatchObject({ status: 'installed', canLaunch: false, canImport: true, reason: expect.stringMatching(/newer version of Fake Mod/) });
  expect(await f.api.launch(f.install.id, 'fake-mod')).toEqual({ ok: false, reason: 'Update Fake Mod before playing.' });
});

// --- a mod the catalog no longer lists ------------------------------------------------------------------

it('still lists, plays and removes an installed mod the catalog no longer lists', async () => {
  const f = await fixture({}, [THEY_HUNGER, FAKE_MOD]);
  await installMod(f, 'they-hunger');
  await installMod(f, 'fake-mod');
  f.setCatalog([THEY_HUNGER]); // fake-mod withdrawn
  const views = await f.list();
  expect(views.map((v) => [v.modId, v.catalogState])).toEqual([['they-hunger', 'listed'], ['fake-mod', 'withdrawn']]);
  expect(views[1]).toMatchObject({
    title: 'Fake Mod', input: 'gamepad', status: 'installed', canLaunch: true, canRemove: true, canImport: false, canDownload: false,
    reason: 'No longer in the catalog. You can still play or remove it.',
  });
  // Play uses what the receipt remembers of the release.
  expect((await f.api.launch(f.install.id, 'fake-mod')).ok).toBe(true);
  expect(f.launch).toHaveBeenLastCalledWith(expect.anything(), expect.anything(), expect.objectContaining({
    modId: 'fake-mod', root: 'fakemod', launchArgs: ['-console'], display: { aspect: '16:10', maxHeight: 900, restoreAfterExit: false },
  }));
  expect(f.route).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ modId: 'fake-mod', archive: expect.objectContaining({ sha256: FAKE_MOD.archive.sha256 }) }));
  // The game's own files stay free to change even with no catalog to say which they are.
  await writeFile(join(f.game, 'fakemod/config.cfg'), 'mine\n');
  expect((await f.list())[1]).toMatchObject({ status: 'installed', canLaunch: true });
  // It cannot be installed or updated, only removed.
  await expect(f.api.prepare(f.install.id, 'fake-mod', 'update')).rejects.toThrow(/no longer in the catalog/);
  const remove = await preview(f.api.prepare(f.install.id, 'fake-mod', 'remove'));
  expect((await f.api.commit(remove.token)).state).toBe('removed');
  expect(await readFile(join(f.game, 'fakemod/config.cfg'), 'utf8')).toBe('mine\n');
  expect((await f.list()).map((v) => v.modId)).toEqual(['they-hunger']); // once removed, nothing is left to list
});
it('says why when an installed mod that left the catalog cannot be played on this setup', async () => {
  const f = await fixture({}, [FAKE_MOD, THEY_HUNGER]);
  await installMod(f, 'fake-mod');
  f.setCatalog([THEY_HUNGER]); // a catalog that was read, and no longer lists it
  f.unsupported();
  expect((await f.list()).find((v) => v.modId === 'fake-mod')).toMatchObject({ catalogState: 'withdrawn', canLaunch: false, canRemove: true, reason: 'No longer in the catalog. You can still play or remove it. Unverified' });
});
it('with no mods catalog at all, a They Hunger installed by Loadkit 0.1.57 still lists, plays and removes from its receipt', async () => {
  const f = await fixture({}, [THEY_HUNGER]);
  await installMod(f, 'they-hunger');
  // Put the history back the way 0.1.57 wrote it: a version 1 receipt that holds no details of the release.
  const ledger = f.ledger('they-hunger');
  const { receipt } = await ledger.read();
  const legacy: Record<string, unknown> = { ...receipt, schemaVersion: 1 };
  delete legacy.folder;
  delete legacy.snapshot;
  await ledger.save({ receipt: legacy as never, intent: null });
  f.setCatalog([]);
  const [view] = await f.list();
  // Nothing is known about it right now, which is not the same as it having been withdrawn.
  expect(view).toMatchObject({ modId: 'they-hunger', title: 'They Hunger', input: 'keyboard-mouse', catalogState: 'unavailable', status: 'installed', canLaunch: true, canRemove: true, reason: "Mod details aren't available right now. You can still play or remove it." });
  expect((await f.api.launch(f.install.id, 'they-hunger')).ok).toBe(true);
  expect(f.route).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({
    modId: 'they-hunger', root: 'Hunger', launchArgs: [], tested: [expect.objectContaining({ evidenceId: 'steamos-proton11-hl15961492-2026-10-22' })],
    archive: expect.objectContaining({ sha256: THEY_HUNGER.archive.sha256 }),
    display: { aspect: '4:3', maxHeight: 1080, restoreAfterExit: true },
  }));
  const remove = await preview(f.api.prepare(f.install.id, 'they-hunger', 'remove'));
  expect((await f.api.commit(remove.token)).state).toBe('removed');
  await expect(access(join(f.game, 'Hunger'))).rejects.toThrow();
});
it('opens the source page of a mod from the catalog, or from the receipt once it has left', async () => {
  const openSource = vi.fn(async () => {});
  const f = await fixture({ openSource }, [FAKE_MOD]);
  await f.api.openSource('fake-mod');
  expect(openSource).toHaveBeenLastCalledWith('https://example.com/fake-mod/');
  await installMod(f, 'fake-mod');
  f.setCatalog([]);
  await f.api.openSource('fake-mod');
  expect(openSource).toHaveBeenCalledTimes(2);
  expect(openSource).toHaveBeenLastCalledWith('https://example.com/fake-mod/');
});
it('reports and resets the mods catalog through the same service', async () => {
  const f = await fixture();
  f.catalog.status.mockResolvedValue({ failing: true, reason: 'unreadable', resettable: true });
  expect(await f.api.catalogStatus()).toEqual({ failing: true, reason: 'unreadable', resettable: true });
  await f.api.resetCatalog();
  expect(f.catalog.reset).toHaveBeenCalledOnce();
  expect(f.catalog.refresh).toHaveBeenCalledOnce();
  expect(f.catalog.reset.mock.invocationCallOrder[0]).toBeLessThan(f.catalog.refresh.mock.invocationCallOrder[0]);
});
it('only resets a catalog that is failing closed for a reason a reset can fix', async () => {
  const f = await fixture();
  await f.api.resetCatalog(); // healthy: nothing to reset
  f.catalog.status.mockResolvedValue({ failing: true, reason: 'no trust', resettable: false });
  await f.api.resetCatalog();
  expect(f.catalog.reset).not.toHaveBeenCalled();
  expect(f.catalog.refresh).not.toHaveBeenCalled();
  f.catalog.status.mockResolvedValue({ failing: true, reason: 'unreadable', resettable: true });
  await f.api.resetCatalog();
  expect(f.catalog.reset).toHaveBeenCalledOnce();
  expect(f.catalog.refresh).toHaveBeenCalledOnce();
});
it('leaves the rollback floor alone when the renderer asks to reset a healthy catalog', async () => {
  const userData = await mkdtemp(join(tmpdir(), 'mods-reset-'));
  roots.push(userData);
  const store = createModsCacheStore(userData);
  await store.writeFloor({ version: 7, approvalSha256: 'a'.repeat(64) });
  const real = createModsCatalog({ fetch: (async () => new Response('no', { status: 404 })) as typeof fetch, store, trust: null });
  const f = await fixture({ catalog: real });
  await f.api.resetCatalog();
  expect(JSON.parse(await readFile(join(userData, 'mods-catalog', 'floor.json'), 'utf8')).version).toBe(7);
  // Once the floor is unreadable, the same call clears it.
  await writeFile(join(userData, 'mods-catalog', 'floor.json'), 'garbage');
  await f.api.resetCatalog();
  expect(await store.readFloor()).toBeNull();
});
it('uses the installed receipt, not the newer catalog release, to decide what the game owns, for the health check and remove alike', async () => {
  const f = await fixture({}, [FAKE_MOD]);
  await installMod(f, 'fake-mod');
  // The newer catalog release declares one more file as the game\'s own; the installed receipt does not.
  f.setCatalog([{ ...FAKE_MOD, releaseId: 'fake-mod-2', mutablePaths: [...FAKE_MOD.mutablePaths, 'dlls/fake.dll'] }]);
  await writeFile(join(f.game, 'fakemod/dlls/fake.dll'), 'edited by hand');
  expect((await f.list())[0]).toMatchObject({ status: 'recovery-needed', canRemove: false, reason: expect.stringMatching(/changed: fakemod\/dlls\/fake\.dll/) });
  await expect(f.api.prepare(f.install.id, 'fake-mod', 'remove')).rejects.toThrow(/changed: fakemod\/dlls\/fake\.dll/);
  // Put it back and both agree it is healthy again.
  await writeFile(join(f.game, 'fakemod/dlls/fake.dll'), FAKE_MOD_FILES['fakemod/dlls/fake.dll']);
  expect((await f.list())[0]).toMatchObject({ status: 'installed', canRemove: true });
  await expect(f.api.prepare(f.install.id, 'fake-mod', 'remove')).resolves.toMatchObject({ token: expect.any(String) });
});

// --- play rules and tested setups ------------------------------------------------------------------------

it('says an exact tested setup is tested, with no note to show', async () => {
  const f = await fixture({}, [FAKE_MOD]);
  await installMod(f, 'fake-mod');
  expect((await f.list())[0]).toMatchObject({ canLaunch: true, tested: { tested: true } });
});
it('still offers Play on a setup that differs from what was tested, and names what differs', async () => {
  const f = await fixture({}, [FAKE_MOD]);
  await installMod(f, 'fake-mod');
  f.setTested({ tested: false, differs: ['Proton version'] });
  expect((await f.list())[0]).toMatchObject({ status: 'installed', canLaunch: true, tested: { tested: false, differs: ['Proton version'] } });
  expect((await f.api.launch(f.install.id, 'fake-mod')).ok).toBe(true);
  f.setTested({ tested: false, differs: ['mod files', 'Half-Life version', 'Proton version'] });
  expect((await f.list())[0]).toMatchObject({ canLaunch: true, tested: { tested: false, differs: ['mod files', 'Half-Life version', 'Proton version'] } });
});
it('does not offer Play, or any tested note, when Loadkit’s own files changed or the route is unsupported', async () => {
  const f = await fixture({}, [FAKE_MOD]);
  await installMod(f, 'fake-mod');
  f.setTested({ tested: false, differs: ['Proton version'] });
  await writeFile(join(f.game, 'fakemod/cl_dlls/client.dll'), 'tampered');
  const [changed] = await f.list();
  expect(changed).toMatchObject({ status: 'recovery-needed', canLaunch: false });
  expect(changed.tested).toBeUndefined();
  await expect(f.api.launch(f.install.id, 'fake-mod')).rejects.toThrow(/Owned file changed/);
  await writeFile(join(f.game, 'fakemod/cl_dlls/client.dll'), 'client-dll-bytes');
  f.unsupported();
  const [unsupported] = await f.list();
  expect(unsupported).toMatchObject({ canLaunch: false });
  expect(unsupported.tested).toBeUndefined();
});
it('plays a mod saved by an earlier build with its extra arguments only, whatever folder its saved -game named', async () => {
  const f = await fixture({}, [FAKE_MOD]);
  await installMod(f, 'fake-mod');
  const ledger = f.ledger('fake-mod');
  const { receipt } = await ledger.read();
  await ledger.save({ receipt: { ...receipt!, snapshot: { ...receipt!.snapshot!, launchArgs: ['-game', 'FakeMod-old', '-console'] } }, intent: null });
  f.setCatalog([]);
  expect((await f.api.launch(f.install.id, 'fake-mod')).ok).toBe(true);
  expect(f.launch).toHaveBeenLastCalledWith(expect.anything(), expect.anything(), expect.objectContaining({ root: 'fakemod', launchArgs: ['-console'] }));
});

type Tiles = NonNullable<Parameters<typeof createModService>[0]['steamTiles']>;
const tiles = (over: Partial<{ [K in keyof Tiles]: ReturnType<typeof vi.fn<Tiles[K]>> }> = {}) => ({
  present: vi.fn<Tiles['present']>(async () => new Set<string>()),
  add: vi.fn<Tiles['add']>(async () => ({ ok: true, restarting: false })),
  remove: vi.fn<Tiles['remove']>(async () => ({ ok: true, restarting: false })),
  removalRestartsSteam: vi.fn<Tiles['removalRestartsSteam']>(async () => false),
  ...over,
});
it('says which mods have a Steam tile, and false for all of them where tiles are not offered', async () => {
  const withTile = tiles({ present: vi.fn(async () => new Set(['fake-mod'])) });
  const f = await fixture({ steamTiles: withTile }, [THEY_HUNGER, FAKE_MOD]);
  expect((await f.list()).map((v) => [v.modId, v.inSteam]).sort()).toEqual([['fake-mod', true], ['they-hunger', false]]);
  const plain = await fixture({}, [THEY_HUNGER]);
  expect((await plain.list()).map((v) => v.inSteam)).toEqual([false]);
  const broken = await fixture({ steamTiles: tiles({ present: vi.fn(async () => { throw new Error('unreadable'); }) }) });
  expect((await broken.list()).map((v) => v.inSteam)).toEqual([false]);
});
it('adds and removes a Steam tile through the tile service, never assuming the person agreed to a restart', async () => {
  const t = tiles();
  const f = await fixture({ steamTiles: t }, [THEY_HUNGER]);
  expect(await f.api.addToSteam('they-hunger')).toEqual({ ok: true, restarting: false });
  expect(t.add).toHaveBeenLastCalledWith(expect.objectContaining({ modId: 'they-hunger', title: THEY_HUNGER.title }), false);
  t.add.mockResolvedValueOnce({ needsRestart: true });
  expect(await f.api.addToSteam('they-hunger', { allowRestart: false })).toEqual({ needsRestart: true });
  t.add.mockResolvedValueOnce({ ok: true, restarting: true });
  expect(await f.api.addToSteam('they-hunger', { allowRestart: true })).toEqual({ ok: true, restarting: true });
  expect(t.add).toHaveBeenLastCalledWith(expect.anything(), true);
  expect(await f.api.removeFromSteam('they-hunger')).toEqual({ ok: true, restarting: false });
  expect(t.remove).toHaveBeenLastCalledWith('they-hunger', false);
  t.remove.mockResolvedValueOnce({ needsRestart: true });
  expect(await f.api.removeFromSteam('they-hunger', { allowRestart: false })).toEqual({ needsRestart: true });
});
it('refuses to add a tile for a mod it has never heard of, or where tiles are not offered', async () => {
  const t = tiles();
  const f = await fixture({ steamTiles: t }, [THEY_HUNGER]);
  expect(await f.api.addToSteam('unknown-mod')).toMatchObject({ ok: false });
  expect(t.add).not.toHaveBeenCalled();
  const plain = await fixture({}, [THEY_HUNGER]);
  expect(await plain.api.addToSteam('they-hunger')).toMatchObject({ ok: false, reason: expect.stringContaining('SteamOS') });
  expect(await plain.api.removeFromSteam('they-hunger')).toMatchObject({ ok: false });
  t.add.mockRejectedValueOnce(new Error('boom'));
  expect(await f.api.addToSteam('they-hunger')).toEqual({ ok: false, reason: 'boom' });
});
it('names the tile in the removal preview, and asks before a removal that only removes a tile restarts Steam', async () => {
  const t = tiles({ present: vi.fn(async () => new Set(['they-hunger'])), removalRestartsSteam: vi.fn(async () => true) });
  const afterLastModRemoved = vi.fn(async () => ({ restarting: true }));
  const f = await fixture({ steamTiles: t, afterLastModRemoved }, [THEY_HUNGER, FAKE_MOD]);
  await installMod(f, 'they-hunger');
  await installMod(f, 'fake-mod');
  const notLast = await preview(f.api.prepare(f.install.id, 'they-hunger', 'remove'));
  expect(notLast.removesSteamTile).toBe(true);
  expect(notLast.restartsSteam).toBe(true); // another mod stays, but the tile's removal restarts Steam all the same
  expect(await f.api.commit(notLast.token)).toEqual({ ok: false, state: 'conflict', needsRestart: true, reason: 'Steam will restart for a few seconds to finish this.' });
  expect(t.remove).not.toHaveBeenCalled();
  t.remove.mockResolvedValueOnce({ ok: true, restarting: true });
  expect(await f.api.commit(notLast.token, true)).toEqual({ ok: true, state: 'removed', restarting: true });
  expect(t.remove).toHaveBeenCalledWith('they-hunger', true);
  expect(afterLastModRemoved).not.toHaveBeenCalled();
  const other = await preview(f.api.prepare(f.install.id, 'fake-mod', 'remove'));
  expect(other.removesSteamTile).toBeFalsy();
});
it('leaves a removed mod’s tile to the same batch that puts Steam’s setting back, when it was the last mod', async () => {
  const t = tiles({ present: vi.fn(async () => new Set(['they-hunger'])) });
  const afterLastModRemoved = vi.fn(async () => undefined);
  const f = await fixture({ steamTiles: t, afterLastModRemoved }, [THEY_HUNGER]);
  await installMod(f, 'they-hunger');
  const last = await preview(f.api.prepare(f.install.id, 'they-hunger', 'remove'));
  expect(await f.api.commit(last.token)).toEqual({ ok: true, state: 'removed' });
  expect(afterLastModRemoved).toHaveBeenCalledWith(expect.anything(), false, 'they-hunger');
  expect(t.remove).not.toHaveBeenCalled(); // one batch, one restart
});
it('removes the tile alone when the last mod goes and Loadkit has no Steam setting to put back', async () => {
  const t = tiles({ present: vi.fn(async () => new Set(['they-hunger'])) });
  const f = await fixture({ steamTiles: t }, [THEY_HUNGER]);
  await installMod(f, 'they-hunger');
  expect(await f.api.commit((await preview(f.api.prepare(f.install.id, 'they-hunger', 'remove'))).token)).toEqual({ ok: true, state: 'removed' });
  expect(t.remove).toHaveBeenCalledWith('they-hunger', false);
});
it('removes the mod even when its tile cannot be removed, and says so', async () => {
  const t = tiles({ present: vi.fn(async () => new Set(['they-hunger'])), remove: vi.fn(async (): Promise<SteamTileResult> => ({ ok: false, reason: 'Steam’s shortcuts file is damaged.' })) });
  const f = await fixture({ steamTiles: t }, [THEY_HUNGER]);
  await installMod(f, 'they-hunger');
  const result = await f.api.commit((await preview(f.api.prepare(f.install.id, 'they-hunger', 'remove'))).token);
  expect(result).toMatchObject({ ok: true, state: 'removed', notice: expect.stringContaining('damaged') });
  expect((await f.list())[0].status).toBe('absent');
});
it('does not touch Steam when a removed mod had no tile', async () => {
  const t = tiles();
  const f = await fixture({ steamTiles: t }, [THEY_HUNGER]);
  await installMod(f, 'they-hunger');
  const remove = await preview(f.api.prepare(f.install.id, 'they-hunger', 'remove'));
  expect(remove.removesSteamTile).toBeFalsy();
  expect(await f.api.commit(remove.token)).toEqual({ ok: true, state: 'removed' });
  expect(t.remove).not.toHaveBeenCalled();
});
it('words a failed Steam batch by what was in it: the setting, the tile, or both', async () => {
  const gone = (tile: boolean, compat?: boolean) => async () => {
    const t = tiles({ present: vi.fn(async () => new Set(tile ? ['they-hunger'] : [])) });
    const afterLastModRemoved = vi.fn<(i: unknown, allow: boolean, id: string) => Promise<void>>(async () => { throw new Error('Loadkit could not find the steam command.'); });
    const f = await fixture({ steamTiles: t, afterLastModRemoved, ...(compat === undefined ? {} : { restoresSteamSetting: async () => compat }) }, [THEY_HUNGER]);
    await installMod(f, 'they-hunger');
    const result = await f.api.commit((await preview(f.api.prepare(f.install.id, 'they-hunger', 'remove'))).token);
    return (result as { notice?: string }).notice;
  };
  expect(await gone(false, true)()).toBe('Half-Life is still set to use Proton in Steam: Loadkit could not find the steam command.');
  expect(await gone(true, false)()).toBe('Its Steam tile is still there: Loadkit could not find the steam command.');
  expect(await gone(true, true)()).toBe('Half-Life is still set to use Proton in Steam, and its Steam tile is still there: Loadkit could not find the steam command.');
  expect(await gone(false)()).toContain('Half-Life is still set to use Proton'); // nothing says otherwise: the setting
});
it('reads a withdrawn mod’s release from its receipt for tiles, its page and its actions alike', async () => {
  const t = tiles();
  const f = await fixture({ steamTiles: t, openSource: vi.fn(async () => {}) }, [THEY_HUNGER]);
  await installMod(f, 'they-hunger');
  f.setCatalog([]);
  expect(await f.api.addToSteam('they-hunger')).toEqual({ ok: true, restarting: false });
  expect(t.add).toHaveBeenCalledWith(expect.objectContaining({ modId: 'they-hunger', title: 'They Hunger' }), false);
  await f.api.openSource('they-hunger');
  await expect(f.api.openSource('nothing-here')).rejects.toThrow('Unknown mod');
});
const libraryLink = () => ({
  added: vi.fn<(modId: string) => void>(),
  deviceChanged: vi.fn<() => void>(),
  mods: vi.fn(async () => ['they-hunger']),
  devices: vi.fn(async () => [{ deviceId: 'd1', deviceName: 'Deck', mods: [{ modId: 'they-hunger', releaseId: 'r1' }], reportedAt: 't' }]),
  setInLibrary: vi.fn<(modId: string, on: boolean) => Promise<void>>(async () => {}),
});
it('a successful install adds the mod to the library and reports the device; a failed one does neither', async () => {
  const library = libraryLink();
  const f = await fixture({ library });
  const p = await preview(f.api.prepare(f.install.id, 'they-hunger', 'install'));
  await mkdir(join(f.game, 'Hunger'));
  await writeFile(join(f.game, 'Hunger/a'), 'mine');
  expect((await f.api.commit(p.token)).ok).toBe(false);
  expect(library.added).not.toHaveBeenCalled();
  expect(library.deviceChanged).not.toHaveBeenCalled();
  await rm(join(f.game, 'Hunger'), { recursive: true });
  await installMod(f, 'they-hunger');
  expect(library.added.mock.calls).toEqual([['they-hunger']]);
  expect(library.deviceChanged).toHaveBeenCalledOnce();
});
it('an update and a removal report the device, and removing from the device never touches the library', async () => {
  const library = libraryLink();
  const f = await fixture({ library }, [THEY_HUNGER, FAKE_MOD]);
  await installMod(f, 'fake-mod');
  library.added.mockClear();
  library.deviceChanged.mockClear();
  f.setCatalog([THEY_HUNGER, { ...FAKE_MOD, releaseId: 'fake-mod-2' }]);
  f.pickArchive.mockImplementationOnce(async (release) => f.stage(release, { ...FAKE_MOD_FILES, 'fakemod/cl_dlls/client.dll': 'client-v2' }));
  expect((await f.api.commit((await preview(f.api.prepare(f.install.id, 'fake-mod', 'update'))).token)).ok).toBe(true);
  expect(library.deviceChanged).toHaveBeenCalledTimes(1);
  expect(await f.api.installedMods()).toEqual([{ modId: 'fake-mod', releaseId: 'fake-mod-2' }]);
  expect((await f.api.commit((await preview(f.api.prepare(f.install.id, 'fake-mod', 'remove'))).token)).state).toBe('removed');
  expect(library.deviceChanged).toHaveBeenCalledTimes(2);
  expect(await f.api.installedMods()).toEqual([]);
  // Installing, updating and removing never take a mod out of the library: only the explicit setInLibrary does, and it was not asked.
  expect(library.setInLibrary).not.toHaveBeenCalled();
  expect(library.added).not.toHaveBeenCalled();
});
it('reports the device after a recovery', async () => {
  const library = libraryLink();
  const f = await fixture({ library }, [FAKE_MOD]);
  const l = f.ledger('fake-mod');
  const { prepareModTransaction, commitModTransaction } = await import('../apply/mod-transaction');
  const intent = await prepareModTransaction(f.install, l, await f.stage(FAKE_MOD));
  await expect(commitModTransaction(f.install, l, intent, async () => { throw new Error('power loss'); })).rejects.toThrow('power loss');
  expect((await f.api.recover(f.install.id, 'fake-mod')).ok).toBe(true);
  expect(library.deviceChanged).toHaveBeenCalledOnce();
});
it('adds the mod to the library when recovery carries a fresh install through, but not when it undoes it', async () => {
  const library = libraryLink();
  const f = await fixture({ library }, [FAKE_MOD]);
  const l = f.ledger('fake-mod');
  const { prepareModTransaction, commitModTransaction } = await import('../apply/mod-transaction');
  const intent = await prepareModTransaction(f.install, l, await f.stage(FAKE_MOD));
  await expect(commitModTransaction(f.install, l, intent, async () => { throw new Error('power loss'); })).rejects.toThrow('power loss');
  expect((await f.api.recover(f.install.id, 'fake-mod')).state).toBe('removed');
  expect(library.added).not.toHaveBeenCalled();
  const again = await prepareModTransaction(f.install, l, await f.stage(FAKE_MOD));
  await expect(commitModTransaction(f.install, l, again, async () => { throw new Error('power loss'); })).rejects.toThrow('power loss');
  recovery.carryThrough = true;
  try {
    expect((await f.api.recover(f.install.id, 'fake-mod')).state).toBe('installed');
  } finally {
    recovery.carryThrough = false;
  }
  expect(library.added.mock.calls).toEqual([['fake-mod']]);
});
it('a device with no Steam has nothing installed, but any other failure to read is not "nothing"', async () => {
  const noSteam = await fixture({ scan: async () => discoverModInstallations(null) });
  expect(await noSteam.api.installedMods()).toEqual([]);
  const unreadable = await fixture({ scan: async () => { throw new Error('Steam could not be found. Choose its folder.'); } });
  await expect(unreadable.api.installedMods()).rejects.toThrow('Steam could not be found');
});
it('does not say "nothing installed" when the installations or a ledger cannot be read', async () => {
  const broken = await fixture({ scan: async () => { throw new Error('disk unreadable'); } });
  await expect(broken.api.installedMods()).rejects.toThrow('disk unreadable');
  const f = await fixture();
  await installMod(f, 'they-hunger');
  await writeFile(join(f.root, 'ledger', f.install.id, 'they-hunger', 'state.json'), 'not json');
  await expect(f.api.installedMods()).rejects.toThrow();
});
it('lists what is installed with each receipt release, most useful for the device report', async () => {
  const f = await fixture({}, [THEY_HUNGER, FAKE_MOD]);
  expect(await f.api.installedMods()).toEqual([]);
  await installMod(f, 'fake-mod');
  await installMod(f, 'they-hunger');
  expect(await f.api.installedMods()).toEqual([
    { modId: 'fake-mod', releaseId: FAKE_MOD.releaseId },
    { modId: 'they-hunger', releaseId: THEY_HUNGER.releaseId },
  ]);
});
it('a library hook that throws never fails the install', async () => {
  const f = await fixture({ library: { ...libraryLink(), added: () => { throw new Error('boom'); }, deviceChanged: () => { throw new Error('boom'); } } });
  await installMod(f, 'they-hunger');
  expect((await f.list())[0].status).toBe('installed');
});
it('answers the library and devices from the account link, and with nothing where there is none', async () => {
  const f = await fixture({ library: libraryLink() });
  expect(await f.api.libraryMods()).toEqual(['they-hunger']);
  expect((await f.api.modDevices())[0]).toMatchObject({ deviceId: 'd1' });
  const bare = await fixture();
  expect(await bare.api.libraryMods()).toEqual([]);
  expect(await bare.api.modDevices()).toEqual([]);
});
const WITH_ABOUT: ModRelease = {
  ...THEY_HUNGER,
  about: { authors: ['Team RTSL'], year: 2006, summary: 'A Half-Life horror trilogy.' },
  artwork: { cover: { url: 'https://img.example.com/c.jpg', sha256: 'e'.repeat(64), source: 'RTSL' } },
};
/** Main's verified copies: an address of a saved file for the images it has, never the publisher's. */
const verifiedArt = () => ({
  urls: vi.fn((release: ModRelease) => (release.artwork.cover ? { cover: `loadkit-art:///cache/tiles/${release.artwork.cover.sha256}.img` } : {})),
  ensure: vi.fn<(releases: ModRelease[]) => void>(() => {}),
});
it('gives each catalogued mod its credits, summary, size, display profile and only verified artwork, for its row and page', async () => {
  const art = verifiedArt();
  const f = await fixture({ art }, [WITH_ABOUT]);
  const [view] = await f.api.list('steam:70');
  expect(view.about).toEqual({
    authors: ['Team RTSL'], year: 2006, summary: 'A Half-Life horror trilogy.', sourceUrl: THEY_HUNGER.sourceUrl,
    sizeBytes: THEY_HUNGER.archive.bytes, artwork: { cover: `loadkit-art:///cache/tiles/${'e'.repeat(64)}.img` },
  });
  expect(view.display).toEqual(THEY_HUNGER.display);
  expect(art.ensure).toHaveBeenCalledWith([WITH_ABOUT]); // fetching is started, in the background
});
it('never lets a publisher’s image address reach the renderer: not in a view, not in a tile, whatever the artwork service says', async () => {
  const none = await fixture({ library: { ...libraryLink(), mods: vi.fn(async () => ['they-hunger']) } }, [WITH_ABOUT]); // no artwork service at all
  const unverified = await fixture({ art: { urls: () => ({}), ensure: () => {} }, library: { ...libraryLink(), mods: vi.fn(async () => ['they-hunger']) } }, [WITH_ABOUT]);
  for (const f of [none, unverified]) {
    const everything = JSON.stringify([await f.api.list('steam:70'), await f.api.libraryEntries()]);
    expect(everything).not.toContain('img.example.com');
    expect((await f.api.list('steam:70'))[0].about?.artwork).toEqual({}); // so the page draws Half-Life's art
  }
});
it('shows a mod that left a catalog that was read without credits it no longer has', async () => {
  const f = await fixture({}, [WITH_ABOUT, FAKE_MOD]);
  await installMod(f, 'they-hunger');
  f.setCatalog([FAKE_MOD]);
  const view = (await f.api.list('steam:70')).find((v) => v.modId === 'they-hunger')!;
  expect(view.catalogState).toBe('withdrawn');
  expect(view.reason).toBe('No longer in the catalog. You can still play or remove it.');
  expect(view.about).toBeUndefined();
});
it('does not call a mod withdrawn when the catalog could not be read: it says the details are not available, and logs why', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    const f = await fixture({ library: { ...libraryLink(), mods: vi.fn(async () => ['they-hunger', 'poke646']) } }, [WITH_ABOUT]);
    await installMod(f, 'they-hunger');
    for (const broken of [
      () => f.setCatalog([]), // nothing downloaded yet, or nothing signed
    ]) {
      broken();
      const view = (await f.api.list('steam:70'))[0];
      expect(view).toMatchObject({ catalogState: 'unavailable', canLaunch: true, canRemove: true, reason: "Mod details aren't available right now. You can still play or remove it." });
      expect(await f.api.libraryEntries()).toEqual([
        expect.objectContaining({ modId: 'they-hunger', title: 'They Hunger', catalogState: 'unavailable', installed: true }),
        expect.objectContaining({ modId: 'poke646', title: 'Poke646', catalogState: 'unavailable', installed: false }), // the id, made readable, is all there is
      ]);
    }
    expect(warn).not.toHaveBeenCalledWith(expect.stringContaining('mods catalog could not be read')); // an empty catalog is not an error
  } finally {
    warn.mockRestore();
  }
});
it('also treats a catalog that fails closed, or throws, as unavailable and logs the failure', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    const failing = await fixture({ catalog: { current: async () => [WITH_ABOUT], status: async () => ({ failing: true, reason: 'x' }), reset: async () => {} } });
    expect((await failing.api.libraryEntries()).length).toBe(0);
    const throwing = await fixture({ catalog: { current: async () => { throw new Error('disk gone'); }, status: async () => ({ failing: false }), reset: async () => {} }, library: { ...libraryLink(), mods: vi.fn(async () => ['they-hunger']) } });
    expect(await throwing.api.libraryEntries()).toEqual([expect.objectContaining({ modId: 'they-hunger', catalogState: 'unavailable' })]);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('mods catalog could not be read: disk gone'));
  } finally {
    warn.mockRestore();
  }
});
it('adds a mod to the library, and takes it out, only when asked; the install is not touched', async () => {
  const setInLibrary = vi.fn(async () => {});
  const f = await fixture({ library: { ...libraryLink(), setInLibrary } });
  await installMod(f, 'they-hunger');
  await f.api.addToLibrary('they-hunger');
  await f.api.removeFromLibrary('they-hunger');
  expect(setInLibrary.mock.calls).toEqual([['they-hunger', true], ['they-hunger', false]]);
  expect((await f.list())[0].status).toBe('installed');
  expect(await f.api.installedMods()).toEqual([{ modId: 'they-hunger', releaseId: THEY_HUNGER.releaseId }]);
});
it('never reports success for a library change that went nowhere', async () => {
  const bare = await fixture(); // no library at all
  await expect(bare.api.addToLibrary('they-hunger')).rejects.toThrow('Your library is not available here.');
  await expect(bare.api.removeFromLibrary('they-hunger')).rejects.toThrow('Your library is not available here.');
  const refusing = await fixture({ library: { ...libraryLink(), setInLibrary: vi.fn(async () => { throw new Error('account said no'); }) } });
  await expect(refusing.api.addToLibrary('they-hunger')).rejects.toThrow('account said no');
});
it('lists the mods that get a tile: in the library or installed here, with what is known of each', async () => {
  const library = { ...libraryLink(), mods: vi.fn(async () => ['poke646', 'fake-mod', 'gone-mod']) };
  const f = await fixture({ library }, [WITH_ABOUT, FAKE_MOD]);
  await installMod(f, 'they-hunger'); // installed, not in the library
  expect(await f.api.libraryEntries()).toEqual([
    // in the library, in a catalog that was read, but not in it: really withdrawn
    { modId: 'poke646', title: 'Poke646', inLibrary: true, installed: false, catalogState: 'withdrawn' },
    { modId: 'fake-mod', title: FAKE_MOD.title, inLibrary: true, installed: false, catalogState: 'listed' },
    { modId: 'gone-mod', title: 'Gone Mod', inLibrary: true, installed: false, catalogState: 'withdrawn' },
    expect.objectContaining({ modId: 'they-hunger', title: 'They Hunger', inLibrary: false, installed: true, catalogState: 'listed', about: expect.objectContaining({ authors: ['Team RTSL'] }) }),
  ]);
});
it('keeps an installed mod that left the catalog as a tile, titled from its receipt', async () => {
  const f = await fixture({ library: { ...libraryLink(), mods: vi.fn(async () => ['they-hunger']) } }, [WITH_ABOUT, FAKE_MOD]);
  await installMod(f, 'they-hunger');
  f.setCatalog([FAKE_MOD]);
  expect(await f.api.libraryEntries()).toEqual([{ modId: 'they-hunger', title: 'They Hunger', inLibrary: true, installed: true, catalogState: 'withdrawn' }]);
});
it('logs, and goes on with an empty library, when the library list cannot be read', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    const f = await fixture({ library: { ...libraryLink(), mods: vi.fn(async () => { throw new Error('offline'); }) } }, [WITH_ABOUT]);
    await installMod(f, 'they-hunger');
    expect(await f.api.libraryEntries()).toEqual([expect.objectContaining({ modId: 'they-hunger', inLibrary: false, installed: true })]);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('the mod library could not be read: offline'));
  } finally {
    warn.mockRestore();
  }
});
it('lists no mod tiles at all when what is installed cannot be read, rather than claiming it is not installed', async () => {
  const f = await fixture({ library: libraryLink(), scan: async () => { throw new Error('disk unreadable'); } });
  await expect(f.api.libraryEntries()).rejects.toThrow('disk unreadable');
});
it('lists library mods on a device with no Steam, all of them not installed here', async () => {
  const f = await fixture({ library: libraryLink(), scan: async () => discoverModInstallations(null) }, [WITH_ABOUT]);
  expect(await f.api.libraryEntries()).toEqual([expect.objectContaining({ modId: 'they-hunger', inLibrary: true, installed: false, catalogState: 'listed' })]);
});
it.each([
  { inLibrary: true, installed: true, tile: { inLibrary: true, installed: true } },
  { inLibrary: true, installed: false, tile: { inLibrary: true, installed: false } },
  { inLibrary: false, installed: true, tile: { inLibrary: false, installed: true } },
  { inLibrary: false, installed: false, tile: undefined },
])('tile rules: in the library $inLibrary, installed here $installed', async ({ inLibrary, installed, tile }) => {
  const library = { ...libraryLink(), mods: vi.fn(async () => (inLibrary ? ['they-hunger'] : [])) };
  const f = await fixture({ library }, [WITH_ABOUT]);
  if (installed) await installMod(f, 'they-hunger');
  const entries = await f.api.libraryEntries();
  if (!tile) expect(entries).toEqual([]);
  else expect(entries).toEqual([expect.objectContaining({ modId: 'they-hunger', ...tile })]);
});
it('removing an installed mod from the device keeps its tile while it is in the library, and removing it from the library keeps the tile only while it is installed', async () => {
  let inLibrary = true;
  const setInLibrary = vi.fn(async (_id: string, on: boolean) => { inLibrary = on; });
  const library = { ...libraryLink(), mods: vi.fn(async () => (inLibrary ? ['they-hunger'] : [])), setInLibrary };
  const f = await fixture({ library }, [WITH_ABOUT]);
  await installMod(f, 'they-hunger');
  // Remove from the device: still in the library, so the tile stays (now "not on this device").
  expect((await f.api.commit((await preview(f.api.prepare(f.install.id, 'they-hunger', 'remove'))).token)).state).toBe('removed');
  expect(await f.api.libraryEntries()).toEqual([expect.objectContaining({ inLibrary: true, installed: false })]);
  // Remove from the library as well: nothing is left to show.
  await f.api.removeFromLibrary('they-hunger');
  expect(await f.api.libraryEntries()).toEqual([]);
  // Installed again and then taken out of the library: it stays, without the library state.
  await installMod(f, 'they-hunger');
  await f.api.removeFromLibrary('they-hunger');
  expect(await f.api.libraryEntries()).toEqual([expect.objectContaining({ inLibrary: false, installed: true })]);
});
