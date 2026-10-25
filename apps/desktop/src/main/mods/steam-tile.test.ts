// @vitest-environment node
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { VERSIONED_APPIMAGE_TILE_COPY } from '../../shared/mods';
import { nodeFs, type SteamChange } from '../steam/closed-changes';
import { cleanupFixtures, existing, fixture, queueContext, steamChangesFiles } from '../steam/closed-changes-fixture';
import { queueSteamChanges } from '../steam/closed-changes-queue';
import { gridAppId } from '../steam/appid';
import { buildModTileEntry } from '../steam/shortcut';
import { findByName, parse, serialize } from '../steam/vdf';
import { FAKE_MOD } from './__fixtures__/fake-mod';
import { digest } from '../apply/mod-files';
import { prefetchTileArt, readTileArt } from './tile-art';
import { addModTile, removalChanges, removeModTile, tilesPresent, type TileContext } from './steam-tile';

afterEach(cleanupFixtures);

const APP = '/home/deck/Loadkit-x86_64.AppImage';
const hunger = { ...FAKE_MOD, modId: 'they-hunger', title: 'They Hunger' };
const poke = { ...FAKE_MOD, modId: 'poke646', title: 'Poke 646' };

async function setup(over: { running?: boolean } = {}) {
  const f = await fixture({ running: async () => over.running ?? false });
  const queued: SteamChange[][] = [];
  const artwork = vi.fn(async () => ({ 'capsule-wide': { url: '/cache/tiles/a.img' } }));
  let q = queueContext(f.ctx, { appImage: APP });
  const ctx = (extra: Partial<TileContext> = {}): TileContext => ({
    platform: 'linux', steamRoot: f.steam, appImage: APP, fs: nodeFs, artwork,
    queue: async (changes, allowRestart) => {
      queued.push(changes);
      q = queueContext(f.ctx, { appImage: APP, allowRestart });
      return queueSteamChanges(changes, q.ctx);
    },
    ...extra,
  });
  return { f, queued, artwork, ctx, spawned: () => q.spawn };
}
const shortcuts = async (f: Awaited<ReturnType<typeof setup>>['f'], user = '42') => parse(await readFile(f.shortcutsOf(user)));

describe('which mods have a Steam tile', () => {
  it('knows a tile by its launch option and Loadkit’s stable path, not by its name', async () => {
    const { f, ctx } = await setup();
    const mine = buildModTileEntry(hunger, APP);
    const nameOnly = { ...existing, AppName: 'Poke 646', Exe: '/usr/bin/other', LaunchOptions: '-x' };
    const moved = { ...buildModTileEntry(poke, APP), Exe: '/home/deck/Loadkit-x86_64.AppImage.old' }; // differs from a real tile only by its Exe
    await writeFile(f.shortcutsOf('42'), serialize({ shortcuts: [existing, mine, nameOnly, moved] }));
    const found = await tilesPresent(ctx());
    expect([...found.keys()]).toEqual(['they-hunger']);
    expect(found.get('they-hunger')).toEqual(['They Hunger']);
  });

  it('sees a quoted path as the same file, and says nothing is there when shortcuts cannot be read', async () => {
    const { f, ctx } = await setup();
    await writeFile(f.shortcutsOf('42'), serialize({ shortcuts: [{ ...buildModTileEntry(hunger, APP), Exe: `"${APP}"` }] }));
    expect([...(await tilesPresent(ctx())).keys()]).toEqual(['they-hunger']);
    await writeFile(f.shortcutsOf('42'), 'not a shortcuts file');
    await writeFile(f.shortcutsOf('77'), 'neither');
    expect((await tilesPresent(ctx())).size).toBe(0);
    expect((await tilesPresent(ctx({ steamRoot: null }))).size).toBe(0);
    expect((await tilesPresent(ctx({ appImage: undefined }))).size).toBe(0);
    expect((await tilesPresent(ctx({ platform: 'darwin' }))).size).toBe(0);
  });
});

