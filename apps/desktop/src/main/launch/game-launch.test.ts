import { describe, it, expect, vi } from 'vitest';
import { gameLaunchSpec, launchGame } from './game-launch';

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
