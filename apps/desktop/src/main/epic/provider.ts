import { z } from 'zod';
import { GogError } from '../gog/provider';
// Public launcher client identifiers used by Legendary's EPCAPI, not user credentials.
const CLIENT_ID = '34a02cf8f4414e29b15921876da36f9a';
const CLIENT_SECRET = 'daafbccc737745039dffe53d94fc76cf';
const LAUNCHER_AGENT = 'UELauncher/11.0.1-14907503+++Portal+Release-Live Windows/10.0.19041.1.256.64bit';
export const EPIC_REDIRECT = `https://www.epicgames.com/id/api/redirect?clientId=${CLIENT_ID}&responseType=code`;
export const EPIC_AUTH_URL = `https://www.epicgames.com/id/login?redirectUrl=${encodeURIComponent(EPIC_REDIRECT)}`;
export const epicId = z.string().regex(/^[a-f0-9]{32}$/);
export const epicAppId = z.string().regex(/^[A-Za-z0-9._-]{1,200}$/);
const secret = z
  .string()
  .min(1)
  .max(16384)
  .regex(/^[^\x00-\x20\x7f]+$/);
export const credentialSchema = z.object({
  accessToken: secret,
  refreshToken: secret,
  userId: epicId,
  expiresAt: z.number().finite().nonnegative(),
});
export const ownedEpicSchema = z.object({
  appId: epicAppId,
  name: z.string().trim().min(1).max(512),
});
export type EpicCredentials = z.infer<typeof credentialSchema>;
export class EpicError extends GogError {
  constructor(code: ConstructorParameters<typeof GogError>[0] = 'unavailable') {
    super(code);
    this.message = this.message.replaceAll('GOG', 'Epic');
  }
}
export function createEpicProvider(
  fetcher: typeof fetch = fetch,
  now = Date.now,
) {
  const profiles = new Map<string, string>();
  const metadataCache = new Map<string, { title: string; isGame: boolean; expiresAt: number }>();
  async function read(
    url: URL,
    signal: AbortSignal,
    options: RequestInit = {},
  ): Promise<unknown> {
    try {
      const headers = new Headers(options.headers);
      headers.set('user-agent', LAUNCHER_AGENT);
      const response = await fetcher(url, {
        ...options,
        headers,
        redirect: 'error',
        signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
      });
      if (!response.ok)
        throw new EpicError(
          [400, 401, 403].includes(response.status) ? 'expired' : 'unavailable',
        );
      const reader = response.body?.getReader();
      if (!reader) throw new EpicError('invalid');
      const chunks: Uint8Array[] = [];
      let size = 0;
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          size += value.length;
          if (size > 8 * 1024 * 1024) throw new EpicError('invalid');
          chunks.push(value);
        }
      } finally {
        await reader.cancel().catch(() => {});
      }
      return JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch (error) {
      if (signal.aborted) throw new EpicError('cancelled');
      throw error instanceof EpicError ? error : new EpicError();
    }
  }
  async function token(
    params: Record<string, string>,
    signal: AbortSignal,
  ): Promise<EpicCredentials> {
    const parsed = z
      .object({
        account_id: epicId,
        displayName: z.string().trim().min(1).max(200),
        access_token: secret,
        refresh_token: secret,
        expires_in: z.number().int().positive().max(31536000),
      })
      .safeParse(
        await read(
          new URL(
            'https://account-public-service-prod03.ol.epicgames.com/account/api/oauth/token',
          ),
          signal,
          {
            method: 'POST',
            headers: {
              authorization: `Basic ${Buffer.from(`${CLIENT_ID}:${CLIENT_SECRET}`).toString('base64')}`,
              'content-type': 'application/x-www-form-urlencoded',
            },
            body: new URLSearchParams({
              ...params,
              token_type: 'eg1',
            }).toString(),
          },
        ),
      );
    if (!parsed.success) throw new EpicError('invalid');
    const data = parsed.data;
    profiles.clear();
    profiles.set(data.account_id, data.displayName);
    return {
      userId: data.account_id,
      accessToken: data.access_token,
      refreshToken: data.refresh_token,
      expiresAt: now() + data.expires_in * 1000,
    };
  }
  return {
    exchange(code: string, signal: AbortSignal) {
      if (!code || code.length > 4096 || /[\x00-\x20\x7f]/.test(code))
        throw new EpicError('invalid');
      return token({ grant_type: 'authorization_code', code }, signal);
    },
    async refresh(credentials: EpicCredentials, signal: AbortSignal) {
      const next = await token(
        {
          grant_type: 'refresh_token',
          refresh_token: credentials.refreshToken,
        },
        signal,
      );
      if (next.userId !== credentials.userId) throw new EpicError('invalid');
      return next;
    },
    async profile(credentials: EpicCredentials, signal: AbortSignal) {
      if (signal.aborted) throw new EpicError('cancelled');
      const username = profiles.get(credentials.userId);
      if (!username) throw new EpicError('invalid');
      return { userId: credentials.userId, username };
    },
    async library(credentials: EpicCredentials, signal: AbortSignal) {
      const headers = { authorization: `Bearer ${credentials.accessToken}` };
      const entries = new Map<
        string,
        { namespace: string; catalogItemId: string }
      >();
      const cursors = new Set<string>();
      let cursor: string | undefined;
      const record = z.object({
        appName: epicAppId.optional(),
        namespace: epicAppId,
        catalogItemId: epicAppId,
        sandboxType: z.string().optional(),
      });
      do {
        const url = new URL(
          'https://library-service.live.use1a.on.epicgames.com/library/api/public/items',
        );
        url.searchParams.set('includeMetadata', 'true');
        if (cursor) url.searchParams.set('cursor', cursor);
        const page = z
          .object({
            records: z.array(record).max(10000),
            responseMetadata: z.object({
              nextCursor: z.string().max(4096).nullish(),
            }),
          })
          .safeParse(await read(url, signal, { headers }));
        if (!page.success) throw new EpicError('invalid');
        for (const item of page.data.records)
          if (
            item.appName &&
            item.namespace !== 'ue' &&
            item.sandboxType !== 'PRIVATE' &&
            item.appName !== '1'
          )
            entries.set(item.appName, item);
        cursor = page.data.responseMetadata.nextCursor || undefined;
        if (
          entries.size > 100000 ||
          (cursor && (cursors.has(cursor) || cursors.size >= 1000))
        )
          throw new EpicError('invalid');
        if (cursor) cursors.add(cursor);
      } while (cursor);
      // Library records include Fab/Unreal formats and DLC, not only games. Names from
      // old snapshots are not classification evidence. Resolve each catalog item once,
      // including negative results, before publishing a replacement ownership snapshot.
      const titleKey = (item: { namespace: string; catalogItemId: string }) => `${item.namespace}:${item.catalogItemId}`;
      const unique = [...new Map([...entries.values()].map(item => [titleKey(item), item]))];
      const resolved = new Map<string, { title: string; isGame: boolean }>();
      const metadataController = new AbortController();
      const metadataSignal = AbortSignal.any([signal, metadataController.signal, AbortSignal.timeout(60000)]);
      const itemSchema = z.object({
        title: z.string().trim().min(1).max(512),
        categories: z.array(z.object({ path: z.string().max(200) })).max(200),
        mainGameItem: z.object({ id: z.string() }).nullish(),
      });
      let index = 0;
      try { await Promise.all(
        Array.from({ length: Math.min(12, unique.length) }, async () => {
          while (index < unique.length) {
            if (metadataSignal.aborted) throw new EpicError(signal.aborted ? 'cancelled' : 'unavailable');
            const [key, item] = unique[index++];
            const cached = metadataCache.get(key);
            if (cached && cached.expiresAt > now()) {
              resolved.set(key, cached);
              continue;
            }
            const url = new URL(
              `https://catalog-public-service-prod06.ol.epicgames.com/catalog/api/shared/namespace/${encodeURIComponent(item.namespace)}/bulk/items`,
            );
            url.search = new URLSearchParams({
              id: item.catalogItemId,
              includeDLCDetails: 'true', includeMainGameDetails: 'true', country: 'US', locale: 'en',
            }).toString();
            const response = await read(url, metadataSignal, { headers });
            const metadata = itemSchema.safeParse(
              response && typeof response === 'object' ? (response as Record<string, unknown>)[item.catalogItemId] : undefined,
            );
            // Incomplete classification must not become a successful empty/partial sync.
            if (!metadata.success) throw new EpicError('invalid');
            const paths = metadata.data.categories.map(category => category.path.toLowerCase());
            const under = (root: string) => paths.some(path => path === root || path.startsWith(`${root}/`));
            const isGame = under('games') && !metadata.data.mainGameItem &&
              !['assets', 'asset-format', 'type/format-item', 'mods', 'dlc', 'addons', 'digitalextras'].some(under);
            const value = { title: metadata.data.title, isGame, expiresAt: now() + 3600000 };
            if (metadataCache.size >= 100000) metadataCache.delete(metadataCache.keys().next().value!);
            metadataCache.set(key, value);
            resolved.set(key, value);
          }
        }),
      );
      } catch (error) {
        if (signal.aborted) throw new EpicError('cancelled');
        if (metadataSignal.aborted) throw new EpicError('unavailable');
        throw error;
      } finally { metadataController.abort(); }
      if (signal.aborted) throw new EpicError('cancelled');
      return [...entries].flatMap(([appId, item]) => {
        const metadata = resolved.get(titleKey(item))!;
        return metadata.isGame ? [{ appId, name: metadata.title }] : [];
      });
    },
  };
}