describe('Add to Steam', () => {
  it('puts the tile in every account with the exact tile fields and the local artwork', async () => {
    const { f, queued, artwork, ctx } = await setup();
    expect(await addModTile(hunger, ctx(), false)).toEqual({ ok: true, restarting: false });
    expect(artwork).toHaveBeenCalledWith(hunger);
    expect(queued).toHaveLength(1);
    const [change] = queued[0] as Extract<SteamChange, { kind: 'shortcut-add' }>[];
    expect(change.artwork).toEqual({ 'capsule-wide': { url: '/cache/tiles/a.img' } });
    for (const user of ['42', '77']) {
      const obj = await shortcuts(f, user);
      expect(obj.shortcuts[findByName(obj, 'They Hunger')]).toMatchObject({ Exe: APP, LaunchOptions: '--play-mod=they-hunger', AllowDesktopConfig: false });
    }
  });

  it('does nothing when the mod already has a tile: no queue, no remove-and-add', async () => {
    const { queued, ctx } = await setup();
    await addModTile(hunger, ctx(), false);
    queued.length = 0;
    expect(await addModTile(hunger, ctx(), false)).toEqual({ ok: true, restarting: false });
    expect(queued).toEqual([]);
  });

  it('asks first while Steam runs: nothing is queued, started or written', async () => {
    const { f, ctx, spawned } = await setup({ running: true });
    expect(await addModTile(hunger, ctx(), false)).toEqual({ needsRestart: true });
    expect(spawned()).not.toHaveBeenCalled();
    expect(await steamChangesFiles(f.ctx)).toEqual([]);
  });

  it('restarts Steam once it was agreed to', async () => {
    const { ctx } = await setup({ running: true });
    expect(await addModTile(hunger, ctx(), true)).toEqual({ ok: true, restarting: true });
  });

  it('refuses a versioned AppImage with the plain copy and queues nothing', async () => {
    const { queued, artwork, ctx } = await setup();
    const versioned = '/home/deck/Loadkit-0.1.58-x86_64.AppImage';
    expect(await addModTile(hunger, ctx({ appImage: versioned }), false)).toEqual({ ok: false, reason: VERSIONED_APPIMAGE_TILE_COPY });
    expect(queued).toEqual([]);
    expect(artwork).not.toHaveBeenCalled();
  });

  it('says why a dev run or another platform cannot have tiles, and queues nothing', async () => {
    const { queued, ctx } = await setup();
    expect(await addModTile(hunger, ctx({ platform: 'darwin' }), false)).toMatchObject({ ok: false, reason: expect.stringMatching(/SteamOS/) });
    expect(await addModTile(hunger, ctx({ appImage: undefined }), false)).toMatchObject({ ok: false, reason: expect.stringMatching(/AppImage/) });
    expect(await addModTile(hunger, ctx({ steamRoot: null }), false)).toMatchObject({ ok: false });
    expect(queued).toEqual([]);
  });

  it('adds the tile without artwork when it cannot be fetched, and says so', async () => {
    const { f, queued, ctx } = await setup();
    const failing = vi.fn(async () => { throw new Error('offline'); });
    expect(await addModTile(hunger, ctx({ artwork: failing }), false)).toEqual({ ok: true, restarting: false, note: 'Added without artwork.' });
    expect((queued[0][0] as Extract<SteamChange, { kind: 'shortcut-add' }>).artwork).toEqual({});
    expect(findByName(await shortcuts(f), 'They Hunger')).toBeGreaterThan(-1);
  });

  it('says it was added without artwork when the mod has none', async () => {
    const { ctx } = await setup();
    expect(await addModTile(hunger, ctx({ artwork: async () => ({}) }), false)).toEqual({ ok: true, restarting: false, note: 'Added without artwork.' });
  });

  it('passes on a refusal from the change itself, such as a damaged shortcuts file', async () => {
    const { f, ctx } = await setup();
    await writeFile(f.shortcutsOf('77'), 'garbage');
    expect(await addModTile(hunger, ctx(), false)).toMatchObject({ ok: false, reason: expect.stringMatching(/damaged/) });
  });
});

describe('a tile name that is already taken', () => {
  const clash = 'You already have a Steam tile called They Hunger. Rename or remove it in Steam, then try again.';
  const theirs = { ...existing, AppName: 'They Hunger', Exe: '/usr/bin/other', LaunchOptions: '-fullscreen', appid: 9 };
  it.each([
    ['one the person made', theirs],
    ['an old Loadkit tile whose path no longer matches', { ...buildModTileEntry(hunger, '/home/deck/Loadkit-x86_64.AppImage.old') }],
    ['a tile with the same Exe but another launch option', { ...buildModTileEntry(hunger, APP), LaunchOptions: '--play-mod=poke646' }],
  ])('refuses, with plain words, when an account has %s, and queues, writes and restarts nothing', async (_name, foreign) => {
    const { f, queued, artwork, ctx, spawned } = await setup({ running: true });
    await writeFile(f.shortcutsOf('77'), serialize({ shortcuts: [existing, foreign] }));
    const before = await f.originals();
    expect(await addModTile(hunger, ctx(), true)).toEqual({ ok: false, reason: clash });
    expect(queued).toEqual([]);
    expect(artwork).not.toHaveBeenCalled();
    expect(spawned()).not.toHaveBeenCalled();
    expect(await f.originals()).toEqual(before);
    expect(await steamChangesFiles(f.ctx)).toEqual([]);
  });

  it('still treats a proper tile as already added, even when another account has a foreign one', async () => {
    const { f, queued, ctx } = await setup();
    await writeFile(f.shortcutsOf('42'), serialize({ shortcuts: [buildModTileEntry(hunger, APP)] }));
    await writeFile(f.shortcutsOf('77'), serialize({ shortcuts: [theirs] }));
    expect(await addModTile(hunger, ctx(), false)).toEqual({ ok: true, restarting: false });
    expect(queued).toEqual([]);
  });
});

