import { randomUUID } from 'node:crypto';
import { mkdir, lstat, readdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import { inspectGameFolder } from '../game-storage';
import { createGogDownloader, GogDownloadError, type GogProgress } from '../gog/downloader';
import { GOGDL_REVISION, preflightGogInstall } from '../gog/preflight';
import type { GogCredentials } from '../gog/provider';
import { canonicalJson } from '../runtime/manifest';
import { installIdentitySchema, type InstallIdentity, type InstallJob, type InstallJournal, type ManagedLaunch } from './journal';

/** The saved plan no longer matches GOG, the account or the backend. Safe to show: it carries no backend text. */
export class InstallPlanChangedError extends Error {
  constructor() {
    super('This game or its GOG account changed since the install was planned. Start the installation again to update the install plan.');
    this.name = 'InstallPlanChangedError';
  }
}

const sizeSchema = z.record(z.string(), z.object({ download_size: z.number().int().nonnegative(), disk_size: z.number().int().nonnegative() }));
/** Reserve download + installed bytes, plus 1 GiB staging overhead. Unknown language fails closed. */
export function gogRequiredBytes(info: unknown, language: string): number {
  const sizes = z.object({ size: sizeSchema }).parse(info).size;
  if (!sizes['*'] || (Object.keys(sizes).some(key => key !== '*') && !sizes[language])) throw new Error('Game download size is unknown for this language.');
  const selected = [sizes['*'], ...(language !== '*' && sizes[language] ? [sizes[language]] : [])];
  const total = selected.reduce((sum, item) => sum + item.download_size + item.disk_size, 1024 ** 3);
  if (!Number.isSafeInteger(total)) throw new Error('Game download size is invalid.');
  return total;
}

const STAGING_OVERHEAD = 1024 ** 3;
const MARKER = '.loadkit-install.json';
const foreignFolder = () => new Error('This folder contains files from another installation. Choose a new folder.');

/** The exact folder this job created: canonical, not a symlink, directly inside the bound library. */
async function canonicalInstallDir(i: InstallIdentity) {
  if (dirname(i.installDir) !== i.storage.path || await realpath(i.storage.path) !== i.storage.path) return false;
  const st = await lstat(i.installDir);
  return st.isDirectory() && !st.isSymbolicLink() && await realpath(i.installDir) === i.installDir;
}
async function readMarker(installDir: string) {
  const path = join(installDir, MARKER), st = await lstat(path);
  if (!st.isFile() || st.size > 64 * 1024) throw new Error('Invalid install marker.');
  return { path, saved: JSON.parse(await readFile(path, 'utf8')) as { id?: unknown; identity?: Partial<InstallIdentity> } };
}
/** Exact owner check: the marker names this job and its complete current identity. */
async function ownsFolder(job: InstallJob) {
  const { saved } = await readMarker(job.identity.installDir);
  return saved.id === job.id && JSON.stringify(saved.identity) === JSON.stringify(job.identity);
}
/** Bytes this job already wrote, so a resumed download is not charged for them twice.
 * Zero unless the folder provably belongs to this exact job. Symlinks are never followed,
 * hard links count once and sparse files count only their allocated blocks. */
export async function ownedInstallBytes(job: InstallJob): Promise<number> {
  try {
    if (!await canonicalInstallDir(job.identity) || !await ownsFolder(job)) return 0;
    let total = 0;
    const pending = [job.identity.installDir], linked = new Set<string>();
    while (pending.length) {
      const directory = pending.pop()!;
      for (const name of await readdir(directory)) {
        const path = join(directory, name), st = await lstat(path);
        if (st.isDirectory()) pending.push(path);
        else if (st.isFile()) {
          if (st.nlink > 1) { const key = `${st.dev}:${st.ino}`; if (linked.has(key)) continue; linked.add(key); }
          total += Math.min(st.size, (st.blocks ?? 0) * 512);
        }
      }
    }
    return Number.isSafeInteger(total) ? total : 0;
  } catch { return 0; }
}
/** Re-plan support: move this job's own folder marker to the new identity. A missing folder needs no
 * marker yet; any marker naming another job, Loadkit user, game or folder is refused, never adopted. */
export async function rewriteInstallMarker(job: InstallJob, input: InstallIdentity) {
  const i = job.identity, identity = installIdentitySchema.parse(input);
  if (identity.installDir !== i.installDir || identity.loadkitUserId !== i.loadkitUserId || identity.gameId !== i.gameId
    || dirname(identity.installDir) !== identity.storage.path) throw new Error('The game folder does not match the selected library.');
  try { await lstat(i.installDir); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; throw error; }
  if (!await canonicalInstallDir(identity)) throw new Error('The game folder has changed.');
  let path: string;
  try {
    const marker = await readMarker(i.installDir);
    const saved = marker.saved.identity;
    if (marker.saved.id !== job.id || saved?.loadkitUserId !== i.loadkitUserId || saved?.gameId !== i.gameId || saved?.installDir !== i.installDir) throw new Error();
    path = marker.path;
  } catch { throw foreignFolder(); }
  // Rename replaces the marker entry itself; the checked folder is never written through a link.
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, JSON.stringify({ id: job.id, identity }), { mode: 0o600, flag: 'wx' });
    await rename(temporary, path);
  } finally { await rm(temporary, { force: true }); }
}

