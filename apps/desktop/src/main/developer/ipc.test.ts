import { describe, it, expect, vi } from 'vitest';
import type { IpcMain } from 'electron';
import type { PlatformInfo } from '../../shared/types';
import { registerDeveloperIpc } from './ipc';
import { createDeveloperService } from './service';
import { createDeveloperStore } from './store';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const platform = (os: PlatformInfo['os']): PlatformInfo => ({
  os, nodePlatform: os === 'linux' ? 'linux' : 'darwin', isSteamDeck: false, isGameMode: false,
  deviceClass: 'generic-desktop', screen: { width: 1920, height: 1080 },
});

function setup(os: PlatformInfo['os']) {
  const handlers = new Map<string, (...a: never[]) => unknown>();
  const ipc: Pick<IpcMain, 'handle'> = { handle: (c, h) => { handlers.set(c, h as (...a: never[]) => unknown); } };
  const store = createDeveloperStore(mkdtempSync(join(tmpdir(), 'loadkit-dev-ipc-')));
  const p = platform(os);
  const service = createDeveloperService({ platform: p, store, user: 'deck', now: () => 1000 });
  registerDeveloperIpc(ipc, { service, platform: p });
  const call = (c: string) => (handlers.get(c) as () => unknown)();
  return { call, handlers, store, service };
}

describe('developer ipc', () => {
  it('registers the three channels', () => {
    const { handlers } = setup('linux');
    expect([...handlers.keys()].sort()).toEqual([
      'loadkit:developer:getStatus', 'loadkit:developer:hide', 'loadkit:developer:unlock']);
  });

  it('non-Linux reports unavailable and unlock is a no-op', async () => {
    const { call, store } = setup('macos');
    await call('loadkit:developer:unlock');
    expect(store.read().unlocked).toBe(false);
    const s = await call('loadkit:developer:getStatus') as { available: boolean; unlocked: boolean; unavailableReason?: string };
    expect(s.available).toBe(false);
    expect(s.unlocked).toBe(false);
    expect(s.unavailableReason).toBeTruthy();
  });

  it('Linux unlock persists and hide clears it', async () => {
    const { call, store } = setup('linux');
    await call('loadkit:developer:unlock');
    expect(store.read().unlocked).toBe(true);
    expect(((await call('loadkit:developer:getStatus')) as { available: boolean; unlocked: boolean })).toMatchObject({ available: true, unlocked: true });
    await call('loadkit:developer:hide');
    expect(store.read().unlocked).toBe(false);
  });

  it('service notifies listeners on unlock and hide, and unsubscribes', async () => {
    const { service } = setup('linux');
    const seen = vi.fn();
    const off = service.onChanged(seen);
    await service.unlock();
    await service.hide();
    expect(seen).toHaveBeenCalledTimes(2);
    expect(seen.mock.calls[0]![0].unlocked).toBe(true);
    off();
    await service.unlock();
    expect(seen).toHaveBeenCalledTimes(2);
  });
});
