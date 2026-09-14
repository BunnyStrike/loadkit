import { z } from 'zod';
import type {
  AccountSyncApi,
  SyncStore,
  SyncSettings,
} from '../shared/account-sync';
const settingsSchema = z
  .object({ steam: z.boolean(), gog: z.boolean(), epic: z.boolean() })
  .strict();
/** Never assume enabled when the server cannot confirm a saved opt-out. */
export function createAccountSyncService(d: {
  getToken(): string | null;
  fetcher?: typeof fetch;
  base?: string;
}): AccountSyncApi & { enabled(store: SyncStore): Promise<boolean> } {
  const url = new URL(
    '/api/me/account-sync',
    d.base ?? process.env.LOADKIT_API_BASE ?? 'https://api.getloadkit.com',
  );
  if (
    url.protocol !== 'https:' &&
    !(
      url.protocol === 'http:' &&
      ['localhost', '127.0.0.1'].includes(url.hostname)
    )
  )
    throw new Error('Invalid sync server.');
  async function request(change?: {
    store: SyncStore;
    enabled: boolean;
  }): Promise<SyncSettings> {
    const token = d.getToken();
    if (!token) throw new Error('Sign in to Loadkit to change sync.');
    const response = await (d.fetcher ?? fetch)(url, {
      method: change ? 'PUT' : 'GET',
      headers: {
        authorization: `Bearer ${token}`, 'x-loadkit-sync-version': '2',
        ...(change ? { 'content-type': 'application/json' } : {}),
      },
      ...(change ? { body: JSON.stringify(change) } : {}),
      redirect: 'error',
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok || d.getToken() !== token)
      throw new Error('Could not load sync settings. Try again.');
    const reader = response.body?.getReader();
    if (!reader) throw new Error('Invalid sync settings.');
    let text = '';
    const decoder = new TextDecoder();
    try {
      while (true) {
        const chunk = await reader.read();
        if (chunk.done) break;
        text += decoder.decode(chunk.value, { stream: true });
        if (text.length > 4096) throw new Error('Invalid sync settings.');
      }
    } finally {
      await reader.cancel();
    }
    if (d.getToken() !== token)
      throw new Error('Your Loadkit session changed.');
    return settingsSchema.parse(JSON.parse(text));
  }
  return {
    get: () => request(),
    set: (store, enabled) => {
      if (!['steam', 'gog', 'epic'].includes(store) || typeof enabled !== 'boolean')
        throw new Error('Invalid sync setting.');
      return request({ store, enabled });
    },
    enabled: async (store) => {
      try {
        return (await request())[store];
      } catch {
        return false;
      }
    },
  };
}
