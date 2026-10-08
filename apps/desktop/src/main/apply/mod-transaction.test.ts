// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest';
import { mkdtemp, mkdir, realpath, writeFile, readFile, rm, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inspectModInstallation } from '../mods/installation';
import { THEY_HUNGER } from '../mods/they-hunger';
import { digest } from './mod-files';
import { ModLedger } from './mod-ledger';
import { prepareModTransaction, commitModTransaction, recoverModTransaction } from './mod-transaction';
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
  const ledger = new ModLedger(join(root, 'ledger'), install.id);
  async function staged(files: Record<string, string>, releaseId = 'one') {
    const dir = join(root, 'stage-' + releaseId);
    await mkdir(dir);
    for (const [p, b] of Object.entries(files)) {
      await mkdir(join(dir, p, '..'), { recursive: true });
      await writeFile(join(dir, p), b);
    }
    return {
      token: releaseId,
      stagingRoot: dir,
      release: { ...THEY_HUNGER, releaseId },
      files: Object.entries(files).map(([path, b]) => ({
        path,
        size: Buffer.byteLength(b),
        sha256: digest(Buffer.from(b)),
      })),
    };
  }
  return { root, game, install, ledger, staged };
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
it('refuses the whole removal when a config was edited or deleted', async () => {
  const f = await fixture();
  await commitModTransaction(
    f.install,
    f.ledger,
    await prepareModTransaction(
      f.install,
      f.ledger,
      await f.staged({ 'Hunger/config.cfg': 'default', 'Hunger/a': 'safe' }),
    ),
  );
  await writeFile(join(f.game, 'Hunger/config.cfg'), 'mine');
  await expect(prepareModTransaction(f.install, f.ledger, null)).rejects.toThrow(/changed/i);
  expect(await readFile(join(f.game, 'Hunger/a'), 'utf8')).toBe('safe');
  await rm(join(f.game, 'Hunger/config.cfg'));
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
  const fresh = new ModLedger(join(f.root, 'ledger'), f.install.id);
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
  const fresh = new ModLedger(join(f.root, 'ledger'), f.install.id);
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
    receipt: {
      schemaVersion: 1,
      installationId: f.install.id,
      modId: 'they-hunger',
      releaseId: 'legacy-fixture',
      files: [{ path: 'Hunger/a', original, installed }],
      ownedDirectories: [],
    },
  });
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
