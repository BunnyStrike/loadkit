import { describe, it, expect, vi } from 'vitest';
import { gameLaunchSpec, launchGame, launchManualGame } from './game-launch';
import type { ManualGame } from '../../shared/types';

describe('gameLaunchSpec', () => {
  it('steam → steam://rungameid/<appId>', () => {
    expect(gameLaunchSpec({ store: 'steam', appId: '620' })).toEqual({ ok: true, url: 'steam://rungameid/620' });
  });
  it('epic → heroic deep link with legendary runner', () => {
    expect(gameLaunchSpec({ store: 'epic', appId: 'Fortnite' })).toEqual({ ok: true, url: 'heroic://launch?appName=Fortnite&runner=legendary' });
  });
  it('epic appName is URL-encoded', () => {
    const r = gameLaunchSpec({ store: 'epic', appId: 'a b&c' });
    expect(r).toEqual({ ok: true, url: 'heroic://launch?appName=a%20b%26c&runner=legendary' });
  });
  it('a mod is never launched as a game, whatever its id looks like', async () => {
    expect(gameLaunchSpec({ store: 'mod', appId: 'they-hunger' })).toEqual({ ok: false, reason: 'unsupported-store' });
    expect(gameLaunchSpec({ store: 'mod', appId: '70' })).toEqual({ ok: false, reason: 'unsupported-store' }); // not Half-Life's id either
    const openExternal = vi.fn();
    expect(await launchGame({ store: 'mod', appId: '70' }, openExternal)).toEqual({ ok: false, reason: 'unsupported-store' });
    expect(openExternal).not.toHaveBeenCalled();
  });
  it('unknown store → coded unsupported, never throws', () => {
    expect(gameLaunchSpec({ store: 'gog' as never, appId: 'x' })).toEqual({ ok: false, reason: 'unsupported-store' });
  });
});

// Covers the loadkit:launchGame IPC handler's actual logic (index.ts just wires it to
// shell.openExternal) — an injected openExternal stands in for shell.openExternal, which is
// not loadable in a plain vitest process (same reasoning as art/protocol.test.ts's electron
// mock).
describe('launchGame', () => {
  it('openExternal resolves → ok:true, and is called with the store-specific URL', async () => {
    const openExternal = vi.fn().mockResolvedValue(undefined);
    const result = await launchGame({ store: 'steam', appId: '620' }, openExternal);
    expect(result).toEqual({ ok: true });
    expect(openExternal).toHaveBeenCalledWith('steam://rungameid/620');
  });

  it('openExternal rejects → ok:false, reason:open-failed', async () => {
    const openExternal = vi.fn().mockRejectedValue(new Error('no handler registered'));
    const result = await launchGame({ store: 'epic', appId: 'Fortnite' }, openExternal);
    expect(result).toEqual({ ok: false, reason: 'open-failed' });
  });

  it('unsupported store → ok:false, reason:unsupported-store, and openExternal is never called', async () => {
    const openExternal = vi.fn();
    const result = await launchGame({ store: 'gog' as never, appId: 'x' }, openExternal);
    expect(result).toEqual({ ok: false, reason: 'unsupported-store' });
    expect(openExternal).not.toHaveBeenCalled();
  });
});

// A manual game is a direct executable, not a protocol URL, so it needs a real spawn — but
// still the same no-shell, fire-and-forget primitive runAppImage uses (installer/appimage.ts):
// detached + stdio:'ignore' + unref, no `shell: true` (that's the injection-safe part: args are
// never interpolated into a shell string).
describe('launchManualGame', () => {
  const game: ManualGame = { id: 'abc123', name: 'My Game', exec: '/home/user/games/mygame', args: ['--fullscreen'] };

  it('found + exists on disk → spawns detached/ignore with no shell, returns ok:true', () => {
    const child = { on: vi.fn(), unref: vi.fn() };
    const spawn = vi.fn().mockReturnValue(child);
    const result = launchManualGame('abc123', {
      readManualGames: () => [game],
      exists: () => true,
      spawn,
    });
    expect(result).toEqual({ ok: true });
    expect(spawn).toHaveBeenCalledWith('/home/user/games/mygame', ['--fullscreen'], { detached: true, stdio: 'ignore' });
    const opts = spawn.mock.calls[0][2] as Record<string, unknown>;
    expect(opts).not.toHaveProperty('shell');
    expect(child.unref).toHaveBeenCalled();
    expect(child.on).toHaveBeenCalledWith('error', expect.any(Function));
  });

  it('found, no args → spawns with an empty args array', () => {
    const child = { on: vi.fn(), unref: vi.fn() };
    const spawn = vi.fn().mockReturnValue(child);
    const noArgsGame: ManualGame = { id: 'noargs', name: 'No Args', exec: '/bin/noargs' };
    launchManualGame('noargs', { readManualGames: () => [noArgsGame], exists: () => true, spawn });
    expect(spawn).toHaveBeenCalledWith('/bin/noargs', [], { detached: true, stdio: 'ignore' });
  });

  it('unknown id → ok:false, reason:not-found, spawn never called', () => {
    const spawn = vi.fn();
    const result = launchManualGame('missing-id', { readManualGames: () => [game], exists: () => true, spawn });
    expect(result).toEqual({ ok: false, reason: 'not-found' });
    expect(spawn).not.toHaveBeenCalled();
  });

  it('exec missing on disk → ok:false, reason:missing-executable, spawn never called', () => {
    const spawn = vi.fn();
    const result = launchManualGame('abc123', { readManualGames: () => [game], exists: () => false, spawn });
    expect(result).toEqual({ ok: false, reason: 'missing-executable' });
    expect(spawn).not.toHaveBeenCalled();
  });

  it('a spawn whose child emits an error does not throw out of launchManualGame', () => {
    const handlers: Record<string, (err: unknown) => void> = {};
    const child = {
      on: vi.fn((event: string, cb: (err: unknown) => void) => {
        handlers[event] = cb;
        return child;
      }),
      unref: vi.fn(),
    };
    const spawn = vi.fn().mockReturnValue(child);
    const result = launchManualGame('abc123', { readManualGames: () => [game], exists: () => true, spawn });
    expect(result).toEqual({ ok: true });
    // Simulate the OS reporting the spawn failed (e.g. ENOENT race) after the fact — the error
    // handler must not throw when invoked.
    expect(() => handlers.error(new Error('ENOENT'))).not.toThrow();
  });
});
