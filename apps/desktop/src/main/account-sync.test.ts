// @vitest-environment node
import { expect, it, vi } from 'vitest';
import { createAccountSyncService } from './account-sync';
const response = () => Response.json({ steam: true, gog: true, epic: true });
it('reads defaults and writes a single store without sending caller identity', async () => {
  const fetcher = vi.fn<typeof fetch>(async () => response());
  const service = createAccountSyncService({
    getToken: () => 'fixture',
    fetcher,
  });
  expect(await service.get()).toEqual({ steam: true, gog: true, epic: true });
  await service.set('gog', false);
  expect(fetcher.mock.calls[1]?.[1]).toMatchObject({
    method: 'PUT',
    body: JSON.stringify({ store: 'gog', enabled: false }),
    redirect: 'error',
  });
});
it('does not enable writes during outages or malformed responses', async () => {
  for (const fetcher of [
    async () => new Response('', { status: 503 }),
    async () => Response.json({ steam: true }),
  ]) {
    expect(
      await createAccountSyncService({
        getToken: () => 'fixture',
        fetcher,
      }).enabled('gog'),
    ).toBe(false);
  }
});
it('rejects responses received after a session switch', async () => {
  let token = 'a';
  const service = createAccountSyncService({
    getToken: () => token,
    fetcher: async () => {
      token = 'b';
      return response();
    },
  });
  await expect(service.get()).rejects.toThrow();
});
