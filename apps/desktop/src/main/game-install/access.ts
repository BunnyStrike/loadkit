import type { InstalledGame } from '../../shared/types';
import type { InstallJob } from './journal';
import type { RecipeMutationContext } from '../apply/qualified-service';
import type { RunnerService } from '../runtime/service';
import { epicAppId } from '../epic/provider';

export const LEGACY_RECIPE_RECOVERY_MESSAGE = 'This game has legacy recipe backups. Recover that history manually before applying or reverting recipes.';

type ManagedAccount = { getEpoch(): number; resolveOwner?(): Promise<string | null>; getLibrary(): Promise<{ connection: { userId: string; status: string } | null; games: { appId: string }[] }> };
interface ManagedAccessDependencies {
  auth: { getToken(): string | null; getSession(): Promise<{ userId: string } | null> };
  local: ManagedAccount;
  readyJob(gameId: string, owner?: string): InstallJob | undefined;
  /** Managed Epic installs; `epic:` keys and Epic jobs route here, everything else uses `local`/`readyJob` (GOG). */
  epic?: { local: ManagedAccount; readyJob(appName: string, owner?: string): InstallJob | undefined;
    /** Any non-canceled managed job (held, recovering, not ready...). Absent means none. */
    hasJob?(appName: string, owner?: string): boolean };
  runner: RunnerService;
  hasUnscopedRecipeHistory?(gameKey: string): boolean;
}
/** Main-only account boundary. No provider credential lease or refresh is needed to launch. */
export function createManagedAccess(d: ManagedAccessDependencies) {
  const accountOf = (job: InstallJob) => job.identity.store === 'epic' ? d.epic?.local : d.local;
  /** `offline`: an Epic launch with no network. The stored library status may then be 'error' (the failed
   *  refresh) but never 'expired'/'never'; ownership, account and session checks are unchanged. */
  async function authorize(job: InstallJob, options?: { offline?: boolean }) {
    const local = accountOf(job);
    if (!local) throw new Error('The game account or ownership could not be confirmed.');
    const token = d.auth.getToken(), epoch = local.getEpoch();
    const unchanged = () => {
      if (!token || d.auth.getToken() !== token || local.getEpoch() !== epoch) throw new Error('The game account changed. Refresh your library.');
    };
    // Offline there is no Loadkit session; the owner is then the one bound to the stored account for this token.
    const session = options?.offline ? await d.auth.getSession().catch(() => null) : await d.auth.getSession();
    const owner = session?.userId ?? (options?.offline ? await local.resolveOwner?.() : undefined);
    const library = await local.getLibrary();
    unchanged();
    if (!job.selection || job.recovery || job.state !== 'ready' || !job.launch || owner !== job.identity.loadkitUserId
      || !(library.connection?.status === 'ready' || (options?.offline === true && job.identity.store === 'epic' && library.connection?.status === 'error')) || library.connection.userId !== job.identity.storeAccountId
      || !library.games.some(game => game.appId === job.identity.gameId)) throw new Error('The game account or ownership could not be confirmed.');
    return unchanged;
  }
  async function current(gameKey: string) {
    const gog = /^gog:\d+$/.test(gameKey), epicId = gameKey.startsWith('epic:') && epicAppId.safeParse(gameKey.slice(5)).success && /^[A-Za-z0-9]/.test(gameKey.slice(5)); // a leading '-' could read as an option
    const readyJob = gog ? d.readyJob : epicId ? d.epic?.readyJob : undefined;
    if (!readyJob) throw new Error('The managed installation could not be confirmed.');
    const session = await d.auth.getSession();
    const job = readyJob(gameKey.slice(gog ? 4 : 5), session?.userId);
    if (!job) throw new Error('The managed installation could not be confirmed.');
    return job;
  }
  /** The managed job behind an `epic:` key, or undefined for a Heroic-only game (which stays unscoped, as before
   *  managed Epic existed). A malformed key is refused outright. */
  async function managedEpicJob(gameKey: string) {
    const app = gameKey.slice(5);
    if (!epicAppId.safeParse(app).success || !/^[A-Za-z0-9]/.test(app)) throw new Error('The managed installation could not be confirmed.');
    if (!d.epic) return undefined;
    // Offline getSession() may reject or be null; the stored-account owner then stands in, as for launches.
    const owner = (await d.auth.getSession().catch(() => null))?.userId ?? (await d.epic.local.resolveOwner?.().catch(() => null)) ?? undefined;
    const job = d.epic.readyJob(app, owner);
    // A managed job that is held, recovering or not ready must not be treated as Heroic's: no unscoped writes into it.
    if (!job && d.epic.hasJob?.(app, owner)) throw new Error('The managed installation could not be confirmed.');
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
      if (!/^(gog|epic):/.test(gameKey)) return operation();
      let job: InstallJob;
      if (gameKey.startsWith('epic:')) {
        const managed = await managedEpicJob(gameKey);
        if (!managed) return operation();
        job = managed;
      } else job = await current(gameKey);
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
      if (install.store !== 'gog' && install.store !== 'epic') return gameKey;
      const job = install.store === 'epic' ? await managedEpicJob(gameKey) : await current(gameKey);
      if (!job) return gameKey; // Heroic-only Epic game
      if (job.identity.installDir !== install.installDir) throw new Error('The managed installation changed.');
      return scopedKey(gameKey, job);
    },
    async runtimeFacts(install: InstalledGame): Promise<{ runner: string; runnerVersion?: string }> {
      const unknown = { runner: 'unknown' };
      if (install.store !== 'gog' && install.store !== 'epic') return unknown;
      try {
        const job = await current(`${install.store}:${install.appId}`);
        if (job.identity.installDir !== install.installDir) return unknown;
        const guard = await authorize(job), facts = await d.runner.inspectInstallation(job);
        guard();
        if (facts.integrity !== 'intact' || facts.dependencyStatus !== 'resolved' || !facts.runnerVersion) return unknown;
        return { runner: job.launch?.kind === 'umu' ? 'proton' : 'native', runnerVersion: facts.runnerVersion };
      } catch { return unknown; }
    },
  };
}
