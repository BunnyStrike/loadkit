import { z } from 'zod';
import type { OwnedGogGame } from '../../shared/gog';

// Public Galaxy desktop-client identifiers used by pinned heroic-gogdl auth.py.
// These identify the client, not a Loadkit user's account. Never log token request URLs.
const CLIENT_ID = '46899977096215655';
const CLIENT_SECRET = '9d85c43b1482497dbbce61f6e4aa173a433796eeae2ca8c5f6129f2dc4de46d9';
export const GOG_REDIRECT = 'https://embed.gog.com/on_login_success?origin=client';
export const GOG_AUTH_URL = `https://auth.gog.com/auth?client_id=${CLIENT_ID}&redirect_uri=${encodeURIComponent(GOG_REDIRECT)}&response_type=code&layout=client2`;
export const gogId = z.string().regex(/^\d{1,20}$/);
const secret = z.string().min(1).max(16384).regex(/^[^\x00-\x20\x7f]+$/);
export const credentialSchema = z.object({ accessToken: secret, refreshToken: secret, userId: gogId, expiresAt: z.number().finite().nonnegative() });
export type GogCredentials = z.infer<typeof credentialSchema>;
export const ownedGogSchema = z.object({ appId: gogId, name: z.string().trim().min(1).max(512) });
const tokens = z.object({ access_token: secret, refresh_token: secret, user_id: gogId, expires_in: z.number().int().positive().max(31536000) });
const pageSchema = z.object({ items: z.array(z.object({ platform_id: z.string().min(1), external_id: z.string().min(1), owned: z.boolean(), certificate: secret.optional() })).max(10000), next_page_token: z.string().max(4096).nullish() });
export class GogError extends Error {
  constructor(public code: 'expired' | 'unavailable' | 'invalid' | 'cancelled' | 'storage' | 'session' | 'busy' = 'unavailable') {
    super(({ expired: 'GOG sign-in expired. Reconnect GOG to refresh your games.', unavailable: 'GOG is unavailable. Your saved library is kept.', invalid: 'GOG returned an unexpected response. Try again later.', cancelled: 'GOG sign-in was cancelled.', storage: 'Secure account storage is unavailable. Check your system keychain.', session: 'Sign in to Loadkit again before connecting GOG.', busy: 'A GOG request is already in progress.' })[code]);
  }
}
export function createGogProvider(fetcher: typeof fetch = fetch, now = Date.now) {
  async function read(url: URL, signal: AbortSignal, headers?: Record<string, string>): Promise<unknown> {
    try {
      const response = await fetcher(url, { redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]), headers });
      if (!response.ok) throw new GogError(response.status === 401 || response.status === 403 || (url.hostname === 'auth.gog.com' && response.status === 400) ? 'expired' : 'unavailable');
      const reader = response.body?.getReader();
      if (!reader) throw new GogError('invalid');
      const parts: Uint8Array[] = [];
      let size = 0;
      try {
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          size += value.length;
          if (size > 2 * 1024 * 1024) throw new GogError('invalid');
          parts.push(value);
        }
      } finally { await reader.cancel().catch(() => {}); }
      return JSON.parse(Buffer.concat(parts).toString('utf8')) as unknown;
    } catch (error) {
      if (signal.aborted) throw new GogError('cancelled');
      throw error instanceof GogError ? error : new GogError();
    }
  }
  async function token(params: Record<string, string>, signal: AbortSignal): Promise<GogCredentials> {
    const url = new URL('https://auth.gog.com/token');
    url.search = new URLSearchParams({ client_id: CLIENT_ID, client_secret: CLIENT_SECRET, ...params }).toString();
    const parsed = tokens.safeParse(await read(url, signal));
    if (!parsed.success) throw new GogError('invalid');
    const t = parsed.data;
    return { accessToken: t.access_token, refreshToken: t.refresh_token, userId: t.user_id, expiresAt: now() + t.expires_in * 1000 };
  }
  return {
    async exchange(code: string, signal: AbortSignal) {
      if (!code || code.length > 4096 || /[\x00-\x1f\x7f]/.test(code)) throw new GogError('invalid');
      return token({ grant_type: 'authorization_code', code, redirect_uri: GOG_REDIRECT }, signal);
    },
    async refresh(credentials: GogCredentials, signal: AbortSignal) {
      const next = await token({ grant_type: 'refresh_token', refresh_token: credentials.refreshToken }, signal);
      if (next.userId !== credentials.userId) throw new GogError('invalid');
      return next;
    },
    async profile(credentials: GogCredentials, signal: AbortSignal) {
      const parsed = z.object({ id: gogId, username: z.string().trim().min(1).max(200) }).safeParse(await read(new URL(`https://users.gog.com/users/${credentials.userId}`), signal, { Authorization: `Bearer ${credentials.accessToken}` }));
      if (!parsed.success || parsed.data.id !== credentials.userId) throw new GogError('invalid');
      return { userId: parsed.data.id, username: parsed.data.username };
    },
    async library(credentials: GogCredentials, signal: AbortSignal): Promise<OwnedGogGame[]> {
      const releases = new Map<string, string | undefined>();
      const cursors = new Set<string>();
      let cursor: string | undefined;
      // Complete ownership enumeration before metadata, so a failed page never removes games.
      do {
        const url = new URL(`https://galaxy-library.gog.com/users/${credentials.userId}/releases`);
        if (cursor) url.searchParams.set('page_token', cursor);
        const parsed = pageSchema.safeParse(await read(url, signal, { Authorization: `Bearer ${credentials.accessToken}` }));
        if (!parsed.success) throw new GogError('invalid');
        for (const item of parsed.data.items) {
          if (item.platform_id !== 'gog' || !item.owned) continue;
          if (!gogId.safeParse(item.external_id).success) throw new GogError('invalid');
          releases.set(item.external_id, item.certificate);
        }
        if (releases.size > 100000) throw new GogError('invalid');
        cursor = parsed.data.next_page_token || undefined;
        if (cursor && (cursors.has(cursor) || cursors.size >= 1000)) throw new GogError('invalid');
        if (cursor) cursors.add(cursor);
      } while (cursor);
      const entries = [...releases];
      const games: OwnedGogGame[] = new Array(entries.length);
      let index = 0;
      // Bounded parallel metadata requests; a missing title does not hide an owned release.
      await Promise.all(Array.from({ length: Math.min(4, entries.length) }, async () => {
        while (index < entries.length) {
          const i = index++;
          const [appId, certificate] = entries[i];
          let name = `GOG game ${appId}`;
          try {
            const raw = await read(new URL(`https://gamesdb.gog.com/platforms/gog/external_releases/${appId}`), signal, { Authorization: `Bearer ${credentials.accessToken}`, ...(certificate ? { 'X-GOG-Library-Cert': certificate } : {}) });
            const metadata = z.object({ title: z.record(z.string(), z.string()) }).safeParse(raw);
            const title = metadata.success ? metadata.data.title['en-US'] ?? metadata.data.title['*'] : undefined;
            if (title?.trim() && title.length <= 512) name = title.trim();
          } catch (error) {
            if (signal.aborted || (error instanceof GogError && error.code === 'expired')) throw error;
          }
          games[i] = { appId, name };
        }
      }));
      return games;
    },
  };
}
export type GogProvider = ReturnType<typeof createGogProvider>;
