import { createHash } from 'node:crypto';
import { createReadStream, writeFileSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, readFile, readdir, lstat, rm, stat, writeFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { z } from 'zod';
import { credentialSchema, type GogCredentials } from './provider';
import { BackendCommandError, runBackendCommand } from '../game-install/backend-process';
import { GOGDL_REVISION, gogDiscoveryArgs, gogDownloadArgs, gogInfoArgs } from './preflight';

export class GogDownloadError extends Error {
  constructor(public code: 'backend' | 'failed' | 'cancelled' | 'timeout' | 'output' | 'credentials' | 'storage') {
    super({ backend: 'The GOG download backend could not be verified.', failed: 'The GOG download did not finish. Your partial files are kept.',
      cancelled: 'The GOG download was stopped. Your partial files are kept.', timeout: 'The GOG backend stopped responding. Try again.',
      output: 'GOG returned unexpected download information.', credentials: 'Could not save the GOG session. Reconnect before resuming.',
      storage: 'Could not prepare secure download storage.' }[code]);
  }
}
export interface GogProgress { writtenBytes: number; totalBytes: number }
/** Only numeric progress crosses the boundary. Raw stderr can contain signed URLs or tokens. */
export function gogProgress(line: string): GogProgress | null {
  const match = /\[PROGRESS\].*?= Progress: [\d.]+ (\d+)\/(\d+),/.exec(line);
  if (!match) return null;
  const writtenBytes = Number(match[1]), totalBytes = Number(match[2]);
  return Number.isSafeInteger(writtenBytes) && Number.isSafeInteger(totalBytes)
    && totalBytes > 0 && writtenBytes >= 0 && writtenBytes <= totalBytes ? { writtenBytes, totalBytes } : null;
}
interface Command {
  executable: string; args: string[]; env: NodeJS.ProcessEnv; signal: AbortSignal;
  timeoutMs: number; capture: boolean; verified?: () => void; started?: (pid: number) => void; progress?: (value: GogProgress) => void;
}
/** GOG adapter over the shared bounded runner. Only numeric progress and the verified marker cross the boundary. */
export function runGogCommand(command: Command): Promise<string> {
  return runBackendCommand({ executable: command.executable, args: command.args, env: command.env, signal: command.signal,
    timeoutMs: command.timeoutMs, capture: command.capture, started: command.started,
    line: (command.progress || command.verified) ? (line) => {
      if (/^\[V[12]\] INFO: All files look good$/.test(line)) command.verified?.();
      const progress = gogProgress(line);
      if (progress) command.progress?.(progress);
    } : undefined,
  }).catch(error => { throw error instanceof BackendCommandError ? new GogDownloadError(error.code) : error; });
}

export interface GogBackendArtifact {
  executable: string; sha256: string; revision: string;
  /** Fixed main-process arguments, e.g. a development harness. Never supplied over IPC. */
  prefixArgs?: string[];
}
const galaxyClient = '46899977096215655';
const rotatedSchema = z.object({ access_token: z.string().min(1), refresh_token: z.string().min(1),
  user_id: z.string(), loginTime: z.number().finite().nonnegative(), expires_in: z.number().finite().positive() });
async function readRotated(path: string): Promise<GogCredentials> {
  const raw = await readFile(path, 'utf8');
  if (raw.length > 128 * 1024) throw new Error('Too large');
  const rotated = rotatedSchema.parse(JSON.parse(raw)[galaxyClient]);
  return credentialSchema.parse({ accessToken: rotated.access_token, refreshToken: rotated.refresh_token,
    userId: rotated.user_id, expiresAt: (rotated.loginTime + rotated.expires_in) * 1000 });
}
const AUTH_FOLDER = /^auth-[a-zA-Z0-9]+$/;
/** A lock without a process id means the crash came while the backend was starting. It may still be running for a moment. */
const UNKNOWN_BACKEND_MS = 60 * 60_000;
async function backendMayRun(lock: string): Promise<boolean> {
  let pid: number;
  try { pid = z.object({ pid: z.number().int().positive() }).parse(JSON.parse(await readFile(lock, 'utf8'))).pid; }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    return Date.now() - (await stat(lock)).mtimeMs < UNKNOWN_BACKEND_MS;
  }
  try { process.kill(-pid, 0); return true; }
  catch (error) { return (error as NodeJS.ErrnoException).code !== 'ESRCH'; }
}
/** Looking up a build uses a folder no saved job names, so a crash there leaves a readable login file that no job
 * would ever clean up. Hand a login of the connected account back to `save`, then delete the folder. `owned` holds
 * every id in the install history; those folders are left to `recover`. Folders without login files are left alone.
 * Needs no backend, so it can run at startup. One bad folder never stops the others; it is tried again next time. */
