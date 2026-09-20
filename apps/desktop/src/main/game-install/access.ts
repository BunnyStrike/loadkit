import type { InstalledGame } from '../../shared/types';
import type { InstallJob } from './journal';
import type { RecipeMutationContext } from '../apply/qualified-service';
import type { RunnerService } from '../runtime/service';

export const LEGACY_RECIPE_RECOVERY_MESSAGE = 'This game has legacy recipe backups. Recover that history manually before applying or reverting recipes.';

interface ManagedAccessDependencies {
  auth: { getToken(): string | null; getSession(): Promise<{ userId: string } | null> };
  local: { getEpoch(): number; getLibrary(): Promise<{ connection: { userId: string; status: string } | null; games: { appId: string }[] }> };
  readyJob(gameId: string, owner?: string): InstallJob | undefined;
  runner: RunnerService;
  hasUnscopedRecipeHistory?(gameKey: string): boolean;
}
/** Main-only account boundary. No provider credential lease or refresh is needed to launch. */
export function createManagedAccess(d: ManagedAccessDependencies) {
  async function authorize(job: InstallJob) {
    const token = d.auth.getToken(), epoch = d.local.getEpoch();
    const unchanged = () => {
      if (!token || d.auth.getToken() !== token || d.local.getEpoch() !== epoch) throw new Error('The game account changed. Refresh your library.');
    };
    const session = await d.auth.getSession(), library = await d.local.getLibrary();
    unchanged();
    if (!job.selection || job.recovery || job.state !== 'ready' || !job.launch || session?.userId !== job.identity.loadkitUserId
      || library.connection?.status !== 'ready' || library.connection.userId !== job.identity.storeAccountId
      || !library.games.some(game => game.appId === job.identity.gameId)) throw new Error('The game account or ownership could not be confirmed.');
    return unchanged;
  }
  async function current(gameKey: string) {
    if (!/^gog:\d+$/.test(gameKey)) throw new Error('The managed installation could not be confirmed.');
    const session = await d.auth.getSession();
    const job = d.readyJob(gameKey.slice(4), session?.userId);
    if (!job) throw new Error('The managed installation could not be confirmed.');
    return job;
  }
  function scopedKey(gameKey: string, job: InstallJob) {
    if (d.hasUnscopedRecipeHistory?.(gameKey)) throw new Error(LEGACY_RECIPE_RECOVERY_MESSAGE);
    return `${gameKey}:installation:${job.id}`;
  }
  return {
    authorize,
    async withMutation<T>(gameKey: string, operation: (context?: RecipeMutationContext) => Promise<T>): Promise<T> {
      if (typeof gameKey !== 'string') throw new Error('Invalid game.');
      if (!gameKey.startsWith('gog:')) return operation();
      const job = await current(gameKey);
      return d.runner.processes.withMutation(job.id, async () => {
        const guard = await authorize(job);
        const context: RecipeMutationContext = { journalKey: scopedKey(gameKey, job), assertCurrent: guard,
          beforeWrite: async () => {
            guard();
            const refreshed = await authorize(job);
            await d.runner.planLaunch(job); // ownership marker, drive, selected runner and content under the lease
            guard(); refreshed(); scopedKey(gameKey, job);
          },
        };
        await context.beforeWrite();
        return operation(context);
      });
    },
    async journalKey(gameKey: string, install: InstalledGame) {
      if (install.store !== 'gog') return gameKey;
      const job = await current(gameKey);
      if (job.identity.installDir !== install.installDir) throw new Error('The managed installation changed.');
      return scopedKey(gameKey, job);
    },
    async runtimeFacts(install: InstalledGame): Promise<{ runner: string; runnerVersion?: string }> {
      const unknown = { runner: 'unknown' };
      if (install.store !== 'gog') return unknown;
      try {
        const job = await current(`gog:${install.appId}`);
        if (job.identity.installDir !== install.installDir) return unknown;
        const guard = await authorize(job), facts = await d.runner.inspectInstallation(job);
        guard();
        if (facts.integrity !== 'intact' || facts.dependencyStatus !== 'resolved' || !facts.runnerVersion) return unknown;
        return { runner: job.launch?.kind === 'umu' ? 'proton' : 'native', runnerVersion: facts.runnerVersion };
      } catch { return unknown; }
    },
  };
}
