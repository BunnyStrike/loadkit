import { z } from 'zod';
import { relative, isAbsolute } from 'node:path';
import { regularBytes } from '../apply/mod-files';
import type { ModInstallation } from './installation';
const journal = z.array(
  z.object({
    gameKey: z.string(),
    backups: z.array(z.object({ path: z.string(), base64: z.string().nullable() })),
    recovery: z.unknown().optional(),
  }),
);
/** Legacy records have no physical-install identity. Any app-70 history must be recovered
 * explicitly before a new managed mod can claim paths, even if that history names another drive. */
export async function legacyModOwnership(file: string, install: ModInstallation): Promise<Set<string>> {
  let bytes: Buffer;
  try {
    bytes = await regularBytes(file, 16 * 1024 * 1024);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return new Set();
    throw e;
  }
  const records = journal.parse(JSON.parse(bytes.toString()));
  if (records.some((r) => r.gameKey === 'steam:70'))
    throw new Error('Half-Life has existing recipe backups. Resolve that history before managing mods.');
  const owned = new Set<string>();
  for (const record of records)
    for (const b of record.backups) {
      const path = relative(install.canonicalRoot, b.path).replaceAll('\\', '/');
      if (!path.startsWith('../') && !isAbsolute(path)) owned.add(path);
    }
  return owned;
}
