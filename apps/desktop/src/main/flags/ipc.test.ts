import { describe, expect, it, vi } from 'vitest';
import type { FlagName } from '../../shared/flags';
import { gatedHandle, registerFlagIpc, type IpcMainLike } from './ipc';

/** Records what was registered, so a test can assert on ABSENCE - which is the whole point. */
function fakeIpc() {
  const channels: string[] = [];
  const handlers = new Map<string, (...a: any[]) => unknown>();
  const ipc: IpcMainLike = {
    handle(channel, handler) { channels.push(channel); handlers.set(channel, handler); },
  };
  return { ipc, channels, handlers };
}

const FLAGS_ON: Record<FlagName, boolean> = { minecraftTiles: true };
const FLAGS_OFF: Record<FlagName, boolean> = { minecraftTiles: false };

describe('gatedHandle', () => {
  it('registers the channel when the flag is on', () => {
    const { ipc, channels } = fakeIpc();
    gatedHandle(ipc, FLAGS_ON, 'minecraftTiles', 'loadkit:mc:list', () => []);
    expect(channels).toContain('loadkit:mc:list');
  });

  // The load-bearing assertion. Hidden must mean unreachable: with the flag off there is no
  // handler to invoke, not merely no button to press.
  it('does NOT register the channel when the flag is off', () => {
    const { ipc, channels } = fakeIpc();
    gatedHandle(ipc, FLAGS_OFF, 'minecraftTiles', 'loadkit:mc:list', () => []);
    expect(channels).toEqual([]);
  });
});

describe('registerFlagIpc', () => {
  // These two channels are the mechanism for changing the opt-in. Gating them on a flag would
  // let a user turn beta off and then be unable to turn it back on.
  it('always registers both flag channels, even with every flag off', () => {
    const { ipc, channels } = fakeIpc();
    registerFlagIpc(ipc, { getFlags: () => FLAGS_OFF, getBetaOptIn: () => false, setBeta: () => {} });
    expect([...channels].sort()).toEqual(['loadkit:flags:get', 'loadkit:flags:setBeta']);
  });

  it('returns the resolved map from the get channel', () => {
    const { ipc, handlers } = fakeIpc();
    registerFlagIpc(ipc, { getFlags: () => FLAGS_ON, getBetaOptIn: () => false, setBeta: () => {} });
    expect(handlers.get('loadkit:flags:get')!()).toEqual({ flags: FLAGS_ON, betaOptIn: false });
  });

  // The opt-in rides ALONGSIDE the flags: no declared flag is beta-stage, so a bare FlagMap
  // leaves Settings with nothing to render its switch from and it draws "off" for a user who
  // opted in - a state they were never in.
  it('reports the opt-in alongside the flags', () => {
    const { ipc, handlers } = fakeIpc();
    registerFlagIpc(ipc, { getFlags: () => FLAGS_OFF, getBetaOptIn: () => true, setBeta: () => {} });
    expect(handlers.get('loadkit:flags:get')!()).toEqual({ flags: FLAGS_OFF, betaOptIn: true });
  });

  it('persists the opt-in and reports success', () => {
    const { ipc, handlers } = fakeIpc();
    const setBeta = vi.fn();
    registerFlagIpc(ipc, { getFlags: () => FLAGS_OFF, getBetaOptIn: () => false, setBeta });
    expect(handlers.get('loadkit:flags:setBeta')!({}, true)).toEqual({ ok: true });
    expect(setBeta).toHaveBeenCalledWith(true);
  });

  // A failed write must reach the UI as a failure, not resolve as success or reject into an
  // unhandled IPC error the renderer cannot render.
  it('reports a write failure as ok:false with the message', () => {
    const { ipc, handlers } = fakeIpc();
    registerFlagIpc(ipc, {
      getFlags: () => FLAGS_OFF,
      getBetaOptIn: () => false,
      setBeta: () => { throw new Error('EROFS'); },
    });
    expect(handlers.get('loadkit:flags:setBeta')!({}, true))
      .toEqual({ ok: false, error: 'EROFS' });
  });
});
