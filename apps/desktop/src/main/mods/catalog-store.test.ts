// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createModsCacheStore } from './catalog-store';
import { syncDirectory } from '../apply/mod-files';

vi.mock('../apply/mod-files', async (original) => {
  const files = await original<typeof import('../apply/mod-files')>();
  return { ...files, syncDirectory: vi.fn(files.syncDirectory) };
});

const roots: string[] = [];
afterEach(async () => {
  for (const p of roots.splice(0)) await rm(p, { recursive: true, force: true });
});
async function fixture() {
  const userData = await mkdtemp(join(tmpdir(), 'mods-store-'));
  roots.push(userData);
  return { userData, dir: join(userData, 'mods-catalog'), store: createModsCacheStore(userData) };
}
const floor = (version: number) => ({ version, approvalSha256: String(version).repeat(64).slice(0, 64) });

it('reports nothing stored before the first write', async () => {
  const f = await fixture();
  expect(await f.store.read()).toBeNull();
  expect(await f.store.readFloor()).toBeNull();
});
it('keeps the record and the floor in their own files under mods-catalog, apart from the v2/v3 cache', async () => {
  const f = await fixture();
  await f.store.write({ manifest: { a: 1 }, snapshot: 'c25hcA==' });
  await f.store.writeFloor(floor(2));
  expect((await readdir(f.dir)).sort()).toEqual(['floor.json', 'record.json']);
  expect(await f.store.read()).toEqual({ manifest: { a: 1 }, snapshot: 'c25hcA==' });
  expect(await f.store.readFloor()).toEqual(floor(2));
});
it('compares and raises the floor: a lower version never replaces a higher one', async () => {
  const f = await fixture();
  await f.store.writeFloor(floor(3));
  await f.store.writeFloor(floor(2));
  expect(await f.store.readFloor()).toEqual(floor(3));
  await f.store.writeFloor(floor(4));
  expect(await f.store.readFloor()).toEqual(floor(4));
});
it('keeps the highest floor when writes overlap', async () => {
  const f = await fixture();
  await Promise.all([5, 1, 9, 3, 7, 2, 8].map((v) => f.store.writeFloor(floor(v))));
  expect(await f.store.readFloor()).toEqual(floor(9));
});
it('writes through a temporary file and leaves none behind', async () => {
  const f = await fixture();
  await Promise.all([f.store.writeFloor(floor(1)), f.store.write({ manifest: 1, snapshot: '' })]);
  expect((await readdir(f.dir)).every((name) => !name.includes('.tmp'))).toBe(true);
});
it('throws on an unreadable or invalid floor instead of treating it as absent', async () => {
  const f = await fixture();
  await f.store.writeFloor(floor(1));
  for (const bad of ['{', '[]', JSON.stringify({ version: 0, approvalSha256: 'a'.repeat(64) }), JSON.stringify({ ...floor(1), extra: 1 }), JSON.stringify({ version: 2, approvalSha256: 'nope' })]) {
    await writeFile(join(f.dir, 'floor.json'), bad);
    await expect(f.store.readFloor()).rejects.toThrow();
    // It never silently replaces what it cannot read: only reset() does that.
    await expect(f.store.writeFloor(floor(9))).rejects.toThrow();
    expect(await readFile(join(f.dir, 'floor.json'), 'utf8')).toBe(bad);
  }
});
it('reset removes both files so the catalog starts clean', async () => {
  const f = await fixture();
  await f.store.write({ manifest: 1, snapshot: '' });
  await writeFile(join(f.dir, 'floor.json'), 'garbage');
  await f.store.reset();
  expect(await f.store.read()).toBeNull();
  expect(await f.store.readFloor()).toBeNull();
  await f.store.reset(); // nothing left to remove is fine
  await f.store.writeFloor(floor(1));
  expect(await f.store.readFloor()).toEqual(floor(1));
});
it('syncs the folder after each rename so the floor and record survive a crash', async () => {
  const f = await fixture();
  vi.mocked(syncDirectory).mockClear();
  await f.store.writeFloor(floor(1));
  await f.store.write({ manifest: 1, snapshot: '' });
  expect(vi.mocked(syncDirectory).mock.calls).toEqual([[f.dir], [f.dir]]);
  // A floor that could not be made durable is an error, not a success.
  vi.mocked(syncDirectory).mockRejectedValueOnce(new Error('EIO'));
  await expect(f.store.writeFloor(floor(2))).rejects.toThrow('EIO');
});
