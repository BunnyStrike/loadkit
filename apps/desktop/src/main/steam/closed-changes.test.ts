// @vitest-environment node
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { STEAM_CHANGE_COPY } from '../../shared/mods';
import { currentTool } from '../mods/steam-setup';
import {
  applyAll, dismissSteamChangeResult, loadPlan, parseSteamChangesArgv, problemWith, readSteamChangeResult, restoreAll, writeOutcome, type SteamChange,
} from './closed-changes';
import { addTile, cleanupFixtures, existing, fixture, ID, protonTen, tile } from './closed-changes-fixture';
import { addEntry, emptyShortcuts, findByName, parse, serialize } from './vdf';

afterEach(cleanupFixtures);

async function planFor(f: Awaited<ReturnType<typeof fixture>>, changes: SteamChange[] = [protonTen, addTile]) {
  return loadPlan(await f.writeChangeFile(changes), f.ctx);
}

describe('apply, verify and restore', () => {
  it('applies compat and shortcut changes to every account, backs up first, and verifies them', async () => {
    const f = await fixture();
    const plan = await planFor(f);
    await applyAll(plan, f.ctx);
    expect(currentTool((await f.originals()).config.toString())).toBe('proton_10');
    for (const user of ['42', '77']) expect(findByName(parse(await readFile(f.shortcutsOf(user))), 'Poke 646')).toBe(1);
    const backup = join(f.ctx.userData, 'steam-changes', `${ID}.backup`);
    expect(await readFile(join(backup, 'config.vdf'), 'utf8')).toBe(f.config);
    expect(parse(await readFile(join(backup, 'shortcuts-77.vdf'))).shortcuts).toHaveLength(1);
    expect(await problemWith(plan, f.ctx)).toBeNull();
    await writeOutcome(f.ctx, plan, 'ok');
    expect(JSON.parse(await readFile(f.resultFile, 'utf8'))).toEqual({ ok: true });
  });

  it('notices Steam rewriting config.vdf, and restore puts back config.vdf and both shortcuts.vdf', async () => {
    const f = await fixture();
    const before = await f.originals();
    const plan = await planFor(f);
    await applyAll(plan, f.ctx);
    await writeFile(join(f.steam, 'config/config.vdf'), f.config); // Steam wrote its own copy back
    expect(await problemWith(plan, f.ctx)).toMatch(/did not stick/);
    await restoreAll(plan, f.ctx);
    expect(await f.originals()).toEqual(before);
    await writeOutcome(f.ctx, plan, 'failed');
    expect(JSON.parse(await readFile(f.resultFile, 'utf8'))).toEqual({ ok: false, reason: STEAM_CHANGE_COPY.failure });
  });

  it('restore also removes a shortcuts.vdf the change created', async () => {
    const f = await fixture();
    await rm(f.shortcutsOf('77'));
    const plan = await planFor(f, [addTile]);
    await applyAll(plan, f.ctx);
    expect(await readFile(f.shortcutsOf('77'))).toBeTruthy();
    await restoreAll(plan, f.ctx);
    await expect(readFile(f.shortcutsOf('77'))).rejects.toThrow();
  });

  it('does not call a change verified when Steam took a tile away or left a file it cannot read', async () => {
    const f = await fixture();
    const plan = await planFor(f);
    await applyAll(plan, f.ctx);
    await writeFile(f.shortcutsOf('42'), serialize(addEntry(emptyShortcuts(), existing)));
    expect(await problemWith(plan, f.ctx)).toMatch(/Poke 646 is missing/);
    await restoreAll(plan, f.ctx);
    await applyAll(plan, f.ctx); // a second apply must not replace the saved originals
    await restoreAll(plan, f.ctx);
    expect((await f.originals()).config.toString()).toBe(f.config);
    await applyAll(plan, f.ctx);
    await writeFile(join(f.steam, 'config/config.vdf'), '"Broken" {');
    expect(await problemWith(plan, f.ctx)).toBeTruthy();
  });

  it('has nothing to restore when the change was refused before any backup', async () => {
    const f = await fixture();
    const plan = await planFor(f, [{ kind: 'compat', appId: '620', tool: { name: 'proton_9' } }]);
    await expect(applyAll(plan, f.ctx)).rejects.toThrow(/Half-Life/);
    expect(await restoreAll(plan, f.ctx)).toBe(false);
  });

  it('checks every compat change against its own app, and refuses two for the same app in one batch', async () => {
    const f = await fixture();
    const twice = await planFor(f, [protonTen, { kind: 'compat', appId: '70', tool: { name: 'proton_9' } }]);
    await expect(applyAll(twice, f.ctx)).rejects.toThrow(/one compatibility change/i);
    expect((await f.originals()).config.toString()).toBe(f.config);
  });

  it('refuses a tile that does not run Loadkit’s own stable AppImage, or keeps desktop configuration on', async () => {
    const f = await fixture();
    const before = await f.originals();
    const refuse = async (entry: Record<string, unknown>, ctx = f.ctx) => {
      const plan = await planFor(f, [{ kind: 'shortcut-add', entry: entry as never, artwork: {} }]);
      await expect(applyAll(plan, ctx)).rejects.toThrow();
      expect(await f.originals()).toEqual(before);
    };
    await refuse({ ...tile, Exe: '/usr/bin/flatpak' });
    await refuse({ ...tile, AllowDesktopConfig: true });
    await refuse({ ...tile, AllowDesktopConfig: undefined });
    await refuse(tile, { ...f.ctx, appImage: undefined });
    await refuse({ ...tile, Exe: '/home/deck/Loadkit-0.1.58-x86_64.AppImage' }, { ...f.ctx, appImage: '/home/deck/Loadkit-0.1.58-x86_64.AppImage' });
    // Steam stores the path quoted; that is still the same file.
    await applyAll(await planFor(f, [{ kind: 'shortcut-add', entry: { ...tile, Exe: `"${tile.Exe}"` } as never, artwork: {} }]), f.ctx);
    expect(findByName(parse(await readFile(f.shortcutsOf('42'))), 'Poke 646')).toBe(1);
  });

  it('refuses a tile whose name is already in an account’s shortcuts, instead of silently doing nothing', async () => {
    const f = await fixture();
    await writeFile(f.shortcutsOf('77'), serialize(addEntry(addEntry(emptyShortcuts(), existing), { ...tile } as never)));
    const before = await f.originals();
    await expect(applyAll(await planFor(f, [addTile]), f.ctx)).rejects.toThrow(/already/);
    expect(await f.originals()).toEqual(before);
  });
});

