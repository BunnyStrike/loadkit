import type { InstallJob } from './journal';
import type { ManagedLaunchResult } from './launch';

export interface EpicDispatchDependencies<H = unknown> {
  /** The Loadkit user: live session, or the stored-account owner when offline. Null when unknown. */
  owner(): Promise<string | null>;
  service: { readyJob(app: string, owner?: string): InstallJob | undefined; hasJob(app: string, owner?: string): boolean };
  launchManaged(job: InstallJob): Promise<ManagedLaunchResult>;
  /** Heroic's own launch (heroic://). */
  launchHeroic(): Promise<H>;
}

/**
 * A ready managed job launches through Loadkit. Any other managed job (cloud hold, recovery, not ready,
 * running) is REFUSED, never handed to Heroic, which would bypass the hold and the content check.
 * Only a game with no managed job at all is Heroic's.
 */
export async function launchEpicInstalled<H>(appId: string, d: EpicDispatchDependencies<H>): Promise<ManagedLaunchResult | H> {
  const owner = (await d.owner().catch(() => null)) ?? undefined;
  const job = d.service.readyJob(appId, owner);
  if (job) return d.launchManaged(job);
  if (d.service.hasJob(appId, owner)) return { ok: false, reason: 'invalid-route' } satisfies ManagedLaunchResult;
  return d.launchHeroic();
}

/**
 * The Loadkit user who owns managed Epic games on this device: the live session, or offline the stored Epic
 * account's owner bound to this exact Loadkit token. Managed games must not vanish from the library just
 * because the session lookup failed. Undefined when neither is known.
 */
export async function managedEpicOwner(d: { getSession(): Promise<{ userId: string } | null>; resolveOwner(): Promise<string | null> }): Promise<string | undefined> {
  const session = await d.getSession().catch(() => null);
  if (session) return session.userId;
  return (await d.resolveOwner().catch(() => null)) ?? undefined;
}
