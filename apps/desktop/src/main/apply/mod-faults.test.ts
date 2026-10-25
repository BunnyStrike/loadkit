// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest';
import { access, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { inspectModInstallation } from '../mods/installation';
import { THEY_HUNGER } from '../mods/__fixtures__/they-hunger';
import { digest } from './mod-files';
import { ModLedger } from './mod-ledger';
import { commitModTransaction, prepareModTransaction, recoverModTransaction } from './mod-transaction';

const faults = vi.hoisted(() => ({
  lowDisk: undefined as string | undefined,
  fail: undefined as ((operation: string, path: string) => boolean) | undefined,
}));
vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof import('node:fs/promises')>();
  function check(operation: string, path: string) {
    if (faults.fail?.(operation, path))
      throw Object.assign(new Error(`Injected ${operation} failure`), {
        code: operation === 'write' ? 'ENOSPC' : 'EIO',
      });
  }
  return {
    ...fs,
    statfs: async (path: string) =>
      faults.lowDisk && path.startsWith(faults.lowDisk) ? { bavail: 0, bsize: 4096 } : fs.statfs(path),
    open: async (...args: Parameters<typeof fs.open>) => {
      const fd = await fs.open(...args),
        path = String(args[0]);
      const write = fd.writeFile.bind(fd),
        sync = fd.sync.bind(fd);
      vi.spyOn(fd, 'writeFile').mockImplementation(async (...input) => {
        // A failed write can leave a partial temporary file; atomicBytes must clean it.
        if (faults.fail?.('write', path)) {
          await write(Buffer.from('partial'));
          throw Object.assign(new Error('Injected write failure'), { code: 'ENOSPC' });
        }
        return write(...input);
      });
      vi.spyOn(fd, 'sync').mockImplementation(async () => {
        check('sync', path);
        await sync();
      });
      return fd;
    },
    rename: async (from: string, to: string) => {
      check('rename', to);
      await fs.rename(from, to);
    },
    unlink: async (path: string) => {
      check('unlink', path);
      await fs.unlink(path);
    },
  };
});
const roots: string[] = [];
afterEach(async () => {
  faults.lowDisk = undefined;
  faults.fail = undefined;
  vi.restoreAllMocks();
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});
async function fixture() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'mod-disk-fault-')));
  roots.push(root);
  const game = join(root, 'steamapps/common/Half Life'),
    storage = join(root, 'ledger');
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
  const fresh = () => new ModLedger(storage, install.id, 'they-hunger'),
    ledger = fresh();
  async function staged(files: Record<string, string>, releaseId: string) {
    const stagingRoot = join(root, releaseId);
    for (const [path, bytes] of Object.entries(files)) {
      await mkdir(dirname(join(stagingRoot, path)), { recursive: true });
      await writeFile(join(stagingRoot, path), bytes);
    }
    return {
      token: releaseId,
      stagingRoot,
      release: { ...THEY_HUNGER, releaseId },
      files: Object.entries(files).map(([path, bytes]) => ({
        path,
        size: Buffer.byteLength(bytes),
        sha256: digest(Buffer.from(bytes)),
      })),
    };
  }
  async function installed() {
    await commitModTransaction(
      install,
      ledger,
      await prepareModTransaction(
        install,
        ledger,
        await staged({ 'Hunger/a': 'one', 'Hunger/old': 'old' }, 'one'),
      ),
    );
    await mkdir(join(game, 'Hunger/save'));
    await writeFile(join(game, 'Hunger/save/player.sav'), 'user save');
  }
  async function assertPrior() {
    expect(await readFile(join(game, 'Hunger/a'), 'utf8')).toBe('one');
    expect(await readFile(join(game, 'Hunger/old'), 'utf8')).toBe('old');
    expect(await readFile(join(game, 'Hunger/save/player.sav'), 'utf8')).toBe('user save');
    await expect(access(join(game, 'Hunger/new'))).rejects.toThrow();
    expect((await fresh().read()).receipt?.releaseId).toBe('one');
    expect((await fresh().read()).intent).toBeNull();
    expect((await readdir(join(game, 'Hunger'))).some((name) => name.startsWith('.loadkit-'))).toBe(false);
  }
  return { root, game, storage, install, ledger, fresh, staged, installed, assertPrior };
}
it.each(['backup', 'game'])('refuses low %s disk space before modifying the game', async (volume) => {
  const f = await fixture();
  await f.installed();
  const next = await f.staged({ 'Hunger/a': 'two' }, 'two');
  faults.lowDisk = volume === 'backup' ? f.storage : f.game;
  await expect(prepareModTransaction(f.install, f.ledger, next)).rejects.toThrow(/space/i);
  faults.lowDisk = undefined;
  await f.assertPrior();
});
it.each(['write', 'rename', 'file-sync', ...(process.platform === 'win32' ? [] : ['directory-sync'])])(
  'recovers a %s failure during an update without losing the previous release',
  async (operation) => {
    const f = await fixture();
    await f.installed();
    const intent = await prepareModTransaction(
      f.install,
      f.ledger,
      await f.staged({ 'Hunger/a': 'two', 'Hunger/new': 'new' }, 'two'),
    );
    faults.fail = (op, path) =>
      path.startsWith(join(f.game, 'Hunger')) &&
      ((operation === 'write' && op === 'write') ||
        (operation === 'rename' && op === 'rename') ||
        (operation === 'file-sync' && op === 'sync' && path.endsWith('.tmp')) ||
        (operation === 'directory-sync' && op === 'sync' && path === join(f.game, 'Hunger')));
    await expect(commitModTransaction(f.install, f.ledger, intent)).rejects.toThrow(/Injected/);
    faults.fail = undefined;
    expect((await f.fresh().read()).intent?.id).toBe(intent.id);
    expect((await readdir(join(f.game, 'Hunger'))).some((name) => name.startsWith('.loadkit-'))).toBe(false);
    await recoverModTransaction(f.install, f.fresh());
    await f.assertPrior();
  },
);
it.each([1, 2, 3])('resumes rollback after recovery operation %i fails', async (stop) => {
  const f = await fixture();
  await f.installed();
  const intent = await prepareModTransaction(
    f.install,
    f.ledger,
    await f.staged({ 'Hunger/a': 'two', 'Hunger/new': 'new' }, 'two'),
  );
  await expect(
    commitModTransaction(f.install, f.ledger, intent, async (count) => {
      if (count === intent.changes.length) throw new Error('interrupted before receipt');
    }),
  ).rejects.toThrow('interrupted before receipt');
  let count = 0;
  faults.fail = (op, path) =>
    path.startsWith(join(f.game, 'Hunger')) && ['rename', 'unlink'].includes(op) && ++count === stop;
  await expect(recoverModTransaction(f.install, f.fresh())).rejects.toThrow(/Injected/);
  expect(count).toBe(stop);
  faults.fail = undefined;
  expect((await f.fresh().read()).intent?.id).toBe(intent.id);
  await recoverModTransaction(f.install, f.fresh());
  await recoverModTransaction(f.install, f.fresh());
  await f.assertPrior();
});
it('refuses a new external edit after an interrupted rollback', async () => {
  const f = await fixture();
  await f.installed();
  const intent = await prepareModTransaction(
    f.install,
    f.ledger,
    await f.staged({ 'Hunger/a': 'two', 'Hunger/new': 'new' }, 'two'),
  );
  await expect(
    commitModTransaction(f.install, f.ledger, intent, async (count) => {
      if (count === intent.changes.length) throw new Error('interrupted');
    }),
  ).rejects.toThrow();
  faults.fail = (op, path) => op === 'unlink' && path === join(f.game, 'Hunger/new');
  await expect(recoverModTransaction(f.install, f.fresh())).rejects.toThrow(/Injected/);
  faults.fail = undefined;
  await writeFile(join(f.game, 'Hunger/a'), 'external edit');
  await expect(recoverModTransaction(f.install, f.fresh())).rejects.toThrow(/changed/);
  expect(await readFile(join(f.game, 'Hunger/a'), 'utf8')).toBe('external edit');
  expect(await readFile(join(f.game, 'Hunger/new'), 'utf8')).toBe('new');
  expect((await f.fresh().read()).intent?.id).toBe(intent.id);
});

