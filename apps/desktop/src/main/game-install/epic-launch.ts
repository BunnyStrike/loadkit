import type { InstallJob } from './journal';
import type { RunnerService } from '../runtime/service';
import type { BeforeSpawn } from '../runtime/process';
import type { LegendaryBackend, LegendaryLease } from '../epic/legendary';
import { launchNoticeOf, profileSafely, recordRunSafely, type ManagedLaunchResult } from './launch';
import { LaunchBlockedError } from '../launch-profile/launch-blocked';
import type { EffectiveProfile } from '../../shared/launch-profile';
import { GogError } from '../gog/provider';

type Lease = LegendaryLease & { release(): void };
/** Per-job cloud-save memory kept by the install service (persisted). */
export interface EpicCloudSaveState {
  /** Fingerprint of this device's saves after the last successful sync, or null if none is known. */
  baseline(job: InstallJob): string | null;
  /** After a confirmed sync: remember this device's saves and clear any owed upload. */
  synced(job: InstallJob, savePath: string, kind: 'same' | 'download' | 'upload'): Promise<void>;
  /** Stop launches until the player chooses which save to keep. */
  hold(job: InstallJob): Promise<void>;
  uploadPending(job: InstallJob): boolean;
  markUploadPending(job: InstallJob): Promise<void>;
  fingerprint(savePath: string): Promise<{ files: number; fingerprint: string }>;
}
export interface EpicLaunchDependencies {
  runner: Pick<RunnerService, 'launch'>;
  backend: Pick<LegendaryBackend, 'launchParams' | 'syncSaves'>;
  lease(job: InstallJob, signal: AbortSignal): Promise<Lease>;
  savePath(job: InstallJob): string | null;
  cloudSupported(job: InstallJob): Promise<boolean>;
  online(): Promise<boolean>;
  /** Aborts and awaits background update checks holding the single Epic lease. */
  quiesce(): Promise<void>;
  checkContent(job: InstallJob): Promise<'ok' | 'changed' | 'unknown'>;
  /** The last content evidence for this job: an `unknown` check launches only when this was 'ok'. */
  cachedContent?(job: InstallJob): 'ok' | 'changed' | undefined;
  cloud: EpicCloudSaveState;
  signal?: AbortSignal;
  beforeSpawn?: BeforeSpawn;
  /** The effective launch profile for this install, if any. A lookup failure launches without one. */
  profile?(job: InstallJob, signal?: AbortSignal): Promise<EffectiveProfile | undefined>;
  /** Called after a successful spawn. Failures are swallowed. */
  recordRun?(job: InstallJob, run: { runner: string; order: number }): Promise<void>;
  /** The journal's current copy of the job. Resolving the profile can switch the runner, which changes the job. */
  refresh?(job: InstallJob): InstallJob | undefined;
  /** A fixed sentence about what launch-time preparation did, handed out once after `profile` ran; rides on the result. */
  launchNotice?(job: InstallJob): string | undefined;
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
  let live = job;
  let profile: EffectiveProfile | undefined;
  try {
    // Deliberately before the content and cloud checks (not just before the lease): an exchange code is short-lived, so a slow
    // runner switch must finish before one is fetched. A switch touches only the runner and prefix; the game's files are
    // untouched, so the content check below is still valid afterwards.
    // Resolve the profile first: reconciling the runner can download a Proton build and prepare the prefix (minutes), which must
    // not happen while the single Epic lease is held or after the one-time exchange code has been fetched.
    profile = await profileSafely(job, d, () => emit('profile-unavailable'), signal);
    live = d.refresh?.(job) ?? job;
    // Heroic-updated or changed content must not launch (and background checks must not hold the lease).
    await d.quiesce();
    const content = await d.checkContent(job);
    if (content === 'changed' || (content === 'unknown' && d.cachedContent?.(job) !== 'ok')) return { ok: false, reason: 'invalid-route' };
    launchedOnline = await d.online();
    const online = launchedOnline;
    if (!online) emit('offline');
    const lease = await d.lease(job, signal);
    try {
      if (online) {
        const savePath = d.savePath(job);
        if (savePath && await d.cloudSupported(job)) {
          let decision: 'play' | 'hold';
          try { decision = await syncBeforePlay(job, app, savePath, lease, signal, d, emit); }
          catch { emit('cloud-sync-failed'); return { ok: false, reason: 'open-failed' }; }
          if (decision === 'hold') { emit('cloud-hold'); return { ok: false, reason: 'invalid-route' }; }
        }
      }
      const params = await d.backend.launchParams(app, !online, { lease, signal });
      const extraArgs = [...params.game_parameters, ...params.user_parameters, ...params.egl_parameters];
      ({ exited } = profile ? await d.runner.launch(live, signal, d.beforeSpawn, extraArgs, profile) : await d.runner.launch(live, signal, d.beforeSpawn, extraArgs));
    } finally {
      // The session file must not sit on disk while the game runs (tmp/ with the ownership token stays).
      try { lease.release(); } catch { emit('lease-release-failed'); }
    }
  } catch (error) {
    // Another install, adoption or verification holds the single Epic lease: say so instead of a generic failure.
    if (error instanceof GogError && error.code === 'busy') { emit('busy'); return { ok: false, reason: 'busy' }; }
    // The Proton build the player chose could not be put in place: say why instead of a generic failure.
    if (error instanceof LaunchBlockedError) { emit('runner-switch-blocked'); return { ok: false, reason: 'open-failed', notice: error.message }; }
    return { ok: false, reason: 'open-failed' };
  }
  await recordRunSafely(live, d, () => emit('record-run-failed'));
  void afterExit(job, exited, d, emit, launchedOnline);
  return { ok: true, ...launchNoticeOf(live, d) };
}

