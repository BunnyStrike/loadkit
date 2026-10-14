import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, open, link, unlink } from 'node:fs/promises';
import { dirname } from 'node:path';
import { z } from 'zod';
import { installationSelectionSchema, type InstallationSelection } from '../runtime/records';
import { epicAppId, epicId } from '../epic/provider';
import { canonicalJson, sha256Schema } from '../runtime/manifest';

const label = z.string().min(1).max(200);
const storageSchema = z.object({ path: z.string().min(1).max(4096), anchor: z.string().min(1).max(4096), device: z.number().int().nonnegative() }).strict();
// Field order matters: owner markers compare identity JSON exactly.
const gogIdentity = z.object({
  loadkitUserId: label, store: z.literal('gog'), storeAccountId: z.string().regex(/^\d+$/),
  gameId: z.string().regex(/^\d+$/), name: label, buildId: label,
  contentPlatform: z.enum(['osx', 'windows', 'linux']), language: label,
  installDir: z.string().min(1).max(4096),
  storage: storageSchema,
  backendRevision: label, runtimeProfile: label,
}).strict();
const epicIdentity = gogIdentity.extend({
  store: z.literal('epic'), storeAccountId: epicId, gameId: epicAppId, contentPlatform: z.literal('windows'),
  origin: z.enum(['download', 'adopted']),
}).strict();
/** Main-process facts only. Never put tokens, auth files or backend output in this record. */
export const installIdentitySchema = z.discriminatedUnion('store', [gogIdentity, epicIdentity]);
export type InstallIdentity = z.infer<typeof installIdentitySchema>;
export type EpicInstallIdentity = Extract<InstallIdentity, { store: 'epic' }>;
const stateSchema = z.enum(['queued', 'preflight', 'adopting', 'downloading', 'verifying', 'configuring', 'ready', 'interrupted', 'failed', 'canceled']);
export type InstallJobState = z.infer<typeof stateSchema>;
const launchBase = z.object({
  executable: z.string().min(1).max(4096), args: z.array(z.string().max(4096)).max(128),
  workingDir: z.string().min(1).max(4096), confidence: z.enum(['not-launched', 'launched']),
});
const nativeLaunchSchema = launchBase.extend({ kind: z.literal('native').default('native') }).strict();
const umuLaunchSchema = launchBase.extend({
  kind: z.literal('umu'), runnerPath: z.string().min(1).max(4096), runnerSha256: z.string().regex(/^[a-f0-9]{64}$/),
  protonPath: z.string().min(1).max(4096), protonSha256: z.string().regex(/^[a-f0-9]{64}$/),
  prefixPath: z.string().min(1).max(4096), dataRoot: z.string().min(1).max(4096), cacheRoot: z.string().min(1).max(4096),
  configurationHash: z.string().regex(/^[a-f0-9]{64}$/),
}).strict();
export const managedLaunchSchema = z.union([umuLaunchSchema, nativeLaunchSchema]);
export type ManagedLaunch = z.infer<typeof managedLaunchSchema>;
export const installRecoverySchema = z.object({
  code: z.enum(['unknown-legacy-profile', 'legacy-verification-required', 'legacy-verification-failed', 'invalid-selection', 'damaged-record', 'content-changed']),
  message: z.string().min(1).max(1000),
}).strict();
export type InstallRecovery = z.infer<typeof installRecoverySchema>;
export interface DamagedInstallSummary extends InstallRecovery {
  index: number; id?: string; loadkitUserId?: string; storeAccountId?: string; gameId?: string; name?: string;
}
const jobSchema = z.object({
  id: z.string().uuid(), identity: installIdentitySchema, state: stateSchema,
  attempt: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER), updatedAt: z.string().datetime(), launch: managedLaunchSchema.optional(),
  selection: installationSelectionSchema.optional(), selectionFinalized: z.boolean().optional(), recovery: installRecoverySchema.optional(),
}).strict().superRefine((job, context) => {
  if (job.selection && job.selection.installationId !== job.id) context.addIssue({ code: z.ZodIssueCode.custom, message: 'Selection belongs to another installation.' });
  if (job.selectionFinalized !== undefined && !job.selection) context.addIssue({ code: z.ZodIssueCode.custom, message: 'Missing selection.' });
  if ((job.state === 'ready') !== !!job.launch) context.addIssue({ code: z.ZodIssueCode.custom, message: 'Only ready jobs have a launch route.' });
});
export type InstallJob = z.infer<typeof jobSchema>;
const envelopeSchema = z.object({ version: z.union([z.literal(1), z.literal(2)]), jobs: z.array(z.unknown()).max(1000) }).strict();
const active = new Set<InstallJobState>(['preflight', 'adopting', 'downloading', 'verifying', 'configuring']);
/** Stopped states only: a queued job may be about to start and an active or ready job is never re-planned. */
export const replannable: ReadonlySet<InstallJobState> = new Set<InstallJobState>(['failed', 'canceled', 'interrupted']);
const nextStates: Record<InstallJobState, InstallJobState[]> = {
  queued: ['preflight', 'canceled'], preflight: ['adopting', 'downloading', 'failed', 'canceled', 'interrupted'],
  adopting: ['verifying', 'failed', 'canceled', 'interrupted'],
  downloading: ['verifying', 'failed', 'canceled', 'interrupted'],
  verifying: ['configuring', 'failed', 'canceled', 'interrupted'],
  configuring: ['failed', 'canceled', 'interrupted'],
  ready: [], interrupted: ['preflight', 'canceled'], failed: ['preflight', 'canceled'], canceled: ['preflight'],
};

