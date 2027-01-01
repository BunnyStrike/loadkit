// @vitest-environment node
import { createHash, randomUUID } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { CacheTrustV3 } from '@rig/catalog/cache-v3';
import { modsCatalogSha256, parseModsCatalog, type ModReleaseV1 } from '@rig/catalog/mods-format';
import {
  buildModsManifest, MODS_MANIFEST_PATH, modsSnapshotPath, modsTrustSchema, signModsApproval,
  type ModsApprovalPayload,
} from '@rig/catalog/protocol-mods';
import { encodeBase64UrlV3 } from '@rig/catalog/protocol-v3';
import { adaptModRelease, createModsCatalog, MODS_MINIMUM_RELEASE_VERSION, modsTrust, scheduleModsCatalogRefresh } from './catalog';
import { createModsCacheStore } from './catalog-store';
import { modAbout } from '../../shared/mods';

const ORIGIN = 'https://dl.getloadkit.com';
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const pair = (await crypto.subtle.generateKey('Ed25519', true, ['sign', 'verify'])) as CryptoKeyPair;
const publicKey = encodeBase64UrlV3(new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey)));
const v3: CacheTrustV3 = {
  protocolVersion: 3,
  product: 'loadkit-readonly-catalog',
  environment: 'production',
  catalogOrigin: ORIGIN,
  releaseKeys: { 'release-test': { role: 'release', publicKey } },
  minimumReleaseVersion: 7,
  minimumPolicyEpoch: 2,
  legacyPredecessor: { version: 0, snapshotSha256: null },
} as CacheTrustV3;

const fakeMod: ModReleaseV1 = {
  modId: 'fake-mod',
  releaseId: 'fake-mod-1',
  title: 'Fake Mod',
  authors: ['A. Author'],
  summary: 'A mod that exists only in tests.',
  sourcePage: 'https://example.com/fake-mod/',
  rights: { mode: 'link-only', note: 'Linked, never hosted.' },
  download: { kind: 'origin', originUrl: 'https://files.example.com/fake-mod-setup.zip', sha256: 'b'.repeat(64), byteLength: 4096, format: 'zip' },
  unpack: { kind: 'nsis', installer: 'setup.exe', files: [{ path: 'fakemod/liblist.gam', size: 3, sha256: 'c'.repeat(64) }] },
  layout: { folder: 'fakemod', ignore: ['readme.txt'], maxFiles: 50, maxBytes: 1_000_000 },
  baseGame: { key: 'steam:70', engine: 'goldsrc', content: { os: 'windows', arch: 'x86' } },
  launch: { args: ['-console'], display: { aspect: '16:10', maxHeight: 900, restoreAfterExit: false } },
  input: 'gamepad',
  mutablePaths: ['config.cfg', 'SAVE/'],
  tested: [],
  artwork: {},
};

const roots: string[] = [];
afterEach(async () => {
  for (const p of roots.splice(0)) await rm(p, { recursive: true, force: true });
});

it('maps a signed release onto the engine release by name', () => {
  expect(adaptModRelease(fakeMod)).toEqual({
    modId: 'fake-mod',
    releaseId: 'fake-mod-1',
    title: 'Fake Mod',
    archive: { format: 'zip', bytes: 4096, sha256: 'b'.repeat(64) },
    sourceUrl: 'https://example.com/fake-mod/',
    downloadUrl: 'https://files.example.com/fake-mod-setup.zip',
    root: 'fakemod',
    content: { os: 'windows', arch: 'x86' },
    launchArgs: ['-console'],
    display: { aspect: '16:10', maxHeight: 900, restoreAfterExit: false },
    input: 'gamepad',
    mutablePaths: ['config.cfg', 'SAVE/'],
    ignore: ['readme.txt'],
    maxFiles: 50,
    maxBytes: 1_000_000,
    unpack: fakeMod.unpack,
    tested: [],
    artwork: {},
    about: { authors: ['A. Author'], summary: 'A mod that exists only in tests.' },
  });
  const bare = adaptModRelease({ ...fakeMod, input: undefined, launch: { args: [] } });
  expect('display' in bare && bare.display !== undefined).toBe(false);
  expect(bare.input).toBeUndefined();
});

