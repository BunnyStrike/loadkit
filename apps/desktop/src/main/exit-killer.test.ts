import { describe, it, expect, vi } from 'vitest';
import {
  EXIT_KILL_AFTER_S, exitKillerCommands, exitKillerScript, spawnExitKiller, type KillerChild,
} from './exit-killer';

type Spawn = (file: string, args: string[], opts: { detached: true; stdio: 'ignore' }) => KillerChild;

function fakeChild() {
  const handlers = new Map<string, (arg: unknown) => void>();
  return {
    unref: vi.fn(),
    on: (e: 'error' | 'exit', cb: (arg: unknown) => void) => { handlers.set(e, cb); return undefined; },
    fire: (e: 'error' | 'exit', arg: unknown) => handlers.get(e)?.(arg),
  };
}

describe('exitKillerScript', () => {
  it('polls our pid with a signal-0 existence check and SIGKILLs only if still alive', () => {
    const s = exitKillerScript(4016, 6)!;
    expect(s).toContain('while kill -0 4016 2>/dev/null && [ $i -lt 6 ]');
    expect(s).toContain('if kill -0 4016 2>/dev/null; then kill -KILL 4016');
    // Never a pattern kill — that would take unrelated processes with it.
    expect(s).not.toContain('pkill');
  });

  // 0.1.37 on hardware: a clean quit took ~5 s and ALL of it was this countdown — the graceful
  // path never fires in Game Mode. Non-zero so a desktop quit can still win the race; small so the
  // black screen is brief.
  it('leaves a graceful exit room to win without a long black screen', () => {
    expect(EXIT_KILL_AFTER_S).toBeGreaterThanOrEqual(2);
    expect(EXIT_KILL_AFTER_S).toBeLessThanOrEqual(8);
  });

  it('refuses a nonsense pid rather than building a shell line around it', () => {
    expect(exitKillerScript(0)).toBeNull();
    expect(exitKillerScript(-1)).toBeNull();
    expect(exitKillerScript(1.5)).toBeNull();
  });
});

describe('exitKillerCommands', () => {
  it('prefers a transient user service (outside the Steam launch tree), detached shell as fallback', () => {
    const c = exitKillerCommands(4016, '1788899999')!;
    expect(c.primary.file).toBe('systemd-run');
    expect(c.primary.args.slice(0, 4)).toEqual(['--user', '--collect', '--quiet', '--unit=loadkit-exit-1788899999']);
    expect(c.primary.args.at(-3)).toBe('/bin/sh');
    expect(c.fallback.file).toBe('sh');
    expect(c.fallback.args[0]).toBe('-c');
  });

  it('strips anything odd from the unit suffix', () => {
    const c = exitKillerCommands(1, 'a;rm -rf /')!;
    expect(c.primary.args[3]).toBe('--unit=loadkit-exit-arm-rf');
  });
});

describe('spawnExitKiller', () => {
  const deps = (spawn: Spawn, log = vi.fn()) => ({ spawn, pid: 4016, now: () => 1788899999, log });

  it('starts the systemd watcher detached and unref\'d, and does not start the fallback when it exits 0', () => {
    const child = fakeChild();
    const spawn = vi.fn<Spawn>(() => child);
    const log = vi.fn();
    expect(spawnExitKiller(deps(spawn, log))).toBe(true);
    expect(spawn).toHaveBeenCalledTimes(1);
    expect(spawn.mock.calls[0][0]).toBe('systemd-run');
    expect(spawn.mock.calls[0][2]).toEqual({ detached: true, stdio: 'ignore' });
    expect(child.unref).toHaveBeenCalledTimes(1);
    child.fire('exit', 0);
    expect(spawn).toHaveBeenCalledTimes(1);
    expect(log.mock.calls.join(' ')).toMatch(/outside the process/);
  });

  it('falls back to a detached shell when systemd-run exits non-zero, exactly once', () => {
    const child = fakeChild();
    const fallback = fakeChild();
    const spawn = vi.fn((file: string) => (file === 'systemd-run' ? child : fallback));
    expect(spawnExitKiller(deps(spawn))).toBe(true);
    child.fire('error', new Error('ENOENT'));
    child.fire('exit', 1); // Node emits both for a failed spawn; the fallback must not run twice
    expect(spawn).toHaveBeenCalledTimes(2);
    expect(spawn.mock.calls[1][0]).toBe('sh');
  });

  it('never throws: when both ways fail it reports false and the quit proceeds', () => {
    const spawn = vi.fn(() => { throw new Error('EACCES'); });
    expect(spawnExitKiller(deps(spawn))).toBe(false);
  });
});
