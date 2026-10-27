// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, mkdir, realpath, writeFile, readFile, rm, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inspectModInstallation } from '../mods/installation';
import { THEY_HUNGER } from '../mods/__fixtures__/they-hunger';
import { FAKE_MOD, FAKE_MOD_FILES } from '../mods/__fixtures__/fake-mod';
import type { ModRelease } from '../../shared/mods';
import { digest } from './mod-files';
import { ModLedger } from './mod-ledger';
import { prepareModTransaction, commitModTransaction, foreignFiles, recoverModTransaction } from './mod-transaction';
const roots: string[] = [];
afterEach(async () => {
  for (const p of roots.splice(0)) await rm(p, { recursive: true, force: true });
});
async function fixture() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'mod-transaction-')));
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
  const ledger = new ModLedger(join(root, 'ledger'), install.id, 'they-hunger');
  async function staged(files: Record<string, string>, releaseId = 'one', base: ModRelease = THEY_HUNGER) {
    const dir = join(root, 'stage-' + releaseId);
    await mkdir(dir);
    for (const [p, b] of Object.entries(files)) {
      await mkdir(join(dir, p, '..'), { recursive: true });
      await writeFile(join(dir, p), b);
    }
    return {
      token: releaseId,
      stagingRoot: dir,
      release: { ...base, releaseId },
      files: Object.entries(files).map(([path, b]) => ({
        path,
        size: Buffer.byteLength(b),
        sha256: digest(Buffer.from(b)),
      })),
    };
  }
  const ledgerFor = (modId: string) => new ModLedger(join(root, 'ledger'), install.id, modId);
  return { root, game, install, ledger, ledgerFor, staged };
}
it('updates obsolete files and removes owned files while preserving user saves', async () => {
  const f = await fixture();
  const first = await f.staged({ 'Hunger/a.txt': 'one', 'Hunger/old.txt': 'old' });
  await commitModTransaction(f.install, f.ledger, await prepareModTransaction(f.install, f.ledger, first));
  await mkdir(join(f.game, 'Hunger/save'));
  await writeFile(join(f.game, 'Hunger/save/mine.sav'), 'save');
  const next = await f.staged({ 'Hunger/a.txt': 'two', 'Hunger/new.txt': 'new' }, 'two');
  await commitModTransaction(f.install, f.ledger, await prepareModTransaction(f.install, f.ledger, next));
  expect(await readFile(join(f.game, 'Hunger/a.txt'), 'utf8')).toBe('two');
  await expect(access(join(f.game, 'Hunger/old.txt'))).rejects.toThrow();
  await commitModTransaction(f.install, f.ledger, await prepareModTransaction(f.install, f.ledger, null));
  expect(await readFile(join(f.game, 'Hunger/save/mine.sav'), 'utf8')).toBe('save');
  await expect(access(join(f.game, 'Hunger/a.txt'))).rejects.toThrow();
});
it('refuses the whole removal when a file the mod owns was edited or deleted', async () => {
  const f = await fixture();
  await commitModTransaction(
    f.install,
    f.ledger,
    await prepareModTransaction(
      f.install,
      f.ledger,
      await f.staged({ 'Hunger/liblist.gam': 'default', 'Hunger/a': 'safe' }, 'one', { ...THEY_HUNGER, mutablePaths: [] }),
    ),
  );
  await writeFile(join(f.game, 'Hunger/liblist.gam'), 'mine');
  await expect(prepareModTransaction(f.install, f.ledger, null)).rejects.toThrow(/changed/i);
  expect(await readFile(join(f.game, 'Hunger/a'), 'utf8')).toBe('safe');
  await rm(join(f.game, 'Hunger/liblist.gam'));
  await expect(prepareModTransaction(f.install, f.ledger, null)).rejects.toThrow(/changed/i);
});
it('recovers an interrupted update to the previous release, and recovery is repeatable', async () => {
  const f = await fixture();
  await commitModTransaction(
    f.install,
    f.ledger,
    await prepareModTransaction(
      f.install,
      f.ledger,
      await f.staged({ 'Hunger/a': 'one', 'Hunger/b': 'one' }),
    ),
  );
  const intent = await prepareModTransaction(
    f.install,
    f.ledger,
    await f.staged({ 'Hunger/a': 'two', 'Hunger/b': 'two' }, 'two'),
  );
  await expect(
    commitModTransaction(f.install, f.ledger, intent, async (n) => {
      if (n === 1) throw new Error('power loss');
    }),
  ).rejects.toThrow('power loss');
  const fresh = new ModLedger(join(f.root, 'ledger'), f.install.id, 'they-hunger');
  await recoverModTransaction(f.install, fresh);
  expect(await readFile(join(f.game, 'Hunger/a'), 'utf8')).toBe('one');
  expect((await fresh.read()).receipt?.releaseId).toBe('one');
  await recoverModTransaction(f.install, fresh);
});
it('preserves an external edit during interrupted operation and retains recovery evidence', async () => {
  const f = await fixture();
  const intent = await prepareModTransaction(
    f.install,
    f.ledger,
    await f.staged({ 'Hunger/a': 'one', 'Hunger/b': 'one' }),
  );
  await expect(
    commitModTransaction(f.install, f.ledger, intent, async () => {
      throw new Error('stop');
    }),
  ).rejects.toThrow();
  await writeFile(join(f.game, 'Hunger/a'), 'external');
  await expect(recoverModTransaction(f.install, f.ledger)).rejects.toThrow(/changed/i);
  expect(await readFile(join(f.game, 'Hunger/a'), 'utf8')).toBe('external');
  expect((await f.ledger.read()).intent).not.toBeNull();
});
it('refuses an existing untracked mod directory without changing it', async () => {
  const f = await fixture();
  await mkdir(join(f.game, 'Hunger'));
  await writeFile(join(f.game, 'Hunger/a'), 'external');
  await expect(
    prepareModTransaction(f.install, f.ledger, await f.staged({ 'Hunger/a': 'one' })),
  ).rejects.toThrow(/unmanaged/i);
  expect(await readFile(join(f.game, 'Hunger/a'), 'utf8')).toBe('external');
});

