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
export function createEpicLaunchLeases(d: { local: Local; job: InstallJob; backend(): Promise<Pick<LegendaryBackend, 'info'>>;
  /** No Loadkit session means no network to ask: the launch continues offline from the stored account. */
  hasSession(): Promise<boolean>; probeHoldMs?: number }) {
  const { job } = d;
  let offline = false, probed = false, info: LegendaryInfo | null = null;
  let probe: { lease: Awaited<ReturnType<Local['acquireInstallLease']>>; timer: ReturnType<typeof setTimeout> } | null = null;
  const dropProbe = () => { if (probe) { clearTimeout(probe.timer); try { probe.lease.release(); } catch { /* already gone */ } probe = null; } };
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
    /** Release an unclaimed probe lease. */
    dispose: dropProbe,
    async online(signal: AbortSignal): Promise<boolean> {
      dropProbe();
      try {
        // Kept for the first lease() call: no second acquisition and no window where another request takes the lease.
        // A safety timer releases it if nothing claims it.
        const lease = await d.local.acquireInstallLease(owner, account, game, signal);
        // Only the pre-launch online()->lease() pair hands the lease over. Later probes (after the game exits)
        // may find nothing to upload, so they must never leave the account's single lease slot held.
        if (probed) { lease.release(); return true; }
        probed = true;
        const timer = setTimeout(dropProbe, d.probeHoldMs ?? 30_000); timer.unref?.();
        probe = { lease, timer }; offline = false; return true;
      }
      catch (error) {
        if (!await unreachable(error) && !(error instanceof GogError && error.code === 'session' && !await d.hasSession())) throw error;
        offline = true; return false;
      }
    },
    async lease(signal: AbortSignal): Promise<Lease> {
      if (offline) return wrap(await d.local.readOfflineLease(owner, account));
      let held = probe?.lease;
      if (probe) { clearTimeout(probe.timer); probe = null; }
      held ??= await d.local.acquireInstallLease(owner, account, game, signal);
      const lease = await wrap(held);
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
