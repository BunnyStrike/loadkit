// @vitest-environment node
import { afterEach, expect, it } from 'vitest';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { ModLedger } from './mod-ledger';
const roots: string[] = [];
afterEach(async () => {
  for (const p of roots.splice(0)) await rm(p, { recursive: true, force: true });
});
async function fixture() {
  const p = await mkdtemp(join(tmpdir(), 'mod-ledger-'));
  roots.push(p);
  return new ModLedger(p, 'a'.repeat(64), 'they-hunger');
}
it('verifies backup bytes on every read', async () => {
  const l = await fixture();
  const image = await l.put(Buffer.from('original'));
  expect((await l.bytes(image)).toString()).toBe('original');
  await writeFile(l.blobPath(image.sha256), 'corrupt');
  await expect(l.bytes(image)).rejects.toThrow(/backup/i);
});
it('does not interpret corrupt or missing recorded state as new history', async () => {
  const l = await fixture();
  expect((await l.read()).receipt).toBeNull();
  await l.save({ receipt: null, intent: null });
  await writeFile(l.statePath, '{');
  await expect(l.read()).rejects.toThrow();
  await rm(l.statePath);
  await expect(l.read()).rejects.toThrow(/missing/i);
});

const ID = 'a'.repeat(64);
async function storage() {
  const p = await mkdtemp(join(tmpdir(), 'mod-ledger-'));
  roots.push(p);
  return p;
}
const v1 = (installed: { sha256: string; size: number }) => ({
  schemaVersion: 1,
  installationId: ID,
  modId: 'they-hunger',
  releaseId: 'rtsl-trilogy-steamfix-1a3e45ba',
  files: [{ path: 'Hunger/liblist.gam', original: null, installed }],
  ownedDirectories: ['Hunger'],
});
it('reads a Loadkit 0.1.57 receipt as They Hunger in Hunger, and the next save writes version 2', async () => {
  const l = await fixture();
  const installed = await l.put(Buffer.from('game "They Hunger"'));
  await l.save({ receipt: v1(installed) as never, intent: null });
  expect(JSON.parse(await readFile(l.statePath, 'utf8')).receipt.schemaVersion).toBe(1);
  const { receipt } = await l.read();
  expect(receipt).toMatchObject({ schemaVersion: 2, modId: 'they-hunger', folder: 'Hunger', releaseId: 'rtsl-trilogy-steamfix-1a3e45ba' });
  await l.save({ receipt, intent: null });
  expect(JSON.parse(await readFile(l.statePath, 'utf8')).receipt).toMatchObject({ schemaVersion: 2, modId: 'they-hunger', folder: 'Hunger' });
  expect((await l.read()).receipt).toEqual(receipt);
});
it('keeps each mod in its own ledger folder and lists the mods with history', async () => {
  const base = await storage();
  expect(await ModLedger.modIds(base, ID)).toEqual([]);
  const hunger = new ModLedger(base, ID, 'they-hunger'),
    fake = new ModLedger(base, ID, 'fake-mod');
  await hunger.save({ receipt: null, intent: null });
  await fake.save({ receipt: null, intent: null });
  await mkdir(join(base, ID), { recursive: true });
  await writeFile(join(base, ID, 'launch.json'), '{}'); // not a mod
  expect((await ModLedger.modIds(base, ID)).sort()).toEqual(['fake-mod', 'they-hunger']);
  expect(fake.directory).not.toBe(hunger.directory);
  expect(() => new ModLedger(base, ID, '../x')).toThrow();
  expect(() => new ModLedger(base, ID, 'They-Hunger')).toThrow();
});
const v2 = (installed: { sha256: string; size: number }, over: Record<string, unknown> = {}) => ({
  schemaVersion: 2,
  installationId: ID,
  modId: 'fake-mod',
  folder: 'fakemod',
  releaseId: 'fake-1',
  files: [{ path: 'fakemod/liblist.gam', original: null, installed }],
  ownedDirectories: ['fakemod'],
  ...over,
});
it('round-trips a version 2 receipt and its release snapshot', async () => {
  const base = await storage();
  const l = new ModLedger(base, ID, 'fake-mod');
  const installed = await l.put(Buffer.from('x'));
  const snapshot = { title: 'Fake Mod', archiveSha256: 'b'.repeat(64), sourceUrl: 'https://example.com/', launchArgs: ['-game', 'fakemod'], mutablePaths: ['config.cfg'] };
  await l.save({ receipt: v2(installed, { snapshot }) as never, intent: null });
  expect((await l.read()).receipt).toMatchObject({ schemaVersion: 2, folder: 'fakemod', snapshot });
});
it('refuses a receipt that names files outside its folder, another mod, or a base-game folder', async () => {
  const base = await storage();
  const l = new ModLedger(base, ID, 'fake-mod');
  const installed = await l.put(Buffer.from('x'));
  const outside = v2(installed, { files: [{ path: 'valve/liblist.gam', original: null, installed }] });
  await expect(l.save({ receipt: outside as never, intent: null })).rejects.toThrow();
  await expect(l.save({ receipt: v2(installed, { folder: 'valve', files: [{ path: 'valve/a', original: null, installed }], ownedDirectories: [] }) as never, intent: null })).rejects.toThrow();
  await expect(l.save({ receipt: v2(installed, { folder: 'a/b' }) as never, intent: null })).rejects.toThrow();
  await expect(l.save({ receipt: v2(installed, { ownedDirectories: ['elsewhere'] }) as never, intent: null })).rejects.toThrow();
  // A receipt that belongs to a different mod's ledger is not accepted when it is read back.
  await l.save({ receipt: v2(installed, { modId: 'other-mod' }) as never, intent: null });
  await expect(l.read()).rejects.toThrow(/ownership/i);
});
it('only keeps a web address it could safely open as the release page', async () => {
  const l = new ModLedger(await storage(), ID, 'fake-mod');
  const installed = await l.put(Buffer.from('x'));
  const snapshot = (sourceUrl: string) => ({ title: 'Fake Mod', archiveSha256: 'b'.repeat(64), sourceUrl, launchArgs: [], mutablePaths: [] });
  for (const bad of ['file:///etc/passwd', 'javascript:alert(1)', 'http://example.com/', 'https://exa mple.com/'])
    await expect(l.save({ receipt: v2(installed, { snapshot: snapshot(bad) }) as never, intent: null })).rejects.toThrow();
  await expect(l.save({ receipt: v2(installed, { snapshot: snapshot('https://example.com/mod/') }) as never, intent: null })).resolves.toBeUndefined();
});
it('refuses an interrupted change that mixes mods or folders', async () => {
  const base = await storage();
  const l = new ModLedger(base, ID, 'fake-mod');
  const image = await l.put(Buffer.from('x'));
  const change = { path: 'fakemod/liblist.gam', before: null, after: image };
  const intent = (next: unknown, prior: unknown, extra: Record<string, unknown> = {}) =>
    ({ id: '00000000-0000-4000-8000-000000000000', prior, next, changes: [change], directories: ['fakemod'], ...extra }) as never;
  await expect(l.save({ receipt: null, intent: intent(v2(image), null) })).resolves.toBeUndefined();
  await expect(l.save({ receipt: null, intent: intent(v2(image), v2(image, { folder: 'fakemod2', files: [], ownedDirectories: [] })) })).rejects.toThrow();
  await expect(l.save({ receipt: null, intent: intent(null, null) })).rejects.toThrow();
  await expect(l.save({ receipt: null, intent: intent(v2(image), null, { changes: [{ ...change, path: 'valve/x' }] }) })).rejects.toThrow();
});
