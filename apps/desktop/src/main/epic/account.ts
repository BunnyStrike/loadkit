import { createGogAccountStore, gogRecordSchema } from '../gog/account-store';
import { createGogAccountService } from '../gog/account';
import { createGogSyncService } from '../gog/sync';
import { GogError } from '../gog/provider';
import { GogCloudError } from '../gog/cloud';
import { z } from 'zod';
import { credentialSchema, ownedEpicSchema, EpicError } from './provider';
import { snapshotSchema } from './cloud';
export const epicRecordSchema = gogRecordSchema.extend({
  credentials: credentialSchema,
  games: z.array(ownedEpicSchema).max(100000),
});
export function createEpicAccountStore(
  ...args: Parameters<typeof createGogAccountStore>
) {
  return createGogAccountStore(args[0], args[1], epicRecordSchema);
}
export const createEpicLocalService = createGogAccountService;
/** Share the tested account lifecycle; translate only the provider-facing error text. */
export function createEpicSyncService(
  d: Parameters<typeof createGogSyncService>[0],
) {
  const service = createGogSyncService({ ...d, snapshotSchema });
  const wrap =
    <A extends unknown[], R>(fn: (...args: A) => Promise<R>) =>
    async (...args: A): Promise<R> => {
      try {
        return await fn(...args);
      } catch (error) {
        if (error instanceof GogError) throw new EpicError(error.code);
        if (error instanceof GogCloudError) {
          const next = new Error(error.message.replaceAll('GOG', 'Epic'));
          throw next;
        }
        throw new EpicError();
      }
    };
  return {
    ...service,
    getLibrary: wrap(service.getLibrary),
    connect: wrap(service.connect),
    confirm: wrap(service.confirm),
    cancel: wrap(service.cancel),
    refresh: wrap(service.refresh),
    save: wrap(service.save),
    disconnect: wrap(service.disconnect),
    disconnectEverywhere: wrap(service.disconnectEverywhere),
  };
}
