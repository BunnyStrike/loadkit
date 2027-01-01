// @vitest-environment node
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { manifestSourceV4 } from '@rig/catalog/cache-v4';
import { CatalogCacheV3 } from '@rig/catalog/cache-v3';
import { signTrustStatement, TRUST_PRODUCT, type TrustPayload } from '@rig/catalog/protocol-trust';
import { isAutomaticRecipe } from '../shared/recipe-automation';
import { desktopFixture, fixtureCanonical, fixtureDigest, makeCatalog, recipeId } from './fixtures/signed-catalog-v3';
import { createRecipeTrust } from './recipe-trust';
import { createSignedCatalog } from './signed-catalog';

const services: ReturnType<typeof createSignedCatalog>[] = [];
afterEach(() => { for (const s of services.splice(0)) s.dispose(); });

/** A real signed catalog served over protocol 4 with whatever extras the test sets. */
async function setup() {
  const catalog = structuredClone(makeCatalog()) as any;
  Object.assign(catalog.games[0].recipes[0], { category: 'patch' });
  catalog.games[0].recipes[0].steps[0].artifactDest = 'bin/fix.dll';
  const f = await desktopFixture(catalog);
  const privateKey = await crypto.subtle.importKey('jwk', f.releaseKey.privateKey.export({ format: 'jwk' }) as JsonWebKey, 'Ed25519', false, ['sign']);
  const core = JSON.parse(await (await f.fetcher(`${f.trust.catalogOrigin}/v3/catalog/manifest`)).text());
  const approval: string = core.policy.payload.approvalSha256;
  const sign = (over: Partial<TrustPayload> = {}) => signTrustStatement(f.releaseKey.id, {
    protocolVersion: 1, product: TRUST_PRODUCT, environment: 'local-test', catalogOrigin: f.trust.catalogOrigin,
    coreApprovalSha256: approval, revision: 1, recipes: [{ id: recipeId(1), level: 'official' }], ...over,
  }, privateKey);
  let extras: unknown[] = [], up = true;
  const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (!url.endsWith('/v4/catalog/manifest')) return f.fetcher(input, init);
    if (!up) return Object.defineProperty(new Response('no', { status: 404 }), 'url', { value: url });
    const value = { protocolVersion: 4, core, extras };
    return Object.defineProperty(new Response(fixtureCanonical(value), { headers: { etag: `"${fixtureDigest(value)}"` } }), 'url', { value: url });
  }) as typeof fetch;
  const path = join(f.root, 'loadkit', 'recipe-trust.json'), warn = vi.fn();
  const open = () => {
    const trust = createRecipeTrust({ path, anchors: f.trust, warn });
    const cache = new CatalogCacheV3({ rootDirectory: f.root, trust: f.trust, fetch: fetcher, now: f.now, manifestSource: manifestSourceV4({ onExtras: trust.accept }) });
    const service = createSignedCatalog({ cache, readSeed: async () => [], now: f.now, levels: trust.levels });
    services.push(service);
    return service;
  };
  return { open, sign, path, warn, approval, offer: (statement: unknown) => { extras = statement ? [{ name: 'trust', version: 1, manifest: statement }] : []; }, protocol3Only: () => { up = false; } };
}
const first = (view: Awaited<ReturnType<ReturnType<typeof createSignedCatalog>['read']>>) => view.games[0].recipes[0];

it('a signed level marks the recipe and lets it apply by itself; without one it does neither', async () => {
  const f = await setup(), app = f.open();
  let recipe = first(await app.refresh());
  expect(recipe.trust).toBeUndefined();
  expect(isAutomaticRecipe(recipe)).toBe(false);
  for (const [revision, level] of [[1, 'official'], [2, 'verified']] as const) {
    f.offer(await f.sign({ revision, recipes: [{ id: recipeId(1), level }] }));
    recipe = first(await app.refresh());
    expect(recipe.trust).toBe(level);
    expect(isAutomaticRecipe(recipe)).toBe(true);
  }
  f.offer(await f.sign({ revision: 3, recipes: [] }));
  expect(isAutomaticRecipe(first(await app.refresh()))).toBe(false);
});

it('keeps the levels after a restart while only protocol 3 answers', async () => {
  const f = await setup();
  f.offer(await f.sign());
  await f.open().refresh();
  f.protocol3Only();
  const app = f.open();
  expect(first(await app.read()).trust).toBe('official');
  expect(first(await app.refresh()).trust).toBe('official');
});

it('ignores levels for another release, unsigned or older levels, and a changed file on disk', async () => {
  const f = await setup(), app = f.open();
  f.offer(await f.sign({ coreApprovalSha256: 'f'.repeat(64) }));
  expect(first(await app.refresh()).trust).toBeUndefined();
  const forged = structuredClone(await f.sign({ recipes: [] }));
  forged.payload.recipes = [{ id: recipeId(1), level: 'official' }];
  f.offer(forged);
  expect(first(await app.refresh()).trust).toBeUndefined();
  f.offer(await f.sign({ revision: 2, recipes: [] }));
  await app.refresh();
  f.offer(await f.sign({ revision: 1 }));
  expect(first(await app.refresh()).trust).toBeUndefined();
  expect(f.warn.mock.calls.flat().join()).toMatch(/signature is invalid.*older than the saved/);

  expect(existsSync(f.path)).toBe(true);
  writeFileSync(f.path, readFileSync(f.path, 'utf8').replaceAll('"recipes":[]', `"recipes":[{"id":"${recipeId(1)}","level":"official"}]`));
  expect(first(await f.open().read()).trust).toBeUndefined();
  writeFileSync(f.path, 'damaged');
  expect(first(await f.open().read())).toBeTruthy();
});

it('never goes back to older levels, even after other releases pushed the newer ones out', async () => {
  const f = await setup();
  let app = f.open();
  const offer = async (over: Partial<TrustPayload>) => { f.offer(await f.sign(over)); return first(await app.refresh()).trust; };
  expect(await offer({ revision: 5 })).toBe('official');
  expect(await offer({ revision: 6, recipes: [] })).toBeUndefined();
  for (const c of ['a', 'b', 'c']) await offer({ coreApprovalSha256: c.repeat(64) });
  expect(await offer({ revision: 5 })).toBeUndefined();
  app = f.open(); // and after a restart
  expect(await offer({ revision: 5 })).toBeUndefined();
  expect(await offer({ revision: 6 })).toBe('official'); // the newest itself is welcome back
});
