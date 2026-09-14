import { randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync, renameSync, rmSync, statSync } from 'node:fs';
import { z } from 'zod';
import type { SafeStorageLike } from '../token-store';
import { credentialSchema, ownedGogSchema, GogError } from './provider';
export const gogRecordSchema = z.object({
  owner: z.string().min(1).max(200), sessionHash: z.string().regex(/^[a-f0-9]{64}$/),
  credentials: credentialSchema, username: z.string().min(1).max(200),
  games: z.array(ownedGogSchema).max(100000), lastSyncedAt: z.string().datetime().nullable(),
  status: z.enum(['ready', 'never', 'error', 'expired']),
  cloudGeneration: z.string().uuid().optional(),
});
export type GogRecord = z.infer<typeof gogRecordSchema>;
export interface GogAccountStore { available(): boolean; read(): GogRecord | null; write(record: GogRecord): void; clear(): void }
export function createGogAccountStore(path: string, crypto: SafeStorageLike & { getSelectedStorageBackend?(): string }, recordSchema = gogRecordSchema): GogAccountStore {
  function available() { return crypto.isEncryptionAvailable() && crypto.getSelectedStorageBackend?.() !== 'basic_text'; }
  return {
    available,
    read() {
      try {
        if (!available() || statSync(path).size > 32 * 1024 * 1024) return null;
        const data = recordSchema.safeParse(JSON.parse(crypto.decryptString(readFileSync(path))));
        return data.success ? data.data : null;
      } catch { return null; }
    },
    write(record) {
      const temp = `${path}.${randomUUID()}.tmp`;
      try {
        if (!available()) throw new GogError('storage');
        const normalized = recordSchema.parse(record);
        const encrypted = crypto.encryptString(JSON.stringify(normalized));
        writeFileSync(temp, encrypted, { mode: 0o600, flag: 'wx' });
        renameSync(temp, path);
      } catch { throw new GogError('storage'); }
      finally { try { rmSync(temp, { force: true }); } catch { /* only encrypted bytes */ } }
    },
    clear() { try { rmSync(path, { force: true }); } catch { throw new GogError('storage'); } },
  };
}
