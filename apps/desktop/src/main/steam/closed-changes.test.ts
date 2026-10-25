// @vitest-environment node
import { execFile } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { STEAM_CHANGE_COPY } from '../../shared/mods';
import {
  dismissSteamChangeResult, nodeFs, parseSteamChangesArgv, queueSteamChanges, readSteamChangeResult, runSteamChangesCli,
  steamChangesScript, type ChangeFs, type ClosedChangeContext, type QueueContext, type SteamChange,
} from './closed-changes';
import { buildTileShortcutEntry } from './shortcut';
import { addEntry, emptyShortcuts, findByName, parse, serialize } from './vdf';
import type { RelaunchChild } from './relaunch';
import { currentTool } from '../mods/steam-setup';

const run = promisify(execFile);
const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

const tile = buildTileShortcutEntry({ name: 'Poke 646', exe: '/home/deck/Loadkit.AppImage', launchOptions: '--launch-mod=poke646', startDir: '/home/deck/' });
const addTile: SteamChange = { kind: 'shortcut-add', entry: tile, artwork: {} };
const protonTen: SteamChange = { kind: 'compat', appId: '70', tool: { name: 'proton_10' } };
const existing = { AppName: 'Netflix', Exe: '/usr/bin/flatpak', LaunchOptions: 'run x', appid: 7 };

async function fixture(options: { running?: () => Promise<boolean>; fs?: ChangeFs } = {}) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'closed-changes-')));
  roots.push(root);
  const steam = join(root, 'Steam');
  const config = await readFile(join(__dirname, '__fixtures__/config.vdf'), 'utf8');
  await mkdir(join(steam, 'config'), { recursive: true });
  await writeFile(join(steam, 'config/config.vdf'), config);
  const shortcutsOf = (user: string) => join(steam, 'userdata', user, 'config/shortcuts.vdf');
  for (const user of ['42', '77']) {
    await mkdir(join(steam, 'userdata', user, 'config'), { recursive: true });
    await writeFile(shortcutsOf(user), serialize(addEntry(emptyShortcuts(), existing)));
  }
  await mkdir(join(steam, 'userdata', '0'), { recursive: true });
  const ctx: ClosedChangeContext = { userData: join(root, 'userData'), steamRoot: steam, running: options.running ?? (async () => false), fs: options.fs, newId: () => '11111111-1111-4111-8111-111111111111' };
  const read = (p: string) => readFile(p);
  return { root, steam, config, ctx, shortcutsOf, originals: async () => ({ config: await read(join(steam, 'config/config.vdf')), s42: await read(shortcutsOf('42')), s77: await read(shortcutsOf('77')) }) };
}

type Call = { file: string; args: string[] };
function queueContext(base: ClosedChangeContext, overrides: Partial<QueueContext> = {}, outcome: (c: Call) => 'ok' | 'error' | 'exit1' = () => 'ok') {
  const calls: Call[] = [];
  const spawn = vi.fn((file: string, args: string[]): RelaunchChild => {
    calls.push({ file, args });
    const how = outcome({ file, args });
    return {
      unref() {},
      on(event, cb) {
        if (event === 'error' && how === 'error') queueMicrotask(() => cb(new Error('spawn ENOENT')));
        if (event === 'exit' && how !== 'error') queueMicrotask(() => cb(how === 'ok' ? 0 : 1));
        return this;
      },
    };
  });
  const ctx: QueueContext = {
    ...base, platform: 'linux', appImage: '/home/deck/Loadkit.AppImage', steamAppId: '3219050300', pid: 4242, env: { PATH: '/usr/bin', HOME: '/home/deck' },
    findSteam: () => '/usr/bin/steam', spawn, sleep: () => new Promise<void>(() => undefined), now: () => 1700000000000, ...overrides,
  };
  return { ctx, calls, spawn };
}
const steamChangesFiles = async (ctx: ClosedChangeContext) => (await readdir(join(ctx.userData, 'steam-changes')).catch(() => [])).sort();
const changeFile = (ctx: ClosedChangeContext) => join(ctx.userData, 'steam-changes/11111111-1111-4111-8111-111111111111.json');