it('carries the credits, the year and the summary a row shows, and only the artwork addresses main verified, never the publisher’s', () => {
  const art = { url: 'https://img.example.com/c.jpg', sha256: 'd'.repeat(64), source: 'the author' };
  const release = adaptModRelease({ ...fakeMod, year: 2006, artwork: { cover: art, capsule: { ...art, url: 'https://img.example.com/w.jpg' } } });
  expect(release.about).toEqual({ authors: ['A. Author'], year: 2006, summary: 'A mod that exists only in tests.' });
  expect(modAbout(release)).toEqual({
    authors: ['A. Author'], year: 2006, summary: 'A mod that exists only in tests.', sourceUrl: 'https://example.com/fake-mod/', sizeBytes: 4096,
    artwork: {},
  });
  expect(modAbout(release, { cover: 'loadkit-art:///cache/tiles/x.img' })?.artwork).toEqual({ cover: 'loadkit-art:///cache/tiles/x.img' });
  expect(modAbout({ ...release, about: undefined })).toBeUndefined(); // a release rebuilt from a receipt has no credits to show
});

it('builds the mods trust from the v3 trust by name, never spreading it', () => {
  const trust = modsTrust({ ...v3, extraFutureField: 'x' } as CacheTrustV3);
  expect(modsTrustSchema.safeParse(trust).success).toBe(true);
  expect(Object.keys(trust).sort()).toEqual(['catalogOrigin', 'environment', 'minimumModsReleaseVersion', 'releaseKeys']);
  expect(trust.minimumModsReleaseVersion).toBe(MODS_MINIMUM_RELEASE_VERSION);
  expect(MODS_MINIMUM_RELEASE_VERSION).toBe(1);
  expect(trust.releaseKeys).toEqual(v3.releaseKeys);
});

async function signed(mods: ModReleaseV1[], version = 1) {
  const catalog = parseModsCatalog({ schemaVersion: 1, mods });
  const text = JSON.stringify(catalog);
  const snapshot = sha(text);
  const payload: ModsApprovalPayload = {
    protocolVersion: 1, product: 'loadkit-mods-catalog', environment: 'production', catalogOrigin: ORIGIN, releaseId: randomUUID(), version,
    predecessor: { version: 0, approvalSha256: null }, catalogSha256: await modsCatalogSha256(catalog),
    snapshot: { path: modsSnapshotPath(snapshot), sha256: snapshot, size: text.length },
  };
  const manifest = buildModsManifest(payload, [await signModsApproval('release-test', payload, pair.privateKey)]);
  return { [MODS_MANIFEST_PATH]: JSON.stringify(manifest), [modsSnapshotPath(snapshot)]: text };
}
function network(routes: Record<string, string | number>) {
  return vi.fn(async (url: string) => {
    const hit = routes[url.replace(ORIGIN, '')];
    const response = typeof hit === 'string' ? new Response(hit, { status: 200 }) : new Response('no', { status: hit ?? 404, headers: { 'cache-control': 'no-store' } });
    return Object.defineProperty(response, 'url', { value: url });
  }) as unknown as typeof fetch;
}
async function catalogWith(routes: Record<string, string | number>, userData?: string) {
  userData ??= await mkdtemp(join(tmpdir(), 'mods-catalog-'));
  roots.push(userData);
  const store = createModsCacheStore(userData);
  const warn = vi.fn<(message: string) => void>();
  return { userData, store, warn, catalog: createModsCatalog({ fetch: network(routes), store, trust: modsTrust(v3), warn }) };
}

it('treats a 404 manifest as an empty catalog without throwing, and without logging it', async () => {
  const { catalog, warn } = await catalogWith({});
  await expect(catalog.refresh()).resolves.toBeUndefined();
  expect(warn).not.toHaveBeenCalled();
  expect(await catalog.current()).toEqual([]);
  expect(await catalog.status()).toEqual({ failing: false });
});

it('serves the adapted releases of an accepted signed catalog', async () => {
  const { catalog } = await catalogWith(await signed([fakeMod]));
  expect(await catalog.current()).toEqual([]); // nothing accepted yet
  await catalog.refresh();
  const releases = await catalog.current();
  expect(releases.map((r) => [r.modId, r.root, r.launchArgs])).toEqual([['fake-mod', 'fakemod', ['-console']]]);
});

