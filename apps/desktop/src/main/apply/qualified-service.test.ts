import { expect, it, vi } from 'vitest';
import { createQualifiedRecipeService, type QualifiedServiceDeps } from './qualified-service';
import type { RecipeEntry } from '../../shared/types';
const p = { store: 'steam', appId: '123', os: 'windows', arch: 'x64', launcher: 'steam', runner: 'independent', executable: 'game.exe', sha256: 'a'.repeat(64), checkedOn: '2026-09-13', evidence: 'https://example.com/test', observed: 'Tested' };
const recipe: RecipeEntry = { id: 'fix', title: 'Fix', category: 'patch', provenance: [], verifiedOn: [], riskClass: 'standard', appliesTo: ['generic-desktop'], qualification: { version: 1, profiles: [p] }, steps: [{ kind: 'archive' }] };
function setup() {
 const apply = vi.fn(async () => ({ ok: true as const, appliedCount: 1, manualCount: 0 }));
 const status = vi.fn(async () => ({ applied: false, canRevert: false, installState: 'not-installed' as const, removedSinceApplied: false, updatedUpstream: false, automatable: true }));
 const deps = { alreadyApplied: (() => false) as () => boolean, installed: () => [{ store: 'steam' as const, appId: '123', name: 'Game', installDir: '/games/a' }], games: async () => [{ id: 'game', name: 'Game', art: {}, steamAppId: '123', recipes: [recipe] }], environment: () => ({ os: 'windows', arch: 'x64', deviceClass: 'generic-desktop' }), fingerprint: vi.fn(async () => 'a'.repeat(64)), plan: vi.fn(() => ({ planned: [], refused: [], manual: [] })), status, apply } satisfies QualifiedServiceDeps;
 return { deps, apply, service: createQualifiedRecipeService(deps) };
}
const request = { recipe, gameKey: 'steam:123', installDir: '/games/a' };
it('resolves the catalog recipe and rescans the copy at apply time', async () => {
 const { deps, apply, service } = setup();
 expect((await service.plan(request)).refused).toEqual([]);
 deps.fingerprint.mockResolvedValue('b'.repeat(64));
 expect((await service.apply(request)).ok).toBe(false);
 expect(apply).not.toHaveBeenCalled();
});
it('refuses renderer-selected paths, forged recipes, missing installs and mismatched platforms before writes', async () => {
 const { deps, apply, service } = setup();
 expect((await service.apply({ ...request, installDir: '/other' })).ok).toBe(false);
 expect((await service.apply({ ...request, recipe: { ...recipe, steps: [{ kind: 'artifact', artifactDest: 'other' }] } })).ok).toBe(false);
 deps.environment = () => ({ os: 'linux', arch: 'x64', deviceClass: 'generic-desktop' });
 expect((await service.apply(request)).ok).toBe(false);
 deps.installed = () => [];
 expect((await service.apply(request)).ok).toBe(false);
 expect(apply).not.toHaveBeenCalled();
});
it('allows a qualified common fix for each explicitly listed store without transferring qualification', async () => {
 const { service, apply } = setup();
 expect((await service.apply(request)).ok).toBe(true);
 expect(apply).toHaveBeenCalledTimes(1);
 expect((await service.apply({ ...request, gameKey: 'epic:123' })).ok).toBe(false);
});
it('does not replace an existing backup on repeat application', async () => {
 const { deps, service, apply } = setup();
 deps.alreadyApplied = () => true;
 expect((await service.apply(request)).ok).toBe(false);
 expect(apply).not.toHaveBeenCalled();
});

it('resolves status through the same canonical install and qualification boundary as apply', async () => {
 const { deps, service } = setup();
 await expect(service.status(request)).resolves.toMatchObject({ installState: 'not-installed' });
 expect(deps.status).toHaveBeenCalledWith(recipe, expect.objectContaining({ installDir: '/games/a' }), 'steam:123');
 await expect(service.status({ ...request, installDir: '/forged' })).resolves.toMatchObject({ installState: 'unknown' });
 expect(deps.status).toHaveBeenCalledTimes(1);
});

// A game update changes the executable, so qualification fails. The journal still holds the undo
// point, and Revert must stay available: it restores backups and needs no qualification.
it('reports canRevert from the journal even when qualification fails', async () => {
 const { deps } = setup();
 const hasRevertRecord = vi.fn((recipeId: string, journalKey: string) => recipeId === 'fix' && journalKey === 'steam:123');
 const service = createQualifiedRecipeService({ ...deps, hasRevertRecord });
 deps.fingerprint.mockResolvedValue('b'.repeat(64));
 await expect(service.status(request)).resolves.toMatchObject({ installState: 'unknown', canRevert: true, applied: false });
 expect(deps.status).not.toHaveBeenCalled();
 // A copy that cannot be confirmed at all is not this journal entry's install.
 await expect(service.status({ ...request, installDir: '/forged' })).resolves.toMatchObject({ canRevert: false });
 hasRevertRecord.mockReturnValue(false);
 await expect(service.status(request)).resolves.toMatchObject({ canRevert: false });
});

