import type { InstallJob } from './journal';
import type { RunnerService } from '../runtime/service';
import type { BeforeSpawn, RuntimeSpawn } from '../runtime/process';
import type { EffectiveProfile } from '../../shared/launch-profile';
import { runnerMetadata } from '../runtime/runner-metadata';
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

export async function profileSafely(job: InstallJob, d: Pick<Dependencies, 'profile'>, onFailure?: () => void, signal?: AbortSignal): Promise<EffectiveProfile | undefined> {
  try { return await d.profile?.(job, signal); } catch { try { onFailure?.(); } catch { /* best effort */ } return undefined; }
}
/** `busy`: another Epic install, adoption or verification holds the single Epic lease. */
export type ManagedLaunchResult = { ok: true } | { ok: false; reason: 'not-found' | 'invalid-route' | 'open-failed' | 'busy' };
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
  } catch { return { ok: false, reason: 'open-failed' }; }
  await recordRunSafely(live, d, () => emit('record-run-failed'));
  return { ok: true };
}
