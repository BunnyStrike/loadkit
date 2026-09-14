import { z } from 'zod';
import { epicId, epicAppId } from './provider';
const label = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .regex(/^[^\x00-\x1f\x7f]+$/);
const identity = z.object({ userId: epicId, username: label(200) }).strict();
const games = z
  .array(z.object({ appId: epicAppId, name: label(512) }).strict())
  .max(100000)
  .refine(
    (values) => new Set(values.map((g) => g.appId)).size === values.length,
  );
export const snapshotSchema = z
  .object({
    revision: z.string().uuid().nullable(),
    connection: identity.extend({ generation: z.string().uuid() }).nullable(),
    games,
    receivedAt: z.string().datetime().nullable(),
  })
  .strict()
  .refine((v) =>
    v.connection ? !!v.revision && !!v.receivedAt : v.games.length === 0,
  )
  .refine((v) => (v.revision === null) === (v.receivedAt === null));
export type EpicSnapshot = z.infer<typeof snapshotSchema>;
export const writeSchema = z
  .object({
    expectedRevision: z.string().uuid().nullable(),
    connection: identity,
    games,
    replace: z.boolean(),
  })
  .strict();
export type EpicWrite = z.infer<typeof writeSchema>;

import { createGogCloudClient } from '../gog/cloud';
export function createEpicCloudClient(
  options: { fetcher?: typeof fetch; base?: string } = {},
) {
  return createGogCloudClient({
    ...options,
    path: '/api/me/epic',
    responseSchema: snapshotSchema,
    inputSchema: writeSchema,
  });
}
