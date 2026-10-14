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

  it('finishes a recipe that was applied earlier while one step waited', async () => {
    const apply = vi.fn(async () => ({ ok: true as const, appliedCount: 1, manualCount: 0 }));
    const result = await prepareRecipesForLaunch([recipe], { gameKey: 'g', installDir: '/i', apply,
      status: async () => ({ ...base, installState: 'partial', canRevert: true, removedSinceApplied: true, automatable: true, resumable: true }) });
    expect(apply).toHaveBeenCalledTimes(1);
    expect(result.pending).toEqual([]);
  });

  it.each<[string, Partial<RecipeEntry>]>([
    ['automaticApply is false', { automaticApply: false }],
    ['the risk class is not standard', { riskClass: 'drm-adjacent' as const }],
  ])('does not auto-apply a resumable recipe when %s', async (_name, override) => {
    const apply = vi.fn();
    await prepareRecipesForLaunch([{ ...recipe, ...override }], { gameKey: 'g', installDir: '/i', apply,
      status: async () => ({ ...base, installState: 'partial', canRevert: true, removedSinceApplied: true, automatable: true, resumable: true }) });
    expect(apply).not.toHaveBeenCalled();
  });
});