describe('queueSteamChanges while Steam is running', () => {
  it('turns two changes into one helper and one change file, then asks the caller to quit', async () => {
    const f = await fixture({ running: async () => true });
    const q = queueContext(f.ctx);
    expect(await queueSteamChanges([protonTen, addTile], q.ctx)).toEqual({ ok: true, restarting: true });
    expect(q.calls).toHaveLength(1);
    expect(q.calls[0].file).toBe('systemd-run');
    expect(q.calls[0].args).toContain('--unit=loadkit-steam-changes');
    expect(q.calls[0].args.some((a) => a.startsWith('--setenv=HOME='))).toBe(true);
    expect(await steamChangesFiles(f.ctx)).toEqual(['11111111-1111-4111-8111-111111111111.json']);
    const saved = JSON.parse(await readFile(changeFile(f.ctx), 'utf8'));
    expect(saved.changes).toHaveLength(2);
    expect(saved.steamRoot).toBe(f.steam);
    // Nothing of Steam's was touched: Steam is still running and would only rewrite it.
    expect((await f.originals()).config.toString()).toBe(f.config);
  });

  it('falls back to a detached shell when systemd-run fails, and says so when nothing can start', async () => {
    const f = await fixture({ running: async () => true });
    const viaShell = queueContext(f.ctx, {}, (c) => (c.file === 'systemd-run' ? 'exit1' : 'ok'));
    expect(await queueSteamChanges([protonTen], viaShell.ctx)).toEqual({ ok: true, restarting: true });
    expect(viaShell.calls.map((c) => c.file)).toEqual(['systemd-run', 'sh']);
    await rm(changeFile(f.ctx));
    const none = queueContext(f.ctx, {}, () => 'error');
    const result = await queueSteamChanges([protonTen], none.ctx);
    expect(result).toMatchObject({ ok: false });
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
    const q = queueContext(f.ctx);
    const bad = { kind: 'compat', appId: '70; rm -rf /', tool: { name: 'proton_10' } } as SteamChange;
    expect(await queueSteamChanges([bad], q.ctx)).toMatchObject({ ok: false });
    expect(await steamChangesFiles(f.ctx)).toEqual([]);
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
    const backup = join(f.ctx.userData, 'steam-changes/11111111-1111-4111-8111-111111111111.backup');
    expect((await readFile(join(backup, 'config.vdf'), 'utf8'))).toBe(f.config);
    expect(parse(await readFile(join(backup, 'shortcuts-42.vdf'))).shortcuts).toHaveLength(1);
  });

  it('puts both files back and reports the failure copy when Steam rewrites config.vdf', async () => {
    const steamRewrites: ChangeFs = {
      ...nodeFs,
      async write(path, bytes) {
        await nodeFs.write(path, bytes);
        // Steam, restarting, writes the file it had in memory over ours.
        if (path.endsWith('config/config.vdf') && bytes.toString().includes('proton_10')) await nodeFs.write(path, Buffer.from(rewriteSource));
      },
    };
    const f = await fixture({ fs: steamRewrites });
    const rewriteSource = f.config;
    const before = await f.originals();
    const result = await queueSteamChanges([protonTen, addTile], queueContext(f.ctx).ctx);
    expect(result).toEqual({ ok: false, reason: STEAM_CHANGE_COPY.failure });
    expect(await f.originals()).toEqual(before);
  });

  it('says what is wrong in plain words, and changes nothing, when the file cannot safely be edited', async () => {
    const f = await fixture();
    const before = await f.originals();
    const result = await queueSteamChanges([{ kind: 'compat', appId: '70', tool: { name: 'proton_10' } }, { kind: 'compat', appId: '620', tool: { name: 'proton_9' } }], queueContext(f.ctx).ctx);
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

describe('the helper steps (--steam-changes)', () => {
  async function queued(f: Awaited<ReturnType<typeof fixture>>, changes: SteamChange[] = [protonTen, addTile]) {
    const running = f.ctx.running;
    f.ctx.running = async () => true;
    expect(await queueSteamChanges(changes, queueContext(f.ctx).ctx)).toMatchObject({ ok: true, restarting: true });
    f.ctx.running = running;
    return changeFile(f.ctx);
  }

  it('applies compat and shortcut changes, verifies them, and records success', async () => {
    const f = await fixture();
    const file = await queued(f);
    expect(await runSteamChangesCli({ mode: 'apply', file }, f.ctx)).toBe(0);
    expect(currentTool((await f.originals()).config.toString())).toBe('proton_10');
    expect(findByName(parse(await readFile(f.shortcutsOf('77'))), 'Poke 646')).toBe(1);
    expect(await runSteamChangesCli({ mode: 'verify', file }, f.ctx)).toBe(0);
    expect(await runSteamChangesCli({ mode: 'finish', file, outcome: 'ok' }, f.ctx)).toBe(0);
    expect(JSON.parse(await readFile(join(f.ctx.userData, 'steam-changes/11111111-1111-4111-8111-111111111111.result.json'), 'utf8'))).toEqual({ ok: true });
    expect(await readSteamChangeResult(f.ctx)).toEqual({ ok: true });
    expect(await steamChangesFiles(f.ctx)).not.toContain('11111111-1111-4111-8111-111111111111.json');
  });

  it('notices Steam rewriting config.vdf, restores both backups, and records the failure copy', async () => {
    const f = await fixture();
    const before = await f.originals();
    const file = await queued(f);
    expect(await runSteamChangesCli({ mode: 'apply', file }, f.ctx)).toBe(0);
    await writeFile(join(f.steam, 'config/config.vdf'), f.config); // Steam wrote its own copy back
    expect(await runSteamChangesCli({ mode: 'verify', file }, f.ctx)).toBe(1);
    expect(await runSteamChangesCli({ mode: 'restore', file }, f.ctx)).toBe(0);
    expect(await f.originals()).toEqual(before); // config.vdf AND both shortcuts.vdf
    expect(await runSteamChangesCli({ mode: 'finish', file, outcome: 'failed' }, f.ctx)).toBe(0);
    const result = JSON.parse(await readFile(join(f.ctx.userData, 'steam-changes/11111111-1111-4111-8111-111111111111.result.json'), 'utf8'));
    expect(result).toEqual({ ok: false, reason: STEAM_CHANGE_COPY.failure });
  });

  it('does not call a change verified when Steam left a file it cannot read, or took a tile away', async () => {
    const f = await fixture();
    const file = await queued(f);
    await runSteamChangesCli({ mode: 'apply', file }, f.ctx);
    await writeFile(f.shortcutsOf('42'), serialize(addEntry(emptyShortcuts(), existing))); // the tile is gone from one account
    expect(await runSteamChangesCli({ mode: 'verify', file }, f.ctx)).toBe(1);
    await runSteamChangesCli({ mode: 'apply', file }, f.ctx);
    await runSteamChangesCli({ mode: 'restore', file }, f.ctx);
    expect((await f.originals()).config.toString()).toBe(f.config); // a second apply did not replace the saved originals
    await runSteamChangesCli({ mode: 'apply', file }, f.ctx);
    await writeFile(join(f.steam, 'config/config.vdf'), '"Broken" {');
    expect(await runSteamChangesCli({ mode: 'verify', file }, f.ctx)).toBe(1);
  });

  it('restore also removes a shortcuts.vdf the change created', async () => {
    const f = await fixture();
    await rm(f.shortcutsOf('77'));
    const file = await queued(f, [addTile]);
    await runSteamChangesCli({ mode: 'apply', file }, f.ctx);
    expect(await readFile(f.shortcutsOf('77'))).toBeTruthy();
    await runSteamChangesCli({ mode: 'restore', file }, f.ctx);
    await expect(readFile(f.shortcutsOf('77'))).rejects.toThrow();
  });

  it('the stuck and unrestored outcomes use their own plain copy', async () => {
    const f = await fixture();
    const file = await queued(f);
    await runSteamChangesCli({ mode: 'finish', file, outcome: 'steam-wont-close' }, f.ctx);
    expect(await readSteamChangeResult(f.ctx)).toEqual({ ok: false, reason: STEAM_CHANGE_COPY.stuck });
  });

  it('refuses to write while Steam is running, writing nothing at all', async () => {
    const f = await fixture();
    const file = await queued(f);
    const before = await f.originals();
    const filesBefore = await steamChangesFiles(f.ctx);
    expect(await runSteamChangesCli({ mode: 'apply', file }, { ...f.ctx, running: async () => true })).toBe(3);
    expect(await runSteamChangesCli({ mode: 'restore', file }, { ...f.ctx, running: async () => true })).toBe(3);
    expect(await f.originals()).toEqual(before);
    expect(await steamChangesFiles(f.ctx)).toEqual(filesBefore);
  });

  it('rejects a malformed change file, and a foreign or mismatched one, without touching Steam', async () => {
    const f = await fixture();
    const before = await f.originals();
    const dir = join(f.ctx.userData, 'steam-changes');
    await mkdir(dir, { recursive: true });
    const good = { version: 1, id: '11111111-1111-4111-8111-111111111111', steamRoot: f.steam, changes: [{ kind: 'compat', appId: '70', tool: { name: 'proton_10' } }] };
    const put = async (name: string, value: unknown, where = dir) => { const p = join(where, name); await mkdir(where, { recursive: true }); await writeFile(p, typeof value === 'string' ? value : JSON.stringify(value)); return p; };
    const cases = [
      await put('11111111-1111-4111-8111-111111111111.json', '{ not json'),
      await put('22222222-2222-4222-8222-222222222222.json', { ...good, id: '22222222-2222-4222-8222-222222222222', changes: [{ kind: 'compat', appId: '70', tool: { name: 'x" "y' } }] }),
      await put('33333333-3333-4333-8333-333333333333.json', { ...good, id: '33333333-3333-4333-8333-333333333333', path: '/etc/passwd' }),
      await put('44444444-4444-4444-8444-444444444444.json', { ...good, id: '44444444-4444-4444-8444-444444444444', steamRoot: '/home/other/Steam' }),
      await put('55555555-5555-4555-8555-555555555555.json', { ...good, id: '66666666-6666-4666-8666-666666666666' }),
      await put('11111111-1111-4111-8111-111111111111.json', good, join(f.root, 'elsewhere')),
      join(dir, '../../../etc/passwd'),
    ];
    for (const file of cases) {
      for (const mode of ['apply', 'verify', 'restore', 'finish'] as const)
        expect(await runSteamChangesCli(mode === 'finish' ? { mode, file, outcome: 'ok' } : { mode, file }, f.ctx)).toBe(1);
    }
    expect(await f.originals()).toEqual(before);
    expect((await steamChangesFiles(f.ctx)).filter((n) => n.endsWith('.result.json') || n.endsWith('.backup'))).toEqual([]);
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

  it('parses only the helper’s own commands', () => {
    expect(parseSteamChangesArgv(['/app/Loadkit', '--no-sandbox'])).toBeNull();
    expect(parseSteamChangesArgv(['Loadkit', '--steam-changes=apply', '/x/a.json'])).toEqual({ mode: 'apply', file: '/x/a.json' });
    expect(parseSteamChangesArgv(['Loadkit', '--steam-changes=finish', '/x/a.json', 'failed'])).toEqual({ mode: 'finish', file: '/x/a.json', outcome: 'failed' });
    expect(parseSteamChangesArgv(['Loadkit', '--steam-changes=finish', '/x/a.json', 'bogus'])).toEqual({ mode: 'invalid' });
    expect(parseSteamChangesArgv(['Loadkit', '--steam-changes=rm', '/x/a.json'])).toEqual({ mode: 'invalid' });
    expect(parseSteamChangesArgv(['Loadkit', '--steam-changes=apply'])).toEqual({ mode: 'invalid' });
  });
});

describe('steamChangesScript', () => {
  const params = {
    pid: 4242, processName: 'Loadkit', appImage: "/home/de ck/Loadkit's.AppImage", changeFile: '/data/steam-changes/a.json', steamBin: '/usr/bin/steam',
    steamProcess: 'steam', relaunchUrl: 'steam://rungameid/13825715762712543232', setenvArgs: ['--setenv=HOME=/home/deck'], unitSuffix: '17',
  };
  it('waits for Loadkit, closes Steam, applies, verifies, and relaunches through Steam', () => {
    const s = steamChangesScript(params);
    const lines = s.split('\n');
    const order = ['wait_while alive 45', 'if ! stop_steam', '"$APP" --steam-changes=apply', 'if "$APP" --steam-changes=verify', 'if stop_steam && "$APP" --steam-changes=restore', 'finish "$outcome"', 'relaunch'].map((t) => lines.reduce((at, l, i) => (l.startsWith(t) ? i : at), -1));
    expect(order.every((i) => i >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(s).toContain('kill -0 4242 2>/dev/null || pgrep -x Loadkit');
    expect(s).toContain('wait_while up 45');
    expect(s).toContain('wait_while down 60');
    expect(s).toContain(`exec "$STEAM" -ifrunning 'steam://rungameid/13825715762712543232'`);
    expect(s).toContain(`APP='/home/de ck/Loadkit'\\''s.AppImage'`); // quoted, never interpolated
  });
  it('starts the AppImage itself when Steam did not launch Loadkit', () => {
    const s = steamChangesScript({ ...params, relaunchUrl: null });
    expect(s).toContain('detach loadkit-relaunch-17 "$APP"');
    expect(s).not.toContain('-ifrunning');
  });

  describe('run against a fake steam and a fake AppImage', () => {
    async function harness(env: Record<string, string>, relaunchUrl: string | null) {
      const dir = await realpath(await mkdtemp(join(tmpdir(), 'closed-script-')));
      roots.push(dir);
      const log = join(dir, 'log');
      await writeFile(log, '');
      const bin = join(dir, 'bin');
      await mkdir(bin);
      const script = async (name: string, body: string) => { await writeFile(join(bin, name), `#!/bin/sh\n${body}\n`); await chmod(join(bin, name), 0o755); };
      await script('steam', 'echo "steam $*" >> "$LOG"');
      // A user unit: runs what it is given, here and now.
      await script('systemd-run', 'while [ "${1#--}" != "$1" ]; do shift; done; echo "unit $*" >> "$LOG"; "$@"');
      await script('app', 'echo "app $*" >> "$LOG"; case "$1" in --steam-changes=apply) exit ${RC_APPLY:-0};; --steam-changes=verify) exit ${RC_VERIFY:-0};; --steam-changes=restore) exit ${RC_RESTORE:-0};; esac');
      const text = steamChangesScript({
        pid: 2147483646, processName: 'loadkit-test-none', appImage: join(bin, 'app'), changeFile: join(dir, 'a.json'), steamBin: join(bin, 'steam'),
        steamProcess: 'loadkit-test-no-steam', relaunchUrl, setenvArgs: [], unitSuffix: 't', settleSeconds: 0, verifySettleSeconds: 0, startWaitSeconds: 0, shutdownWaitSeconds: 0, maxWaitSeconds: 1, relaunchWaitSeconds: 0,
      });
      await run('/bin/sh', ['-c', text], { env: { PATH: `${bin}:/usr/bin:/bin`, LOG: log, ...env } });
      return (await readFile(log, 'utf8')).trim().split('\n').map((l) => l.replace(dir, '<dir>'));
    }
    it('success: shutdown, apply, start Steam, verify, finish ok, relaunch through Steam', async () => {
      const lines = await harness({}, 'steam://rungameid/1');
      expect(lines).toEqual([
        'steam -shutdown', 'app --steam-changes=apply <dir>/a.json', 'unit <dir>/bin/steam -silent', 'steam -silent',
        'app --steam-changes=verify <dir>/a.json', 'app --steam-changes=finish <dir>/a.json ok', 'steam -ifrunning steam://rungameid/1',
      ]);
    });
    it('a failed apply restores, restarts Steam and records the failure; Steam running means "stuck"', async () => {
      expect((await harness({ RC_APPLY: '1' }, null)).filter((l) => l.startsWith('app'))).toEqual([
        'app --steam-changes=apply <dir>/a.json', 'app --steam-changes=restore <dir>/a.json', 'app --steam-changes=finish <dir>/a.json failed', 'app',
      ]);
      expect((await harness({ RC_APPLY: '3' }, null)).filter((l) => l.startsWith('app --steam-changes=finish'))).toEqual(['app --steam-changes=finish <dir>/a.json steam-wont-close']);
    });
    it('a failed verify closes Steam again, restores, and only then restarts it', async () => {
      const lines = await harness({ RC_VERIFY: '1' }, null);
      const shutdowns = lines.filter((l) => l === 'steam -shutdown');
      expect(shutdowns).toHaveLength(2);
      const at = (needle: string) => lines.findIndex((l) => l.includes(needle));
      expect(at('--steam-changes=verify')).toBeLessThan(lines.lastIndexOf('steam -shutdown'));
      expect(lines.lastIndexOf('steam -shutdown')).toBeLessThan(at('--steam-changes=restore'));
      expect(at('--steam-changes=restore')).toBeLessThan(lines.lastIndexOf('steam -silent'));
      expect(lines).toContain('app --steam-changes=finish <dir>/a.json failed');
    });
    it('a restore that fails is reported as unrestored', async () => {
      expect(await harness({ RC_VERIFY: '1', RC_RESTORE: '1' }, null)).toContain('app --steam-changes=finish <dir>/a.json unrestored');
    });
  });
});
