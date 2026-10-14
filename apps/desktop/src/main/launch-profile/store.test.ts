// @vitest-environment node
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProfileLayer } from '../../shared/launch-profile';
import { createLaunchProfileStore } from './store';

vi.mock('node:fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return { ...actual, rename: vi.fn(actual.rename), readFile: vi.fn(actual.readFile) };
});
const fsp = await import('node:fs/promises');

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const Z = '33333333-3333-4333-8333-333333333333';

type RecipeLayer = ProfileLayer & { source: { kind: 'recipe'; recipeId: string; journalKey: string } };
const recipe = (key: string, extra: Omit<Partial<ProfileLayer>, 'source'> = {}): RecipeLayer => ({
  source: { kind: 'recipe', recipeId: `r-${key}`, journalKey: key }, ...extra,
});

let dir: string;
let file: string;
beforeEach(async () => {
  dir = await realpath(await mkdtemp(path.join(tmpdir(), 'lp-store-')));
  file = path.join(dir, 'sub', 'launch-profiles.json');
});
afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

describe('launch profile store', () => {
  it('returns null for an unknown installation without creating the file', async () => {
    const store = createLaunchProfileStore(file);
    expect(await store.get(A)).toEqual({ profile: null });
    await expect(stat(file)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(stat(path.dirname(file))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('round-trips a user layer and persists across store instances', async () => {
    const store = createLaunchProfileStore(file);
    const profile = await store.setUserLayer(A, { runner: 'GE-Proton10-1', env: { DXVK_HUD: 'fps' } });
    expect(profile.layers).toEqual([{ source: { kind: 'user' }, runner: 'GE-Proton10-1', env: { DXVK_HUD: 'fps' } }]);
    const again = await createLaunchProfileStore(file).get(A);
    expect(again.profile).toEqual(profile);
    expect(again.profile?.installationId).toBe(A);
  });

  it('rejects an invalid user layer and leaves the file unchanged', async () => {
    const store = createLaunchProfileStore(file);
    await store.setUserLayer(A, { runner: 'one' });
    const before = await readFile(file, 'utf8');
    await expect(store.setUserLayer(A, { env: { LD_PRELOAD: 'x' } })).rejects.toThrow(/cannot be set/);
    expect(await readFile(file, 'utf8')).toBe(before);
  });

  it('applies user-tier rules to the user layer (MANGOHUD_CONFIG allowed)', async () => {
    const store = createLaunchProfileStore(file);
    await expect(store.setUserLayer(A, { env: { MANGOHUD_CONFIG: 'fps' } })).resolves.toBeTruthy();
  });

  it('applies recipe-tier rules to recipe layers and leaves the file unchanged on rejection', async () => {
    const store = createLaunchProfileStore(file);
    await store.putRecipeLayer(A, recipe('k1', { env: { DXVK_ASYNC: '1' } }));
    const before = await readFile(file, 'utf8');
    await expect(store.putRecipeLayer(A, recipe('k2', { env: { MANGOHUD_CONFIG: 'exec=x' } }))).rejects.toThrow('Recipe layer is invalid.');
    await expect(store.putRecipeLayer(A, { ...recipe('k3'), confirmedDowngrade: true })).rejects.toThrow('Recipe layer is invalid.');
    expect(await readFile(file, 'utf8')).toBe(before);
  });

  it('null removes the user layer', async () => {
    const store = createLaunchProfileStore(file);
    await store.putRecipeLayer(A, recipe('k1'));
    await store.setUserLayer(A, { runner: 'x' });
    const profile = await store.setUserLayer(A, null);
    expect(profile.layers.map(l => l.source.kind)).toEqual(['recipe']);
  });

  it('keeps a single user layer last and recipe layers before it', async () => {
    const store = createLaunchProfileStore(file);
    await store.setUserLayer(A, { runner: 'u1' });
    await store.putRecipeLayer(A, recipe('k1', { runner: 'r1' }));
    await store.putRecipeLayer(A, recipe('k2', { runner: 'r2' }));
    await store.setUserLayer(A, { runner: 'u2' });
    const { profile } = await store.get(A);
    expect(profile?.layers.map(l => l.runner)).toEqual(['r1', 'r2', 'u2']);
    expect(profile?.layers.filter(l => l.source.kind === 'user')).toHaveLength(1);
  });

  it('replaces a recipe layer by journalKey and keeps its position', async () => {
    const store = createLaunchProfileStore(file);
    await store.putRecipeLayer(A, recipe('k1', { runner: 'one' }));
    await store.putRecipeLayer(A, recipe('k2', { runner: 'two' }));
    await store.setUserLayer(A, { runner: 'user' });
    await store.putRecipeLayer(A, recipe('k1', { runner: 'one-b' }));
    const { profile } = await store.get(A);
    expect(profile?.layers.map(l => l.runner)).toEqual(['one-b', 'two', 'user']);
  });

  it('removes a recipe layer and reports whether it existed', async () => {
    const store = createLaunchProfileStore(file);
    await store.putRecipeLayer(A, recipe('k1'));
    expect(await store.removeRecipeLayer(A, 'k1')).toBe(true);
    expect(await store.removeRecipeLayer(A, 'k1')).toBe(false);
    expect(await store.removeRecipeLayer(Z, 'k1')).toBe(false);
  });

  it('records the run with a timestamp', async () => {
    const store = createLaunchProfileStore(file, () => Date.UTC(2026, 9, 14));
    await store.setUserLayer(A, { runner: 'x' });
    await store.recordRun(A, { runner: 'GE-1', order: 2 });
    const { profile } = await createLaunchProfileStore(file).get(A);
    expect(profile?.lastRunBy).toEqual({ runner: 'GE-1', order: 2, at: '2026-10-14T00:00:00.000Z' });
  });

  it('records the prefix high-water mark, keeping the maximum, and survives a layerless profile', async () => {
    const store = createLaunchProfileStore(file);
    await store.recordPrefixTouched(A, 1109);
    await store.recordPrefixTouched(A, 1000);
    expect((await createLaunchProfileStore(file).peek(A)).profile).toEqual({ installationId: A, layers: [], prefixTouchedOrder: 1109 });
    await store.setUserLayer(A, { runner: 'x' });
    await store.setUserLayer(A, null);
    expect((await store.peek(A)).profile?.prefixTouchedOrder).toBe(1109);
    await store.recordPrefixTouched(A, 1200);
    expect((await store.peek(A)).profile?.prefixTouchedOrder).toBe(1200);
  });

  it('records who made the last switch and forgets it on null', async () => {
    const store = createLaunchProfileStore(file);
    await store.recordSwitch(A, 'recipe');
    expect((await store.peek(A)).profile?.lastSwitchBy).toBe('recipe');
    await store.recordSwitch(A, 'user');
    expect((await createLaunchProfileStore(file).peek(A)).profile?.lastSwitchBy).toBe('user');
    await store.recordSwitch(A, null);
    expect((await store.peek(A)).profile).toBeNull();
    await expect(store.recordSwitch(A, 'x' as never)).rejects.toThrow('Invalid switch source.');
  });

  it('rejects an invalid prefix order and a bad id', async () => {
    const store = createLaunchProfileStore(file);
    await expect(store.recordPrefixTouched(A, Number.NaN)).rejects.toThrow('Invalid runner order.');
    await expect(store.recordPrefixTouched(A, -1)).rejects.toThrow('Invalid runner order.');
    await expect(store.recordPrefixTouched('../x', 1)).rejects.toThrow('Invalid installation id.');
  });

  it('deletes an installation', async () => {
    const store = createLaunchProfileStore(file);
    await store.setUserLayer(A, { runner: 'x' });
    await store.setUserLayer(B, { runner: 'y' });
    await store.deleteInstallation(A);
    expect((await store.get(A)).profile).toBeNull();
    expect((await store.get(B)).profile).not.toBeNull();
  });

  it('serialises concurrent writes in order', async () => {
    const store = createLaunchProfileStore(file);
    await Promise.all(Array.from({ length: 20 }, (_, i) => store.putRecipeLayer(A, recipe(`k${i}`, { runner: `r${i}` }))));
    const { profile } = await store.get(A);
    expect(profile?.layers.map(l => l.runner)).toEqual(Array.from({ length: 20 }, (_, i) => `r${i}`));
  });

  it('writes the file 0600 in a 0700 directory with no temp leftovers', async () => {
    const store = createLaunchProfileStore(file);
    await store.setUserLayer(A, { runner: 'x' });
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    expect((await stat(path.dirname(file))).mode & 0o777).toBe(0o700);
    expect(await readdir(path.dirname(file))).toEqual(['launch-profiles.json']);
  });

  it('moves a corrupt file aside, reports the notice once per installation, and keeps working', async () => {
    const store = createLaunchProfileStore(file, () => 1234);
    await store.setUserLayer(A, { runner: 'x' });
    await writeFile(file, '{ not json');
    const fresh = createLaunchProfileStore(file, () => 1234);
    expect(await fresh.get(A)).toEqual({ profile: null, notice: 'corrupt-reset' });
    expect(await fresh.get(A)).toEqual({ profile: null });
    expect(await fresh.get(B)).toEqual({ profile: null, notice: 'corrupt-reset' });
    expect((await readdir(path.dirname(file))).some(n => /^launch-profiles\.json\.corrupt-1234-[0-9a-f]{8}$/.test(n))).toBe(true);
    await fresh.setUserLayer(A, { runner: 'y' });
    expect((await fresh.get(A)).profile?.layers[0].runner).toBe('y');
  });

  it('peek returns the data but leaves the corrupt-reset notice for a later get', async () => {
    const store = createLaunchProfileStore(file, () => 1234);
    await store.setUserLayer(A, { runner: 'x' });
    await writeFile(file, '{ not json');
    const fresh = createLaunchProfileStore(file, () => 1234);
    // peek reports the unconsumed notice (so a launch can mention it) but never consumes it.
    expect(await fresh.peek(A)).toEqual({ profile: null, notice: 'corrupt-reset' });
    expect(await fresh.peek(A)).toEqual({ profile: null, notice: 'corrupt-reset' });
    expect(await fresh.get(A)).toEqual({ profile: null, notice: 'corrupt-reset' });
    expect(await fresh.peek(A)).toEqual({ profile: null });
  });

  it('treats a schema-invalid file and an oversized file as corrupt', async () => {
    const store = createLaunchProfileStore(file, () => 1);
    await store.setUserLayer(A, { runner: 'x' });
    await writeFile(file, JSON.stringify({ version: 2, profiles: {} }));
    expect((await createLaunchProfileStore(file, () => 1).get(A)).notice).toBe('corrupt-reset');
    await writeFile(file, JSON.stringify({ version: 1, profiles: {}, pad: 'x'.repeat(1024 * 1024) }));
    expect((await createLaunchProfileStore(file, () => 2).get(A)).notice).toBe('corrupt-reset');
  });

  it('refuses a write that would exceed 1 MiB with a fixed message', async () => {
    const store = createLaunchProfileStore(file);
    await store.setUserLayer(A, { runner: 'x' });
    const before = await readFile(file, 'utf8');
    let error: unknown;
    let afterLast = before;
    try {
      for (let i = 0; i < 300; i++) {
        afterLast = await readFile(file, 'utf8');
        await store.putRecipeLayer(A, recipe(`k${i}`, { env: Object.fromEntries(Array.from({ length: 1 }, () => ['DXVK_HUD', 'x'.repeat(4096)])), addArgs: Array.from({ length: 32 }, () => 'a'.repeat(1024)) }));
      }
    } catch (e) { error = e; }
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toBe('Launch profile data is too large.');
    expect((error as Error).message).not.toContain(dir);
    expect(await readFile(file, 'utf8')).toBe(afterLast);
  });

  const goodProfile = (id: string, runner: string) => ({ installationId: id, layers: [{ source: { kind: 'user' }, runner }] });

  it('drops only a malformed profile, keeps the good one, preserves original bytes aside, and notices the bad id', async () => {
    await mkdir(path.dirname(file), { recursive: true });
    const original = JSON.stringify({ version: 1, profiles: { [A]: goodProfile(A, 'keep'), [B]: { installationId: B, layers: [{ source: { kind: 'nope' } }] } } });
    await writeFile(file, original);
    const store = createLaunchProfileStore(file, () => 77);
    expect((await store.get(A)).profile?.layers[0].runner).toBe('keep');
    expect((await store.get(A)).notice).toBeUndefined();
    expect(await store.get(B)).toEqual({ profile: null, notice: 'corrupt-reset' });
    expect(await store.get(B)).toEqual({ profile: null });
    await store.setUserLayer(Z, { runner: 'z' });
    const names = (await readdir(path.dirname(file))).filter(n => n.includes('.corrupt-'));
    expect(names).toHaveLength(1);
    expect(await readFile(path.join(path.dirname(file), names[0]), 'utf8')).toBe(original);
    const stored = JSON.parse(await readFile(file, 'utf8'));
    expect(Object.keys(stored.profiles).sort()).toEqual([A, Z]);
  });

  it('keeps shape-valid layers that break safety rules as-is', async () => {
    await mkdir(path.dirname(file), { recursive: true });
    const bad = { installationId: A, layers: [{ source: { kind: 'user' }, env: { LD_PRELOAD: '/x' } }] };
    await writeFile(file, JSON.stringify({ version: 1, profiles: { [A]: bad } }));
    expect((await createLaunchProfileStore(file).get(A)).profile).toEqual(bad);
  });

  it('rejects non-UUID installation ids everywhere without polluting prototypes', async () => {
    const store = createLaunchProfileStore(file);
    for (const id of ['__proto__', 'constructor', 'a', '']) {
      await expect(store.get(id)).rejects.toThrow('Invalid installation id.');
      await expect(store.setUserLayer(id, { runner: 'x' })).rejects.toThrow('Invalid installation id.');
      await expect(store.putRecipeLayer(id, recipe('k'))).rejects.toThrow('Invalid installation id.');
      await expect(store.removeRecipeLayer(id, 'k')).rejects.toThrow('Invalid installation id.');
      await expect(store.recordRun(id, { runner: 'x', order: 1 })).rejects.toThrow('Invalid installation id.');
      await expect(store.deleteInstallation(id)).rejects.toThrow('Invalid installation id.');
    }
    expect(({} as Record<string, unknown>).layers).toBeUndefined();
    await expect(stat(file)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('does not quarantine on a non-ENOENT read error and fails with a fixed message', async () => {
    const store = createLaunchProfileStore(file);
    await store.setUserLayer(A, { runner: 'x' });
    vi.mocked(fsp.readFile).mockRejectedValueOnce(Object.assign(new Error(`EIO ${file}`), { code: 'EIO' }));
    const error = await store.get(A).catch(e => e as Error);
    expect((error as Error).message).toBe('Could not read launch profiles.');
    expect((await store.get(A)).profile?.layers[0].runner).toBe('x');
    expect((await readdir(path.dirname(file))).filter(n => n.includes('corrupt'))).toEqual([]);
  });

  it('cleans up the temp file when the rename fails', async () => {
    const store = createLaunchProfileStore(file);
    await store.setUserLayer(A, { runner: 'x' });
    const before = await readFile(file, 'utf8');
    vi.mocked(fsp.rename).mockRejectedValueOnce(Object.assign(new Error(`EXDEV ${file}`), { code: 'EXDEV' }));
    await expect(store.setUserLayer(A, { runner: 'y' })).rejects.toThrow('Could not save launch profile.');
    expect(await readdir(path.dirname(file))).toEqual(['launch-profiles.json']);
    expect(await readFile(file, 'utf8')).toBe(before);
  });

  it('replaces a symlink at the file path instead of writing through it', async () => {
    const target = path.join(dir, 'victim.json');
    await writeFile(target, JSON.stringify({ version: 1, profiles: {} }));
    await mkdir(path.dirname(file), { recursive: true });
    await symlink(target, file);
    await createLaunchProfileStore(file).setUserLayer(A, { runner: 'x' });
    expect(await readFile(target, 'utf8')).toBe(JSON.stringify({ version: 1, profiles: {} }));
    expect((await stat(file)).isFile()).toBe(true);
    expect(JSON.parse(await readFile(file, 'utf8')).profiles[A]).toBeDefined();
  });

  it('does not consume the corrupt-reset notice on write', async () => {
    const store = createLaunchProfileStore(file, () => 5);
    await store.setUserLayer(A, { runner: 'x' });
    await writeFile(file, 'garbage');
    const fresh = createLaunchProfileStore(file, () => 5);
    await fresh.setUserLayer(A, { runner: 'y' });
    expect((await fresh.get(A)).notice).toBe('corrupt-reset');
  });

  it('gives colliding quarantines distinct names', async () => {
    const store = createLaunchProfileStore(file, () => 9);
    for (let i = 0; i < 2; i++) {
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, 'garbage');
      await store.get(A);
    }
    expect((await readdir(path.dirname(file))).filter(n => n.includes('.corrupt-9-'))).toHaveLength(2);
  });
});
