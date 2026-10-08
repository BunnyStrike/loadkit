import type { InstalledGame, RecipeRecoveryEntry } from '../../shared/types';
import type { JournalRecord } from './types';
import type { RecipeMutationContext } from './qualified-service';
export async function listRecipeRecovery(gameKey: string, deps: {
  installed(): Promise<InstalledGame[]>;
  withAccess<T>(gameKey: string, read: (context?: RecipeMutationContext) => Promise<T>): Promise<T>;
  records(): JournalRecord[];
}): Promise<RecipeRecoveryEntry[]> {
  if (typeof gameKey !== 'string' || !/^(steam|epic|gog|battlenet):[^:]+$/.test(gameKey)) throw new Error('Choose an installed game for recovery.');
  if (!(await deps.installed()).some(game => `${game.store}:${game.appId}` === gameKey)) throw new Error('This installation could not be confirmed for recovery.');
  return deps.withAccess(gameKey, async context => {
    context?.assertCurrent();
    const records = deps.records();
    if (!Array.isArray(records) || records.some(row => !row || typeof row.gameKey !== 'string' || typeof row.recipeId !== 'string' || typeof row.appliedAt !== 'string')) throw new Error('Saved recipe history could not be read.');
    const entries = records.filter(record => record.gameKey === (context?.journalKey ?? gameKey)).map(record => ({
      recipeId: record.recipeId, appliedAt: record.appliedAt, recoveryNeeded: !!record.recovery,
    }));
    context?.assertCurrent();
    return entries;
  });
}