/** Runner switch: the one marker change allowed is the runtime profile. The marker must name this job and its exact
 * current identity; anything else (another job, drifted fields, a missing marker) is refused, never adopted. */
/** Resolves true when this call wrote the marker, false when it already held the target (nothing to do, nothing owned). */
export async function rewriteMarkerForRunnerSwitch(job: InstallJob, input: InstallIdentity): Promise<boolean> {
  const identity = installIdentitySchema.parse(input), i = job.identity;
  if (canonicalJson({ ...i, runtimeProfile: identity.runtimeProfile }) !== canonicalJson(identity)
    || !identity.runtimeProfile) throw new Error('A runner switch may only change the runtime profile.');
  let path: string;
  try {
    if (!await canonicalInstallDir(i)) throw new Error();
    const marker = await readMarker(i.installDir);
    if (marker.saved.id !== job.id) throw new Error();
    // A retry after an interrupted commit finds the target already in place: nothing to do.
    if (JSON.stringify(marker.saved.identity) === JSON.stringify(input)) return false;
    if (JSON.stringify(marker.saved.identity) !== JSON.stringify(i)) throw new Error();
    path = marker.path;
  } catch { throw foreignFolder(); }
  // Key order follows the journal's own spread of the identity, so the exact-JSON ownership check still matches.
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, JSON.stringify({ id: job.id, identity: input }), { mode: 0o600, flag: 'wx' });
    await rename(temporary, path);
  } finally { await rm(temporary, { force: true }); }
  return true;
}

/** Self-heal after an interrupted runner switch: when the folder marker differs from the saved identity ONLY in its
 * runtime profile, and that profile is accepted, put the saved identity back. Anything else is left alone. */
