// @vitest-environment node
import { execFile } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, realpath, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import { STEAM_CHANGE_COPY } from '../../shared/mods';
import { currentTool } from '../mods/steam-setup';
import { nodeFs, type ChangeFs, type SteamChange } from './closed-changes';
import {
  addTile, APP_IMAGE, cleanupFixtures, fixture, ID, protonTen, queueContext, steamChangesFiles, tile, track,
} from './closed-changes-fixture';
import { queueSteamChanges, restartBlockedReason, steamChangesWrapper } from './closed-changes-queue';
import { steamRunGameUrl } from './relaunch';
import { relaunchTarget } from './relaunch-target';
import { findByName, parse } from './vdf';

const run = promisify(execFile);
afterEach(cleanupFixtures);

describe('queueSteamChanges while Steam is running', () => {
  it('turns two changes into one resident helper and one change file, then asks the caller to quit', async () => {
    const f = await fixture({ running: async () => true });
    const q = queueContext(f.ctx);
    expect(await queueSteamChanges([protonTen, addTile], q.ctx)).toEqual({ ok: true, restarting: true });
    expect(q.calls).toHaveLength(1);
    expect(q.calls[0].file).toBe('systemd-run');
    expect(q.calls[0].args).toContain('--unit=loadkit-steam-changes');
    expect(q.calls[0].args.some((a) => a.startsWith('--setenv=HOME='))).toBe(true);
    const wrapper = q.calls[0].args.at(-1)!;
    expect(wrapper).toContain(`--steam-changes=run "$FILE" 4242`);
    expect(wrapper).toContain(f.changeFile);
    expect(await steamChangesFiles(f.ctx)).toEqual([`${ID}.json`]);
    const saved = JSON.parse(await readFile(f.changeFile, 'utf8'));
    expect(saved.changes).toHaveLength(2);
    expect(saved.steamRoot).toBe(f.steam);
    expect((await f.originals()).config.toString()).toBe(f.config); // Steam is running: nothing of its is touched
  });

  it('asks first: without consent nothing is queued, started or written', async () => {
    const f = await fixture({ running: async () => true });
    const q = queueContext(f.ctx, { allowRestart: false });
    expect(await queueSteamChanges([protonTen], q.ctx)).toEqual({ ok: false, needsRestart: true, reason: STEAM_CHANGE_COPY.confirm });
    expect(q.spawn).not.toHaveBeenCalled();
    expect(await steamChangesFiles(f.ctx)).toEqual([]);
  });

  it('does not ask for consent it could not use: a restart that cannot work is refused first', async () => {
    const f = await fixture({ running: async () => true });
    const q = queueContext(f.ctx, { allowRestart: false, findSteam: () => null });
    const result = await queueSteamChanges([protonTen], q.ctx);
    expect(result).toMatchObject({ ok: false });
    expect(result).not.toHaveProperty('needsRestart');
  });

  it('needs no consent when Steam is closed: the change is made in place', async () => {
    const f = await fixture();
    const q = queueContext(f.ctx, { allowRestart: false });
    expect(await queueSteamChanges([protonTen], q.ctx)).toEqual({ ok: true, restarting: false });
  });

  it('falls back to a detached shell when systemd-run fails, and says so when nothing can start', async () => {
    const f = await fixture({ running: async () => true });
    const viaShell = queueContext(f.ctx, {}, (c) => (c.file === 'systemd-run' ? 'exit1' : 'ok'));
    expect(await queueSteamChanges([protonTen], viaShell.ctx)).toEqual({ ok: true, restarting: true });
    expect(viaShell.calls.map((c) => c.file)).toEqual(['systemd-run', 'sh']);
    const none = queueContext(f.ctx, {}, () => 'error');
    expect(await queueSteamChanges([protonTen], none.ctx)).toMatchObject({ ok: false });
  });

  it('leaves nothing behind when no way of starting the helper works', async () => {
    const f = await fixture({ running: async () => true });
    expect(await queueSteamChanges([protonTen], queueContext(f.ctx, {}, () => 'error').ctx)).toMatchObject({ ok: false });
    expect(await steamChangesFiles(f.ctx)).toEqual([]);
  });

  it.each([
    ['not Linux', { platform: 'darwin' as const }],
    ['not an AppImage (a dev run)', { appImage: undefined }],
    ['a versioned AppImage name', { appImage: '/home/deck/Loadkit-0.1.58-x86_64.AppImage' }],
    ['no steam binary', { findSteam: () => null }],
  ])('refuses with a reason and writes nothing: %s', async (_name, override) => {
    const f = await fixture({ running: async () => true });
    const q = queueContext(f.ctx, override);
    const result = await queueSteamChanges([protonTen], q.ctx);
    expect(result.ok).toBe(false);
    expect((result as { reason: string }).reason.length).toBeGreaterThan(10);
    expect(q.spawn).not.toHaveBeenCalled();
    expect(await steamChangesFiles(f.ctx)).toEqual([]);
  });

  it('says in plain words when restarting Steam cannot work here, and nothing otherwise', () => {
    const ok = { platform: 'linux' as const, appImage: APP_IMAGE, env: {}, findSteam: () => '/usr/bin/steam' };
    expect(restartBlockedReason(ok)).toBeNull();
    for (const bad of [{ platform: 'darwin' as const }, { appImage: undefined }, { appImage: '/x/Loadkit-1.2.3-x86_64.AppImage' }, { findSteam: () => null }])
      expect(restartBlockedReason({ ...ok, ...bad })?.length).toBeGreaterThan(30);
  });

  it('refuses a change Steam’s files cannot take before restarting Steam for nothing', async () => {
    const f = await fixture({ running: async () => true });
    await writeFile(join(f.steam, 'config/config.vdf'), f.config.slice(0, -4));
    const q = queueContext(f.ctx);
    expect(await queueSteamChanges([protonTen], q.ctx)).toMatchObject({ ok: false });
    expect(q.spawn).not.toHaveBeenCalled();
    expect(await steamChangesFiles(f.ctx)).toEqual([]);
  });

  it('refuses a malformed change before anything is written', async () => {
    const f = await fixture({ running: async () => true });
    const bad = { kind: 'compat', appId: '70; rm -rf /', tool: { name: 'proton_10' } } as never;
    expect(await queueSteamChanges([bad], queueContext(f.ctx).ctx)).toMatchObject({ ok: false });
    expect(await steamChangesFiles(f.ctx)).toEqual([]);
  });

  it.each([
    ['a tile that runs something other than Loadkit', { ...tile, Exe: '/usr/bin/flatpak' }],
    ['a tile that keeps desktop configuration on', { ...tile, AllowDesktopConfig: true }],
  ])('refuses %s whether or not Steam is running', async (_name, entry) => {
    const change = { kind: 'shortcut-add', entry, artwork: {} } as never;
    for (const running of [true, false]) {
      const f = await fixture({ running: async () => running });
      const q = queueContext(f.ctx);
      expect(await queueSteamChanges([change], q.ctx)).toMatchObject({ ok: false });
      expect(q.spawn).not.toHaveBeenCalled();
      expect(await steamChangesFiles(f.ctx)).toEqual([]);
    }
  });
});

