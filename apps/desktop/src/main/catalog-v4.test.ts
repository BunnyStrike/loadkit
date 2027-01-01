// @vitest-environment node
import { expect, it, vi } from 'vitest';
import { CatalogCacheV3 } from '@rig/catalog/cache-v3';
import { manifestSourceV4 } from '@rig/catalog/cache-v4';
import { desktopFixture, fixtureCanonical, fixtureDigest } from './fixtures/signed-catalog-v3';

const etagOf = (value: unknown) => `"${fixtureDigest(value)}"`;
/** A server with protocol 3 always up, and protocol 4 answering with whatever the test puts there. */
async function setup() {
  const f = await desktopFixture();
  const calls: string[] = [];
  let core: unknown = null, extras: unknown[] = [{ name: 'mods', version: 1, manifest: { release: 1 } }];
  let v4: (() => Response) | null = null;
  const protocol3 = f.fetcher;
  const answer = (url: string, response: Response) => Object.defineProperty(response, 'url', { value: url });
  const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input), condition = new Headers(init?.headers).get('if-none-match');
    calls.push(new URL(url).pathname.replace(/[a-f0-9]{64}/, 'sha') + (condition ? ' conditional' : ''));
    if (!url.endsWith('/v4/catalog/manifest')) return protocol3(input, init);
    if (v4) return answer(url, v4());
    core = JSON.parse(await (await protocol3(f.trust.catalogOrigin + '/v3/catalog/manifest')).text());
    const value = { protocolVersion: 4, core, extras }, etag = etagOf(value);
    return answer(url, condition === etag ? new Response(null, { status: 304, headers: { etag } }) : new Response(fixtureCanonical(value), { headers: { etag } }));
  }) as typeof fetch;
  const onExtras = vi.fn();
  const cache = new CatalogCacheV3({ rootDirectory: f.root, trust: f.trust, fetch: fetcher, now: f.now, requestTimeoutMs: 1000, manifestSource: manifestSourceV4({ onExtras }) });
  return { ...f, cache, calls, onExtras, setExtras: (next: unknown[]) => { extras = next; }, setV4: (next: (() => Response) | null) => { v4 = next; } };
}
const recipes = (read: { catalog: { games: readonly { recipes: readonly unknown[] }[] } }) => read.catalog.games[0].recipes.length;

it('reads the core and the extras from one protocol 4 manifest, then revalidates it', async () => {
  const f = await setup();
  const first = await f.cache.refresh();
  expect(recipes(first)).toBe(1);
  expect(f.calls).toEqual(['/v4/catalog/manifest', '/v3/catalog/snapshots/sha.sqlite']);
  expect(f.onExtras).toHaveBeenLastCalledWith([{ name: 'mods', version: 1, manifest: { release: 1 } }]);
  f.calls.length = 0;
  expect((await f.cache.refresh()).etag).toBe(first.etag);
  expect(f.calls).toEqual(['/v4/catalog/manifest conditional']);
  expect(f.onExtras).toHaveBeenCalledTimes(2); // confirmed again, so mods stay marked as supplied
});

it('delivers changed extras while the core stays the same, and a revocation through the core', async () => {
  const f = await setup();
  await f.cache.refresh();
  f.setExtras([{ name: 'mods', version: 1, manifest: { release: 2 } }, { name: 'not-known-yet', version: 1, manifest: {} }]);
  f.calls.length = 0;
  expect(recipes(await f.cache.refresh())).toBe(1);
  expect(f.calls).toEqual(['/v4/catalog/manifest conditional']);
  expect(f.onExtras.mock.lastCall![0]).toHaveLength(2);
  f.revoke();
  expect(recipes(await f.cache.refresh())).toBe(0);
});

it.each([
  ['missing', () => new Response('no', { status: 404 })],
  ['failing', () => new Response('no', { status: 503 })],
  ['malformed', () => new Response('{"protocolVersion":4}')],
  ['not JSON', () => new Response('<html>')],
  ['cut off', () => { throw new Error('connection reset'); }],
  ['stalled', () => new Response(new ReadableStream())],
] as const)('falls back to protocol 3 when protocol 4 is %s', async (_name, response) => {
  const f = await setup();
  f.setV4(response);
  expect(recipes(await f.cache.refresh())).toBe(1);
  expect(f.calls).toEqual(['/v4/catalog/manifest', '/v3/catalog/manifest', '/v3/catalog/snapshots/sha.sqlite']);
  expect(f.onExtras.mock.calls).toEqual([[[]]]); // nothing supplied, so mods are fetched on their own
  f.setV4(null);
  await f.cache.refresh();
  expect(f.onExtras.mock.lastCall![0]).toHaveLength(1);
});

it('refuses a core whose signature does not match, and keeps the saved catalog', async () => {
  const f = await setup();
  const saved = await f.cache.refresh();
  f.setV4(() => {
    const core = structuredClone(saved.manifest) as unknown as { policy: { payload: { generation: number } } };
    core.policy.payload.generation = 9;
    return new Response(fixtureCanonical({ protocolVersion: 4, core, extras: [] }));
  });
  await expect(f.cache.refresh()).rejects.toThrow();
  expect((await f.cache.current())!.etag).toBe(saved.etag);
});

it('does not go on to protocol 3 when the app is quitting', async () => {
  const f = await setup(), quit = new AbortController();
  f.setV4(() => { quit.abort(new Error('quit')); return new Response('no', { status: 503 }); });
  await expect(f.cache.refresh(quit.signal)).rejects.toThrow('quit');
  expect(f.calls).toEqual(['/v4/catalog/manifest']);
});