it('fails closed on an unreadable floor: an empty list and a reason, until it is reset', async () => {
  const routes = await signed([fakeMod]);
  const { catalog, userData } = await catalogWith(routes);
  await catalog.refresh();
  expect(await catalog.current()).toHaveLength(1);
  await writeFile(join(userData, 'mods-catalog', 'floor.json'), 'garbage');
  expect(await catalog.current()).toEqual([]);
  const status = await catalog.status();
  expect(status.failing).toBe(true);
  expect(status.reason).toMatch(/mods catalog/i);
  await expect(catalog.refresh()).resolves.toBeUndefined();
  expect(await catalog.current()).toEqual([]); // a refresh never repairs it silently
  await catalog.reset();
  expect(await catalog.status()).toEqual({ failing: false });
  await catalog.refresh();
  expect(await catalog.current()).toHaveLength(1);
});

it('an unreadable saved catalog is not a reset case: it is empty and the next refresh replaces it', async () => {
  const { catalog, userData } = await catalogWith(await signed([fakeMod]));
  await catalog.refresh();
  await writeFile(join(userData, 'mods-catalog', 'record.json'), '{');
  expect(await catalog.current()).toEqual([]);
  expect((await catalog.status()).failing).toBe(false);
  await catalog.refresh();
  expect(await catalog.current()).toHaveLength(1);
});

it('has no catalog when no trust is configured', async () => {
  const userData = await mkdtemp(join(tmpdir(), 'mods-catalog-'));
  roots.push(userData);
  const fetchSpy = vi.fn();
  const catalog = createModsCatalog({ fetch: fetchSpy as unknown as typeof fetch, store: createModsCacheStore(userData), trust: null });
  await catalog.refresh();
  expect(await catalog.current()).toEqual([]);
  expect(fetchSpy).not.toHaveBeenCalled();
});

it('refreshes soon after startup and then about every six hours, until disposed', async () => {
  vi.useFakeTimers();
  try {
    const refresh = vi.fn(async () => {});
    const schedule = scheduleModsCatalogRefresh({ refresh }, { random: () => 0.5 });
    await vi.advanceTimersByTimeAsync(1499);
    expect(refresh).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(refresh).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(6 * 60 * 60 * 1000);
    expect(refresh).toHaveBeenCalledTimes(1); // the 10% jitter has not elapsed yet
    await vi.advanceTimersByTimeAsync(0.1 * 6 * 60 * 60 * 1000);
    expect(refresh).toHaveBeenCalledTimes(2);
    schedule.dispose();
    await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1000);
    expect(refresh).toHaveBeenCalledTimes(2);
  } finally {
    vi.useRealTimers();
  }
});

const extra = (routes: Record<string, string>, over = {}) => [{ name: 'later-kind', version: 3, manifest: {} }, { name: 'mods', version: 1, manifest: JSON.parse(routes[MODS_MANIFEST_PATH]), ...over }];
it('takes the mods out of the game catalog, without asking for the separate mods manifest', async () => {
  const routes = await signed([fakeMod]);
  const { catalog } = await catalogWith({ ...routes, [MODS_MANIFEST_PATH]: 500 });
  expect(catalog.suppliedByCatalog()).toBe(false);
  await catalog.acceptExtras(extra(routes));
  expect((await catalog.current()).map((r) => r.modId)).toEqual(['fake-mod']);
  expect(catalog.suppliedByCatalog()).toBe(true);
});
it('keeps the last accepted mods when the catalog carries none, a later version, an older release or a changed one', async () => {
  const { catalog, warn } = await catalogWith(await signed([fakeMod], 5));
  await catalog.refresh();
  await catalog.acceptExtras([]);
  await catalog.acceptExtras(extra(await signed([], 6), { version: 2 }));
  expect(warn).not.toHaveBeenCalled();
  await catalog.acceptExtras(extra(await signed([], 4)));
  expect(warn.mock.calls[0][0]).toMatch(/refused: rollback rejected/);
  const changed = extra(await signed([], 6));
  (changed[1].manifest as { approval: { version: number } }).approval.version = 7;
  await catalog.acceptExtras(changed);
  expect(warn.mock.calls[1][0]).toMatch(/refused: No valid trusted/);
  expect((await catalog.current()).map((r) => r.modId)).toEqual(['fake-mod']);
  expect(catalog.suppliedByCatalog()).toBe(false); // so the separate mods catalog is asked again
});
it('a refresh asked for while a refused extra is being checked still fetches the separate mods catalog', async () => {
  const { catalog } = await catalogWith(await signed([fakeMod], 2));
  const refused = extra(await signed([], 3));
  (refused[1].manifest as { approval: { version: number } }).approval.version = 4;
  await Promise.all([catalog.acceptExtras(refused), catalog.refresh()]);
  expect((await catalog.current()).map((r) => r.modId)).toEqual(['fake-mod']);
});
it('a reset forgets that the game catalog supplied the mods', async () => {
  const routes = await signed([fakeMod]);
  const { catalog } = await catalogWith(routes);
  await catalog.acceptExtras(extra(routes));
  await catalog.reset();
  expect(catalog.suppliedByCatalog()).toBe(false);
});
it('skips the separate mods catalog while the game catalog supplies mods, and returns to it after', async () => {
  vi.useFakeTimers();
  try {
    let supplied = true;
    const refresh = vi.fn(async () => {});
    const schedule = scheduleModsCatalogRefresh({ refresh, suppliedByCatalog: () => supplied }, { random: () => 0, intervalMs: 1000 });
    await vi.advanceTimersByTimeAsync(3500);
    expect(refresh).not.toHaveBeenCalled();
    supplied = false;
    await vi.advanceTimersByTimeAsync(1000);
    expect(refresh).toHaveBeenCalledTimes(1);
    schedule.dispose();
  } finally {
    vi.useRealTimers();
  }
});

