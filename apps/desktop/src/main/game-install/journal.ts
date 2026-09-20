import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile, unlink } from 'node:fs/promises';
import { dirname } from 'node:path';
import { z } from 'zod';

const label = z.string().min(1).max(200);
/** Main-process facts only. Never put tokens, auth files or backend output in this record. */
export const installIdentitySchema = z.object({
  loadkitUserId: label, store: z.literal('gog'), storeAccountId: z.string().regex(/^\d+$/),
  gameId: z.string().regex(/^\d+$/), name: label, buildId: label,
  contentPlatform: z.enum(['osx', 'windows', 'linux']), language: label,
  installDir: z.string().min(1).max(4096),
  storage: z.object({ path: z.string().min(1).max(4096), anchor: z.string().min(1).max(4096), device: z.number().int().nonnegative() }).strict(),
  backendRevision: label, runtimeProfile: label,
}).strict();
export type InstallIdentity = z.infer<typeof installIdentitySchema>;
const stateSchema = z.enum(['queued', 'preflight', 'downloading', 'verifying', 'configuring', 'ready', 'interrupted', 'failed', 'canceled']);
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
const jobSchema = z.object({
  id: z.string().uuid(), identity: installIdentitySchema, state: stateSchema,
  attempt: z.number().int().nonnegative(), updatedAt: z.string().datetime(), launch: managedLaunchSchema.optional(),
}).strict().superRefine((job, context) => {
  if ((job.state === 'ready') !== !!job.launch) context.addIssue({ code: z.ZodIssueCode.custom, message: 'Only ready jobs have a launch route.' });
});
export type InstallJob = z.infer<typeof jobSchema>;
const journalSchema = z.object({ version: z.literal(1), jobs: z.array(jobSchema).max(1000) }).strict();
const active = new Set<InstallJobState>(['preflight', 'downloading', 'verifying', 'configuring']);
const nextStates: Record<InstallJobState, InstallJobState[]> = {
  queued: ['preflight', 'canceled'], preflight: ['downloading', 'failed', 'canceled', 'interrupted'],
  downloading: ['verifying', 'failed', 'canceled', 'interrupted'],
  verifying: ['configuring', 'failed', 'canceled', 'interrupted'],
  configuring: ['failed', 'canceled', 'interrupted'],
  ready: [], interrupted: ['preflight', 'canceled'], failed: ['preflight', 'canceled'], canceled: ['preflight'],
};

/** One service instance per main process. Serializes writes and rejects stale worker callbacks.
 * This is bookkeeping, not install authority: the executor must recheck ownership, storage,
 * metadata and runtime before each attempt, and verify the launch target before marking ready.
 */
export async function openInstallJournal(file: string) {
  let jobs: InstallJob[];
  try {
    const raw = await readFile(file, 'utf8');
    if (raw.length > 8 * 1024 * 1024) throw new Error('Too large');
    jobs = journalSchema.parse(JSON.parse(raw)).jobs;
    if (new Set(jobs.map(job => job.id)).size !== jobs.length) throw new Error('Duplicate IDs');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
      throw new Error('Could not read install history. Existing game files have been left alone.');
    jobs = [];
  }
  async function save(next: InstallJob[]) {
    const value = journalSchema.parse({ version: 1, jobs: next });
    await mkdir(dirname(file), { recursive: true, mode: 0o700 });
    const temp = `${file}.${randomUUID()}.tmp`;
    try {
      await writeFile(temp, JSON.stringify(value), { mode: 0o600, flag: 'wx' });
      await rename(temp, file);
      jobs = value.jobs;
    } finally { await unlink(temp).catch(() => {}); }
  }
  // Startup never resumes or declares a completed installation automatically.
  if (jobs.some(job => active.has(job.state))) {
    await save(jobs.map(job => active.has(job.state)
      ? { ...job, state: 'interrupted', updatedAt: new Date().toISOString() } : job));
  }
  let tail: Promise<unknown> = Promise.resolve();
  function serialize<T>(action: () => Promise<T>): Promise<T> {
    const result = tail.then(action);
    tail = result.catch(() => {});
    return result;
  }
  return {
    list: () => structuredClone(jobs),
    create: (input: InstallIdentity) => serialize(async () => {
      const identity = installIdentitySchema.parse(input);
      // Never let another job take over partial files, including canceled jobs.
      if (jobs.some(job => job.identity.installDir === identity.installDir))
        throw new Error('This install folder already belongs to a job. Resume that job or choose another folder.');
      const job: InstallJob = { id: randomUUID(), identity, state: 'queued', attempt: 0, updatedAt: new Date().toISOString() };
      await save([...jobs, job]);
      return structuredClone(job);
    }),
    transition: (id: string, attempt: number, state: InstallJobState) => serialize(async () => {
      const job = jobs.find(value => value.id === id);
      if (!job || job.attempt !== attempt || !nextStates[job.state].includes(state))
        throw new Error('Install job changed. Reload its current state.');
      if (state === 'preflight' && jobs.some(value => value.id !== id && active.has(value.state)))
        throw new Error('Another game installation is already running.');
      const updated: InstallJob = { ...job, state, attempt: state === 'preflight' ? attempt + 1 : attempt, updatedAt: new Date().toISOString() };
      await save(jobs.map(value => value.id === id ? updated : value));
      return structuredClone(updated);
    }),
    complete: (id: string, attempt: number, input: ManagedLaunch) => serialize(async () => {
      const job = jobs.find(value => value.id === id);
      if (!job || job.attempt !== attempt || job.state !== 'configuring')
        throw new Error('Install job changed. Reload its current state.');
      const launch = managedLaunchSchema.parse(input);
      const updated: InstallJob = { ...job, state: 'ready', launch, updatedAt: new Date().toISOString() };
      await save(jobs.map(value => value.id === id ? updated : value));
      return structuredClone(updated);
    }),
  };
}