describe('Remove from Steam', () => {
  it('removes the mod’s tile and nothing else, including a same-named tile the person made', async () => {
    const { f, ctx } = await setup();
    const theirs = { ...existing, AppName: 'They Hunger', Exe: '/usr/bin/other', LaunchOptions: '-fullscreen', appid: 5 };
    await writeFile(f.shortcutsOf('42'), serialize({ shortcuts: [existing, theirs, buildModTileEntry(hunger, APP), buildModTileEntry(poke, APP)] }));
    expect(await removeModTile('they-hunger', ctx(), false)).toEqual({ ok: true, restarting: false });
    expect((await shortcuts(f)).shortcuts.map((e) => e.LaunchOptions)).toEqual([existing.LaunchOptions, '-fullscreen', '--play-mod=poke646']);
  });

  it('never removes a tile of the person’s that looks the same but points elsewhere', async () => {
    const { f, ctx } = await setup();
    const lookalike = { ...buildModTileEntry(hunger, APP), Exe: '/home/deck/other-launcher' };
    await writeFile(f.shortcutsOf('77'), serialize({ shortcuts: [existing, lookalike] }));
    await writeFile(f.shortcutsOf('42'), serialize({ shortcuts: [existing, buildModTileEntry(hunger, APP)] }));
    expect(await removeModTile('they-hunger', ctx(), false)).toEqual({ ok: true, restarting: false });
    expect((await shortcuts(f)).shortcuts).toHaveLength(1);
    expect((await shortcuts(f, '77')).shortcuts.map((e) => e.Exe)).toEqual([existing.Exe, '/home/deck/other-launcher']);
  });

  it('does nothing when the mod has no tile', async () => {
    const { queued, ctx } = await setup();
    expect(await removeModTile('they-hunger', ctx(), false)).toEqual({ ok: true, restarting: false });
    expect(queued).toEqual([]);
  });

  it('asks first while Steam runs', async () => {
    const { f, ctx } = await setup({ running: true });
    await writeFile(f.shortcutsOf('42'), serialize({ shortcuts: [buildModTileEntry(hunger, APP)] }));
    expect(await removeModTile('they-hunger', ctx(), false)).toEqual({ needsRestart: true });
  });

  it('lists the removal so a mod’s removal can share one batch with other Steam changes', async () => {
    const { f, ctx } = await setup();
    expect(await removalChanges('they-hunger', ctx())).toEqual([]);
    await writeFile(f.shortcutsOf('42'), serialize({ shortcuts: [buildModTileEntry(hunger, APP)] }));
    await writeFile(f.shortcutsOf('77'), serialize({ shortcuts: [{ ...buildModTileEntry(hunger, APP), AppName: 'They Hunger (old)' }] }));
    expect(await removalChanges('they-hunger', ctx())).toEqual([
      { kind: 'shortcut-remove', appName: 'They Hunger', launchOptions: '--play-mod=they-hunger', exe: APP },
      { kind: 'shortcut-remove', appName: 'They Hunger (old)', launchOptions: '--play-mod=they-hunger', exe: APP },
    ]);
  });

  it('lists nothing, without throwing, when Loadkit is not running as its AppImage', async () => {
    const { f, ctx } = await setup();
    await writeFile(f.shortcutsOf('42'), serialize({ shortcuts: [buildModTileEntry(hunger, APP)] }));
    expect(await removalChanges('they-hunger', ctx({ appImage: undefined }))).toEqual([]);
  });
});

describe('artwork reaches Steam’s grid from files saved beforehand, with Steam down and no network', () => {
  it('fetches before the change, then writes only from the saved files', async () => {
    const { f, ctx } = await setup();
    const png = Buffer.from('icon-bytes');
    const release = { ...hunger, artwork: { capsule: { url: 'https://cdn.example.com/c.png', sha256: digest(png), source: 'publisher' } } };
    const cacheDir = join(f.root, 'art-cache');
    const fetchBytes = vi.fn(async () => png);
    const writes = new Map<string, Buffer>();
    const readSaved = vi.fn(readTileArt(cacheDir));
    const art = { fetchBuf: readSaved, toJpeg: (b: Buffer) => b, toPng: (b: Buffer) => b, write: (p: string, b: Buffer) => void writes.set(p, b), exists: () => false, remove: () => undefined };
    const queue = async (changes: SteamChange[], allowRestart: boolean) =>
      queueSteamChanges(changes, { ...queueContext({ ...f.ctx, art }, { appImage: APP, allowRestart }).ctx });
    const base = ctx({ queue, artwork: (r) => prefetchTileArt(r.artwork, { cacheDir, fetchBytes }) });
    expect(await addModTile(release, base, false)).toEqual({ ok: true, restarting: false });
    expect(fetchBytes).toHaveBeenCalledOnce();
    expect(fetchBytes.mock.invocationCallOrder[0]).toBeLessThan(readSaved.mock.invocationCallOrder[0]);
    const slot = join(f.steam, 'userdata', '42', 'config/grid', `${gridAppId(APP, 'They Hunger')}.jpg`);
    expect(writes.get(slot)).toEqual(png);
    expect(readSaved.mock.calls.every(([url]) => url.startsWith(cacheDir))).toBe(true);
  });
});
