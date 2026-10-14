import { chmod, mkdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { validateLayer, type LaunchProfile, type ProfileLayer } from '../../shared/launch-profile';

export interface LaunchProfileStore {
  get(installationId: string): Promise<{ profile: LaunchProfile | null; notice?: 'corrupt-reset' }>;
  /** null removes the user layer. Rejects with a fixed-message Error when the layer is invalid. */
  setUserLayer(installationId: string, layer: Omit<ProfileLayer, 'source'> | null): Promise<LaunchProfile>;
  /** Replaces the layer with the same journalKey in place, else appends before the user layer. */
  putRecipeLayer(installationId: string, layer: ProfileLayer & { source: { kind: 'recipe' } }): Promise<void>;
  removeRecipeLayer(installationId: string, journalKey: string): Promise<boolean>;
  recordRun(installationId: string, run: { runner: string; order: number }): Promise<void>;
  deleteInstallation(installationId: string): Promise<void>;
}

const MAX_FILE_BYTES = 1024 * 1024;

const layerSchema = z.object({
  source: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('user') }),
    z.object({ kind: z.literal('recipe'), recipeId: z.string(), journalKey: z.string(), title: z.string().optional() }),
  ]),
  runner: z.string().optional(),
  env: z.record(z.string().nullable()).optional(),
  addArgs: z.array(z.string()).optional(),
  removeArgs: z.array(z.string()).optional(),
  toggles: z.record(z.boolean()).optional(),
  confirmedDowngrade: z.boolean().optional(),
});
const profileSchema = z.object({
  installationId: z.string(),
  layers: z.array(layerSchema),
  lastRunBy: z.object({ runner: z.string(), order: z.number(), at: z.string() }).optional(),
});
const fileSchema = z.object({ version: z.literal(1), profiles: z.record(profileSchema) });
type FileData = { version: 1; profiles: Record<string, LaunchProfile> };

const emptyData = (): FileData => ({ version: 1, profiles: {} });
const fail = (message: string): never => { throw new Error(message); };

export function createLaunchProfileStore(file: string, now: () => number = Date.now): LaunchProfileStore {
  let tail: Promise<unknown> = Promise.resolve();
  const enqueue = <T>(task: () => Promise<T>): Promise<T> => {
    const run = tail.then(task, task);
    tail = run.catch(() => undefined);
    return run;
  };
  let resetHappened = false;
  const noticed = new Set<string>();

  async function load(): Promise<FileData> {
    let raw: string;
    try {
      if ((await stat(file)).size > MAX_FILE_BYTES) return await quarantine();
      raw = await readFile(file, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return emptyData();
      return await quarantine();
    }
    try {
      const parsed = fileSchema.safeParse(JSON.parse(raw));
      if (parsed.success) return parsed.data as FileData;
    } catch { /* fall through to quarantine */ }
    return await quarantine();
  }

  async function quarantine(): Promise<FileData> {
    resetHappened = true;
    try { await rename(file, `${file}.corrupt-${now()}`); } catch { /* best effort; the next save overwrites it */ }
    return emptyData();
  }

  async function save(data: FileData): Promise<void> {
    const text = JSON.stringify(data);
    if (Buffer.byteLength(text) > MAX_FILE_BYTES) fail('Launch profile data is too large.');
    const dir = path.dirname(file);
    const tmp = `${file}.tmp-${process.pid}-${now()}`;
    try {
      await mkdir(dir, { recursive: true, mode: 0o700 });
      await writeFile(tmp, text, { mode: 0o600 });
      await chmod(tmp, 0o600);
      await rename(tmp, file);
    } catch {
      await unlink(tmp).catch(() => undefined);
      fail('Could not save launch profile.');
    }
  }

  const mutate = <T>(installationId: string, change: (data: FileData) => T): Promise<T> => enqueue(async () => {
    const data = await load();
    const result = change(data);
    await save(data);
    noticed.add(installationId);
    return result;
  });

  const profileOf = (data: FileData, id: string): LaunchProfile => data.profiles[id] ??= { installationId: id, layers: [] };
  const tidy = (data: FileData, id: string) => {
    const profile = data.profiles[id];
    if (profile && profile.layers.length === 0 && !profile.lastRunBy) delete data.profiles[id];
  };
  const userIndex = (layers: ProfileLayer[]) => layers.findIndex(l => l.source.kind === 'user');

  return {
    get: id => enqueue(async () => {
      const data = await load();
      const profile = data.profiles[id] ?? null;
      if (resetHappened && !noticed.has(id)) {
        noticed.add(id);
        return { profile, notice: 'corrupt-reset' as const };
      }
      return { profile };
    }),

    setUserLayer: (id, layer) => {
      const full: ProfileLayer | null = layer === null ? null : { ...layer, source: { kind: 'user' } };
      if (full) {
        const errors = validateLayer(full);
        if (errors.length > 0) return Promise.reject(new Error(errors.map(e => e.message).join(' ')));
      }
      return mutate(id, data => {
        const profile = profileOf(data, id);
        profile.layers = profile.layers.filter(l => l.source.kind !== 'user');
        if (full) profile.layers.push(full);
        const result = structuredClone(profile);
        tidy(data, id);
        return result;
      });
    },

    putRecipeLayer: (id, layer) => {
      if (layer?.source?.kind !== 'recipe' || validateLayer(layer).length > 0) return Promise.reject(new Error('Recipe layer is invalid.'));
      return mutate(id, data => {
        const profile = profileOf(data, id);
        const key = layer.source.journalKey;
        const existing = profile.layers.findIndex(l => l.source.kind === 'recipe' && l.source.journalKey === key);
        if (existing >= 0) profile.layers[existing] = layer;
        else {
          const user = userIndex(profile.layers);
          profile.layers.splice(user >= 0 ? user : profile.layers.length, 0, layer);
        }
      });
    },

    removeRecipeLayer: (id, journalKey) => enqueue(async () => {
      const data = await load();
      const profile = data.profiles[id];
      const index = profile?.layers.findIndex(l => l.source.kind === 'recipe' && l.source.journalKey === journalKey) ?? -1;
      if (!profile || index < 0) return false;
      profile.layers.splice(index, 1);
      tidy(data, id);
      await save(data);
      return true;
    }),

    recordRun: (id, run) => mutate(id, data => {
      profileOf(data, id).lastRunBy = { runner: run.runner, order: run.order, at: new Date(now()).toISOString() };
    }),

    deleteInstallation: id => enqueue(async () => {
      const data = await load();
      if (!(id in data.profiles)) return;
      delete data.profiles[id];
      await save(data);
    }),
  };
}
