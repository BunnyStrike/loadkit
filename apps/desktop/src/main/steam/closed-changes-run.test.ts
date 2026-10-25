// @vitest-environment node
import { mkdir, mkdtemp, readFile, realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { STEAM_CHANGE_COPY } from '../../shared/mods';
import { currentTool } from '../mods/steam-setup';
import { nodeFs, type ChangeFs } from './closed-changes';
import { addTile, cleanupFixtures, fixture, ID, protonTen, queueContext, steamChangesFiles, track, type Fixture } from './closed-changes-fixture';
import { loadkitProcesses, processRunDeps, RUN_TIMING, runSteamChange, runSteamChangesCli, startDetached, type RunDeps } from './closed-changes-run';
import { findByName, parse } from './vdf';
import { tmpdir } from 'node:os';

afterEach(cleanupFixtures);

const URL = 'steam://rungameid/13825715762712543232';
const VERIFY_MS = 7000;

/** A pretend Steam machine: Steam and the old Loadkit are processes that come and go as the resident process acts on them. */
function world(f: Fixture, over: { steamComesBackAfterPolls?: number | null; shutdownWorks?: boolean; loadkitExits?: boolean; relaunchUrl?: string | null; onVerifySettle?: () => Promise<void>; gameMode?: boolean } = {}) {
  const w = { steam: true, loadkit: true, alive: 0, polls: 0, log: [] as string[], seconds: 0, secondsBeforeStart: null as number | null };
  const { steamComesBackAfterPolls = 3, shutdownWorks = true, loadkitExits = true, relaunchUrl = URL } = over;
  const deps: RunDeps = {
    pid: 4242,
    loadkitAlive: async () => w.loadkit && (loadkitExits ? w.alive++ < 2 : true),
    killLoadkit: async () => { w.log.push('kill-loadkit'); w.loadkit = false; },
    steamUp: async () => w.steam,
    sleep: async (ms) => {
      w.seconds += ms / 1000;
      if (ms === VERIFY_MS) await over.onVerifySettle?.();
      if (!w.steam && steamComesBackAfterPolls !== null && ++w.polls >= steamComesBackAfterPolls) w.steam = true; // Game Mode starts it again
    },
    exec: async (file, args) => {
      w.log.push(`exec ${file.split('/').pop()} ${args.join(' ')}`);
      if (args[0] === '-shutdown' && shutdownWorks) w.steam = false;
      return 0;
    },
    detach: async (unit, file, args) => {
      w.log.push(`detach ${unit.replace(/-t$/, '')} ${file.split('/').pop()} ${args.join(' ')}`.trim());
      if (file.endsWith('steam')) { w.steam = true; w.secondsBeforeStart ??= w.seconds; }
      return true;
    },
    steamBin: '/usr/bin/steam', appImage: '/home/deck/Loadkit.AppImage', relaunchUrl, unitSuffix: 't', gameMode: over.gameMode ?? true,
    timing: { ...RUN_TIMING, verifySettleS: VERIFY_MS / 1000 }, log: () => undefined,
  };
  return { w, deps };
}
const resultOf = async (f: Fixture) => JSON.parse(await readFile(f.resultFile, 'utf8'));

describe('the resident sequence', () => {
  it('closes Steam, applies at once, lets Game Mode restart Steam, verifies, records success and relaunches through Steam', async () => {
    const f = await fixture();
    const { w, deps } = world(f);
    const file = await f.writeChangeFile([protonTen, addTile]);
    expect(await runSteamChange(file, f.ctx, deps)).toBe('ok');
    expect(w.log).toEqual(['exec steam -shutdown', `exec steam -ifrunning ${URL}`]); // Steam came back by itself: nothing to start
    expect(currentTool((await f.originals()).config.toString())).toBe('proton_10');
    expect(findByName(parse(await readFile(f.shortcutsOf('77'))), 'Poke 646')).toBe(1);
    expect(await resultOf(f)).toEqual({ ok: true });
    expect(await steamChangesFiles(f.ctx)).not.toContain(`${ID}.json`);
  });

  it('starts Steam itself when it has not come back within 60 seconds', async () => {
    const f = await fixture();
    const { w, deps } = world(f, { steamComesBackAfterPolls: null });
    expect(await runSteamChange(await f.writeChangeFile([protonTen]), f.ctx, deps)).toBe('ok');
    expect(w.log).toEqual(['exec steam -shutdown', 'detach loadkit-steam-start steam -silent', `exec steam -ifrunning ${URL}`]);
  });

  it('in Game Mode, waits the full minute for Game Mode to start Steam again before starting it itself', async () => {
    const f = await fixture();
    const { w, deps } = world(f, { steamComesBackAfterPolls: null, gameMode: true });
    expect(await runSteamChange(await f.writeChangeFile([protonTen]), f.ctx, deps)).toBe('ok');
    const afterShutdown = w.secondsBeforeStart! - RUN_TIMING.settleS;
    expect(afterShutdown).toBeGreaterThanOrEqual(RUN_TIMING.startS);
  });

  it('in Desktop Mode, nothing starts Steam again by itself, so it is started right after the change', async () => {
    const f = await fixture();
    const { w, deps } = world(f, { steamComesBackAfterPolls: null, gameMode: false });
    expect(await runSteamChange(await f.writeChangeFile([protonTen]), f.ctx, deps)).toBe('ok');
    expect(w.log).toEqual(['exec steam -shutdown', 'detach loadkit-steam-start steam -silent', `exec steam -ifrunning ${URL}`]);
    // Only the waits before the change: the old Loadkit's exit and the settle, then Steam closing. None for Game Mode.
    expect(w.secondsBeforeStart!).toBeLessThan(RUN_TIMING.settleS + 5);
    expect(currentTool((await f.originals()).config.toString())).toBe('proton_10');
  });

  it('in Desktop Mode, starts Steam again at once after a refused change too', async () => {
    const f = await fixture();
    const { w, deps } = world(f, { steamComesBackAfterPolls: null, gameMode: false });
    const refused = { kind: 'compat', appId: '620', tool: { name: 'proton_9' } } as const;
    expect(await runSteamChange(await f.writeChangeFile([refused]), f.ctx, deps)).toBe('refused');
    expect(w.log).toContain('detach loadkit-steam-start steam -silent');
    expect(w.secondsBeforeStart!).toBeLessThan(RUN_TIMING.settleS + 5);
  });

  it('relaunches the AppImage itself when Steam did not launch Loadkit', async () => {
    const f = await fixture();
    const { w, deps } = world(f, { relaunchUrl: null });
    await runSteamChange(await f.writeChangeFile([protonTen]), f.ctx, deps);
    expect(w.log.at(-1)).toBe('detach loadkit-relaunch Loadkit.AppImage');
  });

  it('kills a Loadkit that will not exit once the cap has passed, then carries on', async () => {
    const f = await fixture();
    const { w, deps } = world(f, { loadkitExits: false });
    expect(await runSteamChange(await f.writeChangeFile([protonTen]), f.ctx, deps)).toBe('ok');
    expect(w.log[0]).toBe('kill-loadkit');
  });

  it('when Steam never closes: changes nothing, records "stuck", and still relaunches Loadkit', async () => {
    const f = await fixture();
    const before = await f.originals();
    const { w, deps } = world(f, { shutdownWorks: false });
    expect(await runSteamChange(await f.writeChangeFile([protonTen, addTile]), f.ctx, deps)).toBe('steam-wont-close');
    expect(await f.originals()).toEqual(before);
    expect(await resultOf(f)).toEqual({ ok: false, reason: STEAM_CHANGE_COPY.stuck });
    expect(w.log.at(-1)).toBe(`exec steam -ifrunning ${URL}`);
    expect(await steamChangesFiles(f.ctx)).not.toContain(`${ID}.backup`);
  });

  it('puts both files back, restarts Steam and records the failure when Steam rewrites config.vdf', async () => {
    const f = await fixture();
    const before = await f.originals();
    const { w, deps } = world(f, { onVerifySettle: () => writeFile(join(f.steam, 'config/config.vdf'), f.config) });
    expect(await runSteamChange(await f.writeChangeFile([protonTen, addTile]), f.ctx, deps)).toBe('failed');
    expect(await f.originals()).toEqual(before);
    expect(await resultOf(f)).toEqual({ ok: false, reason: STEAM_CHANGE_COPY.failure });
    expect(w.log.filter((l) => l === 'exec steam -shutdown')).toHaveLength(2); // closed again before restoring
    expect(w.log.at(-1)).toBe(`exec steam -ifrunning ${URL}`);
  });

  /** A file system where `fails(path, nth)` makes the nth write to a Steam file throw. */
  const flaky = (fails: (path: string, nth: number) => boolean): ChangeFs => {
    const counts = new Map<string, number>();
    return {
      ...nodeFs,
      async write(path, bytes) {
        if (path.includes('/Steam/')) {
          const n = (counts.get(path) ?? 0) + 1;
          counts.set(path, n);
          if (fails(path, n)) throw new Error('read-only file system');
        }
        return nodeFs.write(path, bytes);
      },
    };
  };

  it.each([
    ['an apply that fails', 'failed', () => STEAM_CHANGE_COPY.failure, (p: string, n: number) => p.endsWith('42/config/shortcuts.vdf') && n === 1],
    ['an apply that fails and a restore that fails too', 'unrestored', (dir: string) => STEAM_CHANGE_COPY.unrestored(dir), (p: string, n: number) => p.endsWith('shortcuts.vdf') || (p.endsWith('config.vdf') && n > 1)],
  ] as const)('%s ends as %s, with its own copy', async (_name, outcome, copy, fails) => {
    const f = await fixture({ fs: flaky(fails) });
    const { w, deps } = world(f);
    expect(await runSteamChange(await f.writeChangeFile([protonTen, addTile]), f.ctx, deps)).toBe(outcome);
    expect(await resultOf(f)).toEqual({ ok: false, reason: copy(f.backupDir) });
    expect(w.log.at(-1)).toBe(`exec steam -ifrunning ${URL}`);
  });

  it.each([
    ['a verify that fails', 'failed', () => STEAM_CHANGE_COPY.failure, () => false],
    ['a verify that fails and a restore that fails too', 'unrestored', (dir: string) => STEAM_CHANGE_COPY.unrestored(dir), (p: string, n: number) => p.endsWith('config.vdf') && n > 1],
  ] as const)('%s ends as %s, with its own copy', async (_name, outcome, copy, fails) => {
    const f = await fixture({ fs: flaky(fails) });
    const { deps } = world(f, { onVerifySettle: () => writeFile(join(f.steam, 'config/config.vdf'), f.config) });
    expect(await runSteamChange(await f.writeChangeFile([protonTen]), f.ctx, deps)).toBe(outcome);
    expect(await resultOf(f)).toEqual({ ok: false, reason: copy(f.backupDir) });
  });

  it('treats Steam coming back while the change was being made as a failed verify: it may have read the old files', async () => {
    const f = await fixture();
    const before = await f.originals();
    const { w, deps } = world(f);
    const during: ChangeFs = { ...nodeFs, async write(path, bytes) { await nodeFs.write(path, bytes); if (path.endsWith('config/config.vdf') && bytes.toString().includes('proton_10')) w.steam = true; } };
    expect(await runSteamChange(await f.writeChangeFile([protonTen, addTile]), { ...f.ctx, fs: during }, deps)).toBe('failed');
    expect(await f.originals()).toEqual(before);
    expect(w.log.filter((l) => l === 'exec steam -shutdown')).toHaveLength(2); // closed again before restoring
    expect(await resultOf(f)).toEqual({ ok: false, reason: STEAM_CHANGE_COPY.failure });
    expect(w.log.at(-1)).toBe(`exec steam -ifrunning ${URL}`);
  });

  it('reports a change that is refused at the last moment in its own words, with nothing written, Steam restarted and Loadkit relaunched', async () => {
    const f = await fixture();
    const before = await f.originals();
    const { w, deps } = world(f);
    const file = await f.writeChangeFile([{ kind: 'compat', appId: '620', tool: { name: 'proton_9' } }]);
    expect(await runSteamChange(file, f.ctx, deps)).toBe('refused');
    const { reason } = await resultOf(f);
    expect(reason).toMatch(/Half-Life/);
    expect(reason).not.toBe(STEAM_CHANGE_COPY.failure);
    expect(await f.originals()).toEqual(before);
    expect(await steamChangesFiles(f.ctx)).not.toContain(`${ID}.backup`);
    expect(w.steam).toBe(true);
    expect(w.log.at(-1)).toBe(`exec steam -ifrunning ${URL}`);
  });

  it('leaves relaunching to the wrapper when the result could not be written (so Loadkit starts once)', async () => {
    const f = await fixture();
    const { w, deps } = world(f);
    const noResult: ChangeFs = { ...nodeFs, async write(path, bytes) { if (path.endsWith('.result.json')) throw new Error('disk full'); return nodeFs.write(path, bytes); } };
    await expect(runSteamChange(await f.writeChangeFile([protonTen]), { ...f.ctx, fs: noResult }, deps)).rejects.toThrow('disk full');
    expect(w.log.some((l) => l.includes('-ifrunning'))).toBe(false);
  });

  it('does not restore while Steam is running: that is "unrestored", never "put back"', async () => {
    const f = await fixture();
    const { w, deps } = world(f, { onVerifySettle: () => writeFile(join(f.steam, 'config/config.vdf'), f.config) });
    let shutdowns = 0;
    deps.exec = async (_file, args) => { w.log.push(`exec ${args.join(' ')}`); if (args[0] === '-shutdown' && ++shutdowns === 1) w.steam = false; return 0; }; // the second shutdown does nothing
    expect(await runSteamChange(await f.writeChangeFile([protonTen]), f.ctx, deps)).toBe('unrestored');
  });

  it('rejects a bad change file before touching Steam or Loadkit, and the CLI reports failure', async () => {
    const f = await fixture();
    const before = await f.originals();
    const { w, deps } = world(f);
    const file = await f.writeChangeFile([protonTen], { steamRoot: '/home/other/Steam' });
    await expect(runSteamChange(file, f.ctx, deps)).rejects.toThrow();
    expect(await runSteamChangesCli({ mode: 'run', file, pid: 4242 }, f.ctx, deps)).toBe(1);
    expect(await runSteamChangesCli({ mode: 'invalid' }, f.ctx, deps)).toBe(2);
    expect(w.log).toEqual([]);
    expect(await f.originals()).toEqual(before);
  });

  it('exits 0 from the command line when the sequence finished, whatever its outcome', async () => {
    const f = await fixture();
    const { deps } = world(f, { shutdownWorks: false });
    expect(await runSteamChangesCli({ mode: 'run', file: await f.writeChangeFile([protonTen]), pid: 4242 }, f.ctx, deps)).toBe(0);
  });
});

describe('finding the old Loadkit', () => {
  it('counts other Loadkit processes but never itself or its own children', async () => {
    const proc = await realpath(await mkdtemp(join(tmpdir(), 'closed-proc-')));
    track(proc);
    const put = async (pid: number, comm: string, ppid: number) => {
      await mkdir(join(proc, String(pid)));
      await writeFile(join(proc, String(pid), 'comm'), `${comm}\n`);
      await writeFile(join(proc, String(pid), 'stat'), `${pid} (${comm}) S ${ppid} 1 1 0 -1`);
    };
    await put(500, 'Loadkit', 1); // this process
    await put(501, 'Loadkit', 500); // its child (a utility process)
    await put(502, 'Loadkit', 501); // and the child's child
    await put(600, 'bash', 1);
    expect(await loadkitProcesses(proc, 500)).toEqual([]);
    await put(900, 'Loadkit', 1); // the old Loadkit, or one of its helpers
    expect(await loadkitProcesses(proc, 500)).toEqual([900]);
  });
});

describe('startDetached', () => {
  it('uses the second way when the first fails, and reports failure when none works', async () => {
    const f = await fixture();
    const first = queueContext(f.ctx, {}, (c) => (c.file === 'systemd-run' ? 'exit1' : 'ok'));
    const attempts: [string, string[]][] = [['systemd-run', ['--user']], ['sh', ['-c', 'true']]];
    expect(await startDetached(attempts, { spawn: first.ctx.spawn!, sleep: first.ctx.sleep! })).toBe(true);
    expect(first.calls.map((c) => c.file)).toEqual(['systemd-run', 'sh']);
    const none = queueContext(f.ctx, {}, () => 'error');
    expect(await startDetached(attempts, { spawn: none.ctx.spawn!, sleep: none.ctx.sleep! })).toBe(false);
  });
});

describe('the real deps', () => {
  it('know a Game Mode session the way the rest of Loadkit does (XDG_CURRENT_DESKTOP=gamescope)', () => {
    const deps = (env: Record<string, string>) => processRunDeps({ pid: 1, appImage: '/a', steamBin: '/usr/bin/steam', steamAppId: undefined, env }, () => undefined);
    expect(deps({ XDG_CURRENT_DESKTOP: 'gamescope' }).gameMode).toBe(true);
    expect(deps({ XDG_CURRENT_DESKTOP: 'KDE' }).gameMode).toBe(false);
    expect(deps({}).gameMode).toBe(false);
  });
});