it('never starts game writes when durable intent persistence fails', async () => {
  const f = await fixture();
  await f.installed();
  const intent = await prepareModTransaction(
    f.install,
    f.ledger,
    await f.staged({ 'Hunger/a': 'two' }, 'two'),
  );
  faults.fail = (op, path) => op === 'rename' && path === f.ledger.statePath;
  await expect(commitModTransaction(f.install, f.ledger, intent)).rejects.toThrow(/Injected/);
  faults.fail = undefined;
  await f.assertPrior();
});
it.skipIf(process.platform === 'win32')(
  'retries recovery when a restored file directory could not sync',
  async () => {
    const f = await fixture();
    await f.installed();
    const intent = await prepareModTransaction(
      f.install,
      f.ledger,
      await f.staged({ 'Hunger/a': 'two', 'Hunger/new': 'new' }, 'two'),
    );
    await expect(
      commitModTransaction(f.install, f.ledger, intent, async (count) => {
        if (count === intent.changes.length) throw new Error('interrupted');
      }),
    ).rejects.toThrow();
    faults.fail = (op, path) => op === 'sync' && path === join(f.game, 'Hunger');
    await expect(recoverModTransaction(f.install, f.fresh())).rejects.toThrow(/Injected/);
    faults.fail = undefined;
    // The rename happened before fsync failed, so retry must accept the restored bytes.
    expect(await readFile(join(f.game, 'Hunger/old'), 'utf8')).toBe('old');
    expect((await f.fresh().read()).intent?.id).toBe(intent.id);
    await recoverModTransaction(f.install, f.fresh());
    await f.assertPrior();
  },
);
