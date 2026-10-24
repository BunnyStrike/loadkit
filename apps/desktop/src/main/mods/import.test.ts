// @vitest-environment node
import { afterEach, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { mkdtemp, writeFile, rm, readdir, mkdir, copyFile, readFile, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { stageModArchive, validateModEntries } from './import';
import { makeArchive, pinned } from './__fixtures__/archives';
import { NSIS_REFUSAL } from './unpack-nsis';
import { createRequire } from 'node:module';
import { THEY_HUNGER } from './__fixtures__/they-hunger';
import { FAKE_MOD } from './__fixtures__/fake-mod';
const roots: string[] = [];
afterEach(async () => {
  for (const p of roots.splice(0)) await rm(p, { recursive: true, force: true });
});
it('refuses unrecognized bytes without extracting or leaving staged content', async () => {
  const root = await mkdtemp(join(tmpdir(), 'mod-import-'));
  roots.push(root);
  const source = join(root, 'input.7z');
  await writeFile(source, 'not the mod');
  await expect(stageModArchive(source, join(root, 'staging'), THEY_HUNGER)).rejects.toThrow(
    /archive|release/i,
  );
  expect(await readdir(root)).toEqual(['input.7z', 'staging']);
  expect(await readdir(join(root, 'staging'))).toEqual([]);
});
it.each([
  '../bad',
  '/tmp/bad',
  'Hunger/../../bad',
  'Hunger/a\\b',
  'Hunger/a:b',
  'Hunger/CON',
  'Hunger/a.',
  'Hunger/a\n.txt',
  'valve/file',
])('refuses unsafe target %s', (path) => {
  expect(() => validateModEntries([{ path, size: 1, kind: 'file' }], THEY_HUNGER)).toThrow();
});
it('rejects collisions and links before extracting', () => {
  expect(() =>
    validateModEntries([
      { path: 'Hunger/A', size: 1, kind: 'file' },
      { path: 'Hunger/a', size: 1, kind: 'file' },
    ], THEY_HUNGER),
  ).toThrow(/collision/i);
  expect(() => validateModEntries([{ path: 'Hunger/link', size: 1, kind: 'link' }], THEY_HUNGER)).toThrow(/regular|link/i);
});
it('retains exact case, bounds output, and excludes the distributor readme from game writes', () => {
  expect(
    validateModEntries([
      { path: 'Hunger/pak0.pak', size: 8, kind: 'file' },
      { path: 'planetphillip.com.readme.txt', size: 10, kind: 'file' },
    ], THEY_HUNGER),
  ).toEqual([{ path: 'Hunger/pak0.pak', size: 8, kind: 'file' }]);
  expect(() => validateModEntries([{ path: 'Hunger/big', size: 300 * 1024 * 1024, kind: 'file' }], THEY_HUNGER)).toThrow(
    /large|limit/i,
  );
});
it('checks entries against the release\'s own folder, not a fixed one', () => {
  expect(validateModEntries([{ path: 'fakemod/a', size: 1, kind: 'file' }, { path: 'fakemod', size: 0, kind: 'directory' }], FAKE_MOD)).toEqual([
    { path: 'fakemod/a', size: 1, kind: 'file' },
  ]);
  expect(() => validateModEntries([{ path: 'Hunger/a', size: 1, kind: 'file' }], FAKE_MOD)).toThrow(/Unsafe/);
  expect(() => validateModEntries([{ path: 'fakemod/a', size: 1, kind: 'file' }], THEY_HUNGER)).toThrow(/Unsafe/);
  expect(() => validateModEntries([{ path: 'fakemod', size: 1, kind: 'file' }], FAKE_MOD)).toThrow(/Unsafe/);
});
it('skips ignored entries, named from the mod folder or from the top of the archive', () => {
  const release = { ...FAKE_MOD, ignore: ['readme.txt', 'docs/', 'top.txt'] };
  expect(
    validateModEntries(
      [
        { path: 'fakemod/a', size: 1, kind: 'file' },
        { path: 'fakemod/readme.txt', size: 1, kind: 'file' },
        { path: 'fakemod/DOCS/guide.html', size: 1, kind: 'file' },
        { path: 'top.txt', size: 1, kind: 'file' },
        { path: 'fakemod/sub/readme.txt', size: 1, kind: 'file' },
      ],
      release,
    ).map((e) => e.path),
  ).toEqual(['fakemod/a', 'fakemod/sub/readme.txt']);
});
it('enforces the release\'s file and byte budgets, never above the ledger\'s own', () => {
  const many = (n: number) => Array.from({ length: n }, (_, i) => ({ path: `fakemod/f${i}`, size: 1, kind: 'file' }));
  expect(validateModEntries(many(100), FAKE_MOD)).toHaveLength(100);
  expect(() => validateModEntries(many(101), FAKE_MOD)).toThrow(/entry limit/);
  expect(() => validateModEntries(many(2001), { ...FAKE_MOD, maxFiles: 1_000_000 })).toThrow(/entry limit/);
  expect(() => validateModEntries([{ path: 'fakemod/a', size: 6 * 1024 * 1024, kind: 'file' }, { path: 'fakemod/b', size: 5 * 1024 * 1024, kind: 'file' }], FAKE_MOD)).toThrow(/size limit/);
});
describe('with the real archive reader', () => {
  async function base() {
    const root = await mkdtemp(join(tmpdir(), 'mod-stage-'));
    roots.push(root);
    return root;
  }
  async function archive(root: string, bytes: Buffer, name = 'download') {
    const path = join(root, name);
    await writeFile(path, bytes);
    return path;
  }
  it('stages a plain archive under the release\'s own folder and skips its ignored files', async () => {
    const root = await base();
    const bytes = await makeArchive({ 'fakemod/liblist.gam': 'game', 'fakemod/maps/start.bsp': 'bsp', 'readme.txt': 'hi' }, 'zip');
    const release = pinned({ ...FAKE_MOD, unpack: { kind: 'none' }, ignore: ['readme.txt'] }, bytes);
    const staged = await stageModArchive(await archive(root, bytes), join(root, 'staging'), release);
    expect(staged.files.map((f) => f.path).sort()).toEqual(['fakemod/liblist.gam', 'fakemod/maps/start.bsp']);
    expect(await readFile(join(staged.stagingRoot, 'fakemod/maps/start.bsp'), 'utf8')).toBe('bsp');
    await expect(access(join(staged.stagingRoot, 'readme.txt'))).rejects.toThrow();
  }, 60000);
  it('refuses a plain archive whose files are not in the release\'s folder, leaving nothing staged', async () => {
    const root = await base();
    const bytes = await makeArchive({ 'Hunger/liblist.gam': 'game' }, '7z');
    const release = pinned({ ...FAKE_MOD, archive: { ...FAKE_MOD.archive, format: '7z' }, unpack: { kind: 'none' } }, bytes);
    await expect(stageModArchive(await archive(root, bytes), join(root, 'staging'), release)).rejects.toThrow(/Unsafe/);
    expect(await readdir(join(root, 'staging'))).toEqual([]);
  }, 60000);
  // A real NSIS installer is read the same way (7-Zip lists and extracts its payload and ignores its script). An
  // archive stands in for the installer here so the test needs no Windows binary.
  async function withInstaller(payload: Record<string, string>, listed: Record<string, string> = payload) {
    const root = await base();
    const installer = await makeArchive(payload, '7z');
    const download = await makeArchive({ 'setup.exe': installer }, 'zip');
    const files = Object.entries(listed).map(([path, bytes]) => ({ path, size: Buffer.byteLength(bytes), sha256: createHash('sha256').update(bytes).digest('hex') }));
    const release = pinned({ ...FAKE_MOD, unpack: { kind: 'nsis', installer: 'setup.exe', files } }, download);
    return { root, release, source: await archive(root, download) };
  }
  it('unpacks an installer only when its payload is exactly the listed files', async () => {
    const payload = { 'fakemod/liblist.gam': 'game', 'fakemod/config.cfg': 'cfg', 'fakemod/cl_dlls/client.dll': 'dll' };
    const { root, release, source } = await withInstaller({ ...payload, '$PLUGINSDIR/nsis.dll': 'x', '[NSIS].nsi': 'script' }, payload);
    const staged = await stageModArchive(source, join(root, 'staging'), release);
    expect(staged.files.map((f) => f.path).sort()).toEqual(Object.keys(payload).sort());
    expect(await readFile(join(staged.stagingRoot, 'fakemod/cl_dlls/client.dll'), 'utf8')).toBe('dll');
    expect(await readdir(join(root, 'staging'))).toEqual([staged.stagingRoot.split('/').pop()]);
    expect((await readdir(staged.stagingRoot)).sort()).toEqual(['fakemod']);
  }, 60000);
  it.each([
    ['a file with different bytes', { 'fakemod/liblist.gam': 'gamE', 'fakemod/a': 'a' }],
    ['a missing file', { 'fakemod/liblist.gam': 'game' }],
    ['an extra file', { 'fakemod/liblist.gam': 'game', 'fakemod/a': 'a', 'fakemod/extra': 'x' }],
  ])('refuses %s and leaves nothing staged', async (_label, payload) => {
    const { root, release, source } = await withInstaller(payload, { 'fakemod/liblist.gam': 'game', 'fakemod/a': 'a' });
    await expect(stageModArchive(source, join(root, 'staging'), release)).rejects.toThrow(NSIS_REFUSAL);
    expect(await readdir(join(root, 'staging'))).toEqual([]);
  }, 60000);
  it('refuses an installer that is not in the download', async () => {
    const { root, release, source } = await withInstaller({ 'fakemod/a': 'a' });
    const wrong = { ...release, unpack: { ...release.unpack, installer: 'other.exe' } } as typeof release;
    await expect(stageModArchive(source, join(root, 'staging'), wrong)).rejects.toThrow(NSIS_REFUSAL);
    expect(await readdir(join(root, 'staging'))).toEqual([]);
  }, 60000);
});
it('cancellation refuses before reading the source', async () => {
  const controller = new AbortController();
  controller.abort();
  await expect(stageModArchive('/missing', '/missing', THEY_HUNGER, controller.signal)).rejects.toThrow();
});
it.skipIf(!process.env.LOADKIT_TEST_MOD_ARCHIVE)(
  'extracts the actual inspected archive and verifies DLL hashes',
  async () => {
    const root = await mkdtemp(join(tmpdir(), 'real-mod-'));
    roots.push(root);
    const staged = await stageModArchive(process.env.LOADKIT_TEST_MOD_ARCHIVE!, root, THEY_HUNGER);
    expect(staged.archiveEntryCount).toBe(125);
    const evidence = JSON.parse(
      await readFile(
        new URL('../../../../../docs/research/2026-10-07-they-hunger-evidence.json', import.meta.url),
        'utf8',
      ),
    );
    for (const file of evidence.inspectedFiles) {
      expect(staged.files.find((f) => f.path === file.path)?.sha256).toBe(file.sha256);
    }
    expect(staged.files.find((f) => f.path === 'Hunger/cl_dlls/client.dll')?.sha256).toBe(
      '09e8de1a62f4f1fae32b040678fc5b97fe5ba8f20ec44db14b29aedcf37db105',
    );
    expect(staged.files.find((f) => f.path === 'Hunger/dlls/einar.dll')?.sha256).toBe(
      '0b9c21c87dab0eec02b323eaab434cf77a2f69982bbf0a3f3f6a316fa95159d3',
    );
    expect(staged.files.some((f) => f.path === 'Hunger/pak4.pak')).toBe(true);
    expect(staged.files.every((f) => f.path.startsWith('Hunger/'))).toBe(true);
  },
  60000,
);

it.skipIf(!process.env.LOADKIT_TEST_MOD_ARCHIVE)(
  'loads the worker and WASM from the packaged resource layout',
  async () => {
    const root = await mkdtemp(join(tmpdir(), 'mod-resources-'));
    roots.push(root);
    const resources = join(root, 'archive-reader');
    await mkdir(resources);
    const require = createRequire(import.meta.url),
      modulePath = require.resolve('7z-wasm');
    await copyFile(modulePath, join(resources, '7zz.umd.js'));
    await copyFile(join(dirname(modulePath), '7zz.wasm'), join(resources, '7zz.wasm'));
    await copyFile(new URL('./sevenzip-worker.mjs', import.meta.url), join(resources, 'sevenzip-worker.mjs'));
    const staged = await stageModArchive(
      process.env.LOADKIT_TEST_MOD_ARCHIVE!,
      join(root, 'staging'),
      THEY_HUNGER,
      undefined,
      resources,
    );
    expect(staged.archiveEntryCount).toBe(125);
    expect(staged.files.some((f) => f.path === 'Hunger/pak4.pak')).toBe(true);
  },
  60000,
);
