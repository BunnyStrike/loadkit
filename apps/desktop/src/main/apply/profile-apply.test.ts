// @vitest-environment node
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import type { RecipeEntry, StepEntry } from '../../shared/types';
import { createLaunchProfileStore } from '../launch-profile/store';
import { applyRecipe, planRecipe, recipeApplyStatus, revertRecipe, type ApplyDeps, type StatusDeps } from './index';
import { readJournal } from './journal';
import type { RecipeMutationContext } from './qualified-service';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

const KEY = 'gog:123:installation:abc';
const support = { knownRunner: (id: string) => id === 'umu-ge-proton-11-9' };
const env = (protonSetting: string): StepEntry => ({ kind: 'proton-setting', target: 'loadkit-env', protonSetting });
const arg = (launchOption: string, argAction: 'add' | 'remove'): StepEntry => ({ kind: 'launch-option', target: 'loadkit-args', launchOption, argAction });
const runner = (protonSetting: string): StepEntry => ({ kind: 'proton-setting', target: 'loadkit-runner', protonSetting });
const config: StepEntry = { kind: 'config-edit', configPathRoot: 'install-dir', configFile: 'options.ini', configKey: 'VSync', configValue: '0', configFormat: 'ini' };
const recipe = (steps: StepEntry[], id = 'r1'): RecipeEntry => ({ id, title: 'Tune it', category: 'fix', riskClass: 'standard', problem: '', introText: '', steps, appliesTo: [], provenance: [], verifiedOn: [] });
const facts = { installDir: '/games/a' };

function world(options: { failConfigWrite?: boolean } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'profile-apply-'));
  dirs.push(dir);
  const store = createLaunchProfileStore(path.join(dir, 'profiles.json'));
  const installationId = randomUUID();
  const files = new Map<string, Buffer>([['/games/a/options.ini', Buffer.from('VSync=1\n')]]);
  const failures = { put: false, putOnce: false, remove: false };
  const reads: string[] = [];
  let onPut: () => void = () => {};
  const profiles = {
    get: async (id: string) => { reads.push('get'); return store.get(id); },
    peek: async (id: string) => { reads.push('peek'); return store.peek(id); },
    putRecipeLayer: async (...a: Parameters<typeof store.putRecipeLayer>) => { onPut(); if (failures.put || failures.putOnce) { failures.putOnce = false; throw new Error('put failed'); } return store.putRecipeLayer(...a); },
    removeRecipeLayer: async (...a: Parameters<typeof store.removeRecipeLayer>) => { if (failures.remove) throw new Error('remove failed'); return store.removeRecipeLayer(...a); },
  };
  const journal = { userDataDir: '/data', fs: { existsSync: (p: string) => files.has(p), readFileSync: (p: string) => files.get(p)!,
    writeFileSync: (p: string, b: Buffer) => { files.set(p, Buffer.from(b)); }, mkdirSync: () => {}, rmSync: (p: string) => { files.delete(p); } } };
  const authority: RecipeMutationContext = { journalKey: KEY, beforeWrite: async () => {}, assertCurrent: () => {} };
  const deps = (overrides: Partial<ApplyDeps> = {}): ApplyDeps => ({
    authority, gameKey: KEY, now: () => '2026-10-14T00:00:00.000Z', journal, profiles, installationId, profileSupport: support,
    exists: p => files.has(p), readFile: p => files.get(p)?.toString() ?? null, readFileBytes: p => files.get(p) ?? null,
    writeFile: (p, s) => { if (options.failConfigWrite) throw new Error('disk full'); files.set(p, Buffer.from(s)); },
    writeFileBytes: (p, b) => { files.set(p, Buffer.from(b)); }, deleteFile: p => { files.delete(p); }, mkdirSync: () => {},
    rename: (a, b) => { files.set(b, files.get(a)!); files.delete(a); }, sha256: () => 'x', fetch: async () => { throw new Error('no network'); }, ...overrides,
  });
  const status = (r: RecipeEntry, overrides: Partial<StatusDeps> = {}) => recipeApplyStatus(r, {
    ...deps(), facts, archiveManifest: async () => null, ...overrides } as StatusDeps);
  const layers = async () => (await store.get(installationId)).profile?.layers ?? [];
  const revertDeps = (overrides: object = {}) => ({ gameKey: KEY, writeFileBytes: deps().writeFileBytes, deleteFile: deps().deleteFile, journal, profiles, installationId, ...overrides });
  return { store, installationId, files, failures, reads, setOnPut: (f: () => void) => { onPut = f; }, deps, status, layers, revertDeps, journal };
}

