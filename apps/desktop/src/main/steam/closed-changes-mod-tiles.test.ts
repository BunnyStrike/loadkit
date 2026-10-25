// @vitest-environment node
import { readFile, writeFile } from 'node:fs/promises';
import { afterEach, describe, expect, it } from 'vitest';
import { FAKE_MOD } from '../mods/__fixtures__/fake-mod';
import { applyAll, isVersionedAppImage, loadPlan, problemWith, type SteamChange } from './closed-changes';
import { cleanupFixtures, existing, fixture } from './closed-changes-fixture';
import { queueSteamChanges, restartBlockedReason } from './closed-changes-queue';
import { queueContext } from './closed-changes-fixture';
import { buildModTileEntry } from './shortcut';
import { addEntry, emptyShortcuts, findByName, parse, serialize } from './vdf';
import { tileNameClashCopy } from '../../shared/mods';

afterEach(cleanupFixtures);

const APP = '/home/deck/Loadkit-x86_64.AppImage';
const hunger = { ...FAKE_MOD, modId: 'they-hunger', title: 'They Hunger' };
const modTile = (over: Partial<ReturnType<typeof buildModTileEntry>> = {}) => ({ ...buildModTileEntry(hunger, APP), ...over });
const add = (entry = modTile()): SteamChange => ({ kind: 'shortcut-add', entry, artwork: {} });
const remove: SteamChange = { kind: 'shortcut-remove', appName: 'They Hunger', launchOptions: '--play-mod=they-hunger', exe: APP };

async function inFixture() {
  const f = await fixture();
  return { f, ctx: { ...f.ctx, appImage: APP } };
}

describe('the stable AppImage name', () => {
  it('treats only a versioned file name as versioned, wherever it sits', () => {
    for (const versioned of ['/home/deck/Loadkit-0.1.57.AppImage', '/home/deck/Loadkit-0.1.57-x86_64.AppImage', '/x/My-Loadkit-1.2.3.AppImage'])
      expect(isVersionedAppImage(versioned), versioned).toBe(true);
    for (const stable of ['/home/deck/Loadkit-x86_64.AppImage', '/home/deck/Loadkit.AppImage', '/x/Loadkit-1.2.3/Loadkit-x86_64.AppImage'])
      expect(isVersionedAppImage(stable), stable).toBe(false);
  });

  it('tells the person to rename the file to the stable name, and says so for a tile too', async () => {
    const reason = restartBlockedReason({ platform: 'linux', appImage: '/home/deck/Loadkit-0.1.58-x86_64.AppImage', env: {}, findSteam: () => '/usr/bin/steam' });
    expect(reason).toContain('Rename the file to Loadkit-x86_64.AppImage');
    const { f } = await inFixture();
    const versioned = '/home/deck/Loadkit-0.1.58-x86_64.AppImage';
    await expect(applyAll(await loadPlan(await f.writeChangeFile([add(modTile({ Exe: versioned }))]), f.ctx), { ...f.ctx, appImage: versioned })).rejects.toThrow(
      'Loadkit is running from a versioned file, so a Steam tile would stop working after the next update. Rename it to Loadkit-x86_64.AppImage first.',
    );
  });
});