describe('the change file', () => {
  it('rejects a malformed, strict-schema-violating, mismatched, foreign or out-of-folder file without touching Steam', async () => {
    const f = await fixture();
    const before = await f.originals();
    const dir = join(f.ctx.userData, 'steam-changes');
    const good = { version: 1, id: ID, steamRoot: f.steam, changes: [protonTen] };
    const put = async (name: string, value: unknown, where = dir) => {
      const p = join(where, name);
      await mkdir(where, { recursive: true });
      await writeFile(p, typeof value === 'string' ? value : JSON.stringify(value));
      return p;
    };
    const cases = [
      await put(`${ID}.json`, '{ not json'),
      await put('22222222-2222-4222-8222-222222222222.json', { ...good, id: '22222222-2222-4222-8222-222222222222', changes: [{ kind: 'compat', appId: '70', tool: { name: 'x" "y' } }] }),
      await put('33333333-3333-4333-8333-333333333333.json', { ...good, id: '33333333-3333-4333-8333-333333333333', path: '/etc/passwd' }),
      await put('44444444-4444-4444-8444-444444444444.json', { ...good, id: '44444444-4444-4444-8444-444444444444', steamRoot: '/home/other/Steam' }),
      await put('55555555-5555-4555-8555-555555555555.json', { ...good, id: '66666666-6666-4666-8666-666666666666' }),
      await put(`${ID}.json`, good, join(f.root, 'elsewhere')),
      join(dir, '../../../etc/passwd'),
      join(dir, 'nothing.json'),
    ];
    for (const file of cases) await expect(loadPlan(file, f.ctx)).rejects.toThrow();
    expect(await f.originals()).toEqual(before);
    await expect(loadPlan(await put(`${ID}.json`, good), { ...f.ctx, steamRoot: null })).rejects.toThrow();
  });
});

describe('results and the command line', () => {
  it('reads the result once it is there, with a failure winning, and forgets it when dismissed', async () => {
    const f = await fixture();
    const dir = join(f.ctx.userData, 'steam-changes');
    expect(await readSteamChangeResult(f.ctx)).toBeNull();
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'a.result.json'), JSON.stringify({ ok: true }));
    await writeFile(join(dir, 'b.result.json'), JSON.stringify({ ok: false, reason: STEAM_CHANGE_COPY.failure }));
    await writeFile(join(dir, 'c.result.json'), 'garbage');
    expect(await readSteamChangeResult(f.ctx)).toEqual({ ok: false, reason: STEAM_CHANGE_COPY.failure });
    await dismissSteamChangeResult(f.ctx);
    expect(await readSteamChangeResult(f.ctx)).toBeNull();
  });

  it.each([
    ['ok', { ok: true }],
    ['failed', { ok: false, reason: STEAM_CHANGE_COPY.failure }],
    ['steam-wont-close', { ok: false, reason: STEAM_CHANGE_COPY.stuck }],
  ] as const)('writes the %s outcome with its exact copy', async (outcome, expected) => {
    const f = await fixture();
    await writeOutcome(f.ctx, await planFor(f), outcome);
    expect(JSON.parse(await readFile(f.resultFile, 'utf8'))).toEqual(expected);
  });

  it('names the folder holding the originals when they could not be put back, in plain words', async () => {
    const f = await fixture();
    await writeOutcome(f.ctx, await planFor(f), 'unrestored');
    const { reason } = JSON.parse(await readFile(f.resultFile, 'utf8'));
    expect(reason).toBe(STEAM_CHANGE_COPY.unrestored(f.backupDir));
    expect(reason).toContain(f.backupDir);
    expect(reason).not.toContain('steam-changes folder');
  });

  it('reports a refusal in its own words, not as a change Steam failed to keep', async () => {
    const f = await fixture();
    await writeOutcome(f.ctx, await planFor(f), 'refused', 'Half-Life already has a compatibility tool selected in Steam.');
    expect(JSON.parse(await readFile(f.resultFile, 'utf8'))).toEqual({ ok: false, reason: 'Half-Life already has a compatibility tool selected in Steam.' });
  });

  it('parses only the resident process’s own command', () => {
    expect(parseSteamChangesArgv(['/app/Loadkit', '--no-sandbox'])).toBeNull();
    expect(parseSteamChangesArgv(['Loadkit', '--steam-changes=run', '/x/a.json', '4242'])).toEqual({ mode: 'run', file: '/x/a.json', pid: 4242 });
    for (const bad of [['--steam-changes=run', '/x/a.json'], ['--steam-changes=run', '/x/a.json', 'abc'], ['--steam-changes=run', '/x/a.json', '0'], ['--steam-changes=apply', '/x/a.json', '1'], ['--steam-changes=run']])
      expect(parseSteamChangesArgv(['Loadkit', ...bad])).toEqual({ mode: 'invalid' });
  });
});
