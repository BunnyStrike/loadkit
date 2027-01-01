import { randomBytes } from 'node:crypto';
import { chmod, copyFile, mkdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { validateLayer, type LaunchProfile, type ProfileLayer } from '../../shared/launch-profile';

export interface LaunchProfileStore {
  /** The profile plus the corrupt-reset notice, which this call CONSUMES (reported once per session per installation). */
  get(installationId: string): Promise<{ profile: LaunchProfile | null; notice?: 'corrupt-reset' }>;
  /** Same data as `get`, but never consumes the corrupt-reset notice: it reports whether one is still unconsumed so the
   *  launch can mention it while the panel (the consumer, through `get`) still gets to show it. For callers that only need data. */
  peek(installationId: string): Promise<{ profile: LaunchProfile | null; notice?: 'corrupt-reset' }>;
  /** null removes the user layer. Rejects with a fixed-message Error when the layer is invalid. */
  setUserLayer(installationId: string, layer: Omit<ProfileLayer, 'source'> | null): Promise<LaunchProfile>;
  /** Replaces the layer with the same journalKey in place, else appends before the user layer. */
  putRecipeLayer(installationId: string, layer: ProfileLayer & { source: { kind: 'recipe' } }): Promise<void>;
  removeRecipeLayer(installationId: string, journalKey: string): Promise<boolean>;
  recordRun(installationId: string, run: { runner: string; order: number }): Promise<void>;
  /** Raises the prefix high-water mark (the newest runner order that ever ran over this prefix); never lowers it. */
  recordPrefixTouched(installationId: string, order: number): Promise<void>;
  /** Remembers who made the last runner switch; null forgets it. */
  recordSwitch(installationId: string, by: 'user' | 'recipe' | null): Promise<void>;
  deleteInstallation(installationId: string): Promise<void>;
}

const MAX_FILE_BYTES = 1024 * 1024;

const layerSchema = z.object({
  source: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('user') }),
    z.object({ kind: z.literal('recipe'), recipeId: z.string(), journalKey: z.string(), title: z.string().optional() }),
  ]),
  runner: z.string().optional(),
  env: z.record(z.string(), z.string().nullable()).optional(),
  addArgs: z.array(z.string()).optional(),
  removeArgs: z.array(z.string()).optional(),
  toggles: z.record(z.string(), z.boolean()).optional(),
  confirmedDowngrade: z.boolean().optional(),
});
const profileSchema = z.object({
  installationId: z.string(),
  layers: z.array(layerSchema),
  lastRunBy: z.object({ runner: z.string(), order: z.number(), at: z.string() }).optional(),
  prefixTouchedOrder: z.number().optional(),
  lastSwitchBy: z.enum(['user', 'recipe']).optional(),
});
const envelopeSchema = z.object({ version: z.literal(1), profiles: z.record(z.string(), z.unknown()) });
const installationIdSchema = z.guid();
type Loaded = { profiles: Map<string, LaunchProfile>; dropped: string[]; hadDropped: boolean };

const fail = (message: string): never => { throw new Error(message); };
const badId = () => Promise.reject(new Error('Invalid installation id.'));