it.each([1, 2, 3])(
  'rolls back an update interrupted after operation %i, including deletion',
  async (stop) => {
    const f = await fixture();
    await commitModTransaction(
      f.install,
      f.ledger,
      await prepareModTransaction(
        f.install,
        f.ledger,
        await f.staged({ 'Hunger/a': 'one', 'Hunger/old': 'old' }),
      ),
    );
    const intent = await prepareModTransaction(
      f.install,
      f.ledger,
      await f.staged({ 'Hunger/a': 'two', 'Hunger/new': 'new' }, 'two'),
    );
    await expect(
      commitModTransaction(f.install, f.ledger, intent, async (n) => {
        if (n === stop) throw new Error('interrupted');
      }),
    ).rejects.toThrow();
    await recoverModTransaction(f.install, f.ledger);
    expect(await readFile(join(f.game, 'Hunger/a'), 'utf8')).toBe('one');
    expect(await readFile(join(f.game, 'Hunger/old'), 'utf8')).toBe('old');
    await expect(access(join(f.game, 'Hunger/new'))).rejects.toThrow();
  },
);
it('keeps the intent if final receipt persistence fails, and a fresh instance recovers it', async () => {
  const f = await fixture(),
    intent = await prepareModTransaction(f.install, f.ledger, await f.staged({ 'Hunger/a': 'one' }));
  const save = f.ledger.save.bind(f.ledger);
  let writes = 0;
  vi.spyOn(f.ledger, 'save').mockImplementation(async (state) => {
    if (++writes === 2) throw new Error('disk unavailable');
    await save(state);
  });
  await expect(commitModTransaction(f.install, f.ledger, intent)).rejects.toThrow('disk unavailable');
  const fresh = new ModLedger(join(f.root, 'ledger'), f.install.id, 'they-hunger');
  expect((await fresh.read()).intent).not.toBeNull();
  await recoverModTransaction(f.install, fresh);
  await expect(access(join(f.game, 'Hunger/a'))).rejects.toThrow();
});
it('refuses missing backup bytes before changing installed files', async () => {
  const f = await fixture();
  await commitModTransaction(
    f.install,
    f.ledger,
    await prepareModTransaction(f.install, f.ledger, await f.staged({ 'Hunger/a': 'one' })),
  );
  await rm(f.ledger.blobPath(digest(Buffer.from('one'))));
  await expect(prepareModTransaction(f.install, f.ledger, null)).rejects.toThrow();
  expect(await readFile(join(f.game, 'Hunger/a'), 'utf8')).toBe('one');
});
it('retains the first baseline across updates and restores it when a file becomes obsolete', async () => {
  const f = await fixture(),
    original = await f.ledger.put(Buffer.from('baseline')),
    installed = await f.ledger.put(Buffer.from('previous'));
  await mkdir(join(f.game, 'Hunger'));
  await writeFile(join(f.game, 'Hunger/a'), 'previous');
  await f.ledger.save({
    intent: null,
    // The shape Loadkit 0.1.57 wrote.
    receipt: {
      schemaVersion: 1,
      installationId: f.install.id,
      modId: 'they-hunger',
      releaseId: 'legacy-fixture',
      files: [{ path: 'Hunger/a', original, installed }],
      ownedDirectories: [],
    } as never,
  });
  expect(JSON.parse(await readFile(f.ledger.statePath, 'utf8')).receipt.schemaVersion).toBe(1);
  expect((await f.ledger.read()).receipt).toMatchObject({ schemaVersion: 2, modId: 'they-hunger', folder: 'Hunger' });
  await commitModTransaction(
    f.install,
    f.ledger,
    await prepareModTransaction(f.install, f.ledger, await f.staged({ 'Hunger/a': 'newer' }, 'newer')),
  );
  expect((await f.ledger.read()).receipt?.files[0].original).toEqual(original);
  await commitModTransaction(
    f.install,
    f.ledger,
    await prepareModTransaction(f.install, f.ledger, await f.staged({ 'Hunger/b': 'new' }, 'without-a')),
  );
  expect(await readFile(join(f.game, 'Hunger/a'), 'utf8')).toBe('baseline');
  await commitModTransaction(f.install, f.ledger, await prepareModTransaction(f.install, f.ledger, null));
  expect(await readFile(join(f.game, 'Hunger/a'), 'utf8')).toBe('baseline');
});
it('writes version 2 receipts from the first transaction that touches a version 1 history', async () => {
  const f = await fixture(),
    installed = await f.ledger.put(Buffer.from('previous'));
  await mkdir(join(f.game, 'Hunger'));
  await writeFile(join(f.game, 'Hunger/a'), 'previous');
  await f.ledger.save({
    intent: null,
    receipt: {
      schemaVersion: 1,
      installationId: f.install.id,
      modId: 'they-hunger',
      releaseId: 'legacy-fixture',
      files: [{ path: 'Hunger/a', original: null, installed }],
      ownedDirectories: ['Hunger'],
    } as never,
  });
  await commitModTransaction(
    f.install,
    f.ledger,
    await prepareModTransaction(f.install, f.ledger, await f.staged({ 'Hunger/a': 'newer' }, 'newer')),
  );
  const saved = JSON.parse(await readFile(f.ledger.statePath, 'utf8')).receipt;
  expect(saved).toMatchObject({ schemaVersion: 2, modId: 'they-hunger', folder: 'Hunger', releaseId: 'newer' });
  expect(saved.snapshot).toMatchObject({ title: 'They Hunger', launchArgs: [], mutablePaths: ['config.cfg', 'SAVE/', 'custom.hpk'] });
});
it('recovers an interrupted transaction written by Loadkit 0.1.57', async () => {
  const f = await fixture();
  const previous = await f.ledger.put(Buffer.from('previous')),
    interrupted = await f.ledger.put(Buffer.from('half-written'));
  await mkdir(join(f.game, 'Hunger'));
  await writeFile(join(f.game, 'Hunger/a'), 'half-written');
  const receipt = (image: typeof previous, releaseId: string) => ({
    schemaVersion: 1,
    installationId: f.install.id,
    modId: 'they-hunger',
    releaseId,
    files: [{ path: 'Hunger/a', original: null, installed: image }],
    ownedDirectories: ['Hunger'],
  });
  await f.ledger.save({
    receipt: receipt(previous, 'old') as never,
    intent: {
      id: '00000000-0000-4000-8000-000000000000',
      prior: receipt(previous, 'old'),
      next: receipt(interrupted, 'new'),
      changes: [{ path: 'Hunger/a', before: previous, after: interrupted }],
      directories: ['Hunger'],
    } as never,
  });
  await recoverModTransaction(f.install, f.ledger);
  expect(await readFile(join(f.game, 'Hunger/a'), 'utf8')).toBe('previous');
  expect((await f.ledger.read()).receipt).toMatchObject({ schemaVersion: 2, releaseId: 'old', folder: 'Hunger' });
});
describe('a second mod in its own folder, with files the game rewrites', () => {
  async function install(f: Awaited<ReturnType<typeof fixture>>, files: Record<string, string>, releaseId: string, release: ModRelease = FAKE_MOD) {
    const l = f.ledgerFor('fake-mod');
    await commitModTransaction(f.install, l, await prepareModTransaction(f.install, l, await f.staged(files, releaseId, release)));
    return l;
  }
  it('installs both mods side by side and removes one without touching the other', async () => {
    const f = await fixture();
    await commitModTransaction(f.install, f.ledger, await prepareModTransaction(f.install, f.ledger, await f.staged({ 'Hunger/a': 'hunger' })));
    const l = await install(f, FAKE_MOD_FILES, 'fake-1');
    expect(await readFile(join(f.game, 'fakemod/cl_dlls/client.dll'), 'utf8')).toBe('client-dll-bytes');
    expect((await l.read()).receipt).toMatchObject({ modId: 'fake-mod', folder: 'fakemod' });
    await commitModTransaction(f.install, l, await prepareModTransaction(f.install, l, null));
    await expect(access(join(f.game, 'fakemod/cl_dlls/client.dll'))).rejects.toThrow();
    expect(await readFile(join(f.game, 'fakemod/config.cfg'), 'utf8')).toBe('sensitivity 3\n'); // the game's own file stays
    expect(await readFile(join(f.game, 'Hunger/a'), 'utf8')).toBe('hunger');
    expect((await f.ledger.read()).receipt?.releaseId).toBe('one');
  });
  it('lets the game rewrite config and saves, and keeps them through update and remove', async () => {
    const f = await fixture();
    const l = await install(f, FAKE_MOD_FILES, 'fake-1');
    await writeFile(join(f.game, 'fakemod/config.cfg'), 'sensitivity 9\n');
    await mkdir(join(f.game, 'fakemod/SAVE'));
    await writeFile(join(f.game, 'fakemod/SAVE/x'), 'my save');
    // A new release: a changed DLL and a changed default config. The person's config wins.
    const next = { ...FAKE_MOD_FILES, 'fakemod/cl_dlls/client.dll': 'client-dll-v2', 'fakemod/config.cfg': 'sensitivity 5\n' };
    await commitModTransaction(f.install, l, await prepareModTransaction(f.install, l, await f.staged(next, 'fake-2', FAKE_MOD)));
    expect(await readFile(join(f.game, 'fakemod/cl_dlls/client.dll'), 'utf8')).toBe('client-dll-v2');
    expect(await readFile(join(f.game, 'fakemod/config.cfg'), 'utf8')).toBe('sensitivity 9\n');
    expect(await readFile(join(f.game, 'fakemod/SAVE/x'), 'utf8')).toBe('my save');
    // A deleted default is put back by an update; an edited one is not touched by remove either.
    await commitModTransaction(f.install, l, await prepareModTransaction(f.install, l, null));
    expect(await readFile(join(f.game, 'fakemod/config.cfg'), 'utf8')).toBe('sensitivity 9\n');
    expect(await readFile(join(f.game, 'fakemod/SAVE/x'), 'utf8')).toBe('my save');
    await expect(access(join(f.game, 'fakemod/cl_dlls/client.dll'))).rejects.toThrow();
    expect((await l.read()).receipt).toBeNull();
  });
  it('installs again over what a removed copy left for the game, but not over anyone else\'s files', async () => {
    const f = await fixture();
    const l = await install(f, FAKE_MOD_FILES, 'fake-1');
    await writeFile(join(f.game, 'fakemod/config.cfg'), 'sensitivity 9\n');
    await commitModTransaction(f.install, l, await prepareModTransaction(f.install, l, null));
    expect(await foreignFiles(f.install, 'fakemod', FAKE_MOD.mutablePaths)).toEqual([]);
    await commitModTransaction(f.install, l, await prepareModTransaction(f.install, l, await f.staged(FAKE_MOD_FILES, 'fake-1b', FAKE_MOD)));
    expect(await readFile(join(f.game, 'fakemod/config.cfg'), 'utf8')).toBe('sensitivity 9\n');
    expect(await readFile(join(f.game, 'fakemod/cl_dlls/client.dll'), 'utf8')).toBe('client-dll-bytes');
    await commitModTransaction(f.install, l, await prepareModTransaction(f.install, l, null));
    await writeFile(join(f.game, 'fakemod/other.txt'), 'someone else');
    expect(await foreignFiles(f.install, 'fakemod', FAKE_MOD.mutablePaths)).toEqual(['fakemod/other.txt']);
    await expect(prepareModTransaction(f.install, l, await f.staged(FAKE_MOD_FILES, 'fake-1c', FAKE_MOD))).rejects.toThrow(/unmanaged/);
    expect(await foreignFiles(f.install, 'neverthere', [])).toBeNull();
  });
  it('installs again over what Half-Life itself wrote into the folder, even with nothing listed in the release', async () => {
    const f = await fixture();
    const bare = { ...FAKE_MOD, mutablePaths: [] };
    const l = await install(f, FAKE_MOD_FILES, 'fake-1', bare);
    // Played: config and a save, a spray (in whatever case the game used), the player-model preview, a muted player
    // and two screenshots (map name + four digits).
    const written = ['config.cfg', 'SAVE/quick.sav', 'custom.hpk', 'TempDecal.wad', 'Logos/Remapped.bmp', 'models/player/remapped.bmp', 'voice_ban.dt', 'start0000.bmp', 'start0001.tga'];
    for (const p of written) {
      await mkdir(join(f.game, 'fakemod', p, '..'), { recursive: true });
      await writeFile(join(f.game, 'fakemod', p), 'from the game');
    }
    await commitModTransaction(f.install, l, await prepareModTransaction(f.install, l, null));
    expect(await foreignFiles(f.install, 'fakemod', [])).toEqual([]);
    await commitModTransaction(f.install, l, await prepareModTransaction(f.install, l, await f.staged(FAKE_MOD_FILES, 'fake-1b', bare)));
    for (const p of written) expect(await readFile(join(f.game, 'fakemod', p), 'utf8')).toBe('from the game');
    // Only those exact names: anything else is still someone else's.
    await commitModTransaction(f.install, l, await prepareModTransaction(f.install, l, null));
    for (const p of ['remapped.bmp', 'Logos/mine.bmp', 'maps/start0000.bmp', 'notes.txt']) {
      await mkdir(join(f.game, 'fakemod', p, '..'), { recursive: true });
      await writeFile(join(f.game, 'fakemod', p), 'someone else');
    }
    expect((await foreignFiles(f.install, 'fakemod', []))?.sort()).toEqual(
      ['fakemod/Logos/mine.bmp', 'fakemod/maps/start0000.bmp', 'fakemod/notes.txt', 'fakemod/remapped.bmp'],
    );
  });
  it('still updates and removes a file the mod ships under a name Half-Life also writes, but never its config', async () => {
    const f = await fixture();
    const bare = { ...FAKE_MOD, mutablePaths: [] };
    const files = { ...FAKE_MOD_FILES, 'fakemod/title0001.bmp': 'title-v1', 'fakemod/tempdecal.wad': 'decal-v1' };
    const l = await install(f, files, 'fake-1', bare);
    const next = { ...files, 'fakemod/title0001.bmp': 'title-v2', 'fakemod/tempdecal.wad': 'decal-v2' };
    await commitModTransaction(f.install, l, await prepareModTransaction(f.install, l, await f.staged(next, 'fake-2', bare)));
    expect(await readFile(join(f.game, 'fakemod/title0001.bmp'), 'utf8')).toBe('title-v2');
    expect(await readFile(join(f.game, 'fakemod/tempdecal.wad'), 'utf8')).toBe('decal-v2');
    // The game rewrites the config the mod shipped, unlisted: Remove keeps it and takes everything the mod shipped.
    await writeFile(join(f.game, 'fakemod/config.cfg'), 'sensitivity 9\n');
    await commitModTransaction(f.install, l, await prepareModTransaction(f.install, l, null));
    await expect(access(join(f.game, 'fakemod/title0001.bmp'))).rejects.toThrow();
    await expect(access(join(f.game, 'fakemod/tempdecal.wad'))).rejects.toThrow();
    expect(await readFile(join(f.game, 'fakemod/config.cfg'), 'utf8')).toBe('sensitivity 9\n');
  });
  it('restores a default the game deleted when the mod updates', async () => {
    const f = await fixture();
    const l = await install(f, FAKE_MOD_FILES, 'fake-1');
    await rm(join(f.game, 'fakemod/config.cfg'));
    await commitModTransaction(f.install, l, await prepareModTransaction(f.install, l, await f.staged(FAKE_MOD_FILES, 'fake-2', FAKE_MOD)));
    expect(await readFile(join(f.game, 'fakemod/config.cfg'), 'utf8')).toBe('sensitivity 3\n');
  });
  it('still refuses to touch a changed file that is not the game\'s own', async () => {
    const f = await fixture();
    const l = await install(f, FAKE_MOD_FILES, 'fake-1');
    await writeFile(join(f.game, 'fakemod/cl_dlls/client.dll'), 'patched by hand');
    await expect(prepareModTransaction(f.install, l, null)).rejects.toThrow(/changed/i);
    await expect(prepareModTransaction(f.install, l, await f.staged(FAKE_MOD_FILES, 'fake-2', FAKE_MOD))).rejects.toThrow(/changed/i);
    expect(await readFile(join(f.game, 'fakemod/cl_dlls/client.dll'), 'utf8')).toBe('patched by hand');
  });
  it('refuses staged files outside the mod folder, and a different mod or folder over an installed one', async () => {
    const f = await fixture();
    const l = f.ledgerFor('fake-mod');
    await expect(prepareModTransaction(f.install, l, await f.staged({ 'valve/liblist.gam': 'x' }, 'outside', FAKE_MOD))).rejects.toThrow(/inside the mod folder/);
    await install(f, FAKE_MOD_FILES, 'fake-1');
    const moved = { ...FAKE_MOD, root: 'otherfolder' };
    await expect(prepareModTransaction(f.install, l, await f.staged({ 'otherfolder/a': 'x' }, 'moved', moved))).rejects.toThrow(/changed/);
    await expect(prepareModTransaction(f.install, f.ledger, await f.staged(FAKE_MOD_FILES, 'wrong-ledger', FAKE_MOD))).rejects.toThrow();
  });
  it('remembers enough of the release to keep the game\'s files safe when the catalog no longer lists it', async () => {
    const f = await fixture();
    const l = await install(f, FAKE_MOD_FILES, 'fake-1');
    expect((await l.read()).receipt?.snapshot).toMatchObject({
      title: 'Fake Mod', launchArgs: ['-console'], mutablePaths: ['config.cfg', 'SAVE/'],
      input: 'gamepad', display: { aspect: '16:10', maxHeight: 900, restoreAfterExit: false },
    });
  });
});
