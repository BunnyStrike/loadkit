// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest';
import { mkdtemp, mkdir, realpath, writeFile, readFile, rm, rename } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inspectModInstallation } from './installation';
import { createModService } from './service';
import { THEY_HUNGER } from './they-hunger';
import { digest } from '../apply/mod-files';
import type { ModRouteStatus } from './launch';
const roots: string[] = [];
afterEach(async () => {
  for (const p of roots.splice(0)) await rm(p, { recursive: true, force: true });
});
async function fixture(extra: Partial<Parameters<typeof createModService>[0]> = {}) {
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
    time = 0;
  const pickArchive = vi.fn(async () => {
    const stage = await mkdtemp(join(root, 'stage-'));
    await mkdir(join(stage, 'Hunger'));
    await writeFile(join(stage, 'Hunger/a'), 'mod');
    return {
      token: 'stage',
      release: THEY_HUNGER,
      stagingRoot: stage,
      files: [{ path: 'Hunger/a', size: 3, sha256: digest(Buffer.from('mod')) }],
    };
  });
  const launch = vi.fn(async () => ({ ok: true }));
  const api = createModService({
    storage: join(root, 'ledger'),
    scan: async () => [install],
    pickArchive,
    route: async (): Promise<ModRouteStatus> =>
      supported
        ? {
            supported: true,
            evidenceId: 'fixture-only',
            engineSha256: 'f'.repeat(64),
            kind: 'windows-goldsrc',
          }
        : { supported: false, reason: 'Unverified' },
    activity: async () => 'idle',
    launch,
    otherOwned: async () => new Set(),
    openSource: async () => {},
    chooseSteamRoot: async () => false,
    now: () => time,
    ...extra,
  });
  return {
    root,
    game,
    install,
    api,
    pickArchive,
    launch,
    unsupported: () => {
      supported = false;
    },
    expire: () => {
      time += 600001;
    },
  };
}
it('keeps safe removal available after a game update invalidates launch qualification', async () => {
  const f = await fixture();
  const p = await f.api.prepare(f.install.id, 'they-hunger', 'install');
  expect(p?.add).toBe(1);
  expect((await f.api.commit(p!.token)).ok).toBe(true);
  f.unsupported();
  const [view] = await f.api.list('steam:70');
  expect(view.canRemove).toBe(true);
  expect(view.canImport).toBe(false);
  expect(view.canLaunch).toBe(false);
  const remove = await f.api.prepare(f.install.id, 'they-hunger', 'remove');
  expect((await f.api.commit(remove!.token)).state).toBe('removed');
});
it('refuses unsupported installs before opening a picker and rejects unknown IDs', async () => {
  const f = await fixture();
  f.unsupported();
  await expect(f.api.prepare(f.install.id, 'they-hunger', 'install')).rejects.toThrow('Unverified');
  expect(f.pickArchive).not.toHaveBeenCalled();
  await expect(f.api.prepare('b'.repeat(64), 'they-hunger', 'install')).rejects.toThrow();
});
it('expires previews, rejects reuse, and rechecks file conflicts after preview', async () => {
  const f = await fixture();
  const expired = await f.api.prepare(f.install.id, 'they-hunger', 'install');
  f.expire();
  await expect(f.api.commit(expired!.token)).rejects.toThrow(/expired/);
  const p = await f.api.prepare(f.install.id, 'they-hunger', 'install');
  await mkdir(join(f.game, 'Hunger'));
  await writeFile(join(f.game, 'Hunger/a'), 'mine');
  expect((await f.api.commit(p!.token)).ok).toBe(false);
  expect(await readFile(join(f.game, 'Hunger/a'), 'utf8')).toBe('mine');
  await expect(f.api.commit(p!.token)).rejects.toThrow(/already used/);
});
it('rejects replacement of the game folder between preview and commit', async () => {
  const f = await fixture();
  const p = await f.api.prepare(f.install.id, 'they-hunger', 'install');
  await rename(f.game, f.game + '-old');
  await mkdir(f.game);
  await expect(f.api.commit(p!.token)).rejects.toThrow(/changed/);
});
it('prevents legacy recipes from writing while a managed mod is installed', async () => {
  const f = await fixture();
  const p = await f.api.prepare(f.install.id, 'they-hunger', 'install');
  await f.api.commit(p!.token);
  const action = vi.fn();
  await expect(f.api.withGameMutation(action)).rejects.toThrow(/Remove or recover/);
  expect(action).not.toHaveBeenCalled();
});

