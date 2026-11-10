import { execFile, execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, expect, vi } from 'vitest';
import {
  inputReleaseWatcherCommands, inputReleaseWatcherScript, armSteamInputReleaseWatcher, type WatcherChild,
} from './input-release-watcher';
import { STEAM_FORCE_INPUT_RELEASE_URL } from './force-input';

type Spawn = (file: string, args: string[], opts: { detached: true; stdio: 'ignore' }) => WatcherChild;

function fakeChild() {
  const handlers = new Map<string, (arg: unknown) => void>();
  return {
    unref: vi.fn(),
    on: (e: 'error' | 'exit', cb: (arg: unknown) => void) => { handlers.set(e, cb); return undefined; },
    fire: (e: 'error' | 'exit', arg: unknown) => handlers.get(e)?.(arg),
  };
}

describe('inputReleaseWatcherScript', () => {
  it('waits for our pid to be gone with no time cap, then releases Steam Input', () => {
    const s = inputReleaseWatcherScript(4016)!;
    expect(s).toContain('while kill -0 4016 2>/dev/null; do sleep 0.25; done');
    // The release first, because it has to be quick; then Steam's keyboard, which would otherwise freeze the screen.
    expect(s).toContain(`steam -ifrunning "${STEAM_FORCE_INPUT_RELEASE_URL}"; exec steam -ifrunning "steam://close/keyboard"`);
    // It must never signal Loadkit itself — it only observes.
    expect(s).not.toContain('kill -KILL');
    expect(s).not.toContain('pkill');
  });

  it('refuses a nonsense pid rather than building a shell line around it', () => {
    expect(inputReleaseWatcherScript(0)).toBeNull();
    expect(inputReleaseWatcherScript(-1)).toBeNull();
    expect(inputReleaseWatcherScript(1.5)).toBeNull();
  });

  it('tries the pipe before the command when the home is safe to put in a shell line', () => {
    const s = inputReleaseWatcherScript(4016, '/home/deck')!;
    expect(s.indexOf('steam.pipe')).toBeGreaterThan(s.indexOf('done;'));
    expect(s.indexOf('steam.pipe')).toBeLessThan(s.indexOf('steam -ifrunning'));
    // systemd-run expands % and $ in what it is given, so neither can be in the script.
    expect(s).not.toMatch(/[%$]/);
  });

  it('leaves the pipe out when the home is missing or unsafe, and still uses the command', () => {
    for (const home of [undefined, '', "/home/o'brien", '/home/$(reboot)', '/home/a b', 'relative']) {
      const s = inputReleaseWatcherScript(4016, home)!;
      expect(s).not.toContain('steam.pipe');
      expect(s).toContain(`steam -ifrunning "${STEAM_FORCE_INPUT_RELEASE_URL}"`);
    }
  });
});

describe('inputReleaseWatcherScript in a real shell', () => {
  /** A pid that can't exist on Linux or macOS, so the wait ends at once. */
  const GONE = 2 ** 30;

  function world() {
    const home = mkdtempSync(join(tmpdir(), 'loadkit-watcher-'));
    mkdirSync(join(home, '.steam'));
    const called = join(home, 'called');
    writeFileSync(join(home, 'steam'), `#!/bin/sh\necho "$2" >> "${called}"\n`);
    chmodSync(join(home, 'steam'), 0o755);
    const run = () => new Promise<void>((resolve, reject) => {
      execFile('/bin/sh', ['-c', inputReleaseWatcherScript(GONE, home)!], {
        env: { PATH: `${home}:${process.env.PATH}` }, timeout: 5000,
      }, (err) => (err ? reject(err) : resolve()));
    });
    return { home, pipe: join(home, '.steam', 'steam.pipe'), called, run, done: () => rmSync(home, { recursive: true, force: true }) };
  }

  it('with no pipe, makes no file in its place and still releases through the command', async () => {
    const w = world();
    try {
      await w.run();
      expect(existsSync(w.pipe)).toBe(false);
      expect(readFileSync(w.called, 'utf8').trim().split('\n')).toEqual([STEAM_FORCE_INPUT_RELEASE_URL, 'steam://close/keyboard']);
    } finally { w.done(); }
  });

  it('with a pipe nobody reads (Steam is gone), does not hang', async () => {
    const w = world();
    try {
      execFileSync('mkfifo', [w.pipe]);
      await w.run();
      expect(readFileSync(w.called, 'utf8')).toContain(STEAM_FORCE_INPUT_RELEASE_URL);
    } finally { w.done(); }
  });

  it('hands Steam the release through the pipe, in the form Steam reads', async () => {
    const w = world();
    try {
      execFileSync('mkfifo', [w.pipe]);
      // Steam's side of the pipe: held open read-write, as a reader that never sees end of file.
      const seen = join(w.home, 'seen');
      const reader = execFile('/bin/sh', ['-c', `exec 3<>"${w.pipe}"; while read -r line <&3; do echo "$line" >> "${seen}"; done`]);
      try {
        await new Promise((r) => setTimeout(r, 100));
        await w.run();
        await new Promise((r) => setTimeout(r, 100));
      } finally { reader.kill(); }
      const lines = readFileSync(seen, 'utf8').trim().split('\n');
      const steam = `'${w.home}/.steam/root/ubuntu12_32/steam' '-ifrunning'`;
      expect(lines[0]).toBe(`${steam} '${STEAM_FORCE_INPUT_RELEASE_URL}'`);
      expect(lines).toContain(`${steam} 'steam://close/keyboard'`);
    } finally { w.done(); }
  });
});

