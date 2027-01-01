// @vitest-environment node
import * as fs from 'node:fs';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { applyRecipe, planRecipe, recipeApplyStatus, type ApplyDeps } from './index';
import type { RecipeEntry, StepEntry } from '../../shared/types';

const step = (o: Partial<StepEntry> = {}): StepEntry => ({
  kind: 'config-edit', configPathRoot: 'prefix-userprofile', configFile: 'AppData/Local/X/renderer.ini',
  configKey: 'VSync', configValue: '0', configFormat: 'ini', ...o,
});
const recipe = (steps: StepEntry[]): RecipeEntry => ({
  id: 'r', title: 'R', category: 'fix', riskClass: 'standard', problem: 'p', introText: 'i',
  steps, appliesTo: [], provenance: [], verifiedOn: [],
});

let root: string;
let user: string;
let facts: { installDir: string; prefixUserDir: string };
beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'lk-wait-')));
  user = join(root, 'drive_c', 'users', 'steamuser');
  await mkdir(user, { recursive: true });
  facts = { installDir: join(root, 'game'), prefixUserDir: user };
});
afterEach(() => rm(root, { recursive: true, force: true }));

const target = () => join(user, 'AppData/Local/X/renderer.ini');
const gameFirstLaunch = async (content = 'VSync=1\n') => {
  await mkdir(join(user, 'AppData/Local/X'), { recursive: true });
  await writeFile(target(), content);
};
const deps = (): ApplyDeps => ({
  readFile: (p) => (existsSync(p) ? readFileSync(p, 'utf8') : null),
  exists: (p) => existsSync(p),
  readFileBytes: (p) => (existsSync(p) ? readFileSync(p) : null),
  writeFileBytes: (p, b) => writeFileSync(p, b),
  deleteFile: (p) => rmSync(p, { force: true }),
  writeFile: (p, s) => writeFileSync(p, s),
  fetch: async () => { throw new Error('no network'); },
  sha256: () => 'x',
  mkdirSync: (p, o) => void mkdirSync(p, o),
  rename: renameSync,
  journal: { userDataDir: join(root, 'ud'), fs: fs as never },
  gameKey: 'g',
  now: () => '2026-10-14T00:00:00.000Z',
});
const status = (r: RecipeEntry) => recipeApplyStatus(r, { ...deps(), facts, archiveManifest: async () => null });