describe('planning launch-setting steps', () => {
  it('plans profile changes next to file changes, and leaves them manual on an unmanaged install', () => {
    const w = world();
    const r = recipe([config, env('PROTON_NO_ESYNC=1'), arg('-windowed', 'add')]);
    const plan = planRecipe(r, facts, w.deps());
    expect(plan.planned.map(c => c.kind)).toEqual(['config-edit', 'profile', 'profile']);
    const unmanaged = planRecipe(r, facts, { ...w.deps(), profileSupport: undefined });
    expect(unmanaged.planned.map(c => c.kind)).toEqual(['config-edit']);
    expect(unmanaged.manual.map(m => m.stepIndex)).toEqual([1, 2]);
  });

  it('refuses the whole recipe when the merged layer breaks a limit', () => {
    const w = world();
    const many = Array.from({ length: 33 }, (_, i) => arg(`-a${i}`, 'add'));
    const plan = planRecipe(recipe(many), facts, w.deps());
    expect(plan.planned).toHaveLength(0);
    expect(plan.refused).toHaveLength(1);
  });

  it('refuses unsafe settings and unknown runners', () => {
    const w = world();
    const plan = planRecipe(recipe([env('LD_PRELOAD=/x'), arg('-auth_password=hunter2', 'add'), runner('umu-nope')]), facts, w.deps());
    expect(plan.refused.map(r => r.stepIndex)).toEqual([0, 1, 2]);
    expect(JSON.stringify(plan)).not.toContain('hunter2');
  });
});

