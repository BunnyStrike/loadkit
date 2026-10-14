import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RecipeApplyStatus, RecipeEntry } from '@shared/types';
import { prepareRecipesForLaunch } from './prelaunch';

const recipe: RecipeEntry = {
  id: 'r', title: 'R', category: 'fix', riskClass: 'standard', steps: [{
    kind: 'config-edit', configPathRoot: 'prefix-userprofile', configFile: 'a.ini', configKey: 'k',
    configValue: 'v', configFormat: 'ini' }], appliesTo: [], provenance: [], verifiedOn: [],
};
const base: RecipeApplyStatus = { applied: false, installState: 'waiting-first-launch', removedSinceApplied: false, updatedUpstream: false, automatable: false };

beforeEach(() => { window.localStorage.clear(); });

describe('prefix-userprofile steps in the pre-launch policy', () => {
  it('a recipe waiting for the first launch neither applies, fails, nor prompts', async () => {
    const apply = vi.fn();
    const result = await prepareRecipesForLaunch([recipe], { gameKey: 'g', installDir: '/i', status: async () => base, apply });
    expect(apply).not.toHaveBeenCalled();
    expect(result).toEqual({ pending: [], failures: [] });
  });

  it('plans again next launch: once the file exists the edit applies automatically', async () => {
    const apply = vi.fn(async () => ({ ok: true as const, appliedCount: 1, manualCount: 0 }));
    const states: RecipeApplyStatus[] = [base, { ...base, installState: 'not-installed', automatable: true }];
    const deps = { gameKey: 'g', installDir: '/i', status: async () => states.shift() as RecipeApplyStatus, apply };
    await prepareRecipesForLaunch([recipe], deps);
    expect(apply).not.toHaveBeenCalled();
    await prepareRecipesForLaunch([recipe], deps);
    expect(apply).toHaveBeenCalledTimes(1);
  });

  const finishing: RecipeApplyStatus = { ...base, installState: 'finishing', canRevert: true, automatable: true, resumable: true };

  it('finishes a recipe that was applied earlier while one step waited', async () => {
    const apply = vi.fn(async () => ({ ok: true as const, appliedCount: 1, manualCount: 0 }));
    const result = await prepareRecipesForLaunch([recipe], { gameKey: 'g', installDir: '/i', apply, status: async () => finishing });
    expect(apply).toHaveBeenCalledTimes(1);
    expect(apply).toHaveBeenCalledWith(expect.objectContaining({ automatic: true }));
    expect(result.pending).toEqual([]);
  });

  it('finishes an approved catalog recipe (automaticApply:false) after the first launch', async () => {
    const apply = vi.fn(async () => ({ ok: true as const, appliedCount: 1, manualCount: 0 }));
    const result = await prepareRecipesForLaunch([{ ...recipe, automaticApply: false }], { gameKey: 'g', installDir: '/i', apply, status: async () => finishing });
    expect(apply).toHaveBeenCalledTimes(1);
    expect(result).toEqual({ pending: [], failures: [] });
  });

  it('finishes a dismissed catalog recipe the user had already applied', async () => {
    window.localStorage.setItem('loadkit:prelaunch-dismissed:g', JSON.stringify(['r']));
    const apply = vi.fn(async () => ({ ok: true as const, appliedCount: 1, manualCount: 0 }));
    await prepareRecipesForLaunch([{ ...recipe, automaticApply: false }], { gameKey: 'g', installDir: '/i', apply, status: async () => finishing });
    expect(apply).toHaveBeenCalledTimes(1);
  });

  it('does not auto-finish a catalog recipe whose steps changed since it was applied', async () => {
    const apply = vi.fn();
    // Main never reports `finishing` for a changed recipe: it stays a plain partial/update state.
    const result = await prepareRecipesForLaunch([{ ...recipe, automaticApply: false }], { gameKey: 'g', installDir: '/i', apply,
      status: async () => ({ ...base, installState: 'partial', canRevert: true, removedSinceApplied: true, updatedUpstream: true, automatable: true }) });
    expect(apply).not.toHaveBeenCalled();
    expect(result.pending).toHaveLength(1);
  });

  it('a finishing recipe that cannot run on its own prompts instead of reading as done', async () => {
    const apply = vi.fn();
    const result = await prepareRecipesForLaunch([{ ...recipe, automaticApply: false }], { gameKey: 'g', installDir: '/i', apply,
      status: async () => ({ ...finishing, automatable: false }) });
    expect(apply).not.toHaveBeenCalled();
    expect(result.pending).toHaveLength(1);
  });

  it('never finishes by itself when the risk class is not standard, even if main says finishing', async () => {
    const apply = vi.fn();
    await prepareRecipesForLaunch([{ ...recipe, automaticApply: false, riskClass: 'drm-adjacent' as const }], { gameKey: 'g', installDir: '/i', apply,
      status: async () => finishing });
    await prepareRecipesForLaunch([{ ...recipe, riskClass: 'drm-adjacent' as const }], { gameKey: 'g', installDir: '/i', apply,
      status: async () => finishing });
    expect(apply).not.toHaveBeenCalled();
  });

  it('does not finish when automatic fixes are turned off', async () => {
    window.localStorage.setItem('loadkit:auto-apply:g', 'off');
    const apply = vi.fn();
    await prepareRecipesForLaunch([{ ...recipe, automaticApply: false }], { gameKey: 'g', installDir: '/i', apply, status: async () => finishing });
    expect(apply).not.toHaveBeenCalled();
  });
});