describe('prefix-userprofile steps waiting for the first launch', () => {
  it('plans a missing target as waiting, not manual or refused', () => {
    const r = planRecipe(recipe([step()]), facts, deps());
    expect(r.planned).toEqual([]);
    expect(r.manual).toEqual([]);
    expect(r.refused).toEqual([]);
    expect(r.waiting).toEqual([{ stepIndex: 0, reason: 'Launch the game once so it creates its settings.' }]);
  });

  it('reports waiting-first-launch, not applied, nothing to prompt for', async () => {
    expect(await status(recipe([step()]))).toMatchObject({ applied: false, installState: 'waiting-first-launch', automatable: false });
  });

  it('an automatic apply neither fails nor journals nor creates files', async () => {
    const result = await applyRecipe(recipe([step()]), facts, { ...deps(), automatic: true });
    expect(result).toMatchObject({ ok: true, appliedCount: 0 });
    expect(existsSync(join(user, 'AppData'))).toBe(false);
    expect(existsSync(join(root, 'ud'))).toBe(false);
    expect((await status(recipe([step()]))).canRevert).toBe(false);
  });

  it('applies once the game has created its settings', async () => {
    const r = recipe([step()]);
    await applyRecipe(r, facts, { ...deps(), automatic: true });
    await gameFirstLaunch();
    expect(await status(r)).toMatchObject({ installState: 'not-installed', automatable: true });
    expect(await applyRecipe(r, facts, { ...deps(), automatic: true })).toMatchObject({ ok: true, appliedCount: 1 });
    expect(readFileSync(target(), 'utf8')).toBe('VSync=0\n');
    expect((await status(r)).installState).toBe('installed');
  });

  it('applies the ready steps now and leaves the waiting one for next launch', async () => {
    await mkdir(join(user, 'a'), { recursive: true });
    await writeFile(join(user, 'a/ready.ini'), 'K=1\n');
    const r = recipe([step({ configFile: 'a/ready.ini', configKey: 'K', configValue: '2' }), step()]);
    expect(await applyRecipe(r, facts, { ...deps(), automatic: true })).toMatchObject({ ok: true, appliedCount: 1 });
    expect(readFileSync(join(user, 'a/ready.ini'), 'utf8')).toBe('K=2\n');
    expect(await status(r)).toMatchObject({ installState: 'waiting-first-launch', applied: false, canRevert: true });
    await gameFirstLaunch();
    // Not "removed since applied": nothing was removed, the game just created its settings.
    expect(await status(r)).toMatchObject({ installState: 'finishing', resumable: true, automatable: true, removedSinceApplied: false });
  });

  it.each([['', {}], [' (managed install)', { authority: { journalKey: 'k', beforeWrite: async () => {}, assertCurrent: () => {} } }]])('remembers whether a person or Loadkit applied it first%s', async (_name, extra) => {
    await mkdir(join(user, 'a'), { recursive: true });
    const ready = (v: string) => step({ configFile: 'a/ready.ini', configKey: 'K', configValue: v });
    const reset = () => writeFile(join(user, 'a/ready.ini'), 'K=1\n');
    const apply = async (r: ReturnType<typeof recipe>, automatic: boolean) => { await reset(); await applyRecipe(r, facts, { ...deps(), ...extra, automatic }); return !!(await status(r)).startedAutomatically; };
    const r = recipe([ready('2'), step()]);
    expect(await apply(r, true)).toBe(true);
    expect(await apply(r, true)).toBe(true);
    expect(await apply(r, false)).toBe(false); // a person pressed Apply
    expect(await apply(r, true)).toBe(false); // repairing what that person applied
    expect(await apply(recipe([ready('3'), step()]), true)).toBe(true); // steps nobody approved
  });

  it('an UPDATED recipe is not finishing: it keeps the normal update state', async () => {
    await mkdir(join(user, 'a'), { recursive: true });
    await writeFile(join(user, 'a/ready.ini'), 'K=1\n');
    const before = recipe([step({ configFile: 'a/ready.ini', configKey: 'K', configValue: '2' }), step()]);
    await applyRecipe(before, facts, { ...deps(), automatic: true });
    await gameFirstLaunch();
    // A step the user never saw: same shape, different value.
    const updated = recipe([step({ configFile: 'a/ready.ini', configKey: 'K', configValue: '2' }), step({ configValue: '5' })]);
    const result = await status(updated);
    expect(result.installState).not.toBe('finishing');
    expect(result.resumable).toBeUndefined();
    expect(result.updatedUpstream).toBe(true);
  });
});

