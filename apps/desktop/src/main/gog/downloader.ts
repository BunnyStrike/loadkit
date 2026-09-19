import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { createReadStream, writeFileSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, readFile, readdir, lstat, rm, writeFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { z } from 'zod';
import { credentialSchema, type GogCredentials } from './provider';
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
/** Real subprocess boundary: shell disabled, bounded output, TERM then group KILL on POSIX.
 * Windows is deliberately unqualified until process-tree cancellation is implemented there.
 */
export function runGogCommand(command: Command): Promise<string> {
  if (process.platform === 'win32') return Promise.reject(new GogDownloadError('backend'));
  return new Promise((resolve, reject) => {
    if (command.signal.aborted) { reject(new GogDownloadError('cancelled')); return; }
    let oversized = false;
    let result = '', pending = '', reason: GogDownloadError | undefined;
    let force: ReturnType<typeof setTimeout> | undefined;
    const child = spawn(command.executable, command.args, { env: command.env, shell: false, detached: true, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    const killGroup = (signal: NodeJS.Signals) => {
      if (!child.pid) return;
      try { process.kill(-child.pid, signal); } catch { /* already exited */ }
    };
    const stop = (code: GogDownloadError['code']) => {
      if (reason) return;
      reason = new GogDownloadError(code);
      killGroup('SIGTERM');
      force = setTimeout(() => killGroup('SIGKILL'), 5000);
    };
    const abort = () => stop('cancelled');
    command.signal.addEventListener('abort', abort, { once: true });
    // Covers abort between the initial check and listener registration.
    if (command.signal.aborted) abort();
    const deadline = setTimeout(() => stop('timeout'), command.timeoutMs);
    child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      if (!command.capture || reason) return;
      if (result.length + chunk.length > 4 * 1024 * 1024) { result = ''; stop('output'); return; }
      result += chunk;
    });
    child.stderr.on('data', (chunk: string) => {
      if (reason || (!command.progress && !command.verified)) return;
      for (const char of chunk) {
        if (char === '\n' || char === '\r') {
          const progress = oversized ? null : gogProgress(pending);
          if (!oversized && /^\[V[12]\] INFO: All files look good$/.test(pending)) command.verified?.();
          pending = ''; oversized = false;
          if (progress) { try { command.progress?.(progress); } catch { stop('failed'); } }
        } else if (!oversized && pending.length < 4096) pending += char;
        // Oversized lines are discarded, not retained or logged.
        else { pending = ''; oversized = true; }
      }
    });
    const cleanup = () => { clearTimeout(deadline); if (force) clearTimeout(force); command.signal.removeEventListener('abort', abort); };
    child.on('spawn', () => { try { if (child.pid) command.started?.(child.pid); } catch { stop('storage'); } });
    child.on('error', () => { reason ??= new GogDownloadError('backend'); });
    child.on('close', (code, signal) => {
      // Parent may exit before workers: do not leave its process group writing files.
      killGroup('SIGKILL');
      cleanup();
      if (reason) reject(reason);
      else if (code !== 0 || signal) reject(new GogDownloadError('failed'));
      else resolve(result);
    });
  });
}

export interface GogBackendArtifact {
  executable: string; sha256: string; revision: string;
  /** Fixed main-process arguments, e.g. a development harness. Never supplied over IPC. */
  prefixArgs?: string[];
}
const galaxyClient = '46899977096215655';
const rotatedSchema = z.object({ access_token: z.string().min(1), refresh_token: z.string().min(1),
  user_id: z.string(), loginTime: z.number().finite().nonnegative(), expires_in: z.number().finite().positive() });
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
    if (!z.string().uuid().safeParse(options.jobId).success || !isAbsolute(stateRoot)) throw new GogDownloadError('storage');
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
          const raw = await readFile(authPath, 'utf8');
          if (raw.length > 128 * 1024) throw new Error();
          const rotated = rotatedSchema.parse(JSON.parse(raw)[galaxyClient]);
          if (rotated.user_id !== credentials.userId) throw new Error();
          const next = credentialSchema.parse({ accessToken: rotated.access_token, refreshToken: rotated.refresh_token,
            userId: rotated.user_id, expiresAt: (rotated.loginTime + rotated.expires_in) * 1000 });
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
      if (!z.string().uuid().safeParse(jobId).success || !isAbsolute(stateRoot)) throw new GogDownloadError('storage');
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
      const entries = (await readdir(root)).filter(name => /^auth-[a-zA-Z0-9]+$/.test(name));
      if (entries.length > 1) throw new GogDownloadError('credentials');
      for (const name of entries) {
        const directory = join(root, name), path = join(directory, 'credentials.json');
        if (!(await lstat(directory)).isDirectory() || (await lstat(path)).isSymbolicLink()) throw new GogDownloadError('storage');
        try {
          const raw = await readFile(path, 'utf8');
          if (raw.length > 128 * 1024) throw new Error();
          const rotated = rotatedSchema.parse(JSON.parse(raw)[galaxyClient]);
          if (rotated.user_id !== accountId) throw new Error();
          await saveCredentials(credentialSchema.parse({ accessToken: rotated.access_token, refreshToken: rotated.refresh_token,
            userId: rotated.user_id, expiresAt: (rotated.loginTime + rotated.expires_in) * 1000 }));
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