it('uses trusted runner facts for exact Proton qualification and refuses unknown observations', async () => {
 const { deps, apply } = setup();
 const exact = { ...recipe, qualification: { version: 1, profiles: [{ ...p, runner: 'proton', runnerVersion: '10.0-4' }] } };
 deps.games = async () => [{ id: 'game', name: 'Game', art: {}, steamAppId: '123', recipes: [exact] }];
 let runner = 'proton';
 const service = createQualifiedRecipeService({ ...deps, runtimeFacts: async () => ({ runner, runnerVersion: runner === 'proton' ? '10.0-4' : undefined }) });
 expect((await service.apply({ ...request, recipe: exact })).ok).toBe(true);
 runner = 'unknown'; expect((await service.apply({ ...request, recipe: exact })).ok).toBe(false);
 expect(apply).toHaveBeenCalledTimes(1);
});

it('rechecks the locked account after asynchronous qualification before applying', async () => {
 const { deps, apply } = setup(); let authorized = true;
 deps.fingerprint.mockImplementation(async () => { authorized = false; return 'a'.repeat(64); });
 const service = createQualifiedRecipeService({ ...deps, withMutation: async (_key, operation) => operation({
   journalKey: request.gameKey, beforeWrite: async () => { if (!authorized) throw new Error('account changed'); }, assertCurrent: () => {},
 }) });
 expect(await service.apply(request)).toMatchObject({ ok: false, reason: 'account changed' });
 expect(apply).not.toHaveBeenCalled();
});

it('refuses an automatic apply for a recipe that is not automatic or still needs a person', async () => {
 const archive = { kind: 'archive', artifact: { name: 'p', originUrl: 'https://example.com/p.zip', sha256: 'b'.repeat(64) } };
 const auto: RecipeEntry = { ...recipe, steps: [archive] };
 const drm: RecipeEntry = { ...auto, id: 'drm', riskClass: 'drm-adjacent' };
 const { deps, apply } = setup();
 deps.games = async () => [{ id: 'game', name: 'Game', art: {}, steamAppId: '123', recipes: [auto, drm] }];
 const service = createQualifiedRecipeService(deps);
 expect(await service.apply({ ...request, recipe: drm, automatic: true })).toMatchObject({ ok: false });
 deps.plan.mockReturnValue({ planned: [], refused: [], manual: [{ stepIndex: 0, reason: 'xml' }] } as never);
 expect(await service.apply({ ...request, recipe: auto, automatic: true })).toMatchObject({ ok: false });
 expect(apply).not.toHaveBeenCalled();
 deps.plan.mockReturnValue({ planned: [{ kind: 'archive', stepIndex: 0, targetPath: '/games/a', artifact: archive.artifact, summary: '' }], refused: [], manual: [] } as never);
 expect(await service.apply({ ...request, recipe: auto, automatic: true })).toMatchObject({ ok: true });
 // The engine is told too, so a replan after downloading cannot slip a manual step through.
 expect(apply).toHaveBeenCalledWith(auto, expect.anything(), 'steam:123', undefined, { automatic: true });
 // A person pressing Apply in the recipe view is not an automatic request: the steps left to them
 // stay on the checklist.
 deps.plan.mockReturnValue({ planned: [], refused: [], manual: [{ stepIndex: 0, reason: 'xml' }] } as never);
 expect(await service.apply({ ...request, recipe: auto })).toMatchObject({ ok: true });
 expect(apply).toHaveBeenLastCalledWith(auto, expect.anything(), 'steam:123', undefined, { automatic: false });
});

it('refuses canonical read-only games even if executable recipes and renderer qualification are forged; journal recovery remains available', async () => {
  const { deps } = setup();
  const game = (await deps.games())[0];
  const readOnlyCatalog = { automaticApply: false as const, snapshotVerified: true, freshnessReason: 'policy-expired' as const, errorCode: null, mode: 'read-only' as const, source: 'signed-cache' as const, gameId: 'signed-id', recipes: [], version: 1, issuedAt: 0, expiresAt: 1, policyFresh: false, refreshing: false, lastCheckedAt: null, nextRefreshAt: null, error: null };
  const service = createQualifiedRecipeService({ ...deps, games: async () => [{ ...game, readOnlyCatalog }], hasRevertRecord: () => true });
  expect((await service.plan(request)).refused[0].reason).toContain('read-only');
  expect(await service.apply(request)).toMatchObject({ ok: false, reason: expect.stringContaining('read-only') });
  expect(await service.apply({ ...request, automatic: true })).toMatchObject({ ok: false });
  expect(await service.status(request)).toMatchObject({ automatable: false, canRevert: true });
  expect(deps.plan).not.toHaveBeenCalled(); expect(deps.apply).not.toHaveBeenCalled(); expect(deps.fingerprint).not.toHaveBeenCalled();
});