/** File and directory fsync make the rename durable where directory sync is supported. */
async function syncDirectory(path: string) {
  let directory: Awaited<ReturnType<typeof open>> | undefined;
  try { directory = await open(path, 'r'); await directory.sync(); }
  catch (error) {
    if (!['EINVAL', 'ENOTSUP', 'EISDIR', 'EBADF'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
  } finally { await directory?.close(); }
}
async function writeSynced(path: string, bytes: string | Buffer, mode = 0o600) {
  const handle = await open(path, 'wx', mode);
  try { await handle.writeFile(bytes); await handle.sync(); } finally { await handle.close(); }
}
function parseJob(input: unknown, store: 'gog' | 'epic'): InstallJob {
  const parsed = jobSchema.parse(input);
  if (parsed.identity.store !== store) throw new Error('Wrong store');
  // Owner markers compare identity JSON exactly. Preserve validated key order and every original field.
  parsed.identity = structuredClone((input as InstallJob).identity);
  return parsed;
}

/** One service instance per main process. Serializes writes and rejects stale worker callbacks.
 * This is bookkeeping, not install authority: the executor must recheck ownership, storage,
 * metadata and runtime before each attempt, and verify the launch target before marking ready.
 */
export async function openInstallJournal(file: string, options: { store?: 'gog' | 'epic' } = {}) {
  const store = options.store ?? 'gog';
  let version: 1 | 2 = 1;
  let originalBytes: Buffer | undefined;
  let rows: unknown[] = [];
  try {
    originalBytes = await readFile(file);
    if (originalBytes.length > 8 * 1024 * 1024) throw new Error('Too large');
    const envelope = envelopeSchema.parse(JSON.parse(originalBytes.toString('utf8')));
    version = envelope.version;
    rows = envelope.jobs;
    const ids = rows.flatMap(row => typeof row === 'object' && row !== null && 'id' in row && typeof row.id === 'string' ? [row.id] : []);
    if (new Set(ids).size !== ids.length) throw new Error('Duplicate IDs');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
      throw new Error('Could not read install history. Existing game files have been left alone.');
  }
  const damaged = new Map<number, DamagedInstallSummary>();
  let jobs: InstallJob[] = [];
  rows.forEach((row, index) => {
    try {
      const job = parseJob(row, store);
      if (version === 1 && (job.selection || job.recovery || job.selectionFinalized !== undefined)) throw new Error('Unexpected v2 metadata');
      jobs.push(job);
    } catch {
      const id = z.string().uuid().safeParse(typeof row === 'object' && row !== null && 'id' in row ? row.id : undefined);
      const identity = installIdentitySchema.safeParse(typeof row === 'object' && row !== null && 'identity' in row ? row.identity : undefined);
      const association = identity.success ? { loadkitUserId: identity.data.loadkitUserId, storeAccountId: identity.data.storeAccountId, gameId: identity.data.gameId, name: identity.data.name } : {};
      damaged.set(index, { index, ...(id.success ? { id: id.data } : {}), ...association, code: 'damaged-record',
        message: 'Install history contains a damaged record. Restore it from a trusted backup before using its game files.' });
    }
  });
  async function backupV1() {
    if (version !== 1 || !originalBytes) return;
    const backup = `${file}.v1.bak`, temp = `${backup}.${randomUUID()}.tmp`;
    try {
      // Link publishes the fully synced backup without ever replacing an earlier backup.
      await writeSynced(temp, originalBytes, 0o400);
      try { await link(temp, backup); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
        const existing = await readFile(backup);
        if (existing.length > 8 * 1024 * 1024 || envelopeSchema.parse(JSON.parse(existing.toString('utf8'))).version !== 1)
          throw new Error('Invalid original install history backup. Restore the backup before migrating.');
      }
      await syncDirectory(dirname(file));
    } finally { await unlink(temp).catch(() => {}); }
  }
  async function save(next: InstallJob[], protectOriginal = false) {
    const validated = next.map(job => parseJob(job, store));
    const nextVersion = version === 2 || validated.some(job => job.selection || job.recovery) ? 2 : 1;
    const remaining = [...validated];
    const nextRows = rows.map((row, index) => damaged.has(index) ? row : remaining.shift());
    nextRows.push(...remaining);
    const value = envelopeSchema.parse({ version: nextVersion, jobs: nextRows });
    const bytes = JSON.stringify(value);
    if (Buffer.byteLength(bytes, 'utf8') > 8 * 1024 * 1024) throw new Error('Install history is too large.');
    await mkdir(dirname(file), { recursive: true, mode: 0o700 });
    if (nextVersion === 2 || protectOriginal) await backupV1();
    const temp = `${file}.${randomUUID()}.tmp`;
    try {
      await writeSynced(temp, bytes);
      await rename(temp, file);
      // After rename, memory must reflect published state even if directory fsync reports failure.
      rows = value.jobs; jobs = validated; version = nextVersion; originalBytes = Buffer.from(bytes, 'utf8');
      await syncDirectory(dirname(file));
    } finally { await unlink(temp).catch(() => {}); }
  }
  // Startup never resumes or declares a completed installation automatically.
  if (jobs.some(job => active.has(job.state))) {
    await save(jobs.map(job => active.has(job.state)
      ? { ...job, state: 'interrupted', updatedAt: new Date().toISOString() } : job), true);
  }
  let tail: Promise<unknown> = Promise.resolve();
  function serialize<T>(action: () => Promise<T>): Promise<T> {
    const result = tail.then(action);
    tail = result.catch(() => {});
    return result;
  }
  function current(id: string, attempt: number) {
    const job = jobs.find(value => value.id === id);
    if (!job || job.attempt !== attempt) throw new Error('Install job changed. Reload its current state.');
    return job;
  }
  async function replace(updated: InstallJob) {
    await save(jobs.map(job => job.id === updated.id ? updated : job));
    return structuredClone(updated);
  }
  return {
    list: () => structuredClone(jobs),
    listRecoveries: () => structuredClone([...damaged.values()]),
    create: (input: InstallIdentity, selectionFactory?: (id: string, identity: InstallIdentity) => InstallationSelection) => serialize(async () => {
      const identity = installIdentitySchema.parse(input);
      if (identity.store !== store) throw new Error('This install history belongs to another store.');
      if (damaged.size) throw new Error('Install history has damaged records. Recover them before creating another installation.');
      // Never let another job take over partial files, including canceled jobs.
      if (jobs.some(job => job.identity.installDir === identity.installDir))
        throw new Error('This install folder already belongs to a job. Resume that job or choose another folder.');
      const job: InstallJob = { id: randomUUID(), identity, state: 'queued', attempt: 0, updatedAt: new Date().toISOString() };
      if (selectionFactory) {
        job.selection = installationSelectionSchema.parse(selectionFactory(job.id, structuredClone(identity)));
        job.selectionFinalized = false;
      }
      await save([...jobs, job]);
      return structuredClone(job);
    }),
    /** Replace a stopped job's identity after GOG, the account or the backend changed under it.
     * Same job, folder, owner, game and runner selection; the attempt advances so stale workers stay rejected. */
    replan: (id: string, attempt: number, input: InstallIdentity) => serialize(async () => {
      const identity = installIdentitySchema.parse(input);
      if (identity.store !== store) throw new Error('This install history belongs to another store.');
      if (damaged.size) throw new Error('Install history has damaged records. Recover them before changing an installation.');
      const job = current(id, attempt);
      if (!replannable.has(job.state)) throw new Error('Install job changed. Reload its current state.');
      if (job.recovery) throw new Error('Install job requires recovery.');
      const i = job.identity;
      if (identity.installDir !== i.installDir || identity.loadkitUserId !== i.loadkitUserId || identity.gameId !== i.gameId)
        throw new Error('A new install plan cannot move an installation to another folder, account or game.');
      if (jobs.some(value => value.id !== id && value.identity.installDir === identity.installDir))
        throw new Error('This install folder already belongs to a job. Resume that job or choose another folder.');
      return replace({ ...job, identity, state: 'queued', attempt: attempt + 1, updatedAt: new Date().toISOString() });
    }),
    /** The only way out of `ready`: a newer build was found. Back to queued with the new build id and no launch route. */
    beginUpdate: (id: string, attempt: number, buildId: string) => serialize(async () => {
      if (damaged.size) throw new Error('Install history has damaged records. Recover them before changing an installation.');
      const job = current(id, attempt);
      if (job.state !== 'ready') throw new Error('Install job changed. Reload its current state.');
      if (job.recovery) throw new Error('Install job requires recovery.');
      const identity = installIdentitySchema.parse({ ...job.identity, buildId });
      const next: InstallJob = { ...job, identity, state: 'queued', attempt: attempt + 1, updatedAt: new Date().toISOString() };
      delete next.launch;
      return replace(next);
    }),
    /** Main-process verifier only: adopting the exact selection also clears a recovery hold. */
    adoptSelection: (id: string, attempt: number, input: InstallationSelection, options: { finalized?: boolean } = {}) => serialize(async () => {
      const job = current(id, attempt), selection = installationSelectionSchema.parse(input);
      if (selection.installationId !== id) throw new Error('Selection belongs to another installation.');
      if (job.selection && canonicalJson(job.selection) !== canonicalJson(selection)) throw new Error('An installation selection cannot be changed.');
      const retained = { ...job };
      delete retained.recovery;
      return replace({ ...retained, selection, selectionFinalized: job.selectionFinalized === true || options.finalized === true, updatedAt: new Date().toISOString() });
    }),
    /** Runner switch commit: a ready, healthy managed job takes the next-generation selection and its launch route in one write.
     * The identity's runtime profile follows the selection so planning and ownership checks agree. */
    switchSelection: (id: string, attempt: number, input: InstallationSelection, nextLaunch: ManagedLaunch) => serialize(async () => {
      if (damaged.size) throw new Error('Install history has damaged records. Recover them before changing an installation.');
      const job = current(id, attempt), selection = installationSelectionSchema.parse(input), launch = managedLaunchSchema.parse(nextLaunch);
      if (job.state !== 'ready' || job.recovery || !job.selection || job.selection.layout !== 'managed') throw new Error('Install job changed. Reload its current state.');
      if (selection.installationId !== id || selection.layout !== 'managed' || selection.generation !== job.selection.generation + 1
        || selection.prefixId !== job.selection.prefixId) throw new Error('The runner selection does not match this installation.');
      return replace({ ...job, identity: { ...job.identity, runtimeProfile: selection.releaseId } as InstallIdentity, selection, launch,
        selectionFinalized: false, attempt: attempt + 1, updatedAt: new Date().toISOString() });
    }),
    /** Only the pending observation identity may change. Resolved identities stay pinned. */
    finalizeSelection: (id: string, attempt: number, input: string) => serialize(async () => {
      const job = current(id, attempt), instanceId = sha256Schema.parse(input);
      if (!job.selection) throw new Error('Missing installation selection.');
      if (job.recovery) throw new Error('Install job requires recovery.');
      if (job.selectionFinalized && job.selection.instanceId !== instanceId) throw new Error('The runtime instance identity is already finalized.');
      return replace({ ...job, selection: { ...job.selection, instanceId }, selectionFinalized: true, updatedAt: new Date().toISOString() });
    }),
    markRecovery: (id: string, attempt: number, input: InstallRecovery) => serialize(async () => {
      const job = current(id, attempt), recovery = installRecoverySchema.parse(input);
      return replace({ ...job, recovery, updatedAt: new Date().toISOString() });
    }),
    transition: (id: string, attempt: number, state: InstallJobState) => serialize(async () => {
      const job = current(id, attempt);
      if (!nextStates[job.state].includes(state)) throw new Error('Install job changed. Reload its current state.');
      if (job.recovery && state !== 'canceled') throw new Error('Install job requires recovery.');
      if (state === 'preflight' && jobs.some(value => value.id !== id && active.has(value.state)))
        throw new Error('Another game installation is already running.');
      return replace({ ...job, state, attempt: state === 'preflight' ? attempt + 1 : attempt, updatedAt: new Date().toISOString() });
    }),
    complete: (id: string, attempt: number, input: ManagedLaunch) => serialize(async () => {
      const job = current(id, attempt);
      if (job.state !== 'configuring') throw new Error('Install job changed. Reload its current state.');
      if (job.recovery) throw new Error('Install job requires recovery.');
      const launch = managedLaunchSchema.parse(input);
      return replace({ ...job, state: 'ready', launch, updatedAt: new Date().toISOString() });
    }),
  };
}
export type InstallJournal = Awaited<ReturnType<typeof openInstallJournal>>;