describe('applying launch settings', () => {
  it('writes ONE recipe layer, and records it in the journal', async () => {
    const w = world();
    const r = recipe([env('PROTON_NO_ESYNC=1'), env('DXVK_HUD=fps'), arg('-windowed', 'add'), runner('umu-ge-proton-11-9')]);
    expect(await applyRecipe(r, facts, w.deps())).toMatchObject({ ok: true, appliedCount: 4 });
    const layers = await w.layers();
    expect(layers).toHaveLength(1);
    expect(layers[0]).toEqual({ source: { kind: 'recipe', recipeId: 'r1', journalKey: `${KEY}#r1`, title: 'Tune it' },
      runner: 'umu-ge-proton-11-9', env: { PROTON_NO_ESYNC: '1', DXVK_HUD: 'fps' }, addArgs: ['-windowed'] });
    expect(readJournal(w.deps().journal)[0]).toMatchObject({ recipeId: 'r1', profileLayer: { journalKey: `${KEY}#r1` } });
    expect(readJournal(w.deps().journal)[0].recovery).toBeUndefined();
  });

  it('two recipes on one installation keep separate layers', async () => {
    const w = world();
    await applyRecipe(recipe([env('PROTON_NO_ESYNC=1')], 'a'), facts, w.deps());
    await applyRecipe(recipe([env('DXVK_HUD=fps')], 'b'), facts, w.deps());
    expect((await w.layers()).map(l => l.source.kind === 'recipe' && l.source.recipeId)).toEqual(['a', 'b']);
  });

  it('mixed file and profile steps apply together', async () => {
    const w = world();
    expect(await applyRecipe(recipe([config, env('PROTON_NO_ESYNC=1')]), facts, w.deps())).toMatchObject({ ok: true });
    expect(w.files.get('/games/a/options.ini')?.toString()).toBe('VSync=0\n');
    expect(await w.layers()).toHaveLength(1);
  });

  it('a recipe update replaces the layer instead of duplicating it, and dropping the steps removes it', async () => {
    const w = world();
    await applyRecipe(recipe([env('PROTON_NO_ESYNC=1')]), facts, w.deps());
    await applyRecipe(recipe([env('PROTON_NO_ESYNC=0'), arg('-x', 'add')]), facts, w.deps());
    const layers = await w.layers();
    expect(layers).toHaveLength(1);
    expect(layers[0]).toMatchObject({ env: { PROTON_NO_ESYNC: '0' }, addArgs: ['-x'] });
    expect(await applyRecipe(recipe([config]), facts, w.deps())).toMatchObject({ ok: true });
    expect(await w.layers()).toHaveLength(0);
    expect(readJournal(w.deps().journal)[0].profileLayer).toBeUndefined();
  });

  it('a file failure leaves no layer and restores the files', async () => {
    const w = world({ failConfigWrite: true });
    const result = await applyRecipe(recipe([config, env('PROTON_NO_ESYNC=1')]), facts, w.deps());
    expect(result.ok).toBe(false);
    expect(await w.layers()).toHaveLength(0);
    expect(w.files.get('/games/a/options.ini')?.toString()).toBe('VSync=1\n');
    expect(readJournal(w.deps().journal)).toHaveLength(0);
  });

  it('a layer write failure rolls the files back and keeps the previous layer', async () => {
    const w = world();
    await applyRecipe(recipe([env('PROTON_NO_ESYNC=1')]), facts, w.deps());
    const before = JSON.stringify(await w.layers());
    const journalBefore = JSON.stringify(readJournal(w.deps().journal));
    w.failures.putOnce = true;
    const result = await applyRecipe(recipe([config, env('PROTON_NO_ESYNC=0')]), facts, w.deps());
    expect(result.ok).toBe(false);
    expect(w.files.get('/games/a/options.ini')?.toString()).toBe('VSync=1\n');
    expect(JSON.stringify(await w.layers())).toBe(before);
    expect(JSON.stringify(readJournal(w.deps().journal))).toBe(journalBefore);
  });

  it('a first-time layer write failure leaves nothing behind', async () => {
    const w = world();
    w.failures.put = true;
    expect((await applyRecipe(recipe([config, env('PROTON_NO_ESYNC=1')]), facts, w.deps())).ok).toBe(false);
    expect(w.files.get('/games/a/options.ini')?.toString()).toBe('VSync=1\n');
    expect(await w.layers()).toHaveLength(0);
    expect(readJournal(w.deps().journal)).toHaveLength(0);
  });

  it('keeps the write-ahead record, marked with the layer, when rollback itself fails', async () => {
    const w = world();
    w.failures.put = true;
    // Put fails after the files were written; make the layer rollback fail too.
    const deps = w.deps({ profiles: { ...w.deps().profiles!, removeRecipeLayer: async () => { throw new Error('remove failed'); } } });
    const result = await applyRecipe(recipe([config, env('PROTON_NO_ESYNC=1')]), facts, deps);
    expect(result).toMatchObject({ ok: false, recoveryNeeded: true });
    expect(readJournal(w.deps().journal)[0]).toMatchObject({ profileLayer: { journalKey: `${KEY}#r1` }, recovery: expect.anything() });
  });

  it('refuses before touching anything when the profile store is not wired', async () => {
    const w = world();
    const result = await applyRecipe(recipe([config, env('PROTON_NO_ESYNC=1')]), facts, w.deps({ profiles: undefined }));
    expect(result.ok).toBe(false);
    expect(w.files.get('/games/a/options.ini')?.toString()).toBe('VSync=1\n');
    expect(readJournal(w.deps().journal)).toHaveLength(0);
  });

  it('does not apply launch settings without managed authority', async () => {
    const w = world();
    const result = await applyRecipe(recipe([config, env('PROTON_NO_ESYNC=1')]), facts, w.deps({ authority: undefined }));
    expect(result.ok).toBe(false);
    expect(w.files.get('/games/a/options.ini')?.toString()).toBe('VSync=1\n');
    expect(await w.layers()).toHaveLength(0);
  });
});

describe('reverting launch settings', () => {
  it('removes the layer and restores files', async () => {
    const w = world();
    await applyRecipe(recipe([config, env('PROTON_NO_ESYNC=1')]), facts, w.deps());
    expect(await revertRecipe('r1', w.revertDeps() as never)).toEqual({ ok: true });
    expect(await w.layers()).toHaveLength(0);
    expect(w.files.get('/games/a/options.ini')?.toString()).toBe('VSync=1\n');
    expect(readJournal(w.deps().journal)).toHaveLength(0);
  });

  it('leaves the recipe applied and revertible when the layer cannot be removed', async () => {
    const w = world();
    await applyRecipe(recipe([config, env('PROTON_NO_ESYNC=1')]), facts, w.deps());
    w.failures.remove = true;
    expect(await revertRecipe('r1', w.revertDeps() as never)).toEqual({ ok: false });
    w.failures.remove = false;
    expect(w.files.get('/games/a/options.ini')?.toString()).toBe('VSync=0\n');
    expect(await revertRecipe('r1', w.revertDeps() as never)).toEqual({ ok: true });
  });

  it('treats the layer as already gone when the installation has no profile store (deleted)', async () => {
    const w = world();
    await applyRecipe(recipe([config, env('PROTON_NO_ESYNC=1')]), facts, w.deps());
    expect(await revertRecipe('r1', w.revertDeps({ profiles: undefined, installationId: undefined }) as never)).toEqual({ ok: true });
    expect(w.files.get('/games/a/options.ini')?.toString()).toBe('VSync=1\n');
    expect(readJournal(w.deps().journal)).toHaveLength(0);
  });

  it('only removes its own recipe layer', async () => {
    const w = world();
    await applyRecipe(recipe([env('PROTON_NO_ESYNC=1')], 'a'), facts, w.deps());
    await applyRecipe(recipe([env('DXVK_HUD=fps')], 'b'), facts, w.deps());
    await revertRecipe('a', w.revertDeps() as never);
    expect((await w.layers()).map(l => l.source.kind === 'recipe' && l.source.recipeId)).toEqual(['b']);
  });
});

