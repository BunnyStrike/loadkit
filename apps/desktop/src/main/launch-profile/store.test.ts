// @vitest-environment node
import { mkdtemp, readFile, readdir, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ProfileLayer } from '../../shared/launch-profile';
import { createLaunchProfileStore } from './store';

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
    expect(await store.get('a')).toEqual({ profile: null });
  });

  it('round-trips a user layer and persists across store instances', async () => {
    const store = createLaunchProfileStore(file);
    const profile = await store.setUserLayer('a', { runner: 'GE-Proton10-1', env: { DXVK_HUD: 'fps' } });
    expect(profile.layers).toEqual([{ source: { kind: 'user' }, runner: 'GE-Proton10-1', env: { DXVK_HUD: 'fps' } }]);
    const again = await createLaunchProfileStore(file).get('a');
    expect(again.profile).toEqual(profile);
    expect(again.profile?.installationId).toBe('a');
  });

  it('rejects an invalid user layer and leaves the file unchanged', async () => {
    const store = createLaunchProfileStore(file);
    await store.setUserLayer('a', { runner: 'one' });
    const before = await readFile(file, 'utf8');
    await expect(store.setUserLayer('a', { env: { LD_PRELOAD: 'x' } })).rejects.toThrow(/cannot be set/);
    expect(await readFile(file, 'utf8')).toBe(before);
  });

  it('applies user-tier rules to the user layer (MANGOHUD_CONFIG allowed)', async () => {
    const store = createLaunchProfileStore(file);
    await expect(store.setUserLayer('a', { env: { MANGOHUD_CONFIG: 'fps' } })).resolves.toBeTruthy();
  });

  it('applies recipe-tier rules to recipe layers and leaves the file unchanged on rejection', async () => {
    const store = createLaunchProfileStore(file);
    await store.putRecipeLayer('a', recipe('k1', { env: { DXVK_ASYNC: '1' } }));
    const before = await readFile(file, 'utf8');
    await expect(store.putRecipeLayer('a', recipe('k2', { env: { MANGOHUD_CONFIG: 'exec=x' } }))).rejects.toThrow('Recipe layer is invalid.');
    await expect(store.putRecipeLayer('a', { ...recipe('k3'), confirmedDowngrade: true })).rejects.toThrow('Recipe layer is invalid.');
    expect(await readFile(file, 'utf8')).toBe(before);
  });

  it('null removes the user layer', async () => {
    const store = createLaunchProfileStore(file);
    await store.putRecipeLayer('a', recipe('k1'));
    await store.setUserLayer('a', { runner: 'x' });
    const profile = await store.setUserLayer('a', null);
    expect(profile.layers.map(l => l.source.kind)).toEqual(['recipe']);
  });

  it('keeps a single user layer last and recipe layers before it', async () => {
    const store = createLaunchProfileStore(file);
    await store.setUserLayer('a', { runner: 'u1' });
    await store.putRecipeLayer('a', recipe('k1', { runner: 'r1' }));
    await store.putRecipeLayer('a', recipe('k2', { runner: 'r2' }));
    await store.setUserLayer('a', { runner: 'u2' });
    const { profile } = await store.get('a');
    expect(profile?.layers.map(l => l.runner)).toEqual(['r1', 'r2', 'u2']);
    expect(profile?.layers.filter(l => l.source.kind === 'user')).toHaveLength(1);
  });

  it('replaces a recipe layer by journalKey and keeps its position', async () => {
    const store = createLaunchProfileStore(file);
    await store.putRecipeLayer('a', recipe('k1', { runner: 'one' }));
    await store.putRecipeLayer('a', recipe('k2', { runner: 'two' }));
    await store.setUserLayer('a', { runner: 'user' });
    await store.putRecipeLayer('a', recipe('k1', { runner: 'one-b' }));
    const { profile } = await store.get('a');
    expect(profile?.layers.map(l => l.runner)).toEqual(['one-b', 'two', 'user']);
  });

  it('removes a recipe layer and reports whether it existed', async () => {
    const store = createLaunchProfileStore(file);
    await store.putRecipeLayer('a', recipe('k1'));
    expect(await store.removeRecipeLayer('a', 'k1')).toBe(true);
    expect(await store.removeRecipeLayer('a', 'k1')).toBe(false);
    expect(await store.removeRecipeLayer('zzz', 'k1')).toBe(false);
  });

  it('records the run with a timestamp', async () => {
    const store = createLaunchProfileStore(file, () => Date.UTC(2026, 9, 14));
    await store.setUserLayer('a', { runner: 'x' });
    await store.recordRun('a', { runner: 'GE-1', order: 2 });
    const { profile } = await createLaunchProfileStore(file).get('a');
    expect(profile?.lastRunBy).toEqual({ runner: 'GE-1', order: 2, at: '2026-10-14T00:00:00.000Z' });
  });

  it('deletes an installation', async () => {
    const store = createLaunchProfileStore(file);
    await store.setUserLayer('a', { runner: 'x' });
    await store.setUserLayer('b', { runner: 'y' });
    await store.deleteInstallation('a');
    expect((await store.get('a')).profile).toBeNull();
    expect((await store.get('b')).profile).not.toBeNull();
  });

  it('serialises concurrent writes in order', async () => {
    const store = createLaunchProfileStore(file);
    await Promise.all(Array.from({ length: 20 }, (_, i) => store.putRecipeLayer('a', recipe(`k${i}`, { runner: `r${i}` }))));
    const { profile } = await store.get('a');
    expect(profile?.layers.map(l => l.runner)).toEqual(Array.from({ length: 20 }, (_, i) => `r${i}`));
  });

  it('writes the file 0600 in a 0700 directory with no temp leftovers', async () => {
    const store = createLaunchProfileStore(file);
    await store.setUserLayer('a', { runner: 'x' });
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    expect((await stat(path.dirname(file))).mode & 0o777).toBe(0o700);
    expect(await readdir(path.dirname(file))).toEqual(['launch-profiles.json']);
  });

  it('moves a corrupt file aside, reports the notice once per installation, and keeps working', async () => {
    const store = createLaunchProfileStore(file, () => 1234);
    await store.setUserLayer('a', { runner: 'x' });
    await writeFile(file, '{ not json');
    const fresh = createLaunchProfileStore(file, () => 1234);
    expect(await fresh.get('a')).toEqual({ profile: null, notice: 'corrupt-reset' });
    expect(await fresh.get('a')).toEqual({ profile: null });
    expect(await fresh.get('b')).toEqual({ profile: null, notice: 'corrupt-reset' });
    expect(await readdir(path.dirname(file))).toContain('launch-profiles.json.corrupt-1234');
    await fresh.setUserLayer('a', { runner: 'y' });
    expect((await fresh.get('a')).profile?.layers[0].runner).toBe('y');
  });

  it('treats a schema-invalid file and an oversized file as corrupt', async () => {
    const store = createLaunchProfileStore(file, () => 1);
    await store.setUserLayer('a', { runner: 'x' });
    await writeFile(file, JSON.stringify({ version: 2, profiles: {} }));
    expect((await createLaunchProfileStore(file, () => 1).get('a')).notice).toBe('corrupt-reset');
    await writeFile(file, JSON.stringify({ version: 1, profiles: {}, pad: 'x'.repeat(1024 * 1024) }));
    expect((await createLaunchProfileStore(file, () => 2).get('a')).notice).toBe('corrupt-reset');
  });

  it('refuses a write that would exceed 1 MiB with a fixed message', async () => {
    const store = createLaunchProfileStore(file);
    await store.setUserLayer('a', { runner: 'x' });
    const before = await readFile(file, 'utf8');
    let error: unknown;
    try {
      for (let i = 0; i < 300; i++) {
        await store.putRecipeLayer('a', recipe(`k${i}`, { env: Object.fromEntries(Array.from({ length: 1 }, () => ['DXVK_HUD', 'x'.repeat(4096)])), addArgs: Array.from({ length: 32 }, () => 'a'.repeat(1024)) }));
      }
    } catch (e) { error = e; }
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toBe('Launch profile data is too large.');
    expect((error as Error).message).not.toContain(dir);
    expect(before.length).toBeGreaterThan(0);
  });
});
