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
async function fixture() {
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
