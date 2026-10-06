import { randomUUID } from 'node:crypto';
import { mkdir, lstat, readdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import { inspectGameFolder } from '../game-storage';
import { createGogDownloader, GogDownloadError, type GogProgress } from '../gog/downloader';
import { GOGDL_REVISION, preflightGogInstall } from '../gog/preflight';
import type { GogCredentials } from '../gog/provider';
import { installIdentitySchema, openInstallJournal, type InstallIdentity, type InstallJob, type ManagedLaunch } from './journal';

/** The saved plan no longer matches GOG, the account or the backend. Safe to show: it carries no backend text. */
export class InstallPlanChangedError extends Error {
  constructor() {
    super('This game or its GOG account changed since the install was planned. Start the installation again to update the install plan.');
    this.name = 'InstallPlanChangedError';
  }
}

const sizeSchema = z.record(z.object({ download_size: z.number().int().nonnegative(), disk_size: z.number().int().nonnegative() }));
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
  journal: Awaited<ReturnType<typeof openInstallJournal>>;
  downloader: ReturnType<typeof createGogDownloader>;
  /** Recheck live ownership and obtain current device-local credentials for this exact identity. */
  authorize(job: InstallJob, signal: AbortSignal): Promise<GogInstallLease>;
  /** Verify actual manifest/build/content and configure the launch route. Exit zero is insufficient. */
  verifyAndConfigure(job: InstallJob, options: Parameters<ReturnType<typeof createGogDownloader>['verify']>[0], lease: GogInstallLease): Promise<ManagedLaunch>;
  progress?(jobId: string, value: GogProgress): void;
  changed?(job: InstallJob): void;
}
/** Main-only execution. Cancellation holds the active slot until all backend workers stop. */
export function createGogInstallExecutor(d: Dependencies) {
  let running: { id: string; stop: AbortController; done: Promise<InstallJob> } | undefined;
  async function execute(id: string, owner: string, signal: AbortSignal) {
    let job = d.journal.list().find(value => value.id === id && value.identity.loadkitUserId === owner);
    if (!job) throw new Error('Installation not found for this account.');
    job = await d.journal.transition(job.id, job.attempt, 'preflight');
    d.changed?.(job);
    let lease: GogInstallLease | undefined;
    let sessionTimer: ReturnType<typeof setInterval> | undefined;
    let driveTimer: ReturnType<typeof setInterval> | undefined;
    let checkingDrive = false;
    const guard = new AbortController();
    const combined = AbortSignal.any([signal, guard.signal]);
    try {
      combined.throwIfAborted();
      const acquired = await d.authorize(job, combined);
      lease = acquired;
      const check = () => { combined.throwIfAborted(); acquired.assertCurrent(); };
      check();
      if (acquired.credentials.userId !== job.identity.storeAccountId || job.identity.backendRevision !== GOGDL_REVISION || acquired.runtimeProfile !== job.identity.runtimeProfile) throw new InstallPlanChangedError();
      sessionTimer = setInterval(() => { try { acquired.assertCurrent(); } catch { guard.abort(); } }, 250);
      const command = () => ({ jobId: id, request: acquired.request, credentials: acquired.credentials, signal: combined,
        saveCredentials: async (credentials: GogCredentials) => { acquired.assertCurrent(); await acquired.saveCredentials(credentials); acquired.credentials = credentials; },
        progress: (value: GogProgress) => { check(); d.progress?.(id, value); },
      });
      await d.downloader.recover(id, job.identity.storeAccountId, command().saveCredentials);
      check();
      const info = await d.downloader.info(command());
      check();
      const plan = preflightGogInstall(acquired.request, info);
      const i = job.identity, target = plan.target;
      if (plan.status !== 'ready' || !target || target.gameId !== i.gameId || target.buildId !== i.buildId
        || target.contentPlatform !== i.contentPlatform || target.installDir !== i.installDir || target.language !== i.language)
        throw new InstallPlanChangedError();
      await prepareFolder(job, gogRequiredBytes(info, i.language));
      check();
      driveTimer = setInterval(() => {
        if (checkingDrive || combined.aborted) return;
        checkingDrive = true;
        void inspectGameFolder(i.storage.path, i.storage)
          .then(result => { if (result.location.status !== 'available') guard.abort(); })
          .catch(() => guard.abort())
          .finally(() => { checkingDrive = false; });
      }, 500);
      job = await d.journal.transition(id, job.attempt, 'downloading');
      d.changed?.(job);
      await d.downloader.download(command());
      check();
      job = await d.journal.transition(id, job.attempt, 'verifying');
      d.changed?.(job);
      const launch = await d.verifyAndConfigure(job, command(), acquired);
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
      if (combined.aborted) throw new GogDownloadError('cancelled');
      // Keep internal/backend exception text out of renderer-facing errors.
      if (error instanceof GogDownloadError || error instanceof InstallPlanChangedError) throw error;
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
