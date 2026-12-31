import { describe, it, expect, afterEach, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execProblem, parseManifest } from './pushed-games';
import { realPushedGames } from './pushed-games.test-utils';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

function mk(over: Parameters<typeof realPushedGames>[1] = {}) {
  const root = mkdtempSync(join(tmpdir(), 'lk-games-'));
  dirs.push(root);
  const dir = join(root, 'games');
  const games = realPushedGames(dir, over);
  const put = (game: string, track: string, build: string, script = 'echo hi', manifest: object = {}) => {
    const d = join(dir, game, track, build);
    mkdirSync(join(d, 'files'), { recursive: true });
    writeFileSync(join(d, 'files', 'run.sh'), `#!/bin/sh\n${script}\n`);
    writeFileSync(join(d, 'loadkit-game.json'), JSON.stringify({ format: 1, name: 'My Game', exec: 'run.sh', ...manifest }));
    return d;
  };
  return { dir, games, put };
}
const T = (n: number) => `20261230-10000${n}`;

describe('manifest', () => {
  it('refuses anything that could start a file outside the build', () => {
    const m = (o: object) => parseManifest(JSON.stringify({ format: 1, name: 'G', exec: 'g', ...o }));
    expect(m({})).toEqual({ name: 'G', exec: 'g', args: [] });
    for (const exec of ['/bin/sh', '../g', 'a/../../g', 'a\\..\\g', '', 5]) expect(typeof m({ exec })).toBe('string');
    expect(typeof m({ args: 'rm' })).toBe('string');
    expect(typeof m({ name: ' ' })).toBe('string');
    expect(typeof m({ format: 2 })).toBe('string');
    expect(typeof parseManifest('{')).toBe('string');
  });
  it('says plainly that a Windows build cannot run yet', () => {
    expect(execProblem(Buffer.from('MZ\0\0'))).toContain('Windows build');
    expect(execProblem(Buffer.from([0x7f, 0x45, 0x4c, 0x46]))).toBeNull();
    expect(execProblem(Buffer.from('text'))).toContain("isn't a Linux program");
  });
});

