// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest';
import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import initSqlJs from 'sql.js';
import { CatalogCache } from '@rig/catalog/cache';
import { canonical, digest, base64url } from '@rig/catalog/catalog-format';
import { catalogDirectory, createSignedCatalog, readCatalogConfig, configuredCatalog } from './signed-catalog';
import type { GameEntry } from '../shared/types';
const dirs: string[] = [];
afterEach(async () => { vi.useRealTimers(); for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true }); });
const recipeId = '22222222-2222-4222-8222-222222222222';
const gameId = '11111111-1111-4111-8111-111111111111';
async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), 'desktop-catalog-')); dirs.push(directory);
  let now = Date.now();
  const keys = await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']) as CryptoKeyPair;
  const pub = await crypto.subtle.exportKey('jwk', keys.publicKey);
  const config = { origin: 'https://catalog.example', keys: { fixture: pub } };
  const recipe = { id: recipeId, title: 'Read the game guide', slug: 'guide', category: 'patch', riskClass: 'standard', problem: '', intro: 'Intro', prerequisites: 'Own the game', caveats: 'Manual guidance only', steps: [{ kind: 'prefix-dependency', depProvider: 'winetricks', depComponents: [{ value: 'corefonts' }] }], appliesTo: ['generic-desktop'], provenance: [{ url: 'https://example.com/evidence', supports: 'Observed' }], verifiedOn: [{ deviceClass: 'generic-desktop', date: '2026-10-08', observed: 'Worked' }], qualification: null, automaticApply: false };
  const SQL = await initSqlJs(); const db = new SQL.Database();
  db.run('PRAGMA user_version=1; CREATE TABLE metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL); CREATE TABLE games (id TEXT PRIMARY KEY, document TEXT NOT NULL);');
  db.run("INSERT INTO metadata VALUES('version','1'),('schemaVersion','1')");
  db.run('INSERT INTO games VALUES(?,?)', [gameId, JSON.stringify({ id: gameId, slug: 'fixture-game', name: 'Fixture game', summary: 'A test game', steamAppId: '123', recipes: [recipe] })]);
  let bytes = new Uint8Array(db.export()); db.close();
  const hash = await digest(bytes);
  let payload = { product: 'loadkit-readonly-catalog' as const, schemaVersion: 1 as const, minClientVersion: 1 as const, version: 1, issuedAt: now, expiresAt: now + 3600_000, snapshot: { path: `/v1/catalog/snapshots/${hash}.sqlite`, sha256: hash, size: bytes.length }, policy: { generation: 1, revokedRecipeIds: [] as string[], automaticApply: false as const } };
  let tamperSignature = false; let offline = false; let notModified = false;
  const fetcher = vi.fn<typeof fetch>(async (input) => {
    if (offline) throw new Error('offline');
    if (String(input).endsWith('/manifest')) {
      if (notModified) return new Response(null, { status: 304 });
      const signature = base64url(new Uint8Array(await crypto.subtle.sign('Ed25519', keys.privateKey, new TextEncoder().encode(canonical(payload)))));
      return Response.json({ keyId: 'fixture', payload, signature: tamperSignature ? 'a'.repeat(86) : signature });
    }
    return new Response(bytes);
  });
  const cache = new CatalogCache({ ...config, directory, fetch: fetcher, now: () => now });
  return { directory, config, cache, fetcher, now: () => now, advance: (ms: number) => { now += ms; }, revoke: () => { payload = { ...payload, issuedAt: now, expiresAt: now + 3600_000, policy: { ...payload.policy, generation: 2, revokedRecipeIds: [recipeId] } }; }, corrupt: () => { bytes = new Uint8Array(bytes); bytes[100] ^= 1; }, forge: () => { tamperSignature = true; }, offline: () => { offline = true; }, notModified: () => { notModified = true; } };
}
const seed: GameEntry[] = [{ id: 'seed', name: 'Seed game', art: {}, recipes: [{ id: 'old', qualification: { permitted: true }, title: 'Old fix', category: 'fix', riskClass: 'standard', appliesTo: [], provenance: [], verifiedOn: [], steps: [] }], appleSilicon: [] }];
it('returns local seed without awaiting blocked network; single-flight refresh and verified adaptation never expose apply authority', async () => {
  const f = await fixture(); let release!: () => void; const barrier = new Promise<void>(r => { release = r; });
  const service = createSignedCatalog({ cache: { current: () => f.cache.current(), refresh: async signal => { await barrier; return f.cache.refresh(signal); } }, readSeed: async () => seed, now: f.now });
  const first = service.refresh(); expect(service.refresh()).toBe(first);
  const local = await service.read(); expect(local[0]).toMatchObject({ id: 'seed', recipes: [], readOnlyCatalog: { source: 'bundled-seed', recipes: [] } }); expect(local[0]).not.toHaveProperty('appleSilicon');
  release(); await first;
  const games = await service.read();
  expect(games[0]).toMatchObject({ id: 'fixture-game', recipes: [], art: {}, readOnlyCatalog: { gameId, version: 1, policyFresh: true, recipes: [{ id: recipeId, introText: 'Intro', prerequisitesText: 'Own the game', caveatsText: 'Manual guidance only', steps: [{ depComponents: ['corefonts'] }] }] } });
  expect(games[0].readOnlyCatalog!.recipes[0]).not.toHaveProperty('qualification');
  service.dispose();
});
it('restarts offline with authenticated local data, recomputes expiry, and applies signed revocations without downloading unchanged bytes', async () => {
  const f = await fixture(); await f.cache.refresh();
  const service = createSignedCatalog({ cache: f.cache, readSeed: async () => [], now: f.now });
  expect((await service.read())[0].readOnlyCatalog!.recipes).toHaveLength(1);
  f.advance(3600_001); expect((await service.read())[0].readOnlyCatalog!.policyFresh).toBe(false);
  f.revoke(); await service.refresh();
  expect((await service.read())[0].readOnlyCatalog!.recipes).toEqual([]);
  expect(f.fetcher.mock.calls.filter(([url]) => String(url).endsWith('.sqlite'))).toHaveLength(1);
  f.offline(); await service.refresh(); expect((await service.read())[0].readOnlyCatalog!.recipes).toEqual([]);
  expect(service.status().error).toContain('unavailable'); service.dispose();
});
it('rejects tampered downloads and signatures, preserving last accepted signed data', async () => {
  const f = await fixture(); await f.cache.refresh(); f.forge();
  const service = createSignedCatalog({ cache: f.cache, readSeed: async () => seed, now: f.now }); await service.refresh();
  expect((await service.read())[0].id).toBe('fixture-game'); expect(service.status().error).toContain('unavailable'); service.dispose();
  const bad = await fixture(); bad.corrupt(); const fresh = createSignedCatalog({ cache: bad.cache, readSeed: async () => seed }); await fresh.refresh();
  expect((await fresh.read())[0].id).toBe('seed'); expect(fresh.status().source).toBe('bundled-seed'); fresh.dispose();
});
it('does not reset corrupted accepted state or accept an older/new download over it', async () => {
  const f = await fixture(); await f.cache.refresh(); const original = await readFile(join(f.directory, 'current.json'), 'utf8');
  await writeFile(join(f.directory, 'current.json'), '{bad');
  const service = createSignedCatalog({ cache: f.cache, readSeed: async () => seed });
  expect((await service.read())[0].id).toBe('seed'); expect(service.status().error).toContain('recovery');
  f.fetcher.mockClear(); await service.refresh(); expect(f.fetcher).not.toHaveBeenCalled();
  expect(await readFile(join(f.directory, 'current.json'), 'utf8')).toBe('{bad');
  await writeFile(join(f.directory, 'current.json'), original); service.dispose();
});
it('304 cannot refresh an expired policy', async () => {
  const f = await fixture(); await f.cache.refresh(); f.advance(3600_001); f.notModified();
  const service = createSignedCatalog({ cache: f.cache, readSeed: async () => [], now: f.now }); await service.refresh();
  expect(service.status()).toMatchObject({ policyFresh: false }); expect(service.status().error).toContain('unavailable'); service.dispose();
});
it('schedules bounded backoff, aborts on disposal and emits no later update or retry', async () => {
  vi.useFakeTimers(); const onChanged = vi.fn(); let signal: AbortSignal | undefined;
  const refresh = vi.fn<CatalogCache['refresh']>(async (value?: AbortSignal) => { signal = value; throw new Error('offline'); });
  const service = createSignedCatalog({ cache: { current: async () => null, refresh }, readSeed: async () => [], onChanged, random: () => 0 });
  await service.start(); await vi.advanceTimersByTimeAsync(0); expect(refresh).toHaveBeenCalledTimes(1);
  expect(service.status().nextRefreshAt).toBe(Date.now() + 30_000);
  await vi.advanceTimersByTimeAsync(30_000); expect(refresh).toHaveBeenCalledTimes(2); expect(service.status().nextRefreshAt).toBe(Date.now() + 60_000);
  refresh.mockImplementation(async value => { signal = value; await new Promise<void>(resolve => value!.addEventListener('abort', () => resolve(), { once: true })); return null; });
  const running = service.refresh(); await vi.advanceTimersByTimeAsync(0); service.dispose(); const calls = onChanged.mock.calls.length;
  await running; expect(signal?.aborted).toBe(true); await vi.advanceTimersByTimeAsync(3600_000); expect(onChanged).toHaveBeenCalledTimes(calls); expect(refresh).toHaveBeenCalledTimes(3);
});
it('partitions cache by origin and public trust keys; invalid opt-in config is visible with no network fallback', async () => {
  const f = await fixture(); const file = join(f.directory, 'config.json'); await writeFile(file, JSON.stringify(f.config));
  expect(readCatalogConfig(file)).toEqual(f.config);
  expect(catalogDirectory(f.directory, f.config)).not.toBe(catalogDirectory(f.directory, { ...f.config, origin: 'https://other.example' }));
  expect(catalogDirectory(f.directory, f.config)).not.toBe(catalogDirectory(f.directory, { ...f.config, keys: { other: f.config.keys.fixture } }));
  await writeFile(file, JSON.stringify({ ...f.config, keys: { fixture: { ...f.config.keys.fixture, d: 'private' } } }));
  expect(() => readCatalogConfig(file)).toThrow('public key');
  const service = configuredCatalog(f.directory, file, async () => [], () => {}); await service.start(); expect(await service.read()).toEqual([]);
  expect(service.status().error).toContain('configuration is invalid'); service.dispose();
});
it('reports missing seed honestly even when there are no accepted games', async () => {
  const service = createSignedCatalog({ cache: null, readSeed: async () => { throw new Error('missing'); } });
  expect(await service.read()).toEqual([]); expect(service.status().error).toContain('bundled'); service.dispose();
});
it('quit cancellation cannot promote a signed download even if a fetch adapter resolves after abort', async () => {
  const f = await fixture(); const original = f.fetcher.getMockImplementation()!;
  let release!: () => void; const wait = new Promise<void>(resolve => { release = resolve; });
  f.fetcher.mockImplementation(async (...args) => { await wait; return original(...args); });
  const service = createSignedCatalog({ cache: f.cache, readSeed: async () => [] });
  await service.read(); const pending = service.refresh();
  await vi.waitFor(() => expect(f.fetcher).toHaveBeenCalled()); service.dispose(); release(); await pending;
  expect(await f.cache.current()).toBeNull();
});
