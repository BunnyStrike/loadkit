import type { InstallJob } from './journal';
import type { RunnerService } from '../runtime/service';
import type { BeforeSpawn, RuntimeSpawn } from '../runtime/process';
interface Dependencies {
  runnerService?: Pick<RunnerService, 'launch'>;
  signal?: AbortSignal;
  beforeSpawn?: BeforeSpawn;
  /** Transitional callers fail closed until they inject the configured service. */
  spawn?: RuntimeSpawn;
  env?: NodeJS.ProcessEnv;
}
/** `busy`: another Epic install, adoption or verification holds the single Epic lease. */
export type ManagedLaunchResult = { ok: true } | { ok: false; reason: 'not-found' | 'invalid-route' | 'open-failed' | 'busy' };
/** Runtime service owns registry authorization, revalidation and the full child lifetime. */
export async function launchManagedGogGame(job: InstallJob | undefined, d: Dependencies): Promise<ManagedLaunchResult> {
  if (!job || job.state !== 'ready' || !job.launch) return { ok: false, reason: 'not-found' };
  if (job.recovery || !d.runnerService) return { ok: false, reason: 'invalid-route' };
  try { await d.runnerService.launch(job, d.signal, d.beforeSpawn); return { ok: true }; }
  catch { return { ok: false, reason: 'open-failed' }; }
}
