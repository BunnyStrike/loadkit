import { describe, it, expect, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { createRunBuild } from './run-build';

function mk(over: { chmodThrows?: boolean; spawnThrows?: boolean } = {}) {
  const child = Object.assign(new EventEmitter(), { unref: vi.fn() });
  const calls: string[] = [];
  const spawn = vi.fn((file: string, args: string[], env: Record<string, string | undefined>) => {
    calls.push('spawn');
    if (over.spawnThrows) throw new Error('ENOENT');
    void file; void args; void env;
    return child;
  });
  const deps = {
    chmod: vi.fn(() => { if (over.chmodThrows) throw new Error('EPERM'); }),
    spawn,
    env: { HOME: '/home/deck', APPIMAGE: '/opt/old.AppImage', APPDIR: '/tmp/.mount', ARGV0: 'x', OWD: '/', LOADKIT_DEV_MODE: undefined },
    releaseLock: vi.fn(() => calls.push('release')),
    retakeLock: vi.fn(() => calls.push('retake')),
    quit: vi.fn(() => calls.push('quit')),
    log: vi.fn(),
  };
  return { run: createRunBuild(deps), deps, child, calls };
}

describe('run a pushed build', () => {
  it('releases the lock, starts it with developer mode and a clean AppImage env, then quits', async () => {
    const { run, deps, child, calls } = mk();
    const p = run('/data/inbox/builds/new.AppImage');
    child.emit('spawn');
    expect(await p).toEqual({ ok: true });
    expect(deps.chmod).toHaveBeenCalledWith('/data/inbox/builds/new.AppImage', 0o700);
    const [file, args, env] = deps.spawn.mock.calls[0]!;
    expect(file).toBe('/data/inbox/builds/new.AppImage');
    expect(args).toEqual(['--dev-mode']);
    expect(env).toEqual({ HOME: '/home/deck', LOADKIT_DEV_MODE: '1' });
    expect(child.unref).toHaveBeenCalled();
    expect(calls).toEqual(['release', 'spawn', 'quit']);
  });

  it('takes the lock back and stays open when the build fails to start', async () => {
    const { run, deps, child } = mk();
    const p = run('/x.AppImage');
    child.emit('error', new Error('EACCES'));
    expect(await p).toEqual({ ok: false, error: "Couldn't start the build." });
    expect(deps.retakeLock).toHaveBeenCalled();
    expect(deps.quit).not.toHaveBeenCalled();
  });

  it('never spawns when chmod fails, and recovers when spawn throws', async () => {
    const a = mk({ chmodThrows: true });
    expect(await a.run('/x')).toEqual({ ok: false, error: "Couldn't make the build runnable." });
    expect(a.deps.spawn).not.toHaveBeenCalled();
    expect(a.deps.releaseLock).not.toHaveBeenCalled();
    const b = mk({ spawnThrows: true });
    expect((await b.run('/x')).ok).toBe(false);
    expect(b.calls).toEqual(['release', 'spawn', 'retake']);
  });
});
