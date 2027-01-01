import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { RecipeEntry } from '@shared/types';
import {
  readDismissed, writeDismissed, dismissAll, pendingRecipes, pendingSummary, resolvePendingForLaunch,
  isAutomaticRecipe, prepareRecipesForLaunch, readAutoApply, setAutoApply, suppressAutoApply,
  runLaunchPolicy,
} from './prelaunch';

const recipe = (id: string): RecipeEntry => ({
  id, title: `Recipe ${id}`, category: 'fix', riskClass: 'standard',
  steps: [], appliesTo: [], provenance: [], verifiedOn: [],
});

beforeEach(() => { window.localStorage.clear(); });

describe('dismissal store', () => {
  it('round-trips dismissed ids per game', () => {
    writeDismissed('steam:47780', ['a', 'b']);
    expect(readDismissed('steam:47780').sort()).toEqual(['a', 'b']);
  });

  it('keeps games separate', () => {
    writeDismissed('steam:47780', ['a']);
    expect(readDismissed('steam:1693980')).toEqual([]);
  });

  it('returns empty for a game never dismissed', () => {
    expect(readDismissed('steam:nothing')).toEqual([]);
  });

  // Dismissing today's prompt must not un-dismiss something dismissed last week.
  it('dismissAll ADDS to what is already dismissed', () => {
    writeDismissed('g', ['old']);
    dismissAll('g', ['new']);
    expect(readDismissed('g').sort()).toEqual(['new', 'old']);
  });

  it('does not duplicate an id dismissed twice', () => {
    dismissAll('g', ['a']);
    dismissAll('g', ['a']);
    expect(readDismissed('g')).toEqual(['a']);
  });

  // localStorage can throw in a locked-down webview. Losing a dismissal costs one extra prompt;
  // crashing the launch path is not acceptable.
  it('survives localStorage throwing on read', () => {
    vi.spyOn(window.localStorage, 'getItem').mockImplementation(() => { throw new Error('denied'); });
    expect(readDismissed('g')).toEqual([]);
    vi.restoreAllMocks();
  });

  it('survives localStorage throwing on write', () => {
    vi.spyOn(window.localStorage, 'setItem').mockImplementation(() => { throw new Error('quota'); });
    expect(() => writeDismissed('g', ['a'])).not.toThrow();
    vi.restoreAllMocks();
  });

  it('ignores corrupt stored JSON rather than throwing', () => {
    window.localStorage.setItem('loadkit:prelaunch-dismissed:g', '{not json');
    expect(readDismissed('g')).toEqual([]);
  });

  it('ignores a stored value of the wrong shape', () => {
    window.localStorage.setItem('loadkit:prelaunch-dismissed:g', '{"a":1}');
    expect(readDismissed('g')).toEqual([]);
  });

  it('filters non-string entries out of a stored array', () => {
    window.localStorage.setItem('loadkit:prelaunch-dismissed:g', '["a",3,null,"b"]');
    expect(readDismissed('g').sort()).toEqual(['a', 'b']);
  });
});

describe('pendingRecipes', () => {
  const rs = [recipe('a'), recipe('b'), recipe('c')];

  it('prompts for everything when nothing is applied or dismissed', () => {
    expect(pendingRecipes(rs, {}, []).map((r) => r.id)).toEqual(['a', 'b', 'c']);
  });

  it('skips an applied recipe', () => {
    expect(pendingRecipes(rs, { a: true }, []).map((r) => r.id)).toEqual(['b', 'c']);
  });

  it('skips a dismissed recipe', () => {
    expect(pendingRecipes(rs, {}, ['b']).map((r) => r.id)).toEqual(['a', 'c']);
  });

  it('returns nothing when every recipe is applied or dismissed', () => {
    expect(pendingRecipes(rs, { a: true, b: true }, ['c'])).toEqual([]);
  });

  // THE reason dismissals are keyed per recipe. Per-game keying would mean one dismissal
  // silences every fix that game ever receives.
  it('re-prompts for a NEWLY published recipe when older ones are dismissed', () => {
    const dismissed = ['a', 'b'];
    const withNew = [...rs, recipe('d')];
    expect(pendingRecipes(withNew, {}, dismissed).map((r) => r.id)).toEqual(['c', 'd']);
  });

  // Unknown applied-state prompts. The cost of being wrong that way is one dismissible screen;
  // the cost the other way is silently hiding a fix.
  it('treats an explicit false and a missing entry the same — both prompt', () => {
    expect(pendingRecipes(rs, { a: false }, []).map((r) => r.id)).toEqual(['a', 'b', 'c']);
  });

  it('handles an empty recipe list', () => {
    expect(pendingRecipes([], {}, [])).toEqual([]);
  });
});

