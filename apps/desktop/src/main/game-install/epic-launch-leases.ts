import type { LegendaryBackend, LegendaryLease } from '../epic/legendary';
import type { LegendaryInfo } from '../epic/legendary-contract';
import type { createEpicLocalService } from '../epic/account';
import { GogError } from '../gog/provider';
import type { InstallJob } from './journal';
import { epicSavePath } from './epic-service';

type Local = Pick<ReturnType<typeof createEpicLocalService>, 'acquireInstallLease' | 'readOfflineLease' | 'getLibrary'>;
type Lease = LegendaryLease & { release(): void };

/**
 * Credentials for one managed Epic launch, online or offline.
 *
 * `online()` probes with the normal install lease (which refreshes tokens and re-checks ownership) and
 * releases it at once. If that fails because Epic could not be reached, the launch continues offline from
 * the stored record: `lease()` then hands out a read-only lease and `offline()` tells the caller to
 * authorize with a stale-but-not-expired library. Session loss, account changes and a busy Epic lease are
 * NOT offline: they propagate and the launch fails closed.
 *
 * "Could not be reached" is `unavailable`, or `invalid` while the stored library status is `error`
 * (the shared account service records a failed sync as `error` and then reports `invalid`).
 */
export function createEpicLaunchLeases(d: { local: Local; job: InstallJob; backend(): Promise<Pick<LegendaryBackend, 'info'>> }) {
  const { job } = d;
  let offline = false, info: LegendaryInfo | null = null;
  const owner = job.identity.loadkitUserId, account = job.identity.storeAccountId, game = job.identity.gameId;
  async function unreachable(error: unknown) {
    if (!(error instanceof GogError)) return false;
    if (error.code === 'unavailable') return true;
    if (error.code !== 'invalid') return false;
    const library = await d.local.getLibrary().catch(() => null);
    return library?.connection?.userId === account && library.connection.status === 'error' && library.games.some(g => g.appId === game);
  }
  const wrap = async (inner: { credentials: LegendaryLease['credentials']; saveCredentials(c: LegendaryLease['credentials']): Promise<void>; assertCurrent(): void; release(): void }): Promise<Lease> => {
    const username = (await d.local.getLibrary()).connection?.username;
    if (!username) { inner.release(); throw new GogError('session'); }
    return {
      get credentials() { return inner.credentials; },
      displayName: username,
      saveCredentials: async credentials => { inner.assertCurrent(); await inner.saveCredentials(credentials); inner.credentials = credentials; },
      release: () => inner.release(),
    };
  };
  return {
    isOffline: () => offline,
    async online(signal: AbortSignal): Promise<boolean> {
      try { (await d.local.acquireInstallLease(owner, account, game, signal)).release(); offline = false; return true; }
      catch (error) {
        if (!await unreachable(error)) throw error;
        offline = true; return false;
      }
    },
    async lease(signal: AbortSignal): Promise<Lease> {
      if (offline) return wrap(await d.local.readOfflineLease(owner, account));
      const lease = await wrap(await d.local.acquireInstallLease(owner, account, game, signal));
      // Cloud-save facts need the lease and the launcher asks for them synchronously while it holds it,
      // so read them once here. Failing to read them fails the launch rather than risking stale saves.
      try { info = await (await d.backend()).info(game, { lease, signal }); }
      catch (error) { lease.release(); throw error; }
      return lease;
    },
    /** Valid after an online `lease()`. */
    savePath: (j: InstallJob) => info && j.launch ? epicSavePath(info, j, j.launch) : null,
    cloudSupported: async () => info?.game.cloud_saves_supported === true,
  };
}
