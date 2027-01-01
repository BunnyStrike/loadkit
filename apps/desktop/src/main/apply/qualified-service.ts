import { resolve } from 'node:path';
import type { GameEntry, InstalledGame, RecipeEntry } from '../../shared/types';
import { hashSteps } from './journal';
import { qualifyRecipe } from './qualification';
import { DRAFT_PREFIX } from '../../shared/recipe-trust';
import { isAutomaticRecipe } from '../../shared/recipe-automation';
import type { ApplyResult, PlanRecipeResult, RecipeApplyStatus } from './index';
export interface QualifiedRequest { recipe: RecipeEntry; gameKey: string; installDir: string; automatic?: boolean }
export interface RecipeMutationContext {
  journalKey: string;
  beforeWrite(): Promise<void>;
  assertCurrent(): void;
  beforeRecovery?(): Promise<void>;
}
export interface QualifiedServiceDeps {
  installed(): InstalledGame[] | Promise<InstalledGame[]>;
  alreadyApplied?(recipe: RecipeEntry, install: InstalledGame, gameKey: string): boolean | Promise<boolean>;
  games(): Promise<GameEntry[]>;
  /** Called before any apply. A string refuses the apply with that reason (e.g. the signed catalog's
   *  revocation policy is out of date); status and revert are never blocked by it. */
  applyBlocked?(): Promise<string | null>;
  environment(): { os: string; arch: string; deviceClass: string };
  runtimeFacts?(install: InstalledGame): Promise<{ runner: string; runnerVersion?: string }>;
  withMutation?<T>(gameKey: string, operation: (context?: RecipeMutationContext) => Promise<T>): Promise<T>;
  /** True when Loadkit manages this install (today: Epic). Absent means never managed. */
  isManaged?(install: InstalledGame): boolean;
  journalKey?(gameKey: string, install: InstalledGame): Promise<string>;
  fingerprint(install: InstalledGame, file: string): Promise<string | { sha256: string; native: boolean } | null>;
  plan(recipe: RecipeEntry, install: InstalledGame): PlanRecipeResult;
  status(recipe: RecipeEntry, install: InstalledGame, gameKey: string): Promise<RecipeApplyStatus>;
  /** A completed journal entry with backups exists for this recipe under this journal key. */
  hasRevertRecord?(recipeId: string, journalKey: string): boolean;
  /** Any journal entry, one that still needs recovery included. */
  hasJournalRecord?(recipeId: string, journalKey: string): boolean;
  apply(recipe: RecipeEntry, install: InstalledGame, gameKey: string, context: RecipeMutationContext | undefined,
    options: { automatic: boolean }): Promise<ApplyResult>;
}
const storeField = { steam: 'steamAppId', epic: 'epicId', gog: 'gogId', battlenet: 'battleNetId' } as const;
const launchers = { steam: 'steam', epic: 'heroic', gog: 'loadkit', battlenet: 'battlenet' } as const;
export function createQualifiedRecipeService(deps: QualifiedServiceDeps) {
  let applying = false;
  /** The scanned install this request names. No catalog, device or qualification check. */
  async function locate(input: QualifiedRequest) {
    if (!input || typeof input.gameKey !== 'string' || typeof input.installDir !== 'string' || typeof input.recipe?.id !== 'string')
      throw new Error('Choose an installed game before applying a recipe.');
    const install = (await deps.installed()).find(g => `${g.store}:${g.appId}` === input.gameKey);
    if (!install || install.store === 'manual' || install.store === 'mod' || resolve(install.installDir) !== resolve(input.installDir))
      throw new Error('This installation could not be confirmed. Refresh Games and open its details again.');
    return install as InstalledGame & { store: Exclude<InstalledGame['store'], 'manual' | 'mod'> };
  }
  /** Whether Revert has something to restore. Comes from the journal alone: a game update changes
   *  the executable and fails qualification, but the undo point is still valid, and revert only
   *  restores backups. Hiding it then would strand the user with a fix they can no longer remove. */
  async function revertible(input: QualifiedRequest): Promise<boolean> {
    try {
      const install = await locate(input);
      const journalKey = await deps.journalKey?.(input.gameKey, install) ?? input.gameKey;
      return deps.hasRevertRecord?.(input.recipe.id, journalKey) ?? false;
    } catch { return false; }
  }
  async function prepare(input: QualifiedRequest) {
    const install = await locate(input);
    const field = storeField[install.store];
    const game = (await deps.games()).find(g => g[field] === install.appId);
    if (game?.readOnlyCatalog) throw new Error('This catalog is read-only. Its guidance cannot authorize game changes.');
    const recipe = game?.recipes.find(r => r.id === input.recipe.id);
    if (!recipe) throw new Error('This recipe is no longer available for this game.');
    if (hashSteps(recipe.steps) !== hashSteps(input.recipe.steps)) throw new Error('The recipe changed. Reopen it to review the current steps.');
    const environment = deps.environment();
    if (!recipe.appliesTo.includes(environment.deviceClass)) throw new Error('This recipe has not been qualified for your device.');
    const fingerprints = new Map<string, Awaited<ReturnType<QualifiedServiceDeps['fingerprint']>>>();
    const facts = { ...environment, store: install.store, appId: install.appId, launcher: install.store === 'epic' && deps.isManaged?.(install) === true ? 'loadkit' : launchers[install.store] };
    const qualify = async (fingerprint: (file: string) => Promise<Awaited<ReturnType<QualifiedServiceDeps['fingerprint']>>>) => {
      const runtime = await deps.runtimeFacts?.(install) ?? { runner: 'unknown' };
      const result = await qualifyRecipe(recipe, { ...facts, runner: runtime.runner, runnerVersion: runtime.runnerVersion }, fingerprint);
      if (!result.ok) throw new Error(result.reason);
    };
    await qualify(async file => {
      if (!fingerprints.has(file)) fingerprints.set(file, await deps.fingerprint(install, file));
      return fingerprints.get(file)!;
    });
    // A finite fresh runtime check after async work reuses only inspected executable facts.
    // It cannot authorize a newly applicable profile whose executable was never inspected.
    const refreshQualification = () => qualify(async file => fingerprints.get(file) ?? null);
    const journalKey = await deps.journalKey?.(input.gameKey, install) ?? input.gameKey;
    return { install, recipe, journalKey, refreshQualification, refreshFingerprints: async () => {
      for (const file of fingerprints.keys()) fingerprints.set(file, await deps.fingerprint(install, file));
    } };
  }
  /** A tester's draft of this same recipe wrote here, even if it stopped halfway. The signed one must not write over it unless a person says so. */
  const draftApplied = (recipe: RecipeEntry, journalKey: string) => deps.hasJournalRecord?.(DRAFT_PREFIX + recipe.id, journalKey) === true;
  function reason(error: unknown) { return error instanceof Error ? error.message : 'The recipe could not be checked. Try refreshing Games.'; }
  return {
    async plan(input: QualifiedRequest): Promise<PlanRecipeResult> {
      try {
        const { recipe, install, refreshQualification } = await prepare(input);
        await refreshQualification();
        return deps.plan(recipe, install);
      }
      catch (error) { return { planned: [], manual: [], refused: [{ stepIndex: -1, reason: reason(error) }] }; }
    },
    async apply(input: QualifiedRequest): Promise<ApplyResult> {
      if (applying) return { ok: false, reason: 'Another recipe is being applied. Wait for it to finish.' };
      applying = true;
      try {
        const blocked = await deps.applyBlocked?.();
        if (blocked) return { ok: false, reason: blocked };
        const operation = async (context?: RecipeMutationContext) => {
          const { recipe, install, journalKey, refreshQualification, refreshFingerprints } = await prepare(input);
          if (context && context.journalKey !== journalKey) throw new Error('The installation changed during recipe qualification.');
          if (await deps.alreadyApplied?.(recipe, install, journalKey)) return { ok: false as const, reason: 'This recipe is already installed.' };
          // The renderer asks for an automatic apply only for recipes it judged automatic; main does
          // not take its word. Drm-adjacent risk, or any step the engine would leave to a person,
          // refuses here; the engine repeats the step check after downloading (applyRecipe).
          const automatic = input.automatic === true;
          if (automatic) {
            const plan = deps.plan(recipe, install);
            // A recipe with automaticApply:false still finishes the steps that were waiting on the
            // game's first launch, but only when main itself reports `finishing`: applied before
            // by a person and unchanged since (the status compares the steps hash against the journal).
            const before = recipe.automaticApply === false ? await deps.status(recipe, install, journalKey) : null;
            const finishing = before?.installState === 'finishing' && !before.startedAutomatically;
            if (draftApplied(recipe, journalKey)) return { ok: false as const, reason: 'Your own draft of this fix changed this game. Restore it first.' };
            if (!isAutomaticRecipe(recipe, { finishingApplied: finishing }) || plan.planned.length === 0 || plan.manual.length > 0 || plan.refused.length > 0)
              return { ok: false as const, reason: 'This fix needs a person to apply it, so it was not applied automatically.' };
          }
          await context?.beforeWrite();
          await refreshQualification();
          context?.assertCurrent();
          return deps.apply(recipe, install, journalKey, context && { ...context,
            // The real engine calls this after all download/extraction work, before any writes.
            beforeWrite: async () => {
              await refreshFingerprints();
              await context.beforeWrite();
              await refreshQualification();
              context.assertCurrent();
            },
            beforeRecovery: () => context.beforeWrite(),
          }, { automatic });
        };
        return await (deps.withMutation ? deps.withMutation(input?.gameKey, operation) : operation());
      }
      catch (error) { return { ok: false, reason: reason(error) }; }
      finally { applying = false; }
    },
    async status(input: QualifiedRequest): Promise<RecipeApplyStatus> {
      try {
        const { recipe, install, journalKey, refreshQualification } = await prepare(input);
        const status = await deps.status(recipe, install, journalKey);
        await refreshQualification();
        return draftApplied(recipe, journalKey) ? { ...status, automatable: false } : status;
      } catch {
        return { applied: false, canRevert: await revertible(input), installState: 'unknown', removedSinceApplied: false, updatedUpstream: false, automatable: false };
      }
    },
  };
}