describe('pushed games', () => {
  it('shows one library entry per game, on the track last pushed to until one is chosen', () => {
    const { games, put, dir } = mk();
    put('mine', 'dev', T(1));
    put('mine', 'beta', T(2));
    games.scan();
    expect(games.installed()).toEqual([{ appId: 'pushed:mine', name: 'My Game (beta)', installDir: join(dir, 'mine', 'beta', T(2), 'files'), store: 'manual' }]);
    expect(games.follow('mine', 'dev')).toEqual({ ok: true });
    put('mine', 'beta', T(3));
    games.scan();
    expect(games.installed()[0]!.name).toBe('My Game (dev)');
    expect(games.follow('mine', 'nope').ok).toBe(false);
    // The chosen track is gone: fall back rather than lose the game.
    rmSync(join(dir, 'mine', 'dev'), { recursive: true });
    games.scan();
    expect(games.installed()[0]!.name).toBe('My Game (beta)');
  });

  it('keeps the newest three builds of a track, and a broken push never replaces a good one', () => {
    const { games, put, dir } = mk();
    for (const n of [1, 2, 3, 4]) put('mine', 'dev', T(n));
    put('mine', 'dev', T(5), '', { exec: 'missing' });
    games.scan();
    expect(readdirSync(join(dir, 'mine', 'dev')).sort()).toEqual([T(2), T(3), T(4), T(5)]);
    expect(games.installed()[0]!.installDir).toContain(T(4));
    expect(games.list()[0]!.tracks[0]!.builds[0]).toMatchObject({ build: T(5), valid: false, problem: "Couldn't find missing in the build." });
  });

  it('ignores uploads in progress, odd names and links, and deletes none of them', () => {
    const { games, put, dir } = mk();
    put('mine', 'dev', `.uploading-${T(1)}`);
    put('Bad Name', 'dev', T(1));
    put('real', 'dev', T(1));
    symlinkSync(join(dir, 'real'), join(dir, 'linked'));
    games.scan();
    expect(games.list().map(g => g.id)).toEqual(['real']);
    expect(existsSync(join(dir, 'mine', 'dev', `.uploading-${T(1)}`))).toBe(true);
  });

  it('refuses a program that is a link out of the build', () => {
    const { games, put } = mk();
    const d = put('mine', 'dev', T(1), '', { exec: 'sh' });
    symlinkSync('/bin/sh', join(d, 'files', 'sh'));
    games.scan();
    expect(games.installed()).toEqual([]);
    expect(games.list()[0]!.tracks[0]!.builds[0]!.valid).toBe(false);
  });

  it('plays a build, keeps what it printed and how it ended', async () => {
    const onChanged = vi.fn();
    const { games, put } = mk({ onChanged });
    put('mine', 'dev', T(1), 'echo "arg $1"; echo oops >&2; exit 3', { args: ['a b'] });
    expect(await games.play('mine')).toEqual({ ok: true, track: 'dev', build: T(1) });
    await vi.waitFor(() => expect(games.list()[0]!.lastRun).toMatchObject({ build: T(1), code: 3 }));
    expect(games.runLog('mine')).toMatchObject({ ok: true, text: 'arg a b\noops\n' });
    expect(onChanged).toHaveBeenCalled();
    expect((await games.play('nope')).ok).toBe(false);
    expect(games.runLog('nope').ok).toBe(false);
  });

  it('plays another track on request without changing the one followed', async () => {
    const { games, put } = mk();
    put('mine', 'beta', T(1));
    put('mine', 'dev', T(2));
    expect(await games.play('mine', 'beta')).toMatchObject({ track: 'beta' });
    expect(games.list()[0]!.track).toBe('dev');
    expect((await games.play('mine', '../x')).ok).toBe(false);
  });

  it('a running game is not started twice, removed or pruned, and stops with its children', async () => {
    const { games, put, dir } = mk();
    put('mine', 'dev', T(1), 'sleep 60 & echo $!; wait');
    const [a, b] = await Promise.all([games.play('mine'), games.play('mine')]);
    expect([a.ok, b.ok]).toEqual([true, false]);
    for (const n of [2, 3, 4, 5]) put('mine', 'dev', T(n));
    games.scan();
    expect(existsSync(join(dir, 'mine', 'dev', T(1)))).toBe(true);
    expect(games.remove('mine')).toEqual({ ok: false, error: 'Close the game first.' });
    let child = 0;
    await vi.waitFor(() => { const l = games.runLog('mine'); child = l.ok ? Number(l.text) : 0; expect(child).toBeGreaterThan(0); });
    expect(await games.stop('mine')).toEqual({ ok: true });
    expect(games.list()[0]!.running).toBeUndefined();
    // Gone, or a zombie where nothing reaps orphans (a container without an init).
    await vi.waitFor(() => expect(spawnSync('ps', ['-o', 'stat=', '-p', String(child)], { encoding: 'utf8' }).stdout.trim()).toMatch(/^(Z.*)?$/));
    expect((await games.stop('mine')).ok).toBe(false);
    expect(games.remove('mine')).toEqual({ ok: true });
    expect(existsSync(join(dir, 'mine'))).toBe(false);
  });

  it('ends a game that ignores the request to close', async () => {
    const { games, put } = mk({ killAfterMs: 200 });
    put('mine', 'dev', T(1), "trap '' TERM; echo ready; while :; do sleep 0.1; done");
    await games.play('mine');
    await vi.waitFor(() => expect(games.runLog('mine')).toMatchObject({ text: 'ready\n' }));
    expect(await games.stop('mine')).toEqual({ ok: true });
    expect(games.list()[0]!.lastRun?.signal).toBe('SIGKILL');
  });

  it('ends a game that ignores the request when a wrapper script started it and has already gone', async () => {
    const { games, put } = mk({ killAfterMs: 600 });
    put('mine', 'dev', T(1), `sh -c 'trap "" TERM; echo $$; while :; do sleep 0.1; done' &\nwait`);
    await games.play('mine');
    let child = 0;
    await vi.waitFor(() => { const l = games.runLog('mine'); child = l.ok ? Number(l.text) : 0; expect(child).toBeGreaterThan(0); });
    const stopping = games.stop('mine');
    await new Promise(r => setTimeout(r, 300));
    // The script is gone, the game is not: still running, so not removable and not started twice.
    expect(games.list()[0]!.running).toBeDefined();
    expect((await games.play('mine')).ok).toBe(false);
    expect(await stopping).toEqual({ ok: true });
    expect(spawnSync('ps', ['-o', 'stat=', '-p', String(child)], { encoding: 'utf8' }).stdout.trim()).toMatch(/^(Z.*)?$/);
  });

  it('plays exactly the build asked for, or says why not', async () => {
    const { games, put } = mk();
    put('mine', 'dev', T(1));
    put('mine', 'dev', T(2), '', { exec: 'missing' });
    expect(await games.play('mine', 'dev', T(2))).toEqual({ ok: false, error: "Couldn't find missing in the build." });
    expect(await games.play('mine', 'dev', T(3))).toEqual({ ok: false, error: 'That build is not on this device.' });
    expect(await games.play('mine', 'dev', T(1))).toMatchObject({ ok: true, build: T(1) });
  });

  it.skipIf(process.platform !== 'linux')('a restarted Loadkit picks up a game that is still running, before it prunes', async () => {
    const { games, put, dir } = mk();
    put('mine', 'dev', T(1), 'sleep 60 & wait');
    await games.play('mine');
    for (const n of [2, 3, 4]) put('mine', 'dev', T(n));
    const restarted = realPushedGames(dir);
    restarted.scan();
    expect(existsSync(join(dir, 'mine', 'dev', T(1)))).toBe(true);
    expect(restarted.list()[0]!.running).toEqual({ track: 'dev', build: T(1), startedAt: 1000 });
    expect((await restarted.play('mine')).ok).toBe(false);
    expect(await restarted.stop('mine')).toEqual({ ok: true });
    expect(restarted.list()[0]!.running).toBeUndefined();
  });

  it.skipIf(process.platform !== 'linux')('a restarted Loadkit does not take a detached helper for the game', async () => {
    const { games, put, dir } = mk();
    put('mine', 'dev', T(1), 'setsid sh -c \'echo $$; exec sleep 60\' &\nsleep 0.3');
    await games.play('mine');
    let helper = 0;
    await vi.waitFor(() => { const l = games.runLog('mine'); helper = l.ok ? Number(l.text) : 0; expect(helper).toBeGreaterThan(0); });
    try {
      await vi.waitFor(() => expect(games.list()[0]!.running).toBeUndefined(), 3000);
      const restarted = realPushedGames(dir);
      restarted.scan();
      expect(restarted.list()[0]!.running).toBeUndefined();
      await restarted.stopAll();
      expect(() => process.kill(helper, 0)).not.toThrow();
    } finally { process.kill(helper, 'SIGKILL'); }
  });

  it('turning the tool off closes what is running', async () => {
    const { games, put } = mk();
    put('mine', 'dev', T(1), 'sleep 60');
    await games.play('mine');
    games.clear();
    await games.stopAll();
    games.scan();
    expect(games.list()[0]!.running).toBeUndefined();
  });

  it('leaves the library when the tool goes off, and only announces real changes', () => {
    const onLibraryChanged = vi.fn();
    const { games, put } = mk({ onLibraryChanged });
    put('mine', 'dev', T(1));
    games.scan();
    games.scan();
    expect(onLibraryChanged).toHaveBeenCalledTimes(1);
    games.clear();
    expect(games.installed()).toEqual([]);
    expect(onLibraryChanged).toHaveBeenCalledTimes(2);
  });
});