it('logs a refused refresh once, with the reason, and keeps the previous catalog', async () => {
  const first = await catalogWith(await signed([fakeMod], 5));
  await first.catalog.refresh();
  expect(first.warn).not.toHaveBeenCalled();
  const older = await catalogWith(await signed([], 4), first.userData); // same saved catalog, an older release offered
  await older.catalog.refresh();
  expect(older.warn).toHaveBeenCalledTimes(1);
  expect(older.warn.mock.calls[0][0]).toMatch(/refresh failed: rollback rejected/);
  expect((await older.catalog.current()).map((r) => r.modId)).toEqual(['fake-mod']);
  expect(await older.catalog.status()).toEqual({ failing: false });
});
it('logs a refresh that could not reach or verify the catalog, but never a plain 404', async () => {
  const offline = await catalogWith({ [MODS_MANIFEST_PATH]: 500 });
  await offline.catalog.refresh();
  expect(offline.warn).toHaveBeenCalledTimes(1);
  expect(offline.warn.mock.calls[0][0]).toMatch(/Mods catalog refresh failed/);
  const forged = await catalogWith({ [MODS_MANIFEST_PATH]: '{"not":"a manifest"}' });
  await forged.catalog.refresh();
  expect(forged.warn).toHaveBeenCalledTimes(1);
});
it('logs missing trust and reports it as failing without offering a reset', async () => {
  const userData = await mkdtemp(join(tmpdir(), 'mods-catalog-'));
  roots.push(userData);
  const warn = vi.fn<(message: string) => void>();
  const fetchSpy = vi.fn();
  const catalog = createModsCatalog({ fetch: fetchSpy as unknown as typeof fetch, store: createModsCacheStore(userData), trust: null, trustProblem: 'Invalid catalog configuration.', warn });
  expect(warn).toHaveBeenCalledTimes(1);
  expect(warn.mock.calls[0][0]).toMatch(/unavailable: Invalid catalog configuration/);
  await catalog.refresh();
  expect(fetchSpy).not.toHaveBeenCalled();
  expect(await catalog.current()).toEqual([]);
  expect(await catalog.status()).toEqual({ failing: true, reason: expect.stringMatching(/can't verify the mods catalog/), resettable: false });
});
it('logs a trust the catalog refuses and fails the same way', async () => {
  const userData = await mkdtemp(join(tmpdir(), 'mods-catalog-'));
  roots.push(userData);
  const warn = vi.fn<(message: string) => void>();
  const catalog = createModsCatalog({ fetch: network({}), store: createModsCacheStore(userData), trust: { environment: 'production' } as never, warn });
  expect(warn).toHaveBeenCalledTimes(1);
  expect(warn.mock.calls[0][0]).toMatch(/trust configuration was refused/);
  expect(await catalog.status()).toMatchObject({ failing: true, resettable: false });
});
it('an unreadable floor is failing closed and resettable', async () => {
  const { catalog, userData } = await catalogWith({});
  await mkdir(join(userData, 'mods-catalog'), { recursive: true });
  await writeFile(join(userData, 'mods-catalog', 'floor.json'), 'garbage');
  expect(await catalog.status()).toMatchObject({ failing: true, resettable: true });
});
