import { randomUUID } from 'node:crypto';
import { mkdir, open, readFile, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { syncDirectory } from '../apply/mod-files';
import type { ModsCacheRecord, ModsCacheStore, ModsFloor } from '@rig/catalog/cache-mods';

const floorSchema = z
  .object({ version: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER), approvalSha256: z.string().regex(/^[0-9a-f]{64}$/) })
  .strict();
const recordSchema = z.object({ manifest: z.unknown(), snapshot: z.string() }).strict();

export type ModsCatalogFiles = ModsCacheStore & {
  /** Remove the saved catalog and its rollback floor. The only way out of an unreadable floor. */
  reset(): Promise<void>;
};

async function readJson(path: string): Promise<unknown | undefined> {
  let text: string;
  try {
    text = await readFile(path, 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw e;
  }
  return JSON.parse(text);
}
async function writeAtomic(directory: string, name: string, text: string): Promise<void> {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const temp = join(directory, `.${name}.${randomUUID()}.tmp`);
  try {
    const handle = await open(temp, 'wx', 0o600);
    try {
      await handle.writeFile(text);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(temp, join(directory, name));
    await syncDirectory(directory); // the rename itself is only durable once its directory is
  } catch (error) {
    await rm(temp, { force: true });
    throw error;
  }
}

/**
 * The mods catalog's own files under `<userData>/mods-catalog/`, apart from the v2/v3 catalog cache.
 * Loadkit's single-instance lock means one process writes here, so the floor's compare-and-raise only
 * needs to be safe against overlapping calls inside that process.
 */
export function createModsCacheStore(userData: string): ModsCatalogFiles {
  const directory = join(userData, 'mods-catalog');
  const recordPath = join(directory, 'record.json');
  const floorPath = join(directory, 'floor.json');
  let queue: Promise<unknown> = Promise.resolve();
  const exclusive = <T>(task: () => Promise<T>): Promise<T> => {
    const run = queue.then(task);
    queue = run.catch(() => undefined);
    return run;
  };
  async function readFloor(): Promise<ModsFloor | null> {
    const raw = await readJson(floorPath);
    return raw === undefined ? null : floorSchema.parse(raw);
  }
  return {
    async read() {
      const raw = await readJson(recordPath);
      return raw === undefined ? null : (recordSchema.parse(raw) as ModsCacheRecord);
    },
    write: (record) => exclusive(() => writeAtomic(directory, 'record.json', JSON.stringify(record))),
    // Unreadable data is an error here, never "no floor": a missing floor would let an old catalog back in.
    readFloor,
    writeFloor: (floor) =>
      exclusive(async () => {
        const incoming = floorSchema.parse(floor);
        const stored = await readFloor(); // throws on an unreadable floor, and the file is left as it is
        if (stored && stored.version >= incoming.version) return;
        await writeAtomic(directory, 'floor.json', JSON.stringify(incoming));
      }),
    reset: () =>
      exclusive(async () => {
        await rm(recordPath, { force: true });
        await rm(floorPath, { force: true });
      }),
  };
}