describe('the Steam-closed path', () => {
  it('backs up, writes directly and does not restart', async () => {
    const f = await fixture();
    const q = queueContext(f.ctx);
    expect(await queueSteamChanges([protonTen, addTile], q.ctx)).toEqual({ ok: true, restarting: false });
    expect(q.spawn).not.toHaveBeenCalled();
    expect(currentTool((await f.originals()).config.toString())).toBe('proton_10');
    for (const user of ['42', '77']) expect(findByName(parse(await readFile(f.shortcutsOf(user))), 'Poke 646')).toBe(1);
    const backup = join(f.ctx.userData, 'steam-changes', `${ID}.backup`);
    expect(await readFile(join(backup, 'config.vdf'), 'utf8')).toBe(f.config);
  });

  it('puts both files back and reports the failure copy when Steam rewrites config.vdf', async () => {
    let original = '';
    const steamRewrites: ChangeFs = {
      ...nodeFs,
      async write(path, bytes) {
        await nodeFs.write(path, bytes);
        if (path.endsWith('config/config.vdf') && bytes.toString().includes('proton_10')) await nodeFs.write(path, Buffer.from(original));
      },
    };
    const f = await fixture({ fs: steamRewrites });
    original = f.config;
    const before = await f.originals();
    expect(await queueSteamChanges([protonTen, addTile], queueContext(f.ctx).ctx)).toEqual({ ok: false, reason: STEAM_CHANGE_COPY.failure });
    expect(await f.originals()).toEqual(before);
  });

  it('never claims to have put settings back when the restore itself failed', async () => {
    let configWrites = 0;
    const stuck: ChangeFs = {
      ...nodeFs,
      async write(path, bytes) {
        if (path.endsWith('config/config.vdf') && ++configWrites > 1) throw new Error('read-only file system'); // the restore
        await nodeFs.write(path, bytes);
        if (path.endsWith('config/config.vdf') && bytes.toString().includes('proton_10')) await nodeFs.write(path, Buffer.from(original));
      },
    };
    let original = '';
    const f = await fixture({ fs: stuck });
    original = f.config;
    expect(await queueSteamChanges([protonTen], queueContext(f.ctx).ctx)).toEqual({ ok: false, reason: STEAM_CHANGE_COPY.unrestored(f.backupDir) });
  });

  it('says what is wrong in plain words, and changes nothing, when the file cannot safely be edited', async () => {
    const f = await fixture();
    const before = await f.originals();
    const result = await queueSteamChanges([{ kind: 'compat', appId: '620', tool: { name: 'proton_9' } }], queueContext(f.ctx).ctx);
    expect(result).toMatchObject({ ok: false });
    expect(await f.originals()).toEqual(before);
    expect(await steamChangesFiles(f.ctx)).toEqual([]);
  });

  it('removes a tile and replaces or clears a compatibility tool', async () => {
    const f = await fixture();
    const q = queueContext(f.ctx);
    await queueSteamChanges([protonTen, addTile], q.ctx);
    expect(await queueSteamChanges([{ kind: 'compat', appId: '70', tool: { name: 'proton_9' } }, { kind: 'shortcut-remove', appName: 'Poke 646' }], { ...q.ctx, newId: () => '22222222-2222-4222-8222-222222222222' })).toEqual({ ok: true, restarting: false });
    expect(currentTool((await f.originals()).config.toString())).toBe('proton_9');
    expect(findByName(parse(await readFile(f.shortcutsOf('42'))), 'Poke 646')).toBe(-1);
    await queueSteamChanges([{ kind: 'compat', appId: '70', tool: null }], { ...q.ctx, newId: () => '33333333-3333-4333-8333-333333333333' });
    expect((await f.originals()).config.toString()).toBe(f.config);
  });
});