export async function restoreMarkerAfterInterruptedSwitch(job: InstallJob, acceptProfile: (profile: string) => boolean): Promise<boolean> {
  const i = job.identity;
  let marker: Awaited<ReturnType<typeof readMarker>>;
  try { if (!await canonicalInstallDir(i)) return false; marker = await readMarker(i.installDir); } catch { return false; }
  const saved = marker.saved.identity as Record<string, unknown> | undefined;
  if (marker.saved.id !== job.id || !saved || JSON.stringify(saved) === JSON.stringify(i)) return false;
  if (typeof saved.runtimeProfile !== 'string' || !acceptProfile(saved.runtimeProfile)
    || canonicalJson({ ...saved, runtimeProfile: i.runtimeProfile }) !== canonicalJson(i)) return false;
  const temporary = `${marker.path}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, JSON.stringify({ id: job.id, identity: i }), { mode: 0o600, flag: 'wx' });
    await rename(temporary, marker.path);
  } finally { await rm(temporary, { force: true }); }
  return true;
}

async function prepareFolder(job: InstallJob, requiredBytes: number) {
  const { identity: i } = job;
  const checked = await inspectGameFolder(i.storage.path, i.storage);
  if (checked.location.status !== 'available' || checked.location.freeBytes === null) throw new Error('The selected game drive is unavailable or has changed.');
  // Ownership is proven before any credit; the staging overhead is always reserved in full.
  const credit = Math.min(await ownedInstallBytes(job), Math.max(0, requiredBytes - STAGING_OVERHEAD));
  if (checked.location.freeBytes < requiredBytes - credit) throw new Error('Not enough free space on the selected game drive.');
  if (dirname(i.installDir) !== i.storage.path) throw new Error('The game folder does not match the selected library.');
  await mkdir(i.storage.path, { recursive: true });
  if (await realpath(i.storage.path) !== i.storage.path) throw new Error('The game folder has changed.');
  let created = false;
  try { await mkdir(i.installDir); created = true; }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
  const st = await lstat(i.installDir);
  if (!st.isDirectory() || st.isSymbolicLink() || await realpath(i.installDir) !== i.installDir) throw new Error('The game folder has changed.');
  const marker = join(i.installDir, MARKER);
  if (created) await writeFile(marker, JSON.stringify({ id: job.id, identity: i }), { mode: 0o600, flag: 'wx' });
  else {
    // An existing folder must already belong to this exact job, never adopt Heroic files.
    try { if (!await ownsFolder(job)) throw new Error(); }
    catch { throw foreignFolder(); }
  }
  // Catch a drive replacement during folder creation before the backend starts writing.
  const rechecked = await inspectGameFolder(i.storage.path, i.storage);
  if (rechecked.location.status !== 'available') throw new Error('The selected game drive has changed.');
}
/** Adoption: claim an existing folder (an Epic game Heroic already installed) without creating it.
 * Only an adopted Epic job may claim; a marker is accepted only when it already names this exact job. */
export async function claimAdoptedFolder(job: InstallJob) {
  const i = job.identity;
  if (i.store !== 'epic' || i.origin !== 'adopted') throw new Error('Only an adopted installation can claim an existing folder.');
  if (!await canonicalInstallDir(i)) throw new Error('The game folder has changed.');
  let marked = true;
  try { await lstat(join(i.installDir, MARKER)); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; marked = false; }
  if (marked) {
    try { if (!await ownsFolder(job)) throw new Error(); }
    catch { throw foreignFolder(); }
    return;
  }
  await writeFile(join(i.installDir, MARKER), JSON.stringify({ id: job.id, identity: i }), { mode: 0o600, flag: 'wx' });
}

export interface StoreLease { assertCurrent(): void; release(): void }
export interface FetchStep<L extends StoreLease> { state: 'downloading' | 'adopting'; run(job: InstallJob, lease: L, signal: AbortSignal): Promise<void> }
export interface InstallSteps<L extends StoreLease> {
  /** Recheck live ownership; return a lease for this exact identity. */
  authorize(job: InstallJob, signal: AbortSignal): Promise<L>;
  /** Throw InstallPlanChangedError if the lease no longer matches the job's identity/backend. */
  checkPlan(job: InstallJob, lease: L): void;
  /** Recover a crash-left backend state before the attempt. */
  recover(job: InstallJob, lease: L, signal: AbortSignal): Promise<void>;
  /** Bytes to reserve, or null for "no folder preparation" (adoption: the folder already exists). */
  requiredBytes(job: InstallJob, lease: L, signal: AbortSignal): Promise<number | null>;
  /** 'downloading' or 'adopting', then do it. A function picks the step per attempt (fresh download, adopt, update). */
  fetch: FetchStep<L> | ((job: InstallJob) => FetchStep<L>);
  verifyAndConfigure(job: InstallJob, lease: L, signal: AbortSignal): Promise<ManagedLaunch>;
}
/** Main-only execution. Cancellation holds the active slot until all backend workers stop. */
export function createInstallExecutor<L extends StoreLease>(d: {
  journal: InstallJournal;
  steps: InstallSteps<L>;
  withMutation?(id: string, operation: () => Promise<InstallJob>): Promise<InstallJob>;
  changed?(job: InstallJob): void;
  /** Errors that are safe to show as-is (store-specific classes). */
  safeError(error: unknown): boolean;
  cancelledError?(): Error;
}) {
  let running: { id: string; stop: AbortController; done: Promise<InstallJob> } | undefined;
  async function execute(id: string, owner: string, signal: AbortSignal) {
    let job = d.journal.list().find(value => value.id === id && value.identity.loadkitUserId === owner);
    if (!job) throw new Error('Installation not found for this account.');
    job = await d.journal.transition(job.id, job.attempt, 'preflight');
    d.changed?.(job);
    let lease: L | undefined;
    let sessionTimer: ReturnType<typeof setInterval> | undefined;
    let driveTimer: ReturnType<typeof setInterval> | undefined;
    let checkingDrive = false;
    const guard = new AbortController();
    const combined = AbortSignal.any([signal, guard.signal]);
    try {
      combined.throwIfAborted();
      const acquired = await d.steps.authorize(job, combined);
      lease = acquired;
      const check = () => { combined.throwIfAborted(); acquired.assertCurrent(); };
      check();
      d.steps.checkPlan(job, acquired);
      sessionTimer = setInterval(() => { try { acquired.assertCurrent(); } catch { guard.abort(); } }, 250);
      await d.steps.recover(job, acquired, combined);
      check();
      const i = job.identity;
      const required = await d.steps.requiredBytes(job, acquired, combined);
      if (required !== null) await prepareFolder(job, required);
      check();
      driveTimer = setInterval(() => {
        if (checkingDrive || combined.aborted) return;
        checkingDrive = true;
        void inspectGameFolder(i.storage.path, i.storage)
          .then(result => { if (result.location.status !== 'available') guard.abort(); })
          .catch(() => guard.abort())
          .finally(() => { checkingDrive = false; });
      }, 500);
      const fetch = typeof d.steps.fetch === 'function' ? d.steps.fetch(job) : d.steps.fetch;
      job = await d.journal.transition(id, job.attempt, fetch.state);
      d.changed?.(job);
      await fetch.run(job, acquired, combined);
      check();
      job = await d.journal.transition(id, job.attempt, 'verifying');
      d.changed?.(job);
      const launch = await d.steps.verifyAndConfigure(job, acquired, combined);
      check();
      job = await d.journal.transition(id, job.attempt, 'configuring');
      d.changed?.(job);
      check();
      job = await d.journal.complete(id, job.attempt, launch);
      d.changed?.(job);
      return job;
    } catch (error) {
      const state = signal.aborted ? 'canceled' : guard.signal.aborted ? 'interrupted' : 'failed';
      job = await d.journal.transition(id, job.attempt, state);
      d.changed?.(job);
      if (combined.aborted) throw (d.cancelledError?.() ?? new Error('The installation was stopped. Your files are kept.'));
      // Keep internal/backend exception text out of renderer-facing errors.
      if (d.safeError(error)) throw error;
      throw new Error('The installation could not finish. Check the account, build and game folder before retrying.');
    } finally { if (sessionTimer) clearInterval(sessionTimer); if (driveTimer) clearInterval(driveTimer); lease?.release(); }
  }
  return {
    start(id: string, owner: string) {
      if (running) return Promise.reject(new Error('Another game installation is already running.'));
      const stop = new AbortController();
      const operation = () => execute(id, owner, stop.signal);
      const done = (d.withMutation ? d.withMutation(id, operation) : operation()).finally(() => { running = undefined; });
      running = { id, stop, done };
      return done;
    },
    async cancel(id: string) {
      if (running?.id !== id) return;
      const current = running;
      current.stop.abort();
      await current.done.catch(() => {});
    },
  };
}

export interface GogInstallLease {
  request: unknown;
  runtimeProfile: string;
  credentials: GogCredentials;
  /** Must reject when the Loadkit session, provider account or authorization epoch changes. */
  assertCurrent(): void;
  saveCredentials(credentials: GogCredentials): Promise<void>;
  release(): void;
}
interface Dependencies {
  withMutation?(id: string, operation: () => Promise<InstallJob>): Promise<InstallJob>;
  journal: InstallJournal;
  downloader: ReturnType<typeof createGogDownloader>;
  /** Recheck live ownership and obtain current device-local credentials for this exact identity. */
  authorize(job: InstallJob, signal: AbortSignal): Promise<GogInstallLease>;
  /** Verify actual manifest/build/content and configure the launch route. Exit zero is insufficient. */
  verifyAndConfigure(job: InstallJob, options: Parameters<ReturnType<typeof createGogDownloader>['verify']>[0], lease: GogInstallLease): Promise<ManagedLaunch>;
  progress?(jobId: string, value: GogProgress): void;
  changed?(job: InstallJob): void;
}
function gogSteps(d: Dependencies): InstallSteps<GogInstallLease> {
  const command = (job: InstallJob, lease: GogInstallLease, signal: AbortSignal) => ({ jobId: job.id, request: lease.request, credentials: lease.credentials, signal,
    saveCredentials: async (credentials: GogCredentials) => { lease.assertCurrent(); await lease.saveCredentials(credentials); lease.credentials = credentials; },
    progress: (value: GogProgress) => { signal.throwIfAborted(); lease.assertCurrent(); d.progress?.(job.id, value); },
  });
  return {
    authorize: (job, signal) => d.authorize(job, signal),
    checkPlan(job, lease) {
      if (lease.credentials.userId !== job.identity.storeAccountId || job.identity.backendRevision !== GOGDL_REVISION || lease.runtimeProfile !== job.identity.runtimeProfile) throw new InstallPlanChangedError();
    },
    recover: (job, lease, signal) => d.downloader.recover(job.id, job.identity.storeAccountId, command(job, lease, signal).saveCredentials),
    async requiredBytes(job, lease, signal) {
      const info = await d.downloader.info(command(job, lease, signal));
      signal.throwIfAborted(); lease.assertCurrent();
      const plan = preflightGogInstall(lease.request, info);
      const i = job.identity, target = plan.target;
      if (plan.status !== 'ready' || !target || target.gameId !== i.gameId || target.buildId !== i.buildId
        || target.contentPlatform !== i.contentPlatform || target.installDir !== i.installDir || target.language !== i.language)
        throw new InstallPlanChangedError();
      return gogRequiredBytes(info, i.language);
    },
    fetch: { state: 'downloading', run: (job, lease, signal) => d.downloader.download(command(job, lease, signal)) },
    verifyAndConfigure: (job, lease, signal) => d.verifyAndConfigure(job, command(job, lease, signal), lease),
  };
}
export function createGogInstallExecutor(d: Dependencies) {
  return createInstallExecutor({ journal: d.journal, withMutation: d.withMutation, changed: d.changed, steps: gogSteps(d),
    safeError: e => e instanceof GogDownloadError || e instanceof InstallPlanChangedError, cancelledError: () => new GogDownloadError('cancelled') });
}