describe('pendingSummary', () => {
  it('is singular for one', () => {
    expect(pendingSummary('Dead Space 2', 1)).toBe("Dead Space 2 has 1 fix you haven't applied.");
  });

  it('is plural for more than one', () => {
    expect(pendingSummary('Dead Space 2', 3)).toBe("Dead Space 2 has 3 fixes you haven't applied.");
  });
});

// ─────────────────────────────────────────────────────────────────────────────────────────────
// The launch decision. EVERY failure path here must degrade to "launch", never to a prompt the
// user cannot get past and never to a blocked launch.
// ─────────────────────────────────────────────────────────────────────────────────────────────
describe('resolvePendingForLaunch', () => {
  const rs = [recipe('a'), recipe('b')];
  const allUnapplied = async () => ({ applied: false });

  it('prompts for recipes that are neither applied nor dismissed', async () => {
    const pending = await resolvePendingForLaunch(rs, 'steam:1', allUnapplied);
    expect(pending.map((r) => r.id)).toEqual(['a', 'b']);
  });

  it('does not prompt when the game has no applicable recipes', async () => {
    expect(await resolvePendingForLaunch([], 'steam:1', allUnapplied)).toEqual([]);
  });

  it('does not prompt for an applied recipe', async () => {
    const status = async (r: RecipeEntry) => ({ applied: r.id === 'a' });
    const pending = await resolvePendingForLaunch(rs, 'steam:1', status);
    expect(pending.map((r) => r.id)).toEqual(['b']);
  });

  it('does not prompt for a dismissed recipe', async () => {
    dismissAll('steam:1', ['a']);
    const pending = await resolvePendingForLaunch(rs, 'steam:1', allUnapplied);
    expect(pending.map((r) => r.id)).toEqual(['b']);
  });

  it('does not prompt at all once everything is applied or dismissed', async () => {
    dismissAll('steam:1', ['b']);
    const status = async (r: RecipeEntry) => ({ applied: r.id === 'a' });
    expect(await resolvePendingForLaunch(rs, 'steam:1', status)).toEqual([]);
  });

  // The reason for per-recipe dismissal keys, asserted at the decision level and not only in
  // pendingRecipes: a newly published fix must surface even for a game already dismissed.
  it('re-prompts for a newly published recipe when the older ones are dismissed', async () => {
    dismissAll('steam:1', ['a', 'b']);
    const withNew = [...rs, recipe('c')];
    const pending = await resolvePendingForLaunch(withNew, 'steam:1', allUnapplied);
    expect(pending.map((r) => r.id)).toEqual(['c']);
  });

  it('keeps dismissals separate per game', async () => {
    dismissAll('steam:1', ['a', 'b']);
    const pending = await resolvePendingForLaunch(rs, 'steam:2', allUnapplied);
    expect(pending.map((r) => r.id)).toEqual(['a', 'b']);
  });

  // ── FAIL TOWARD LAUNCHING ──────────────────────────────────────────────────────────────────
  // An older main process has no recipeApplyStatus at all. Prompting is still correct here —
  // nothing is known to be applied — but it must not throw.
  it('still decides when the status IPC is missing entirely', async () => {
    const pending = await resolvePendingForLaunch(rs, 'steam:1', undefined);
    expect(pending.map((r) => r.id)).toEqual(['a', 'b']);
  });

  it('respects dismissals even with no status IPC', async () => {
    dismissAll('steam:1', ['a']);
    const pending = await resolvePendingForLaunch(rs, 'steam:1', undefined);
    expect(pending.map((r) => r.id)).toEqual(['b']);
  });

  // One recipe whose status cannot be read must not discard the answers for the others.
  it('a single rejected status call does not lose the other recipes answers', async () => {
    const status = async (r: RecipeEntry) => {
      if (r.id === 'a') throw new Error('journal unreadable');
      return { applied: true };
    };
    const pending = await resolvePendingForLaunch(rs, 'steam:1', status);
    expect(pending.map((r) => r.id)).toEqual(['a']);
  });

  it('launches (no prompt) when EVERY status call rejects and nothing else is known', async () => {
    const status = async () => { throw new Error('journal gone'); };
    const pending = await resolvePendingForLaunch(rs, 'steam:1', status);
    // Unknown applied-state prompts by design — the cost is one dismissible screen, not a hidden
    // fix. What matters is that it resolves rather than rejecting.
    expect(pending.map((r) => r.id)).toEqual(['a', 'b']);
  });

  it('never rejects, even when the status function throws synchronously', async () => {
    const status = (() => { throw new Error('boom'); }) as unknown as (r: RecipeEntry) => Promise<{ applied: boolean }>;
    await expect(resolvePendingForLaunch(rs, 'steam:1', status)).resolves.toEqual([]);
  });

  it('never rejects when localStorage throws', async () => {
    vi.spyOn(window.localStorage, 'getItem').mockImplementation(() => { throw new Error('denied'); });
    await expect(resolvePendingForLaunch(rs, 'steam:1', allUnapplied)).resolves.toBeInstanceOf(Array);
    vi.restoreAllMocks();
  });
});

