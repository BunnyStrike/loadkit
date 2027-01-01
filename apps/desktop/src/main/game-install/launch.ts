import type { InstallJob } from './journal';
import type { RunnerService } from '../runtime/service';
import type { BeforeSpawn, RuntimeSpawn } from '../runtime/process';
import { COMMUNITY_FIXES, effectiveProfile, type EffectiveProfile } from '../../shared/launch-profile';
import { runnerMetadata } from '../runtime/runner-metadata';
import { LaunchBlockedError } from '../launch-profile/launch-blocked';
interface Dependencies {
  runnerService?: Pick<RunnerService, 'launch'>;
  signal?: AbortSignal;
  beforeSpawn?: BeforeSpawn;
  /** Transitional callers fail closed until they inject the configured service. */
  spawn?: RuntimeSpawn;
  env?: NodeJS.ProcessEnv;
  /** The effective launch profile for this install, if any. A lookup failure launches without one. */
  profile?(job: InstallJob, signal?: AbortSignal): Promise<EffectiveProfile | undefined>;
  /** Called after a successful spawn. Failures are swallowed. */
  recordRun?(job: InstallJob, run: { runner: string; order: number }): Promise<void>;
  /** The journal's current copy of the job. Resolving the profile can switch the runner, which changes the job. */
  refresh?(job: InstallJob): InstallJob | undefined;
  /** A fixed sentence about what launch-time preparation did (a build fallback, a reset settings file), handed out once
   *  after `profile` ran. It rides on the launch result to the launch hint. */
  launchNotice?(job: InstallJob): string | undefined;
  /** Event and code only: never argv, paths or error messages. */
  diagnostic?(event: { event: string; code: string }): void;
}

/** Remembers which runner last ran this install. Never fails or delays a launch. */
export async function recordRunSafely(job: InstallJob, d: Pick<Dependencies, 'recordRun'>, onFailure?: () => void): Promise<void> {
  const releaseId = job.selection?.releaseId;
  if (!d.recordRun || !releaseId) return;
  try { await d.recordRun(job, { runner: releaseId, order: runnerMetadata(releaseId)?.order ?? 0 }); }
  catch { try { onFailure?.(); } catch { /* best effort */ } }
}

/** Stands in for a profile that cannot be read. Community fixes stay off: the player may have turned them off, and what a fix
 *  installs stays in the prefix. */
const unreadableProfile = (): EffectiveProfile => effectiveProfile({ installationId: '', layers: [{ source: { kind: 'user' }, toggles: { [COMMUNITY_FIXES]: false } }] }, () => []);

/** A profile that cannot be read launches without its settings. A LaunchBlockedError is different: the player asked for a Proton
 *  build and it is not in place, so the launch stops (callers turn it into a failed result carrying its message). */
export async function profileSafely(job: InstallJob, d: Pick<Dependencies, 'profile'>, onFailure?: () => void, signal?: AbortSignal): Promise<EffectiveProfile | undefined> {
  try { return await d.profile?.(job, signal); }
  catch (error) {
    if (error instanceof LaunchBlockedError) throw error;
    try { onFailure?.(); } catch { /* best effort */ }
    return unreadableProfile();
  }
}
/** The notice (if any) the launch preparation left, never throwing. */
export function launchNoticeOf(job: InstallJob, d: Pick<Dependencies, 'launchNotice'>): { notice: string } | Record<string, never> {
  try { const notice = d.launchNotice?.(job); return notice ? { notice } : {}; } catch { return {}; }
}
/** `busy`: another Epic install, adoption or verification holds the single Epic lease. `notice` is a fixed player-facing
 *  sentence for the launch hint: on success a heads-up, on failure the reason (a Proton build that could not be prepared). */
export type ManagedLaunchResult = { ok: true; notice?: string } | { ok: false; reason: 'not-found' | 'invalid-route' | 'open-failed' | 'busy'; notice?: string };
/** Runtime service owns registry authorization, revalidation and the full child lifetime. */
export async function launchManagedGogGame(job: InstallJob | undefined, d: Dependencies): Promise<ManagedLaunchResult> {
  if (!job || job.state !== 'ready' || !job.launch) return { ok: false, reason: 'not-found' };
  if (job.recovery || !d.runnerService) return { ok: false, reason: 'invalid-route' };
  const emit = (code: string) => { try { d.diagnostic?.({ event: 'launch', code }); } catch { /* diagnostics are best effort */ } };
  let live = job;
  try {
    const profile = await profileSafely(job, d, () => emit('profile-unavailable'), d.signal);
    live = d.refresh?.(job) ?? job;
    // Without a profile the call is exactly what it was before profiles existed.
    if (profile) await d.runnerService.launch(live, d.signal, d.beforeSpawn, undefined, profile);
    else await d.runnerService.launch(live, d.signal, d.beforeSpawn);
  } catch (error) {
    if (error instanceof LaunchBlockedError) { emit('runner-switch-blocked'); return { ok: false, reason: 'open-failed', notice: error.message }; }
    return { ok: false, reason: 'open-failed' };
  }
  await recordRunSafely(live, d, () => emit('record-run-failed'));
  return { ok: true, ...launchNoticeOf(live, d) };
}