describe('the shell wrapper around the resident process', () => {
  const URL = 'steam://rungameid/13825715762712543232';
  async function harness(appBody: string, relaunchUrl: string | null = URL) {
    const dir = await realpath(await mkdtemp(join(tmpdir(), 'closed-wrapper-')));
    track(dir);
    const log = join(dir, 'log');
    const res = join(dir, 'a.result.json');
    await writeFile(log, '');
    await mkdir(join(dir, 'bin'));
    const script = async (name: string, body: string) => { await writeFile(join(dir, 'bin', name), `#!/bin/sh\n${body}\n`); await chmod(join(dir, 'bin', name), 0o755); };
    await script('app', `echo "app $*" >> "$LOG"\n${appBody}`);
    await script('steam', 'echo "steam $*" >> "$LOG"');
    // Like the real systemd-run, report success once the unit is started, whatever the app later
    // exits with. Passing the app's exit 1 through would trip the wrapper's detached setsid
    // fallback, a second launch that races the log read and the temp-dir cleanup.
    await script('systemd-run', 'while [ "${1#--}" != "$1" ]; do shift; done; echo "unit $*" >> "$LOG"; "$@"; exit 0');
    const backupDir = join(dir, "back'up");
    const text = steamChangesWrapper({
      appImage: join(dir, 'bin/app'), changeFile: join(dir, "a'b.json"), pid: 77, resultFile: res, steamBin: join(dir, 'bin/steam'), relaunchUrl,
      steamAppId: relaunchUrl ? '3219050300' : null,
      setenvArgs: ['--setenv=HOME=/home/deck'], unitSuffix: 't', backupDir, relaunchWaitSeconds: 0, steamProcess: 'loadkit-test-no-steam',
    });
    await run('/bin/sh', ['-c', text], { env: { PATH: `${join(dir, 'bin')}:/usr/bin:/bin`, LOG: log, RES: res } });
    return { log: (await readFile(log, 'utf8')).trim().split('\n').map((l) => l.replaceAll(dir, '<dir>')), res: await readFile(res, 'utf8').catch(() => null), backupDir };
  }
  it('runs the resident process with the change file and Loadkit’s pid', async () => {
    expect((await harness('exit 0')).log[0]).toBe(`app --steam-changes=run <dir>/a'b.json 77`);
  });
  it('when the process dies without a result: writes a neutral result naming the backup folder, and relaunches through Steam', async () => {
    const { res, log, backupDir } = await harness('exit 1');
    expect(JSON.parse(res!)).toEqual({ ok: false, reason: STEAM_CHANGE_COPY.unfinished(backupDir) });
    expect(JSON.parse(res!).reason).toBe(`Loadkit couldn't finish changing Steam's settings. If anything changed, your original settings are saved in ${backupDir}.`);
    expect(log).toEqual([`app --steam-changes=run <dir>/a'b.json 77`, `steam -ifrunning ${URL}`]);
  });
  it('relaunches the AppImage itself when Steam did not launch Loadkit', async () => {
    const { log } = await harness('exit 1', null);
    expect(log.slice(1)).toEqual(['unit <dir>/bin/app', 'app']);
  });
  it('leaves a result the process wrote alone, and does not relaunch a second time', async () => {
    const { res, log } = await harness(`printf '%s' '{"ok":true}' > "$RES"; exit 1`);
    expect(JSON.parse(res!)).toEqual({ ok: true });
    expect(log).toEqual([`app --steam-changes=run <dir>/a'b.json 77`]);
  });
});