describe('status of launch settings', () => {
  it('is absent before apply, installed after, and not installed after the layer is removed', async () => {
    const w = world();
    const r = recipe([env('PROTON_NO_ESYNC=1'), arg('-x', 'add')]);
    expect(await w.status(r)).toMatchObject({ applied: false, installState: 'not-installed', automatable: true });
    await applyRecipe(r, facts, w.deps());
    expect(await w.status(r)).toMatchObject({ applied: true, installState: 'installed', canRevert: true, updatedUpstream: false });
    await w.store.removeRecipeLayer(w.installationId, `${KEY}#r1`);
    expect(await w.status(r)).toMatchObject({ applied: false, installState: 'not-installed', removedSinceApplied: true });
  });

  it('reports an update when the recipe steps change, and is installed again after re-apply', async () => {
    const w = world();
    await applyRecipe(recipe([env('PROTON_NO_ESYNC=1')]), facts, w.deps());
    const updated = recipe([env('PROTON_NO_ESYNC=0')]);
    expect(await w.status(updated)).toMatchObject({ applied: false, updatedUpstream: true });
    await applyRecipe(updated, facts, w.deps());
    expect(await w.status(updated)).toMatchObject({ applied: true, updatedUpstream: false });
  });

  it('a mixed recipe is partial when only the file part survived', async () => {
    const w = world();
    const r = recipe([config, env('PROTON_NO_ESYNC=1')]);
    await applyRecipe(r, facts, w.deps());
    await w.store.removeRecipeLayer(w.installationId, `${KEY}#r1`);
    expect(await w.status(r)).toMatchObject({ applied: false, installState: 'partial' });
  });

  it('is unknown, not absent, when the store cannot be read', async () => {
    const w = world();
    const r = recipe([env('PROTON_NO_ESYNC=1')]);
    await applyRecipe(r, facts, w.deps());
    const status = await w.status(r, { profiles: { peek: async () => { throw new Error('unreadable'); } } });
    expect(status).toEqual({ applied: false, canRevert: true, installState: 'unknown', removedSinceApplied: false, updatedUpstream: false, automatable: true });
  });

  it('is not automatable on an unmanaged install', async () => {
    const w = world();
    expect(await w.status(recipe([env('PROTON_NO_ESYNC=1')]), { profileSupport: undefined })).toMatchObject({ automatable: false, applied: false });
    expect(w.reads).toEqual([]);
  });

  it('never consumes the store notice (peek only)', async () => {
    const w = world();
    const r = recipe([env('PROTON_NO_ESYNC=1')]);
    await applyRecipe(r, facts, w.deps());
    await w.status(r);
    expect(w.reads.every(x => x === 'peek')).toBe(true);
  });
});

describe('write-ahead ordering and future targets', () => {
  it('journals the layer marker before the layer is written', async () => {
    const w = world();
    let seen: unknown;
    w.setOnPut(() => { seen = readJournal(w.deps().journal)[0]; });
    await applyRecipe(recipe([env('PROTON_NO_ESYNC=1')]), facts, w.deps());
    expect(seen).toMatchObject({ profileLayer: { journalKey: `${KEY}#r1` }, recovery: expect.anything() });
  });

  it('leaves a future loadkit target to a person without refusing the recipe', () => {
    const w = world();
    const future: StepEntry = { kind: 'proton-setting', target: 'loadkit-future', protonSetting: 'X=1' };
    const plan = planRecipe(recipe([config, future]), facts, w.deps());
    expect(plan.refused).toEqual([]);
    expect(plan.manual.map(m => m.stepIndex)).toEqual([1]);
    expect(plan.planned.map(c => c.kind)).toEqual(['config-edit']);
  });
});
