import { z } from 'zod';
import { gogId } from './provider';
const label = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .regex(/^[^\x00-\x1f\x7f]+$/);
const identity = z.object({ userId: gogId, username: label(200) }).strict();
const games = z
  .array(z.object({ appId: gogId, name: label(512) }).strict())
  .max(100000)
  .refine((values) => new Set(values.map((g) => g.appId)).size === values.length);
export const snapshotSchema = z
  .object({
    revision: z.string().uuid().nullable(),
    connection: identity.extend({ generation: z.string().uuid() }).nullable(),
    games,
    receivedAt: z.string().datetime().nullable(),
  })
  .strict()
  .refine((v) => (v.connection ? !!v.revision && !!v.receivedAt : v.games.length === 0))
  .refine((v) => (v.revision === null) === (v.receivedAt === null));
export type GogSnapshot = z.infer<typeof snapshotSchema>;
const writeSchema = z
  .object({
    expectedRevision: z.string().uuid().nullable(),
    connection: identity,
    games,
    replace: z.boolean(),
  })
  .strict();
export type GogWrite = z.infer<typeof writeSchema>;
export class GogCloudError extends Error {
  constructor(public code: 'conflict' | 'session' | 'unavailable' = 'unavailable') {
    super(
      code === 'conflict'
        ? 'GOG account sync changed. Reload before trying again.'
        : code === 'session'
          ? 'Sign in to Loadkit again.'
          : 'Could not sync GOG with your Loadkit account. Your saved library is kept.',
    );
  }
}
export function createGogCloudClient({
  fetcher = fetch,
  base = process.env.LOADKIT_API_BASE ?? 'https://api.getloadkit.com',
  path = '/api/me/gog', responseSchema = snapshotSchema, inputSchema = writeSchema,
}: { fetcher?: typeof fetch; base?: string; path?: string; responseSchema?: typeof snapshotSchema; inputSchema?: typeof writeSchema } = {}) {
  const url = new URL(path, base);
  if (
    url.username ||
    url.password ||
    (url.protocol !== 'https:' &&
      !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))
  )
    throw new GogCloudError();
  async function request(token: string, method: string, body?: unknown): Promise<GogSnapshot> {
    try {
      const serialized = body === undefined ? undefined : JSON.stringify(body);
      if (serialized && Buffer.byteLength(serialized) > 8 * 1024 * 1024) throw new GogCloudError();
      const response = await fetcher(url, {
        method,
        redirect: 'error',
        signal: AbortSignal.timeout(15000),
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: serialized,
      });
      if (!response.ok) {
        await response.body?.cancel();
        throw new GogCloudError(
          response.status === 409
            ? 'conflict'
            : response.status === 401
              ? 'session'
              : 'unavailable',
        );
      }
      const reader = response.body?.getReader();
      if (!reader) throw new GogCloudError();
      const chunks: Uint8Array[] = [];
      let size = 0;
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          size += value.length;
          if (size > 8 * 1024 * 1024) throw new GogCloudError();
          chunks.push(value);
        }
      } finally {
        await reader.cancel().catch(() => {});
      }
      return responseSchema.parse(JSON.parse(Buffer.concat(chunks).toString('utf8')));
    } catch (error) {
      throw error instanceof GogCloudError ? error : new GogCloudError();
    }
  }
  return {
    read: (token: string) => request(token, 'GET'),
    write: (token: string, data: GogWrite) => request(token, 'PUT', inputSchema.parse(data)),
    disconnect: (token: string, expectedRevision: string | null) =>
      request(token, 'DELETE', {
        expectedRevision: z.string().uuid().nullable().parse(expectedRevision),
      }),
  };
}
export type GogCloudClient = ReturnType<typeof createGogCloudClient>;