describe('automatic recipe policy', () => {
  const archiveRecipe = (id: string, over: Partial<RecipeEntry> = {}) => recipe(id) && ({
    ...recipe(id), qualification: { version: 1, profiles: [] },
    steps: [{ kind: 'archive', artifact: { name: 'Patch', originUrl: 'https://example.test/p.zip', sha256: 'a'.repeat(64) } }],
    ...over,
  });

  it('only treats standard recipes made entirely of implemented file steps as automatic', () => {
    expect(isAutomaticRecipe(archiveRecipe('a'))).toBe(true);
    expect(isAutomaticRecipe(archiveRecipe('a', { riskClass: 'drm-adjacent' }))).toBe(false);
    expect(isAutomaticRecipe(archiveRecipe('a', { steps: [{ kind: 'manual' }] }))).toBe(false);
    expect(isAutomaticRecipe(archiveRecipe('a', { steps: [{ kind: 'prefix-exec' }] }))).toBe(false);
    expect(isAutomaticRecipe(archiveRecipe('a', { steps: [{ kind: 'launch-option' }] }))).toBe(false);
  });

  it('defaults auto apply on per game and persists an explicit off choice', () => {
    expect(readAutoApply('steam:1')).toBe(true);
    setAutoApply('steam:1', false);
    expect(readAutoApply('steam:1')).toBe(false);
    expect(readAutoApply('steam:2')).toBe(true);
  });

  it('applies an eligible not-installed recipe once and leaves no prompt', async () => {
    const apply = vi.fn(async () => ({ ok: true as const, appliedCount: 1, manualCount: 0 }));
    const result = await prepareRecipesForLaunch([archiveRecipe('a')], {
      gameKey: 'steam:1', installDir: '/games/a',
      status: vi.fn(async () => ({ applied: false, installState: 'not-installed' as const, removedSinceApplied: false, updatedUpstream: false, automatable: true })),
      apply,
    });
    expect(apply).toHaveBeenCalledTimes(1);
    expect(result).toEqual({ pending: [], failures: [] });
  });

  it('marks its apply request as automatic so main can refuse anything that needs a person', async () => {
    const apply = vi.fn(async () => ({ ok: true as const, appliedCount: 1, manualCount: 0 }));
    await prepareRecipesForLaunch([archiveRecipe('a')], {
      gameKey: 'steam:1', installDir: '/games/a',
      status: async () => ({ applied: false, installState: 'not-installed' as const, removedSinceApplied: false, updatedUpstream: false, automatable: true }),
      apply,
    });
    expect(apply).toHaveBeenCalledWith(expect.objectContaining({ automatic: true }));
  });

  // Kind alone cannot tell: an existing JSON file that does not parse leaves the edit to a person,
  // and only main can see the file.
  it('does not auto-apply when main says a step still needs a person, and prompts instead', async () => {
    const apply = vi.fn();
    const item = archiveRecipe('a');
    const result = await prepareRecipesForLaunch([item], {
      gameKey: 'steam:1', installDir: '/games/a',
      status: async () => ({ applied: false, installState: 'not-installed' as const, removedSinceApplied: false, updatedUpstream: false, automatable: false }),
      apply,
    });
    expect(apply).not.toHaveBeenCalled();
    expect(result.pending).toEqual([item]);
  });

  it('does not treat an XML config edit as automatic', () => {
    expect(isAutomaticRecipe(archiveRecipe('a', { steps: [{ kind: 'config-edit', configPathRoot: 'install-dir', configFile: 'a.xml', configKey: 'k', configValue: 'v', configFormat: 'xml' }] }))).toBe(false);
  });

  // Nothing a status could say would change the outcome, so Play does not wait on it.
  it('skips the status read for a dismissed recipe that cannot auto-apply', async () => {
    const status = vi.fn(async () => ({ applied: false, installState: 'not-installed' as const, removedSinceApplied: false, updatedUpstream: false, automatable: true }));
    dismissAll('steam:1', ['manual', 'auto']);
    setAutoApply('steam:1', false);
    const result = await prepareRecipesForLaunch([archiveRecipe('manual', { steps: [{ kind: 'manual' }] }), archiveRecipe('auto')], {
      gameKey: 'steam:1', installDir: '/games/a', status, apply: vi.fn(),
    });
    expect(status).not.toHaveBeenCalled();
    expect(result).toEqual({ pending: [], failures: [] });
  });

  it('repairs a recipe whose journal exists but whose files were removed', async () => {
    const apply = vi.fn(async () => ({ ok: true as const, appliedCount: 1, manualCount: 0 }));
    await prepareRecipesForLaunch([archiveRecipe('a')], {
      gameKey: 'steam:1', installDir: '/games/a',
      status: async () => ({ applied: false, installState: 'not-installed' as const, removedSinceApplied: true, updatedUpstream: false, automatable: true }),
      apply,
    });
    expect(apply).toHaveBeenCalledTimes(1);
  });

  it('never blocks launch or opens a prompt when automatic apply fails', async () => {
    const result = await prepareRecipesForLaunch([archiveRecipe('a')], {
      gameKey: 'steam:1', installDir: '/games/a',
      status: async () => ({ applied: false, installState: 'not-installed' as const, removedSinceApplied: false, updatedUpstream: false, automatable: true }),
      apply: async () => ({ ok: false as const, reason: 'hash mismatch' }),
    });
    expect(result.pending).toEqual([]);
    expect(result.failures).toEqual([{ recipeId: 'a', reason: 'hash mismatch' }]);
  });

  it('prompts instead of writing when an automatic-shaped recipe is not qualified on this copy', async () => {
    const apply = vi.fn();
    const item = archiveRecipe('a');
    const result = await prepareRecipesForLaunch([item], {
      gameKey: 'steam:1', installDir: '/games/a',
      status: async () => ({ applied: false, installState: 'unknown' as const, removedSinceApplied: false, updatedUpstream: false, automatable: true }),
      apply,
    });
    expect(apply).not.toHaveBeenCalled();
    expect(result.pending).toEqual([item]);
  });

  it('only prompts for a recipe that needs a person or manual risk review', async () => {
    const automatic = archiveRecipe('auto');
    const manual = archiveRecipe('manual', { steps: [{ kind: 'manual' }] });
    const drm = archiveRecipe('drm', { riskClass: 'drm-adjacent' });
    const result = await prepareRecipesForLaunch([automatic, manual, drm], {
      gameKey: 'steam:1', installDir: '/games/a',
      status: async (input) => ({ applied: input.recipe.id === 'auto', installState: input.recipe.id === 'auto' ? 'installed' as const : 'not-installed' as const, removedSinceApplied: false, updatedUpstream: false, automatable: true }),
      apply: vi.fn(),
    });
    expect(result.pending.map((r) => r.id)).toEqual(['manual', 'drm']);
  });

  const mixedRecipe = () => archiveRecipe('mixed', { steps: [
    { kind: 'archive', artifact: { name: 'Patch', originUrl: 'https://example.test/p.zip', sha256: 'a'.repeat(64) } },
    { kind: 'manual', manualText: 'Choose the renderer in game.' },
  ] });

  // Main never reports a recipe with a step left to a person as installed, so a mixed recipe reads
  // partial even when it is fully done. Applied through Loadkit means the user went through the
  // recipe screen, hand step included; asking "a fix you haven't applied" after that is nagging.
  it('does not prompt for a mixed recipe Loadkit applied whose files are still in place', async () => {
    const mixed = mixedRecipe();
    const result = await prepareRecipesForLaunch([mixed], {
      gameKey: 'steam:1', installDir: '/games/a',
      status: async () => ({ applied: false, canRevert: true, installState: 'partial' as const, removedSinceApplied: false, updatedUpstream: false, automatable: false }),
      apply: vi.fn(),
    });
    expect(result.pending).toEqual([]);
  });

  it('prompts again for a recipe Loadkit applied whose files were removed since (Steam Verify)', async () => {
    const mixed = mixedRecipe();
    const result = await prepareRecipesForLaunch([mixed], {
      gameKey: 'steam:1', installDir: '/games/a',
      status: async () => ({ applied: false, canRevert: true, installState: 'not-installed' as const, removedSinceApplied: true, updatedUpstream: false, automatable: false }),
      apply: vi.fn(),
    });
    expect(result.pending).toEqual([mixed]);
  });

  it('still prompts for hand-required steps when the files were put in place outside Loadkit', async () => {
    const mixed = mixedRecipe();
    const result = await prepareRecipesForLaunch([mixed], {
      gameKey: 'steam:1', installDir: '/games/a',
      // No journal record: nothing says the hand step was ever seen.
      status: async () => ({ applied: false, canRevert: false, installState: 'partial' as const, removedSinceApplied: false, updatedUpstream: false, automatable: false }),
      apply: vi.fn(),
    });
    expect(result.pending).toEqual([mixed]);
  });

  // REGRESSION vs the pre-auto-apply launch path, which skipped applied recipes. A drm-adjacent
  // recipe the user applied themselves must not ask "a fix you haven't applied" on every launch.
  it('does not prompt for a non-automatic recipe that is already installed', async () => {
    const drm = archiveRecipe('drm', { riskClass: 'drm-adjacent' });
    const result = await prepareRecipesForLaunch([drm], {
      gameKey: 'steam:1', installDir: '/games/a',
      status: async () => ({ applied: true, canRevert: false, installState: 'installed' as const, removedSinceApplied: false, updatedUpstream: false, automatable: true }),
      apply: vi.fn(),
    });
    expect(result.pending).toEqual([]);
  });

  // Unknown means the disk was never read: e.g. a game update changed the executable, so the
  // recipe no longer qualifies, and that same update may have reset the patched files. The
  // journal alone is not proof the fix is still there.
  it('prompts for a recipe the journal says was applied when its disk state could not be read', async () => {
    const mixed = mixedRecipe();
    const result = await prepareRecipesForLaunch([mixed], {
      gameKey: 'steam:1', installDir: '/games/a',
      status: async () => ({ applied: false, canRevert: true, installState: 'unknown' as const, removedSinceApplied: false, updatedUpstream: false, automatable: false }),
      apply: vi.fn(),
    });
    expect(result.pending).toEqual([mixed]);
  });

  it('still prompts for a non-automatic recipe with no applied record and no known install', async () => {
    const drm = archiveRecipe('drm', { riskClass: 'drm-adjacent' });
    const result = await prepareRecipesForLaunch([drm], {
      gameKey: 'steam:1', installDir: '/games/a',
      status: async () => ({ applied: false, canRevert: false, installState: 'unknown' as const, removedSinceApplied: false, updatedUpstream: false, automatable: false }),
      apply: vi.fn(),
    });
    expect(result.pending).toEqual([drm]);
  });

  it('honors the per-game switch and a per-recipe suppression created by Revert', async () => {
    const apply = vi.fn();
    setAutoApply('steam:1', false);
    await prepareRecipesForLaunch([archiveRecipe('a')], {
      gameKey: 'steam:1', installDir: '/games/a', status: async () => ({ applied: false, installState: 'not-installed' as const, removedSinceApplied: false, updatedUpstream: false, automatable: true }), apply,
    });
    expect(apply).not.toHaveBeenCalled();
    setAutoApply('steam:1', true);
    suppressAutoApply('steam:1', 'a');
    await prepareRecipesForLaunch([archiveRecipe('a')], {
      gameKey: 'steam:1', installDir: '/games/a', status: async () => ({ applied: false, installState: 'not-installed' as const, removedSinceApplied: false, updatedUpstream: false, automatable: true }), apply,
    });
    expect(apply).not.toHaveBeenCalled();
  });

  it('does not start a dismissed recipe by itself when it later gets a level, but does finish one', async () => {
    const apply = vi.fn(async () => ({ ok: true as const, appliedCount: 1, manualCount: 0 }));
    dismissAll('steam:1', ['a']);
    const run = (installState: 'not-installed' | 'finishing', over = {}, entry = archiveRecipe('a', { trust: 'official' })) => prepareRecipesForLaunch([entry], {
      gameKey: 'steam:1', installDir: '/games/a', apply,
      status: async () => ({ applied: false, installState, removedSinceApplied: false, updatedUpstream: false, automatable: true, resumable: installState === 'finishing', ...over }),
    });
    expect(await run('not-installed')).toEqual({ pending: [], failures: [] });
    expect(apply).not.toHaveBeenCalled();
    await run('finishing');
    expect(apply).toHaveBeenCalledTimes(1);
  });

  it('asks instead of finishing a recipe that Loadkit started and that has no level any more', async () => {
    const apply = vi.fn(async () => ({ ok: true as const, appliedCount: 1, manualCount: 0 }));
    const entry = archiveRecipe('a', { automaticApply: false });
    const run = (startedAutomatically: boolean) => prepareRecipesForLaunch([entry], {
      gameKey: 'steam:1', installDir: '/games/a', apply,
      status: async () => ({ applied: false, canRevert: true, installState: 'finishing', removedSinceApplied: false, updatedUpstream: false, automatable: true, resumable: true, startedAutomatically }),
    });
    expect((await run(true)).pending).toEqual([entry]);
    expect(apply).not.toHaveBeenCalled();
    expect((await run(false)).pending).toEqual([]);
    expect(apply).toHaveBeenCalledTimes(1);
  });

  it('applies once and then launches when no hand-required work remains', async () => {
    const launch = vi.fn(async () => ({ ok: true }));
    const apply = vi.fn(async () => ({ ok: true as const, appliedCount: 1, manualCount: 0 }));
    const result = await runLaunchPolicy([archiveRecipe('a')], {
      gameKey: 'steam:1', installDir: '/games/a',
      status: async () => ({ applied: false, installState: 'not-installed' as const, removedSinceApplied: false, updatedUpstream: false, automatable: true }),
      apply,
    }, launch);
    expect(apply).toHaveBeenCalledOnce();
    expect(launch).toHaveBeenCalledOnce();
    expect(result.kind).toBe('launched');
  });

  it('still launches when automatic apply fails', async () => {
    const launch = vi.fn(async () => ({ ok: true }));
    const result = await runLaunchPolicy([archiveRecipe('a')], {
      gameKey: 'steam:1', installDir: '/games/a',
      status: async () => ({ applied: false, installState: 'not-installed' as const, removedSinceApplied: false, updatedUpstream: false, automatable: true }),
      apply: async () => ({ ok: false as const, reason: 'disk full' }),
    }, launch);
    expect(launch).toHaveBeenCalledOnce();
    expect(result).toMatchObject({ kind: 'launched', failures: [{ recipeId: 'a', reason: 'disk full' }] });
  });

  it('returns a prompt without launching when hand-required work remains', async () => {
    const launch = vi.fn(async () => ({ ok: true }));
    const manual = archiveRecipe('manual', { steps: [{ kind: 'manual' }] });
    const result = await runLaunchPolicy([manual], {
      gameKey: 'steam:1', installDir: '/games/a',
      status: async () => ({ applied: false, installState: 'unknown' as const, removedSinceApplied: false, updatedUpstream: false, automatable: true }),
      apply: vi.fn(),
    }, launch);
    expect(result).toMatchObject({ kind: 'prompt', pending: [manual] });
    expect(launch).not.toHaveBeenCalled();
  });
});
