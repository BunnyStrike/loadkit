// @vitest-environment node
import { expect, it, vi } from 'vitest';
import { createGogCloudClient, snapshotSchema } from './cloud';
const empty = { revision: null, connection: null, games: [], receivedAt: null };
it('sends only normalized identity and games with a Loadkit bearer and refuses redirects', async () => {
  const fetcher = vi.fn<typeof fetch>(async () => new Response(JSON.stringify(empty)));
  const client = createGogCloudClient({ fetcher });
  await client.read('fixture-token');
  expect(fetcher.mock.calls[0]?.[1]).toMatchObject({
    redirect: 'error',
    headers: { authorization: 'Bearer fixture-token' },
  });
});
it('rejects unexpected server fields, malformed snapshots and oversized responses', async () => {
  expect(snapshotSchema.safeParse({ ...empty, accessToken: 'secret' }).success).toBe(false);
  expect(
    snapshotSchema.safeParse({ ...empty, games: [{ appId: '1', name: 'Game' }] }).success,
  ).toBe(false);
  const client = createGogCloudClient({
    fetcher: vi.fn(async () => new Response('x'.repeat(8 * 1024 * 1024 + 1))),
  });
  await expect(client.read('token')).rejects.toThrow();
});
it('does not echo server errors or permit a plaintext remote endpoint', async () => {
  const client = createGogCloudClient({
    fetcher: vi.fn(async () => new Response('secret', { status: 409 })),
  });
  await expect(client.read('token')).rejects.toMatchObject({
    code: 'conflict',
    message: 'GOG account sync changed. Reload before trying again.',
  });
  expect(() => createGogCloudClient({ base: 'http://example.com' })).toThrow();
});