describe('a Loadkit started from a mod’s Steam tile', () => {
  // Steam gives a process it starts from a tile that tile's ids; a mod's tile runs Loadkit with --play-mod (steam/relaunch-target.ts).
  const SELF = '3219050300', MOD = '2899384832';
  const removeItsTile: SteamChange = { kind: 'shortcut-remove', appName: 'Poke 646', launchOptions: '--play-mod=poke646' };
  /** Queues the change the way index.ts does, then runs the helper's shell as the detached-shell fallback would: from a shell that still
   *  has the mod tile's ids. Its resident process dies without a result, so the shell brings Loadkit back itself. */
  async function fromModTile(selfAppId: string | null) {
    const f = await fixture({ running: async () => true });
    const bin = join(f.root, 'bin'), log = join(f.root, 'log');
    await mkdir(bin);
    await writeFile(log, '');
    const script = async (name: string, body: string) => { await writeFile(join(bin, name), `#!/bin/sh\n${body}\n`); await chmod(join(bin, name), 0o755); };
    await script('app', 'echo "app $*" >> "$LOG"; echo "sees ${SteamAppId:-no SteamAppId}" >> "$LOG"; exit 1');
    await script('steam', 'echo "steam $*" >> "$LOG"');
    await script('pgrep', 'exit 0'); // Steam is up
    // Like the real systemd-run, report success once the unit is started, whatever the app later
    // exits with. Passing the app's exit 1 through would trip the wrapper's detached setsid
    // fallback, a second launch that races the log read and the temp-dir cleanup.
    await script('systemd-run', 'while [ "${1#--}" != "$1" ]; do shift; done; echo "unit $*" >> "$LOG"; "$@"; exit 0');
    const env = { SteamAppId: MOD, SteamGameId: '12452935467224424448', HOME: '/home/deck', PATH: '/usr/bin' };
    const target = relaunchTarget({ platform: 'linux', argv: [join(bin, 'app'), '--play-mod=poke646'], env, selfAppId: () => selfAppId });
    const q = queueContext(f.ctx, { appImage: join(bin, 'app'), steamAppId: target.steamAppId ?? undefined, env: target.env, findSteam: () => join(bin, 'steam') });
    expect(await queueSteamChanges([removeItsTile], q.ctx)).toEqual({ ok: true, restarting: true });
    const args = q.calls[0].args;
    await run('/bin/sh', ['-c', args.at(-1)!], { env: { ...env, PATH: `${bin}:/usr/bin:/bin`, LOG: log } });
    const lines = (await readFile(log, 'utf8')).trim().split('\n').map((l) => l.replaceAll(f.changeFile, '<file>').replaceAll(f.root, '<root>'));
    return { args, lines, f };
  }

  it('comes back through Loadkit’s own tile, never the mod’s, and the helper never sees the mod tile’s id', async () => {
    const { args, lines } = await fromModTile(SELF);
    expect(args).toContain(`--setenv=SteamAppId=${SELF}`);
    expect(args.join('\n')).not.toContain(MOD);
    expect(lines).toEqual(['app --steam-changes=run <file> 4242', `sees ${SELF}`, `steam -ifrunning ${steamRunGameUrl(SELF)}`]);
  });

  it('with no Loadkit tile in Steam, still comes back after removing the mod’s tile: it starts the AppImage itself', async () => {
    const { args, lines } = await fromModTile(null);
    expect(args.some((a) => a.startsWith('--setenv=SteamAppId='))).toBe(false);
    expect(args.join('\n')).not.toContain('rungameid');
    expect(lines).toEqual(['app --steam-changes=run <file> 4242', 'sees no SteamAppId', 'unit <root>/bin/app', 'app ', 'sees no SteamAppId']);
  });
});