it('a signed-catalog policy block refuses apply (and automatic apply) but never status or plan', async () => {
  const { deps, apply } = setup();
  const blocked = vi.fn(async () => 'The game catalog could not be verified as current, so nothing was applied.');
  const service = createQualifiedRecipeService({ ...deps, applyBlocked: blocked });
  expect(await service.apply(request)).toEqual({ ok: false, reason: expect.stringContaining('could not be verified as current') });
  expect(await service.apply({ ...request, automatic: true })).toMatchObject({ ok: false });
  expect(apply).not.toHaveBeenCalled();
  expect((await service.status(request)).installState).toBe('not-installed');
  expect((await service.plan(request)).refused).toEqual([]);
  blocked.mockResolvedValue(null as never);
  expect((await service.apply(request)).ok).toBe(true);
  expect(apply).toHaveBeenCalledTimes(1);
});

it('a recipe marked automaticApply:false is never applied automatically, even if it looks automatic', async () => {
  const { deps, apply } = setup();
  const auto: RecipeEntry = { ...recipe, id: 'auto', automaticApply: false, steps: [{ kind: 'archive', artifact: { name: 'a', originUrl: 'https://x.example/a.zip', sha256: 'a'.repeat(64) } }] };
  const service = createQualifiedRecipeService({ ...deps, games: async () => [{ id: 'game', name: 'Game', art: {}, steamAppId: '123', recipes: [auto] }] });
  deps.plan.mockReturnValue({ planned: [{ kind: 'archive', stepIndex: 0, targetPath: '/games/a', artifact: auto.steps[0].artifact!, summary: '' }], refused: [], manual: [] } as never);
  expect(await service.apply({ ...request, recipe: auto, automatic: true })).toMatchObject({ ok: false });
  expect(apply).not.toHaveBeenCalled();
});

it('lets an approved catalog recipe finish automatically only when main reports it finishing', async () => {
  const { deps, apply } = setup();
  const auto: RecipeEntry = { ...recipe, id: 'auto', automaticApply: false, steps: [{ kind: 'archive', artifact: { name: 'a', originUrl: 'https://x.example/a.zip', sha256: 'a'.repeat(64) } }] };
  const service = createQualifiedRecipeService({ ...deps, games: async () => [{ id: 'game', name: 'Game', art: {}, steamAppId: '123', recipes: [auto] }] });
  deps.plan.mockReturnValue({ planned: [{ kind: 'archive', stepIndex: 0, targetPath: '/games/a', artifact: auto.steps[0].artifact!, summary: '' }], refused: [], manual: [] } as never);
  deps.status.mockResolvedValue({ applied: false, canRevert: true, installState: 'finishing' as never, removedSinceApplied: false, updatedUpstream: false, automatable: true, resumable: true } as never);
  expect(await service.apply({ ...request, recipe: auto, automatic: true })).toMatchObject({ ok: true });
  expect(apply).toHaveBeenCalledTimes(1);
  // Updated recipe (main reports a plain partial): refused again.
  apply.mockClear();
  deps.status.mockResolvedValue({ applied: false, canRevert: true, installState: 'partial', removedSinceApplied: true, updatedUpstream: true, automatable: true } as never);
  expect(await service.apply({ ...request, recipe: auto, automatic: true })).toMatchObject({ ok: false });
  expect(apply).not.toHaveBeenCalled();
  // Non-standard risk never finishes by itself, whatever the status says.
  deps.status.mockResolvedValue({ applied: false, canRevert: true, installState: 'finishing' as never, removedSinceApplied: false, updatedUpstream: false, automatable: true } as never);
  const drm: RecipeEntry = { ...auto, riskClass: 'drm-adjacent' };
  const drmService = createQualifiedRecipeService({ ...deps, games: async () => [{ id: 'game', name: 'Game', art: {}, steamAppId: '123', recipes: [drm] }] });
  expect(await drmService.apply({ ...request, recipe: drm, automatic: true })).toMatchObject({ ok: false });
  expect(apply).not.toHaveBeenCalled();
});