describe('containment is re-verified at write and revert time', () => {
  const swapToSymlink = async () => {
    const outside = join(root, 'outside');
    await mkdir(join(outside, 'X'), { recursive: true });
    await writeFile(join(outside, 'X/renderer.ini'), 'VSync=1\n');
    rmSync(join(user, 'AppData/Local'), { recursive: true });
    fs.symlinkSync(outside, join(user, 'AppData/Local'));
    return outside;
  };

  it('refuses a write when a directory became a symlink after planning, writing nothing outside', async () => {
    await gameFirstLaunch();
    const r = recipe([step()]);
    const plan = planRecipe(r, facts, deps());
    expect(plan.planned).toHaveLength(1);
    const { writeConfigEdit } = await import('./config-edit');
    const outside = await swapToSymlink();
    const change = plan.planned[0];
    if (change.kind !== 'config-edit') throw new Error('x');
    expect(() => writeConfigEdit(change, { writeFile: (p, s) => writeFileSync(p, s) })).toThrow(/outside the game's Wine prefix/);
    expect(readFileSync(join(outside, 'X/renderer.ini'), 'utf8')).toBe('VSync=1\n');
  });

  it('refuses to revert through a swapped symlink and leaves the outside target untouched', async () => {
    await gameFirstLaunch();
    const r = recipe([step()]);
    expect(await applyRecipe(r, facts, deps())).toMatchObject({ ok: true, appliedCount: 1 });
    const outside = await swapToSymlink();
    const { revertRecipe } = await import('./index');
    const d = deps();
    expect(await revertRecipe('r', { gameKey: 'g', writeFileBytes: d.writeFileBytes, deleteFile: d.deleteFile, journal: d.journal })).toEqual({ ok: false });
    expect(readFileSync(join(outside, 'X/renderer.ini'), 'utf8')).toBe('VSync=1\n');
  });

  it('reverts normally when nothing moved', async () => {
    await gameFirstLaunch();
    const r = recipe([step()]);
    await applyRecipe(r, facts, deps());
    const { revertRecipe } = await import('./index');
    const d = deps();
    expect(await revertRecipe('r', { gameKey: 'g', writeFileBytes: d.writeFileBytes, deleteFile: d.deleteFile, journal: d.journal })).toEqual({ ok: true });
    expect(readFileSync(target(), 'utf8')).toBe('VSync=1\n');
  });

  it('a manual apply with only waiting steps carries the reason', async () => {
    expect(await applyRecipe(recipe([step()]), facts, deps())).toMatchObject({
      ok: true, appliedCount: 0, waitingReason: 'Launch the game once so it creates its settings.' });
  });
});

describe('managed path containment', () => {
  const authority = () => ({ journalKey: 'k', beforeWrite: async () => {}, assertCurrent: () => {} });

  it('rolls back without writing through a symlink swapped in before the write', async () => {
    await gameFirstLaunch();
    const outside = join(root, 'outside');
    await mkdir(join(outside, 'X'), { recursive: true });
    await writeFile(join(outside, 'X/renderer.ini'), 'OUTSIDE\n');
    const base = deps();
    let swapped = false;
    const d: ApplyDeps = { ...base, authority: authority(), readFileBytes: (p) => {
      const bytes = base.readFileBytes(p);
      if (p === target() && !swapped) {
        swapped = true;
        rmSync(join(user, 'AppData/Local'), { recursive: true });
        fs.symlinkSync(outside, join(user, 'AppData/Local'));
      }
      return bytes;
    } };
    const result = await applyRecipe(recipe([step()]), facts, d);
    expect(result).toMatchObject({ ok: false, reason: expect.stringMatching(/outside the game's Wine prefix/) });
    expect(readFileSync(join(outside, 'X/renderer.ini'), 'utf8')).toBe('OUTSIDE\n');
  });

  it('applies normally through the managed path', async () => {
    await gameFirstLaunch();
    const result = await applyRecipe(recipe([step()]), facts, { ...deps(), authority: authority() });
    expect(result).toMatchObject({ ok: true, appliedCount: 1 });
    expect(readFileSync(target(), 'utf8')).toBe('VSync=0\n');
  });
});

describe('a dangling symlink as the final component', () => {
  it('is refused at write time and nothing is created outside', async () => {
    await gameFirstLaunch();
    const plan = planRecipe(recipe([step()]), facts, deps());
    const change = plan.planned[0];
    if (change.kind !== 'config-edit') throw new Error('x');
    const outsideFile = join(root, 'outside-new.ini');
    rmSync(target());
    fs.symlinkSync(outsideFile, target());
    const { writeConfigEdit } = await import('./config-edit');
    expect(() => writeConfigEdit(change, { writeFile: (p, s) => writeFileSync(p, s) })).toThrow(/outside the game's Wine prefix/);
    expect(existsSync(outsideFile)).toBe(false);
  });
});