export function createLaunchProfileStore(file: string, now: () => number = Date.now): LaunchProfileStore {
  let tail: Promise<unknown> = Promise.resolve();
  const enqueue = <T>(task: () => Promise<T>): Promise<T> => {
    const run = tail.then(task, task);
    tail = run.catch(() => undefined);
    return run;
  };
  let resetHappened = false;
  const affected = new Set<string>(); // ids whose profile was dropped as malformed
  const noticed = new Set<string>(); // only `get` consumes a notice
  let preserved = false;

  const aside = () => `${file}.corrupt-${now()}-${randomBytes(4).toString('hex')}`;

  async function load(): Promise<Loaded> {
    let raw: string;
    try {
      if ((await stat(file)).size > MAX_FILE_BYTES) return await quarantine();
      raw = await readFile(file, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { profiles: new Map(), dropped: [], hadDropped: false };
      return fail('Could not read launch profiles.');
    }
    let envelope: z.infer<typeof envelopeSchema> | null = null;
    try {
      const parsed = envelopeSchema.safeParse(JSON.parse(raw));
      if (parsed.success) envelope = parsed.data;
    } catch { /* quarantine below */ }
    if (!envelope) return await quarantine();
    const profiles = new Map<string, LaunchProfile>();
    const dropped: string[] = [];
    for (const [id, value] of Object.entries(envelope.profiles)) {
      const parsed = profileSchema.safeParse(value);
      if (installationIdSchema.safeParse(id).success && parsed.success && parsed.data.installationId === id) profiles.set(id, parsed.data as LaunchProfile);
      else { dropped.push(id); affected.add(id); }
    }
    return { profiles, dropped, hadDropped: dropped.length > 0 };
  }

  async function quarantine(): Promise<Loaded> {
    try { await rename(file, aside()); } catch { fail('Could not read launch profiles.'); }
    resetHappened = true;
    return { profiles: new Map(), dropped: [], hadDropped: false };
  }

  async function save(data: Loaded): Promise<void> {
    const text = JSON.stringify({ version: 1, profiles: Object.fromEntries(data.profiles) });
    if (Buffer.byteLength(text) > MAX_FILE_BYTES) fail('Launch profile data is too large.');
    const dir = path.dirname(file);
    const tmp = `${file}.tmp-${process.pid}-${randomBytes(4).toString('hex')}`;
    try {
      await mkdir(dir, { recursive: true, mode: 0o700 });
      if (data.hadDropped && !preserved) {
        await copyFile(file, aside());
        preserved = true;
      }
      await writeFile(tmp, text, { mode: 0o600 });
      await chmod(tmp, 0o600);
      await rename(tmp, file);
    } catch {
      await unlink(tmp).catch(() => undefined);
      fail('Could not save launch profile.');
    }
  }

  const mutate = <T>(change: (data: Loaded) => T): Promise<T> => enqueue(async () => {
    const data = await load();
    const result = change(data);
    await save(data);
    return result;
  });

  const profileOf = (data: Loaded, id: string): LaunchProfile => {
    let profile = data.profiles.get(id);
    if (!profile) { profile = { installationId: id, layers: [] }; data.profiles.set(id, profile); }
    return profile;
  };
  const tidy = (data: Loaded, id: string) => {
    const profile = data.profiles.get(id);
    if (profile && profile.layers.length === 0 && !profile.lastRunBy && profile.prefixTouchedOrder === undefined && !profile.lastSwitchBy) data.profiles.delete(id);
  };
  const userIndex = (layers: ProfileLayer[]) => layers.findIndex(l => l.source.kind === 'user');
  const validId = (id: unknown) => installationIdSchema.safeParse(id).success;

  return {
    /**
     * Returns the stored layers as-is. Shape-valid layers that break safety rules are kept on purpose so the panel can list them;
     * callers MUST go through `effectiveProfile` and must not trust raw layers.
     */
    get: id => {
      if (!validId(id)) return badId();
      return enqueue(async () => {
        const data = await load();
        const profile = data.profiles.get(id) ?? null;
        if ((resetHappened || affected.has(id)) && !noticed.has(id)) {
          noticed.add(id);
          return { profile, notice: 'corrupt-reset' as const };
        }
        return { profile };
      });
    },

    peek: id => {
      if (!validId(id)) return badId();
      return enqueue(async () => {
        const profile = (await load()).profiles.get(id) ?? null;
        return (resetHappened || affected.has(id)) && !noticed.has(id) ? { profile, notice: 'corrupt-reset' as const } : { profile };
      });
    },

    setUserLayer: (id, layer) => {
      if (!validId(id)) return badId();
      const full: ProfileLayer | null = layer === null ? null : { ...layer, source: { kind: 'user' } };
      if (full) {
        const errors = validateLayer(full);
        if (errors.length > 0) return Promise.reject(new Error(errors.map(e => e.message).join(' ')));
      }
      return mutate(data => {
        const profile = profileOf(data, id);
        profile.layers = profile.layers.filter(l => l.source.kind !== 'user');
        if (full) profile.layers.push(full);
        const result = structuredClone(profile);
        tidy(data, id);
        return result;
      });
    },

    putRecipeLayer: (id, layer) => {
      if (!validId(id)) return badId();
      if (layer?.source?.kind !== 'recipe' || validateLayer(layer).length > 0) return Promise.reject(new Error('Recipe layer is invalid.'));
      return mutate(data => {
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

    removeRecipeLayer: (id, journalKey) => {
      if (!validId(id)) return Promise.reject(new Error('Invalid installation id.'));
      return enqueue(async () => {
        const data = await load();
        const profile = data.profiles.get(id);
        const index = profile?.layers.findIndex(l => l.source.kind === 'recipe' && l.source.journalKey === journalKey) ?? -1;
        if (!profile || index < 0) return false;
        profile.layers.splice(index, 1);
        tidy(data, id);
        await save(data);
        return true;
      });
    },

    recordRun: (id, run) => {
      if (!validId(id)) return badId();
      return mutate(data => {
        profileOf(data, id).lastRunBy = { runner: run.runner, order: run.order, at: new Date(now()).toISOString() };
      });
    },

    recordPrefixTouched: (id, order) => {
      if (!validId(id)) return badId();
      if (!Number.isFinite(order) || order < 0) return Promise.reject(new Error('Invalid runner order.'));
      return mutate(data => {
        const profile = profileOf(data, id);
        profile.prefixTouchedOrder = Math.max(profile.prefixTouchedOrder ?? 0, order);
      });
    },

    recordSwitch: (id, by) => {
      if (!validId(id)) return badId();
      if (by !== null && by !== 'user' && by !== 'recipe') return Promise.reject(new Error('Invalid switch source.'));
      return mutate(data => {
        const profile = profileOf(data, id);
        if (by === null) delete profile.lastSwitchBy; else profile.lastSwitchBy = by;
        tidy(data, id);
      });
    },

    deleteInstallation: id => {
      if (!validId(id)) return badId();
      return enqueue(async () => {
        const data = await load();
        if (!data.profiles.delete(id)) return;
        await save(data);
      });
    },
  };
}
