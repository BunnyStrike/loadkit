// @vitest-environment node
import { expect, it, vi } from 'vitest';
import { createEpicProvider } from './provider';
const id = 'a'.repeat(32);
const credentials = {
  userId: id,
  accessToken: 'access-fixture',
  refreshToken: 'refresh-fixture',
  expiresAt: 100000,
};
it('exchanges an authorization code using a POST body and rejects account-changing refreshes', async () => {
  const fetcher = vi.fn<typeof fetch>(async () =>
    Response.json({
      account_id: id,
      displayName: 'Fixture',
      access_token: 'access-fixture',
      refresh_token: 'refresh-fixture',
      expires_in: 3600,
    }),
  );
  const provider = createEpicProvider(fetcher);
  expect(
    (await provider.exchange('code-fixture', new AbortController().signal))
      .userId,
  ).toBe(id);
  expect(String(fetcher.mock.calls[0][0])).not.toContain('code-fixture');
  expect(fetcher.mock.calls[0][1]).toMatchObject({
    method: 'POST',
    redirect: 'error',
  });
  fetcher.mockImplementation(async () =>
    Response.json({
      account_id: 'b'.repeat(32),
      displayName: 'Other',
      access_token: 'other',
      refresh_token: 'other',
      expires_in: 3600,
    }),
  );
  await expect(
    provider.refresh(credentials, new AbortController().signal),
  ).rejects.toMatchObject({ code: 'invalid' });
});
it('enumerates all pages, skips Unreal/private entries, and resolves game names', async () => {
  const fetcher = vi.fn<typeof fetch>(async (input) => {
    const url = new URL(String(input));
    if (url.hostname.startsWith('catalog-'))
      return Response.json({
        item1: { title: 'Game One', categories: [{ path: 'games' }] },
        item2: { title: 'Game Two', categories: [{ path: 'games' }] },
      });
    return Response.json(
      url.searchParams.has('cursor')
        ? {
            records: [
              {
                appName: 'GameTwo',
                namespace: 'ns',
                catalogItemId: 'item2',
                sandboxType: 'PUBLIC',
              },
            ],
            responseMetadata: {},
          }
        : {
            records: [
              {
                appName: 'GameOne',
                namespace: 'ns',
                catalogItemId: 'item1',
                sandboxType: 'PUBLIC',
              },
              { appName: 'Engine', namespace: 'ue', catalogItemId: 'engine' },
            ],
            responseMetadata: { nextCursor: 'next' },
          },
    );
  });
  expect(
    await createEpicProvider(fetcher).library(
      credentials,
      new AbortController().signal,
    ),
  ).toEqual([
    { appId: 'GameOne', name: 'Game One' },
    { appId: 'GameTwo', name: 'Game Two' },
  ]);
});
it('rejects looping pagination and preserves failures instead of reporting an empty library', async () => {
  const provider = createEpicProvider(async () =>
    Response.json({ records: [], responseMetadata: { nextCursor: 'repeat' } }),
  );
  await expect(
    provider.library(credentials, new AbortController().signal),
  ).rejects.toMatchObject({ code: 'invalid' });
  await expect(
    createEpicProvider(async () => new Response('', { status: 401 })).library(
      credentials,
      new AbortController().signal,
    ),
  ).rejects.toMatchObject({ code: 'expired' });
});

it('caches title metadata so refreshing ownership does not refetch every title', async () => {
  const fetcher = vi.fn<typeof fetch>(async input => new URL(String(input)).hostname.startsWith('catalog-')
    ? Response.json({ item: { title: 'Game', categories: [{ path: 'games' }] } })
    : Response.json({ records: [{ appName: 'Game', namespace: 'ns', catalogItemId: 'item' }], responseMetadata: {} }));
  const provider = createEpicProvider(fetcher);
  await provider.library(credentials, new AbortController().signal);
  await provider.library(credentials, new AbortController().signal);
  expect(fetcher.mock.calls.filter(([url]) => String(url).includes('catalog-public'))).toHaveLength(1);
  expect(fetcher.mock.calls.filter(([url]) => String(url).includes('library-service'))).toHaveLength(2);
});