export async function recoverOrphanedGogLogins(stateRoot: string, owned: ReadonlySet<string>, accountId: string | null,
  save: (credentials: GogCredentials) => Promise<void>): Promise<void> {
  if (!isAbsolute(stateRoot)) return;
  for (const id of await readdir(stateRoot).catch(() => [] as string[])) {
    if (!z.guid().safeParse(id).success || owned.has(id)) continue;
    const root = join(stateRoot, id);
    try {
      if (!(await lstat(root)).isDirectory()) continue;
      const names = await readdir(root), logins = names.filter(name => AUTH_FOLDER.test(name));
      if (!logins.length && !names.includes('backend.lock')) continue;
      if (await backendMayRun(join(root, 'backend.lock'))) continue;
      for (const name of logins) {
        const path = join(root, name, 'credentials.json');
        if (!(await lstat(join(root, name))).isDirectory() || (await lstat(path).catch(() => null))?.isSymbolicLink()) continue;
        // An unreadable file, or one for an account that is no longer connected, holds nothing worth keeping.
        const login = await readRotated(path).catch(() => null);
        if (login && login.userId === accountId) await save(login);
      }
      await rm(root, { recursive: true, force: true });
    } catch { /* kept for the next attempt */ }
  }
}
async function verifyArtifact(artifact: GogBackendArtifact) {
  if (artifact.revision !== GOGDL_REVISION || !isAbsolute(artifact.executable) || !/^[a-f0-9]{64}$/.test(artifact.sha256)) throw new GogDownloadError('backend');
  const digest = createHash('sha256');
  try { for await (const chunk of createReadStream(artifact.executable)) digest.update(chunk); }
  catch { throw new GogDownloadError('backend'); }
  if (digest.digest('hex') !== artifact.sha256) throw new GogDownloadError('backend');
}
/** Isolate config per installation, preserving manifests/partial state for resume.
 * The owner must save rotated credentials encrypted before allowing another attempt.
 * This adapter never calls gogdl auth (which prints tokens), nor returns raw download output.
 */
