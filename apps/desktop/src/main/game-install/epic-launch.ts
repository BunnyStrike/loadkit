import type { InstallJob } from './journal';
import type { RunnerService } from '../runtime/service';
import type { BeforeSpawn } from '../runtime/process';
import type { LegendaryBackend, LegendaryLease } from '../epic/legendary';
import type { ManagedLaunchResult } from './launch';

type Lease = LegendaryLease & { release(): void };
export interface EpicLaunchDependencies {
  runner: Pick<RunnerService, 'launch'>;
  backend: Pick<LegendaryBackend, 'launchParams' | 'syncSaves'>;
  lease(job: InstallJob, signal: AbortSignal): Promise<Lease>;
  savePath(job: InstallJob): string | null;
  cloudSupported(job: InstallJob): Promise<boolean>;
  online(): Promise<boolean>;
  /** Aborts and awaits background update checks holding the single Epic lease. */
  quiesce(): Promise<void>;
  checkContent(job: InstallJob): Promise<'ok' | 'changed'>;
  signal?: AbortSignal;
  beforeSpawn?: BeforeSpawn;
  /** Event and code only: never argv, params, paths or error messages. */
  diagnostic?(event: { event: string; code: string }): void;
}

/**
 * Launches a ready managed Epic game. Legendary's `launch_command`, `environment` and
 * `pre_launch_command` are deliberately IGNORED: Loadkit owns the runner and its environment.
 * The one-time exchange code in `egl_parameters` exists only in this function's memory and the
 * spawn argv; it never reaches the journal, job.launch, diagnostics or any renderer payload.
 */
export async function launchManagedEpicGame(job: InstallJob | undefined, d: EpicLaunchDependencies): Promise<ManagedLaunchResult> {
  if (!job || job.state !== 'ready' || !job.launch || job.identity.store !== 'epic') return { ok: false, reason: 'not-found' };
  if (job.recovery) return { ok: false, reason: 'invalid-route' };
  const emit = (code: string) => { try { d.diagnostic?.({ event: 'launch', code }); } catch { /* diagnostics are best effort */ } };
  const signal = d.signal ?? new AbortController().signal;
  const app = job.identity.gameId;
  let exited: Promise<void>;
  let launchedOnline = false;
  try {
    // Heroic-updated or changed content must not launch (and background checks must not hold the lease).
    await d.quiesce();
    if (await d.checkContent(job) !== 'ok') return { ok: false, reason: 'invalid-route' };
    launchedOnline = await d.online();
    const online = launchedOnline;
    if (!online) emit('offline');
    const lease = await d.lease(job, signal);
    try {
      if (online) {
        const savePath = d.savePath(job);
        if (savePath && await d.cloudSupported(job)) {
          try { await d.backend.syncSaves(app, savePath, 'download', { lease, signal }); }
          catch { emit('cloud-sync-failed'); return { ok: false, reason: 'open-failed' }; }
        }
      }
      const params = await d.backend.launchParams(app, !online, { lease, signal });
      const extraArgs = [...params.game_parameters, ...params.user_parameters, ...params.egl_parameters];
      ({ exited } = await d.runner.launch(job, signal, d.beforeSpawn, extraArgs));
    } finally {
      // The session file must not sit on disk while the game runs (tmp/ with the ownership token stays).
      try { lease.release(); } catch { emit('lease-release-failed'); }
    }
  } catch { return { ok: false, reason: 'open-failed' }; }
  void afterExit(job, exited, d, emit, launchedOnline);
  return { ok: true };
}

async function afterExit(job: InstallJob, exited: Promise<void>, d: EpicLaunchDependencies, emit: (code: string) => void, launchedOnline: boolean) {
  try { await exited; } catch { /* the child's outcome is not ours to report here */ }
  try {
    // No download happened when launched offline, so an upload could overwrite newer cloud saves.
    if (!launchedOnline) return;
    if (!await d.online()) { emit('cloud-upload-skipped-offline'); return; }
    const savePath = d.savePath(job);
    if (!savePath || !await d.cloudSupported(job)) return;
    await d.quiesce();
    // A fresh signal: cancelling the launch must not discard the player's saves.
    const signal = new AbortController().signal;
    const lease = await d.lease(job, signal);
    try { await d.backend.syncSaves(job.identity.gameId, savePath, 'upload', { lease, signal }); }
    finally { try { lease.release(); } catch { emit('lease-release-failed'); } }
  } catch { emit('cloud-upload-failed'); }
}
