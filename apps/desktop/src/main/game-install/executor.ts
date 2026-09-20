import { mkdir, lstat, readFile, realpath, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import { inspectGameFolder } from '../game-storage';
import { createGogDownloader, GogDownloadError, type GogProgress } from '../gog/downloader';
import { GOGDL_REVISION, preflightGogInstall } from '../gog/preflight';
import type { GogCredentials } from '../gog/provider';
import { openInstallJournal, type InstallJob, type ManagedLaunch } from './journal';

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

async function prepareFolder(job: InstallJob, requiredBytes: number) {
  const { identity: i } = job;
  const checked = await inspectGameFolder(i.storage.path, i.storage);
  if (checked.location.status !== 'available' || checked.location.freeBytes === null) throw new Error('The selected game drive is unavailable or has changed.');
  if (checked.location.freeBytes < requiredBytes) throw new Error('Not enough free space on the selected game drive.');
  if (dirname(i.installDir) !== i.storage.path) throw new Error('The game folder does not match the selected library.');
  await mkdir(i.storage.path, { recursive: true });
  if (await realpath(i.storage.path) !== i.storage.path) throw new Error('The game folder has changed.');
  let created = false;
  try { await mkdir(i.installDir); created = true; }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
  const st = await lstat(i.installDir);
  if (!st.isDirectory() || st.isSymbolicLink() || await realpath(i.installDir) !== i.installDir) throw new Error('The game folder has changed.');
  const marker = join(i.installDir, '.loadkit-install.json');
  if (created) await writeFile(marker, JSON.stringify({ id: job.id, identity: i }), { mode: 0o600, flag: 'wx' });
  else {
    // An existing folder must already belong to this exact job, never adopt Heroic files.
    try {
      const saved = JSON.parse(await readFile(marker, 'utf8'));
      if (saved.id !== job.id || JSON.stringify(saved.identity) !== JSON.stringify(i)) throw new Error();
    } catch { throw new Error('This folder contains files from another installation. Choose a new folder.'); }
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
      if (acquired.credentials.userId !== job.identity.storeAccountId || job.identity.backendRevision !== GOGDL_REVISION || acquired.runtimeProfile !== job.identity.runtimeProfile) throw new Error('Install identity changed.');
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
        throw new Error('This game build or runtime needs a new install plan.');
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
      if (error instanceof GogDownloadError) throw error;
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