it('reports launcher loadkit for a managed Epic install and heroic otherwise', async () => {
 const profile = (launcher: string) => ({ ...p, store: 'epic', appId: 'e1', launcher });
 const epicRecipe = (launcher: string): RecipeEntry => ({ ...recipe, qualification: { version: 1, profiles: [profile(launcher)] } });
 const run = async (launcher: string, isManaged?: (install: { store: string }) => boolean) => {
  const { deps, apply } = setup();
  const service = createQualifiedRecipeService({ ...deps, isManaged: isManaged as never,
   installed: () => [{ store: 'epic' as const, appId: 'e1', name: 'Game', installDir: '/games/a' }],
   games: async () => [{ id: 'game', name: 'Game', art: {}, epicId: 'e1', recipes: [epicRecipe(launcher)] }] });
  const result = await service.apply({ recipe: epicRecipe(launcher), gameKey: 'epic:e1', installDir: '/games/a' });
  return { ok: result.ok, applied: apply.mock.calls.length };
 };
 expect(await run('loadkit', () => true)).toEqual({ ok: true, applied: 1 });
 expect(await run('heroic', () => true)).toMatchObject({ ok: false });
 expect(await run('heroic', () => false)).toEqual({ ok: true, applied: 1 });
 expect(await run('heroic')).toEqual({ ok: true, applied: 1 }); // absent isManaged -> not managed
 expect(await run('loadkit', () => false)).toMatchObject({ ok: false });
 expect(await run('loadkit')).toMatchObject({ ok: false });
});
it('never applies a recipe to a mod, even one that shares a game key and install folder with a listed install', async () => {
 const { deps, service, apply } = setup();
 deps.installed = () => [{ store: 'mod' as never, appId: '123', name: 'A mod', installDir: '/games/a' }];
 const result = await service.apply({ ...request, gameKey: 'mod:123' });
 expect(result.ok).toBe(false);
 expect(await service.plan({ ...request, gameKey: 'mod:123' })).toMatchObject({ planned: [] });
 expect(apply).not.toHaveBeenCalled();
});

it('applies by itself with a signed level, and never an unverified recipe, whatever the renderer says', async () => {
 const steps = [{ kind: 'archive', artifact: { name: 'a', originUrl: 'https://x.example/a.zip', sha256: 'a'.repeat(64) } }];
 for (const [trust, ok] of [['official', true], ['verified', true], ['unverified', false]] as const) {
  const { deps, service, apply } = setup(), auto: RecipeEntry = { ...recipe, steps, trust };
  deps.games = async () => [{ id: 'game', name: 'Game', art: {}, steamAppId: '123', recipes: [auto] }];
  deps.plan.mockReturnValue({ planned: [{}], refused: [], manual: [] } as never);
  expect((await service.apply({ ...request, recipe: { ...auto, trust: 'official' }, automatic: true })).ok).toBe(ok);
  expect(apply).toHaveBeenCalledTimes(ok ? 1 : 0);
  // A person pressing Apply can still use all three.
  expect((await service.apply({ ...request, recipe: auto })).ok).toBe(true);
 }
});

it('a recipe Loadkit started by itself does not finish by itself once its level is gone', async () => {
 const { deps, apply, service } = setup();
 const auto: RecipeEntry = { ...recipe, automaticApply: false, steps: [{ kind: 'archive', artifact: { name: 'a', originUrl: 'https://x.example/a.zip', sha256: 'a'.repeat(64) } }] };
 deps.games = async () => [{ id: 'game', name: 'Game', art: {}, steamAppId: '123', recipes: [auto] }];
 deps.plan.mockReturnValue({ planned: [{}], refused: [], manual: [] } as never);
 const finishing = { applied: false, canRevert: true, installState: 'finishing', removedSinceApplied: false, updatedUpstream: false, automatable: true, resumable: true };
 deps.status.mockResolvedValue({ ...finishing, startedAutomatically: true } as never);
 expect((await service.apply({ ...request, recipe: auto, automatic: true })).ok).toBe(false);
 expect(apply).not.toHaveBeenCalled();
 expect((await service.apply({ ...request, recipe: auto })).ok).toBe(true);
});

it('never writes a signed recipe over the draft of it that a tester applied, unless asked', async () => {
 const { deps, apply } = setup();
 const auto: RecipeEntry = { ...recipe, trust: 'official', steps: [{ kind: 'archive', artifact: { name: 'a', originUrl: 'https://x.example/a.zip', sha256: 'a'.repeat(64) } }] };
 deps.games = async () => [{ id: 'game', name: 'Game', art: {}, steamAppId: '123', recipes: [auto] }];
 deps.plan.mockReturnValue({ planned: [{}], refused: [], manual: [] } as never);
 const service = createQualifiedRecipeService({ ...deps, hasJournalRecord: id => id === 'draft:fix' });
 expect((await service.status({ ...request, recipe: auto })).automatable).toBe(false);
 expect(await service.apply({ ...request, recipe: auto, automatic: true })).toMatchObject({ ok: false, reason: expect.stringContaining('draft') });
 expect(apply).not.toHaveBeenCalled();
 expect((await service.apply({ ...request, recipe: auto })).ok).toBe(true);
});
