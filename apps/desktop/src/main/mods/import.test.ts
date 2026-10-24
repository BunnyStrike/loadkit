// @vitest-environment node
import { afterEach, expect, it } from 'vitest';
import { mkdtemp, writeFile, rm, readdir, mkdir, copyFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { stageModArchive, validateModEntries } from './import';
import { createRequire } from 'node:module';
import { THEY_HUNGER } from './they-hunger';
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
  expect(() => validateModEntries([{ path, size: 1, kind: 'file' }])).toThrow();
});
it('rejects collisions and links before extracting', () => {
  expect(() =>
    validateModEntries([
      { path: 'Hunger/A', size: 1, kind: 'file' },
      { path: 'Hunger/a', size: 1, kind: 'file' },
    ]),
  ).toThrow(/collision/i);
  expect(() => validateModEntries([{ path: 'Hunger/link', size: 1, kind: 'link' }])).toThrow(/regular|link/i);
});
it('retains exact case, bounds output, and excludes the distributor readme from game writes', () => {
  expect(
    validateModEntries([
      { path: 'Hunger/pak0.pak', size: 8, kind: 'file' },
      { path: 'planetphillip.com.readme.txt', size: 10, kind: 'file' },
    ]),
  ).toEqual([{ path: 'Hunger/pak0.pak', size: 8, kind: 'file' }]);
  expect(() => validateModEntries([{ path: 'Hunger/big', size: 300 * 1024 * 1024, kind: 'file' }])).toThrow(
    /large|limit/i,
  );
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