it('rejects incomplete classification instead of syncing unclassified assets', async () => {
  const provider = createEpicProvider(async input => new URL(String(input)).hostname.startsWith('catalog-')
    ? new Response('', { status: 403 })
    : Response.json({ records: [{ appName: 'Game', namespace: 'ns', catalogItemId: 'item' }], responseMetadata: {} }));
  await expect(provider.library(credentials, new AbortController().signal)).rejects.toMatchObject({ code: 'expired' });
});

it('fails a classification timeout rather than returning a successful partial library', async () => {
  const deadline = new AbortController();
  const original = AbortSignal.timeout;
  const timer = vi.spyOn(AbortSignal, 'timeout').mockImplementation(ms => ms === 60000 ? deadline.signal : original(ms));
  let metadataStarted = false;
  try {
    const provider = createEpicProvider(async (input, options) => {
      if (!new URL(String(input)).hostname.startsWith('catalog-'))
        return Response.json({ records: [{ appName: 'Game', namespace: 'ns', catalogItemId: 'item' }], responseMetadata: {} });
      metadataStarted = true;
      return new Promise((_resolve, reject) => options!.signal!.addEventListener('abort', () => reject(new Error('aborted')), { once: true }));
    });
    const pending = provider.library(credentials, new AbortController().signal);
    const assertion = expect(pending).rejects.toBeInstanceOf(Error);
    await vi.waitFor(() => expect(metadataStarted).toBe(true));
    deadline.abort();
    await assertion;
  } finally { timer.mockRestore(); }
});

it('does not count Fab formats, Unreal assets, DLC or mods as standalone games', async () => {
  const metadata: Record<string, unknown> = {
    game: { title: 'Actual Game', categories: [{ path: 'games' }] },
    fab: { title: 'Water Materials', categories: [{ path: 'asset-format/game-engine/unreal-engine' }, { path: 'type/format-item' }] },
    assets: { title: 'Engine Sample', categories: [{ path: 'assets/showcasedemos' }] },
    dlc: { title: 'Expansion', categories: [{ path: 'games' }], mainGameItem: { id: 'game' } },
    mod: { title: 'Game Mod', categories: [{ path: 'mods' }] },
  };
  const fetcher = vi.fn<typeof fetch>(async input => {
    const url = new URL(String(input));
    if (url.hostname.startsWith('catalog-')) return Response.json(metadata);
    return Response.json({ records: Object.keys(metadata).map(appName => ({ appName, namespace: 'non-ue-namespace', catalogItemId: appName })), responseMetadata: {} });
  });
  const provider = createEpicProvider(fetcher);
  expect(await provider.library(credentials, new AbortController().signal)).toEqual([{ appId: 'game', name: 'Actual Game' }]);
});

it('classifies duplicate Fab catalog items once and caches excluded items too', async () => {
  const fetcher = vi.fn<typeof fetch>(async input => new URL(String(input)).hostname.startsWith('catalog-')
    ? Response.json({ asset: { title: 'Asset Format', categories: [{ path: 'asset-format' }] } })
    : Response.json({ records: ['FormatA', 'FormatB'].map(appName => ({ appName, namespace: 'fab', catalogItemId: 'asset' })), responseMetadata: {} }));
  const provider = createEpicProvider(fetcher);
  expect(await provider.library(credentials, new AbortController().signal)).toEqual([]);
  expect(await provider.library(credentials, new AbortController().signal)).toEqual([]);
  expect(fetcher.mock.calls.filter(([url]) => String(url).includes('catalog-public'))).toHaveLength(1);
});

it('refuses missing classification metadata instead of silently removing owned titles', async () => {
  const provider = createEpicProvider(async input => new URL(String(input)).hostname.startsWith('catalog-')
    ? Response.json({ game: { title: 'Unclassified' } })
    : Response.json({ records: [{ appName: 'Game', namespace: 'ns', catalogItemId: 'game' }], responseMetadata: {} }));
  await expect(provider.library(credentials, new AbortController().signal)).rejects.toMatchObject({ code: 'invalid' });
});
