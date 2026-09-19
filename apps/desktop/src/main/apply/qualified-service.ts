import { resolve } from 'node:path';
import type { GameEntry, InstalledGame, RecipeEntry } from '../../shared/types';
import { hashSteps } from './journal';
import { qualifyRecipe } from './qualification';
import type { ApplyResult, PlanRecipeResult, RecipeApplyStatus } from './index';
export interface QualifiedRequest { recipe: RecipeEntry; gameKey: string; installDir: string }
export interface QualifiedServiceDeps {
  installed(): InstalledGame[] | Promise<InstalledGame[]>;
  alreadyApplied?(recipe: RecipeEntry, install: InstalledGame, gameKey: string): boolean | Promise<boolean>;
  games(): Promise<GameEntry[]>;
  environment(): { os: string; arch: string; deviceClass: string };
  fingerprint(install: InstalledGame, file: string): Promise<string | { sha256: string; native: boolean } | null>;
  plan(recipe: RecipeEntry, install: InstalledGame): PlanRecipeResult;
  status(recipe: RecipeEntry, install: InstalledGame, gameKey: string): Promise<RecipeApplyStatus>;
  apply(recipe: RecipeEntry, install: InstalledGame, gameKey: string): Promise<ApplyResult>;
}
const storeField = { steam: 'steamAppId', epic: 'epicId', gog: 'gogId', battlenet: 'battleNetId' } as const;
const launchers = { steam: 'steam', epic: 'heroic', gog: 'loadkit', battlenet: 'battlenet' } as const;
export function createQualifiedRecipeService(deps: QualifiedServiceDeps) {
  let applying = false;
  async function prepare(input: QualifiedRequest) {
    if (!input || typeof input.gameKey !== 'string' || typeof input.installDir !== 'string' || typeof input.recipe?.id !== 'string')
      throw new Error('Choose an installed game before applying a recipe.');
    const install = (await deps.installed()).find(g => `${g.store}:${g.appId}` === input.gameKey);
    if (!install || install.store === 'manual' || resolve(install.installDir) !== resolve(input.installDir))
      throw new Error('This installation could not be confirmed. Refresh Games and open its details again.');
    const field = storeField[install.store];
    const game = (await deps.games()).find(g => g[field] === install.appId);
    const recipe = game?.recipes.find(r => r.id === input.recipe.id);
    if (!recipe) throw new Error('This recipe is no longer available for this game.');
    if (hashSteps(recipe.steps) !== hashSteps(input.recipe.steps)) throw new Error('The recipe changed. Reopen it to review the current steps.');
    const environment = deps.environment();
    if (!recipe.appliesTo.includes(environment.deviceClass)) throw new Error('This recipe has not been qualified for your device.');
    const result = await qualifyRecipe(recipe, { ...environment, store: install.store, appId: install.appId,
      launcher: launchers[install.store], runner: 'unknown' }, file => deps.fingerprint(install, file));
    if (!result.ok) throw new Error(result.reason);
    return { install, recipe };
  }
  function reason(error: unknown) { return error instanceof Error ? error.message : 'The recipe could not be checked. Try refreshing Games.'; }
  return {
    async plan(input: QualifiedRequest): Promise<PlanRecipeResult> {
      try { const { recipe, install } = await prepare(input); return deps.plan(recipe, install); }
      catch (error) { return { planned: [], manual: [], refused: [{ stepIndex: -1, reason: reason(error) }] }; }
    },
    async apply(input: QualifiedRequest): Promise<ApplyResult> {
      if (applying) return { ok: false, reason: 'Another recipe is being applied. Wait for it to finish.' };
      applying = true;
      try {
        const { recipe, install } = await prepare(input);
        if (await deps.alreadyApplied?.(recipe, install, input.gameKey)) return { ok: false, reason: 'This recipe is already installed.' };
        return await deps.apply(recipe, install, input.gameKey);
      }
      catch (error) { return { ok: false, reason: reason(error) }; }
      finally { applying = false; }
    },
    async status(input: QualifiedRequest): Promise<RecipeApplyStatus> {
      try {
        const { recipe, install } = await prepare(input);
        return await deps.status(recipe, install, input.gameKey);
      } catch {
        return { applied: false, canRevert: false, installState: 'unknown', removedSinceApplied: false, updatedUpstream: false };
      }
    },
  };
}