export function createGogDownloader(artifact: GogBackendArtifact, stateRoot: string) {
  async function invoke(options: { jobId: string; request: unknown; credentials: GogCredentials; signal: AbortSignal;
    saveCredentials: (credentials: GogCredentials) => Promise<void>; progress?: (value: GogProgress) => void }, command: 'discover' | 'info' | 'download' | 'repair', installDir?: string) {
    if (!z.guid().safeParse(options.jobId).success || !isAbsolute(stateRoot)) throw new GogDownloadError('storage');
    await verifyArtifact(artifact);
    const credentials = credentialSchema.parse(options.credentials);
    const configRoot = join(stateRoot, options.jobId);
    const lock = join(configRoot, 'backend.lock');
    let transient: string;
    let locked = false;
    try {
      await mkdir(configRoot, { recursive: true, mode: 0o700 });
      await chmod(configRoot, 0o700);
      await writeFile(lock, JSON.stringify({ pid: null }), { mode: 0o600, flag: 'wx' });
      locked = true;
      transient = await mkdtemp(join(configRoot, 'auth-'));
    } catch { if (locked) await rm(lock, { force: true }); throw new GogDownloadError('storage'); }
    const authPath = join(transient, 'credentials.json');
    try {
      const loginTime = Date.now() / 1000;
      await writeFile(authPath, JSON.stringify({ [galaxyClient]: { access_token: credentials.accessToken, refresh_token: credentials.refreshToken,
        user_id: credentials.userId, loginTime, expires_in: Math.max(1, credentials.expiresAt / 1000 - loginTime) } }), { mode: 0o600, flag: 'wx' });
      const args = command === 'discover' ? gogDiscoveryArgs(options.request, authPath)
        : command === 'info' ? gogInfoArgs(options.request, authPath) : gogDownloadArgs(options.request, authPath);
      if (command === 'repair') {
        if (!installDir || !isAbsolute(installDir)) throw new GogDownloadError('storage');
        args[2] = 'repair';
        args[args.indexOf('--path') + 1] = installDir;
      }
      let verified = false;
      // Do not pass the application's environment secrets to third-party executables.
      const env: NodeJS.ProcessEnv = { GOGDL_CONFIG_PATH: configRoot, PYTHONUNBUFFERED: '1' };
      for (const key of ['HOME', 'PATH', 'TMPDIR', 'LANG', 'LC_ALL', 'SYSTEMROOT']) if (process.env[key]) env[key] = process.env[key];
      let output: string;
      try {
        output = await runGogCommand({ executable: artifact.executable, args: [...(artifact.prefixArgs ?? []), ...args], env,
          verified: () => { verified = true; },
          started: pid => writeFileSync(lock, JSON.stringify({ pid }), { mode: 0o600 }),
          signal: options.signal, timeoutMs: command === 'info' || command === 'discover' ? 120_000 : 24 * 60 * 60_000,
          capture: command === 'info' || command === 'discover', progress: options.progress });
      } finally {
        // gogdl can rotate credentials even when the download later fails or is canceled.
        // Never overwrite a different account. The owner also checks its session/generation.
        try {
          const next = await readRotated(authPath);
          if (next.userId !== credentials.userId) throw new Error();
          if (next.refreshToken !== credentials.refreshToken || next.accessToken !== credentials.accessToken) await options.saveCredentials(next);
        } catch { throw new GogDownloadError('credentials'); }
      }
      if (command === 'repair') { if (!verified) throw new GogDownloadError('failed'); return undefined; }
      if (command === 'download') return undefined;
      try { return JSON.parse(output) as unknown; } catch { throw new GogDownloadError('output'); }
    } finally { await rm(transient, { recursive: true, force: true }); await rm(lock, { force: true }); }
  }
  return {
    /** Call before resuming an interrupted job, after verifying the current account.
     * Never kill a stale PID: it could have been reused. A live group blocks recovery.
     */
    async recover(jobId: string, accountId: string, saveCredentials: (credentials: GogCredentials) => Promise<void>) {
      if (!z.guid().safeParse(jobId).success || !isAbsolute(stateRoot)) throw new GogDownloadError('storage');
      const root = join(stateRoot, jobId), lock = join(root, 'backend.lock');
      let stale: { pid: number };
      try {
        stale = z.object({ pid: z.number().int().positive() }).strict().parse(JSON.parse(await readFile(lock, 'utf8')));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
        throw new GogDownloadError('storage');
      }
      try { process.kill(-stale.pid, 0); throw new GogDownloadError('storage'); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw new GogDownloadError('storage'); }
      const entries = (await readdir(root)).filter(name => AUTH_FOLDER.test(name));
      if (entries.length > 1) throw new GogDownloadError('credentials');
      for (const name of entries) {
        const directory = join(root, name), path = join(directory, 'credentials.json');
        if (!(await lstat(directory)).isDirectory() || (await lstat(path)).isSymbolicLink()) throw new GogDownloadError('storage');
        try {
          const login = await readRotated(path);
          if (login.userId !== accountId) throw new Error();
          await saveCredentials(login);
        } catch { throw new GogDownloadError('credentials'); }
        await rm(directory, { recursive: true, force: true });
      }
      await rm(lock);
    },
    discover: (options: Parameters<typeof invoke>[0]) => invoke(options, 'discover'),
    info: (options: Parameters<typeof invoke>[0]) => invoke(options, 'info'),
    verify: async (options: Parameters<typeof invoke>[0], installDir: string) => { await invoke(options, 'repair', installDir); },
    download: async (options: Parameters<typeof invoke>[0]) => { await invoke(options, 'download'); },
  };
}