describe('inputReleaseWatcherCommands', () => {
  it('prefers a transient user service carrying our environment, detached shell as fallback', () => {
    const c = inputReleaseWatcherCommands(4016, '1788899999', ['--setenv=HOME=/home/deck'])!;
    expect(c.primary.file).toBe('systemd-run');
    expect(c.primary.args.slice(0, 5)).toEqual([
      '--user', '--collect', '--quiet', '--unit=loadkit-input-release-1788899999', '--setenv=HOME=/home/deck',
    ]);
    expect(c.primary.args.at(-3)).toBe('/bin/sh');
    expect(c.fallback.file).toBe('sh');
    expect(c.fallback.args[0]).toBe('-c');
  });

  it('strips anything odd from the unit suffix', () => {
    const c = inputReleaseWatcherCommands(1, 'a;rm -rf /')!;
    expect(c.primary.args[3]).toBe('--unit=loadkit-input-release-arm-rf');
  });
});

describe('armSteamInputReleaseWatcher', () => {
  const deps = (spawn: Spawn, log = vi.fn()) => ({
    spawn, pid: 4016, now: () => 1788899999, env: { HOME: '/home/deck', SteamAppId: '3219050300' }, log,
  });

  it('starts the systemd watcher detached, unref\'d and with the forwarded env', () => {
    const child = fakeChild();
    const spawn = vi.fn<Spawn>(() => child);
    expect(armSteamInputReleaseWatcher(deps(spawn))).toBe(true);
    child.fire('exit', 0);
    expect(spawn).toHaveBeenCalledTimes(1);
    const [file, args, opts] = spawn.mock.calls[0]!;
    expect(file).toBe('systemd-run');
    expect(args).toContain('--setenv=HOME=/home/deck');
    expect(args).toContain('--setenv=SteamAppId=3219050300');
    expect(opts).toEqual({ detached: true, stdio: 'ignore' });
    expect(child.unref).toHaveBeenCalled();
  });

  it('falls back to a detached shell when systemd-run cannot start', () => {
    const primary = fakeChild();
    const fallback = fakeChild();
    const spawn = vi.fn<Spawn>().mockReturnValueOnce(primary).mockReturnValueOnce(fallback);
    expect(armSteamInputReleaseWatcher(deps(spawn))).toBe(true);
    primary.fire('error', new Error('ENOENT'));
    expect(spawn).toHaveBeenCalledTimes(2);
    expect(spawn.mock.calls[1]![0]).toBe('sh');
    expect(fallback.unref).toHaveBeenCalled();
  });

  it('falls back when systemd-run exits non-zero (no user manager)', () => {
    const primary = fakeChild();
    const spawn = vi.fn<Spawn>().mockReturnValueOnce(primary).mockReturnValueOnce(fakeChild());
    armSteamInputReleaseWatcher(deps(spawn));
    primary.fire('exit', 1);
    expect(spawn.mock.calls[1]![0]).toBe('sh');
  });

  it('never throws, even when every spawn throws', () => {
    const spawn = vi.fn<Spawn>(() => { throw new Error('boom'); });
    expect(armSteamInputReleaseWatcher(deps(spawn))).toBe(false);
  });
});
