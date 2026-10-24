import { randomUUID } from 'node:crypto';
import { mkdir, realpath, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { atomicBytes, regularBytes, syncDirectory } from '../apply/mod-files';
import type { ModInstallation } from './installation';
import type { Activity } from './activity';
import { modBoot, readModBoot, type ModBoot } from './boot';
const marker = z
  .object({
    installationId: z.string().regex(/^[a-f0-9]{64}$/),
    phase: z.enum(['awaiting-engine', 'observed-engine']),
    attempt: z.string().uuid(),
    boot: modBoot.optional(),
  })
  .strict();
const operations = new Map<string, Promise<void>>();
async function serialize<T>(key: string, operation: () => Promise<T>): Promise<T> {
  const prior = operations.get(key) ?? Promise.resolve();
  const result = prior.then(operation);
  const settled = result.then(
    () => {},
    () => {},
  );
  operations.set(key, settled);
  try {
    return await result;
  } finally {
    if (operations.get(key) === settled) operations.delete(key);
  }
}
/** Steam's URL opener is not the game lifetime. Keep uncertain handoffs across app restarts. */
export function createModLifetime(
  storage: string,
  probe: (install: ModInstallation) => Promise<Activity>,
  readBoot: () => Promise<ModBoot | undefined> = readModBoot,
  /** Called once a remembered launch is known to have ended. */
  onEnded?: (install: ModInstallation) => Promise<void>,
) {
  // One Electron process cannot span a reboot. Cache the stamp for this instance.
  let bootRead: Promise<ModBoot | undefined> | undefined;
  const boot = () =>
    (bootRead ??= Promise.resolve()
      .then(readBoot)
      .catch(() => undefined));
  const watching = new Set<string>();
  async function path(i: ModInstallation) {
    await mkdir(storage, { recursive: true, mode: 0o700 });
    return join(await realpath(storage), i.id, 'launch.json');
  }
  async function read(i: ModInstallation) {
    try {
      const value = marker.parse(JSON.parse((await regularBytes(await path(i), 4096)).toString()));
      if (value.installationId !== i.id) throw new Error('Launch identity changed');
      return value;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw e;
    }
  }
  async function inspect(i: ModInstallation): Promise<Activity> {
    return serialize(storage + i.id, async () => {
      try {
        const actual = await probe(i),
          record = await read(i);
        if (actual === 'unknown') return 'unknown';
        if (!record) return actual;
        if (actual === 'running') {
          if (record.phase !== 'observed-engine')
            await atomicBytes(
              await path(i),
              Buffer.from(JSON.stringify({ ...record, phase: 'observed-engine' })),
            );
          return 'running';
        }
        if (record.phase === 'awaiting-engine') {
          const current = await boot();
          if (!record.boot || !current || record.boot.kind !== current.kind || record.boot.id === current.id)
            return 'unknown';
          // A new OS boot plus an idle scan proves the old Steam handoff cannot still start.
        }
        const file = await path(i);
        await unlink(file);
        await syncDirectory(join(file, '..'));
        await onEnded?.(i).catch(() => undefined);
        return 'idle';
      } catch {
        return 'unknown';
      }
    });
  }
  function watch(i: ModInstallation) {
    if (watching.has(i.id)) return;
    watching.add(i.id);
    const tick = async () => {
      await inspect(i);
      try {
        if (!(await read(i))) {
          watching.delete(i.id);
          return;
        }
      } catch {
        watching.delete(i.id);
        return;
      }
      setTimeout(() => void tick(), 2000).unref();
    };
    setTimeout(() => void tick(), 250).unref();
  }
  return {
    inspect,
    async cancelLaunch(i: ModInstallation, attempt: string) {
      await serialize(storage + i.id, async () => {
        const record = await read(i);
        if (record?.attempt !== attempt || record.phase !== 'awaiting-engine') return;
        const file = await path(i);
        await unlink(file);
        await syncDirectory(join(file, '..'));
      });
    },
    async markLaunch(i: ModInstallation) {
      const attempt = randomUUID();
      await serialize(storage + i.id, async () => {
        const current = await boot();
        await atomicBytes(
          await path(i),
          Buffer.from(
            JSON.stringify({
              installationId: i.id,
              phase: 'awaiting-engine',
              attempt,
              ...(current ? { boot: current } : {}),
            }),
          ),
        );
      });
      watch(i);
      return attempt;
    },
  };
}
