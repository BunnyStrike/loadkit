// @vitest-environment node
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import {
  createEpicAccountStore,
  createEpicLocalService,
  createEpicSyncService,
} from './account';
import { createEpicCloudClient, type EpicSnapshot } from './cloud';
import type { GogCloudCache } from '../gog/sync';
it('saves Epic ownership across devices without transferring credentials and respects pause', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'loadkit-epic-test-'));
  let snapshot: EpicSnapshot = {
    revision: null,
    connection: null,
    games: [],
    receivedAt: null,
  };
  const fetcher = vi.fn<typeof fetch>(async (url, options) => {
    expect(String(url)).toBe('https://api.example/api/me/epic');
    if (options?.method === 'PUT') {
      const input = JSON.parse(String(options.body));
      expect(input.expectedRevision).toBe(snapshot.revision);
      snapshot = {
        revision: randomUUID(),
        connection: {
          ...input.connection,
          generation: snapshot.connection?.generation ?? randomUUID(),
        },
        games: input.games,
        receivedAt: new Date().toISOString(),
      };
    }
    return Response.json(snapshot);
  });
  let syncing = true;
  const createDevice = (name: string) => {
    let cache: GogCloudCache | null = null;
    const store = createEpicAccountStore(join(dir, name), {
      isEncryptionAvailable: () => true,
      encryptString: (value) => Buffer.from(value),
      decryptString: (value) => value.toString(),
    });
    const credentials = {
      userId: 'a'.repeat(32),
      accessToken: 'access-fixture',
      refreshToken: 'refresh-fixture',
      expiresAt: Date.now() + 3600000,
    };
    const provider = {
      exchange: async () => credentials,
      refresh: async () => credentials,
      profile: async () => ({
        userId: credentials.userId,
        username: 'Fixture',
      }),
      library: vi.fn(async () => [{ appId: 'EpicGame', name: 'Epic game' }]),
    };
    const session = {
      getToken: () => 'session-fixture',
      getSession: async () => ({ userId: 'loadkit-user' }),
    };
    const local = createEpicLocalService({
      ...session,
      store,
      provider,
      login: async () => 'code-fixture',
    });
    const service = createEpicSyncService({
      ...session,
      local,
      store,
      cloud: createEpicCloudClient({ base: 'https://api.example', fetcher }),
      readCache: () => cache,
      writeCache: (v) => {
        cache = v;
      },
      clearCache: () => {
        cache = null;
      },
      syncEnabled: async () => syncing,
    });
    return { service, store, provider };
  };
  try {
    const a = createDevice('a');
    const candidate = await a.service.connect();
    expect((await a.service.confirm(candidate.id, false)).accountSync).toBe(
      'saved',
    );
    expect(a.store.read()?.credentials.userId).toBe('a'.repeat(32));
    const b = createDevice('b');
    const saved = await b.service.getLibrary();
    expect(saved.games).toEqual([{ appId: 'EpicGame', name: 'Epic game' }]);
    expect(saved.authorizedOnDevice).toBe(false);
    expect(b.store.read()).toBeNull();
    expect(JSON.stringify(fetcher.mock.calls)).not.toContain('refresh-fixture');
    syncing = false;
    a.provider.library.mockClear();
    expect((await a.service.refresh()).games).toEqual(saved.games);
    expect(a.provider.library).not.toHaveBeenCalled();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