/** `upload` only sends a newer local save; these outcomes mean device and cloud now agree. */
const uploadConfirmed = (status: string) => status === 'local-newer' || status === 'same' || status === 'none';

/**
 * Spec section 4: the cloud save is downloaded before play only when this device's saves are unchanged since the
 * last sync (or there are none). Changed local saves, or no known baseline, put the game on hold so the player
 * chooses. A pending upload from an earlier session goes first; `upload` only ever sends a newer local save.
 */
async function syncBeforePlay(job: InstallJob, app: string, savePath: string, lease: Lease, signal: AbortSignal,
  d: EpicLaunchDependencies, emit: (code: string) => void): Promise<'play' | 'hold'> {
  // A lost baseline only makes a later launch ask instead of downloading: never a reason not to play now.
  const remember = (kind: 'same' | 'download' | 'upload') => d.cloud.synced(job, savePath, kind).catch(() => emit('cloud-baseline-unsaved'));
  if (d.cloud.uploadPending(job)) {
    try {
      // A newer cloud save is not overwritten by `upload`: the upload stays owed and the report below decides.
      if (uploadConfirmed(await d.backend.syncSaves(app, savePath, 'upload', { lease, signal }))) await remember('upload');
      else emit('cloud-upload-not-confirmed');
    } catch { emit('cloud-upload-failed'); }
  }
  const status = await d.backend.syncSaves(app, savePath, 'report', { lease, signal });
  if (status === 'same' || status === 'none') { await remember('same'); return 'play'; }
  if (status === 'local-newer') return 'play';
  const baseline = d.cloud.baseline(job);
  // An unreadable save folder is never "unchanged".
  const local = await d.cloud.fingerprint(savePath).catch(() => null);
  if (status === 'remote-newer') {
    if (local && (local.files === 0 || (baseline !== null && local.fingerprint === baseline))) {
      await d.backend.syncSaves(app, savePath, 'download', { lease, signal });
      await remember('download');
      return 'play';
    }
    await d.cloud.hold(job);
    return 'hold';
  }
  // Unknown: an adopted game whose Heroic saves were never matched against the cloud must not risk them.
  if (baseline === null && job.identity.store === 'epic' && job.identity.origin === 'adopted' && local?.files !== 0) {
    await d.cloud.hold(job);
    return 'hold';
  }
  return 'play';
}

async function afterExit(job: InstallJob, exited: Promise<void>, d: EpicLaunchDependencies, emit: (code: string) => void, launchedOnline: boolean) {
  try { await exited; } catch { /* the child's outcome is not ours to report here */ }
  // No download happened when launched offline, so an upload could overwrite newer cloud saves. The next online
  // launch compares this device's saves with the cloud instead.
  if (!launchedOnline) return;
  const pending = async (code: string) => {
    emit(code);
    try { await d.cloud.markUploadPending(job); } catch { emit('cloud-upload-pending-unsaved'); }
  };
  try {
    if (!await d.online()) { await pending('cloud-upload-skipped-offline'); return; }
    const savePath = d.savePath(job);
    if (!savePath || !await d.cloudSupported(job)) return;
    await d.quiesce();
    // A fresh signal: cancelling the launch must not discard the player's saves.
    const signal = new AbortController().signal;
    const lease = await d.lease(job, signal);
    try {
      // Unconfirmed (the cloud became newer meanwhile, or no status): owed, and the next launch asks before downloading.
      if (!uploadConfirmed(await d.backend.syncSaves(job.identity.gameId, savePath, 'upload', { lease, signal })))
        await pending('cloud-upload-not-confirmed');
      else await d.cloud.synced(job, savePath, 'upload').catch(() => emit('cloud-baseline-unsaved'));
    } finally { try { lease.release(); } catch { emit('lease-release-failed'); } }
  } catch { await pending('cloud-upload-failed'); }
}