it('launches only verified installed bytes and refuses later edits', async () => {
  const f = await fixture();
  const p = await f.api.prepare(f.install.id, 'they-hunger', 'install');
  await f.api.commit(p!.token);
  expect((await f.api.launch(f.install.id, 'they-hunger')).ok).toBe(true);
  expect(f.launch).toHaveBeenCalledOnce();
  await writeFile(join(f.game, 'Hunger/a'), 'mine');
  await expect(f.api.launch(f.install.id, 'they-hunger')).rejects.toThrow(/changed/);
  expect(f.launch).toHaveBeenCalledOnce();
});

it('installs from the publisher download when offered, without opening a picker', async () => {
  const downloadArchive = vi.fn(async () => {
    const stage = await mkdtemp(join(tmpdir(), 'mod-download-stage-'));
    roots.push(stage);
    await mkdir(join(stage, 'Hunger'));
    await writeFile(join(stage, 'Hunger/a'), 'mod');
    return { token: 'dl', release: THEY_HUNGER, stagingRoot: stage, files: [{ path: 'Hunger/a', size: 3, sha256: digest(Buffer.from('mod')) }] };
  });
  const f = await fixture({ downloadArchive });
  const [view] = await f.api.list('steam:70');
  expect(view.canDownload).toBe(true);
  const p = await f.api.prepare(f.install.id, 'they-hunger', 'install', 'download');
  expect(downloadArchive).toHaveBeenCalledOnce();
  expect(f.pickArchive).not.toHaveBeenCalled();
  expect((await f.api.commit(p!.token)).ok).toBe(true);
  expect(await readFile(join(f.game, 'Hunger/a'), 'utf8')).toBe('mod');
});
it('does not offer a download where none is configured, and refuses one', async () => {
  const f = await fixture();
  expect((await f.api.list('steam:70'))[0].canDownload).toBe(false);
  await expect(f.api.prepare(f.install.id, 'they-hunger', 'install', 'download')).rejects.toThrow(/not available/);
  await expect(f.api.prepare(f.install.id, 'they-hunger', 'install', 'web' as never)).rejects.toThrow(/Invalid mod source/);
});
it('shows outstanding Steam setup on an unready route and passes configuration through', async () => {
  const setup = { steps: [{ id: 'proton' as const, done: false, label: 'Choose Proton' }], canConfigure: true, steamRunning: false };
  const configureSteam = vi.fn(async () => {});
  const f = await fixture({ setup: async () => setup, configureSteam });
  f.unsupported();
  const [view] = await f.api.list('steam:70');
  expect(view.setup).toEqual(setup);
  expect(await f.api.configureSteam(f.install.id, 'they-hunger')).toEqual({ ok: true });
  expect(configureSteam).toHaveBeenCalledWith(expect.objectContaining({ id: f.install.id }));
  configureSteam.mockRejectedValueOnce(new Error('Close Steam first'));
  expect(await f.api.configureSteam(f.install.id, 'they-hunger')).toEqual({ ok: false, reason: 'Close Steam first' });
});
it('hides setup once every step is done or the route is ready', async () => {
  const done = { steps: [{ id: 'proton' as const, done: true, label: 'x' }], canConfigure: false, steamRunning: true };
  const f = await fixture({ setup: async () => done });
  f.unsupported();
  expect((await f.api.list('steam:70'))[0].setup).toBeUndefined();
});
it('lets Play retry after a Steam handoff that never started, but keeps file changes blocked', async () => {
  let activity: 'idle' | 'running' | 'unknown' = 'idle';
  let processes: 'idle' | 'running' | 'unknown' = 'idle';
  const f = await fixture({ activity: async () => activity, processActivity: async () => processes });
  const p = await f.api.prepare(f.install.id, 'they-hunger', 'install');
  await f.api.commit(p!.token);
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
  const p = await f.api.prepare(f.install.id, 'they-hunger', 'install');
  await f.api.commit(p!.token);
  await f.api.launch(f.install.id, 'they-hunger');
  expect(beforeLaunch).toHaveBeenCalledOnce();
  expect(beforeLaunch.mock.invocationCallOrder[0]).toBeLessThan(f.launch.mock.invocationCallOrder[0]);
  activity = 'running';
  afterExit.mockClear();
  await f.api.list('steam:70');
  expect(afterExit).not.toHaveBeenCalled();
  activity = 'idle';
  await f.api.list('steam:70');
  expect(afterExit).toHaveBeenCalledOnce();
  await f.api.withBaseLaunch(f.install, async () => 'played');
  expect(afterExit).toHaveBeenCalledTimes(2);
});