describe('mod tiles in one batch', () => {
  it('refuses two tiles with the same name in one batch and writes nothing', async () => {
    const { f, ctx } = await inFixture();
    const before = await f.originals();
    const plan = await loadPlan(await f.writeChangeFile([add(), add()]), f.ctx);
    await expect(applyAll(plan, ctx)).rejects.toThrow(/same name|twice|more than once/i);
    expect(await f.originals()).toEqual(before);
  });

  it('adds a mod tile with its launch option, and verifies it', async () => {
    const { f, ctx } = await inFixture();
    const plan = await loadPlan(await f.writeChangeFile([add()]), f.ctx);
    await applyAll(plan, ctx);
    const obj = parse(await readFile(f.shortcutsOf('42')));
    const at = findByName(obj, 'They Hunger');
    expect(obj.shortcuts[at]).toMatchObject({ Exe: APP, LaunchOptions: '--play-mod=they-hunger', AllowDesktopConfig: false });
    expect(await problemWith(plan, ctx)).toBeNull();
  });

  it('removes a mod’s tile when its name and its play-mod option both match, and checks it is gone', async () => {
    const { f, ctx } = await inFixture();
    await applyAll(await loadPlan(await f.writeChangeFile([add()]), f.ctx), ctx);
    const plan = await loadPlan(await f.writeChangeFile([remove]), f.ctx);
    await applyAll(plan, ctx);
    for (const user of ['42', '77']) expect(findByName(parse(await readFile(f.shortcutsOf(user))), 'They Hunger')).toBe(-1);
    expect(await problemWith(plan, ctx)).toBeNull();
  });

  it('leaves a same-named tile the person made themselves alone', async () => {
    const { f, ctx } = await inFixture();
    const theirs = { ...existing, AppName: 'They Hunger', Exe: '/usr/bin/other', LaunchOptions: '-fullscreen' };
    for (const user of ['42', '77']) await writeFile(f.shortcutsOf(user), serialize(addEntry(addEntry(emptyShortcuts(), existing), theirs)));
    const before = await f.originals();
    const plan = await loadPlan(await f.writeChangeFile([remove]), f.ctx);
    await applyAll(plan, ctx);
    expect(await f.originals()).toEqual(before);
    expect(findByName(parse(await readFile(f.shortcutsOf('42'))), 'They Hunger')).toBeGreaterThan(-1);
    expect(await problemWith(plan, ctx)).toBeNull(); // nothing of Loadkit's is left to remove, so there is nothing to complain about
  });

  it('removes only the mod tile when a same-named tile of the person’s sits beside it', async () => {
    const { f, ctx } = await inFixture();
    const theirs = { ...existing, AppName: 'They Hunger', Exe: '/usr/bin/other', LaunchOptions: '-fullscreen', appid: 99 };
    await writeFile(f.shortcutsOf('42'), serialize({ shortcuts: [existing, theirs, modTile()] }));
    await applyAll(await loadPlan(await f.writeChangeFile([remove]), f.ctx), ctx);
    const left = parse(await readFile(f.shortcutsOf('42'))).shortcuts;
    expect(left.map((e) => e.LaunchOptions)).toEqual([existing.LaunchOptions, '-fullscreen']);
  });

  it('still removes by name alone when no launch option is given (the existing form)', async () => {
    const { f, ctx } = await inFixture();
    await applyAll(await loadPlan(await f.writeChangeFile([add()]), f.ctx), ctx);
    await applyAll(await loadPlan(await f.writeChangeFile([{ kind: 'shortcut-remove', appName: 'They Hunger' }]), f.ctx), ctx);
    expect(findByName(parse(await readFile(f.shortcutsOf('42'))), 'They Hunger')).toBe(-1);
  });

  it('carries the launch option through the queue to the change file', async () => {
    const f = await fixture({ running: async () => true });
    const q = queueContext(f.ctx, { appImage: APP });
    expect(await queueSteamChanges([remove], q.ctx)).toEqual({ ok: true, restarting: true });
    expect(JSON.parse(await readFile(f.changeFile, 'utf8')).changes).toEqual([remove]);
  });

  it('leaves a lookalike with the same name and launch option but another Exe alone', async () => {
    const { f, ctx } = await inFixture();
    const lookalike = modTile({ Exe: '/home/deck/other-launcher' });
    for (const user of ['42', '77']) await writeFile(f.shortcutsOf(user), serialize({ shortcuts: [existing, lookalike] }));
    const before = await f.originals();
    await applyAll(await loadPlan(await f.writeChangeFile([remove]), f.ctx), ctx);
    expect(await f.originals()).toEqual(before);
  });
});

describe('a name that is already taken', () => {
  const theirs = { ...existing, AppName: 'They Hunger', Exe: '/usr/bin/other', LaunchOptions: '-fullscreen', appid: 9 };

  it('is refused by the change itself as a backstop, with the plain copy, writing nothing', async () => {
    const { f, ctx } = await inFixture();
    await writeFile(f.shortcutsOf('77'), serialize({ shortcuts: [existing, theirs] }));
    const before = await f.originals();
    await expect(applyAll(await loadPlan(await f.writeChangeFile([add()]), f.ctx), ctx)).rejects.toThrow(tileNameClashCopy('They Hunger'));
    expect(await f.originals()).toEqual(before);
  });

  it('is also refused while Steam runs, before anyone is asked to restart it', async () => {
    const f = await fixture({ running: async () => true });
    await writeFile(f.shortcutsOf('42'), serialize({ shortcuts: [existing, theirs] }));
    const q = queueContext(f.ctx, { appImage: APP, allowRestart: false });
    expect(await queueSteamChanges([add()], q.ctx)).toEqual({ ok: false, reason: tileNameClashCopy('They Hunger') });
    expect(q.spawn).not.toHaveBeenCalled();
  });

  it('does not count as added when only a foreign tile of that name exists', async () => {
    const { f, ctx } = await inFixture();
    const plan = await loadPlan(await f.writeChangeFile([add()]), f.ctx);
    for (const user of ['42', '77']) await writeFile(f.shortcutsOf(user), serialize({ shortcuts: [existing, theirs] }));
    expect(await problemWith(plan, ctx)).toMatch(/They Hunger is missing/);
    for (const user of ['42', '77']) await writeFile(f.shortcutsOf(user), serialize({ shortcuts: [existing, modTile()] }));
    expect(await problemWith(plan, ctx)).toBeNull();
  });
});
