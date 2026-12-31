import { describe, it, expect, vi } from 'vitest';
import type { IpcMain } from 'electron';
import type { PlatformInfo } from '../../shared/types';
import { registerDeveloperIpc } from './ipc';
import { createDeveloperService } from './service';
import { createDeveloperStore } from './store';
import type { SshServer } from './ssh-server';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

function fakeSsh(over: Partial<{ reason: string | null; on: boolean }> = {}) {
  const listeners = new Set<() => void>();
  let on = over.on ?? false;
  const ssh = {
    unavailableReason: () => over.reason ?? null,
    state: () => ({ on, user: 'deck', port: 2222 as const }),
    onChanged: (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; },
    start: vi.fn(async () => { on = true; listeners.forEach(l => l()); return { ok: true as const }; }),
    extend: vi.fn(async () => ({ ok: true as const })),
    stop: vi.fn(async () => { on = false; listeners.forEach(l => l()); }),
    adoptOrCleanup: vi.fn(async () => undefined),
    armGuard: vi.fn(async () => true),
    disarmGuard: vi.fn(async () => undefined),
  };
  return ssh as typeof ssh & SshServer;
}

const noKeys = { list: () => [], add: vi.fn(), remove: vi.fn(), unsafeDirs: () => [] as string[] };
const platform = (os: PlatformInfo['os']): PlatformInfo => ({
  os, nodePlatform: os === 'linux' ? 'linux' : 'darwin', isSteamDeck: false, isGameMode: false,
  deviceClass: 'generic-desktop', screen: { width: 1920, height: 1080 },
});

function setup(os: PlatformInfo['os'], ssh = fakeSsh(), clearLogs?: () => void, extra: Partial<Parameters<typeof createDeveloperService>[0]> = {}) {
  const handlers = new Map<string, (...a: never[]) => unknown>();
  const ipc: Pick<IpcMain, 'handle'> = { handle: (c, h) => { handlers.set(c, h as (...a: never[]) => unknown); } };
  const store = createDeveloperStore(mkdtempSync(join(tmpdir(), 'loadkit-dev-ipc-')));
  const p = platform(os);
  const service = createDeveloperService({
    platform: p, store, ssh, user: 'deck', now: () => 1000, clearLogs,
    keys: noKeys as never, existingKeys: () => [], address: () => null, firewall: async () => ({ blocked: false }),
    createPairing: () => ({ open: vi.fn(), close: vi.fn(), isOpen: () => false }),
    ...extra,
  });
  registerDeveloperIpc(ipc, { service, platform: p });
  const call = (c: string, ...a: unknown[]) => (handlers.get(c) as (...x: unknown[]) => unknown)({}, ...a);
  return { call, handlers, store, service, ssh };
}

describe('developer ipc', () => {
  it('registers the channels', () => {
    const { handlers } = setup('linux');
    expect([...handlers.keys()].sort()).toEqual([
      'loadkit:developer:addExistingKey', 'loadkit:developer:clearLogs', 'loadkit:developer:confirmPairedKey', 'loadkit:developer:extend',
      'loadkit:developer:getStatus', 'loadkit:developer:hide', 'loadkit:developer:listExistingKeys',
      'loadkit:developer:removeKey', 'loadkit:developer:setAccess', 'loadkit:developer:setDevtools', 'loadkit:developer:startPairing',
      'loadkit:developer:stopPairing', 'loadkit:developer:unlock',
      // The developer tools (LOAD-171).
      'loadkit:developer:exportLogs', 'loadkit:developer:getLogs', 'loadkit:developer:removePushed', 'loadkit:developer:rescanInbox',
      'loadkit:developer:playPushedGame', 'loadkit:developer:stopPushedGame', 'loadkit:developer:followTrack', 'loadkit:developer:removePushedGame',
      'loadkit:developer:rotateAgentToken', 'loadkit:developer:runBuild', 'loadkit:developer:runDoctor', 'loadkit:developer:setTool'].sort());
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

  it('setAccess(true) starts the server for 60 minutes and pushes the new status', async () => {
    const { call, service, ssh } = setup('linux');
    const seen = vi.fn();
    service.onChanged(seen);
    expect(await call('loadkit:developer:setAccess', true)).toEqual({ ok: true });
    expect(ssh.start).toHaveBeenCalledWith(60);
    expect(seen).toHaveBeenCalled();
    expect(seen.mock.calls.at(-1)![0].access.on).toBe(true);
    expect(await call('loadkit:developer:setAccess', false)).toEqual({ ok: true });
    expect(ssh.stop).toHaveBeenCalledWith('off');
  });

  it('setAccess only accepts a real boolean', async () => {
    const { call, ssh } = setup('linux');
    for (const bad of ['true', 1, null, undefined, {}]) {
      expect(await call('loadkit:developer:setAccess', bad)).toMatchObject({ ok: false });
    }
    expect(ssh.start).not.toHaveBeenCalled();
    expect(ssh.stop).not.toHaveBeenCalled();
  });

  it('clearLogs calls the service on Linux and is inert elsewhere', async () => {
    const clearLogs = vi.fn();
    const h = setup('linux', undefined, clearLogs);
    expect(await h.call('loadkit:developer:clearLogs')).toEqual({ ok: true });
    expect(clearLogs).toHaveBeenCalledTimes(1);
    const other = vi.fn();
    expect(await setup('macos', undefined, other).call('loadkit:developer:clearLogs')).toMatchObject({ ok: false });
    expect(other).not.toHaveBeenCalled();
  });

  it('extend adds an hour; the renderer cannot choose the duration', async () => {
    const { call, ssh } = setup('linux');
    await call('loadkit:developer:extend', 100000);
    expect(ssh.extend).toHaveBeenCalledWith(60);
  });

  it('non-Linux: access channels are inert and touch nothing', async () => {
    const { call, ssh } = setup('macos');
    expect(await call('loadkit:developer:setAccess', true)).toMatchObject({ ok: false });
    expect(await call('loadkit:developer:setAccess', false)).toMatchObject({ ok: false });
    expect(await call('loadkit:developer:extend')).toMatchObject({ ok: false });
    expect(ssh.start).not.toHaveBeenCalled();
    expect(ssh.stop).not.toHaveBeenCalled();
    expect(ssh.extend).not.toHaveBeenCalled();
  });

  it('no sshd: developer mode still works, LAN SSH says why and the switch refuses', async () => {
    const { call, store, ssh } = setup('linux', fakeSsh({ reason: "The OpenSSH server (sshd) isn't installed on this device." }));
    await call('loadkit:developer:unlock');
    expect(store.read().unlocked).toBe(true);
    // A SteamOS update can remove sshd: the doctor and the Tailscale helper are needed exactly then.
    expect(await call('loadkit:developer:getStatus')).toMatchObject({ available: true, unlocked: true, access: { on: false, unavailableReason: expect.stringContaining('sshd') } });
    expect(await call('loadkit:developer:setAccess', true)).toMatchObject({ ok: false });
    expect(ssh.start).not.toHaveBeenCalled();
  });

  it('status reports the live access state', async () => {
    const { call } = setup('linux', fakeSsh({ on: true }));
    expect(await call('loadkit:developer:getStatus')).toMatchObject({ available: true, access: { on: true } });
  });
});

describe('developer ipc: devtools', () => {
  const onSsh = () => {
    const ssh = fakeSsh({ on: true });
    ssh.state = () => ({ on: true, endsAt: 5_000_000, user: 'deck', port: 2222 as const, address: '192.168.1.20', command: 'x' });
    return ssh;
  };
  it('setDevtools(true) persists, records the keep time, relaunches and never stops the unit', async () => {
    const relaunch = vi.fn();
    const ssh = onSsh();
    const { call, store, service } = setup('linux', ssh, undefined, { relaunch });
    expect(service.keepsUnitOnQuit()).toBe(false);
    expect(await call('loadkit:developer:setDevtools', true)).toEqual({ ok: true });
    expect(store.read()).toMatchObject({ devtools: true, relaunchKeepUntil: 5_000_000 });
    expect(relaunch).toHaveBeenCalledTimes(1);
    expect(ssh.stop).not.toHaveBeenCalled();
    expect(ssh.armGuard).toHaveBeenCalledTimes(1);
    expect(service.keepsUnitOnQuit()).toBe(true);
  });
  it('setDevtools(true) with access off is refused and does not relaunch', async () => {
    const relaunch = vi.fn();
    const { call, store } = setup('linux', fakeSsh(), undefined, { relaunch });
    expect(await call('loadkit:developer:setDevtools', true)).toEqual({ ok: false, error: 'Turn developer access on first' });
    expect(relaunch).not.toHaveBeenCalled();
    expect(store.read().devtools).toBe(false);
  });
  it('setDevtools(false) with access off relaunches with no keep time', async () => {
    const relaunch = vi.fn();
    const { call, store } = setup('linux', fakeSsh(), undefined, { relaunch });
    await call('loadkit:developer:setDevtools', false);
    expect(store.read().relaunchKeepUntil).toBeUndefined();
    expect(relaunch).toHaveBeenCalledTimes(1);
  });
  it('rejects non-booleans and is inert off Linux', async () => {
    const relaunch = vi.fn();
    const linux = setup('linux', onSsh(), undefined, { relaunch });
    expect(await linux.call('loadkit:developer:setDevtools', 'yes')).toEqual({ ok: false, error: 'Invalid request' });
    const mac = setup('macos', fakeSsh(), undefined, { relaunch });
    expect((await mac.call('loadkit:developer:setDevtools', true) as { ok: boolean }).ok).toBe(false);
    expect(relaunch).not.toHaveBeenCalled();
  });
  it('status: live only when the switch was applied; tunnelCommand only while access is on', async () => {
    const notLive = setup('linux', onSsh(), undefined, { devtoolsLive: false });
    expect((await notLive.service.getStatus()).devtools).toEqual({ enabled: false, live: false });
    const live = setup('linux', onSsh(), undefined, { devtoolsLive: true });
    expect((await live.service.getStatus()).devtools).toEqual({ enabled: false, live: true, tunnelCommand: 'ssh -p 2222 -L 9222:127.0.0.1:9222 deck@192.168.1.20' });
    const liveOff = setup('linux', fakeSsh(), undefined, { devtoolsLive: true });
    expect((await liveOff.service.getStatus()).devtools.tunnelCommand).toBeUndefined();
  });
  it('setDevtools(true) is refused with under 2 minutes left or while access has an error', async () => {
    const relaunch = vi.fn();
    const soon = fakeSsh({ on: true });
    soon.state = () => ({ on: true, endsAt: 1000 + 119_000, user: 'deck', port: 2222 as const });
    const a = setup('linux', soon, undefined, { relaunch });
    expect(await a.call('loadkit:developer:setDevtools', true)).toEqual({ ok: false, error: 'Not enough time left — add an hour first' });
    const stuck = fakeSsh({ on: true });
    stuck.state = () => ({ on: true, endsAt: 9_000_000, user: 'deck', port: 2222 as const, error: 'stuck' });
    const b = setup('linux', stuck, undefined, { relaunch });
    expect((await b.call('loadkit:developer:setDevtools', true) as { ok: boolean }).ok).toBe(false);
    expect(relaunch).not.toHaveBeenCalled();
  });
});

describe('developer ipc: relaunch guard and hide', () => {
  const onSsh = () => {
    const ssh = fakeSsh({ on: true });
    const base = ssh.state;
    ssh.state = () => ({ ...base(), endsAt: 5_000_000, address: '192.168.1.20', command: 'x' });
    return ssh;
  };
  it('guard failure: stops access, relaunches normally with nothing kept, reports the reason', async () => {
    const relaunch = vi.fn();
    const ssh = onSsh();
    ssh.armGuard = vi.fn(async () => false);
    const { call, store, service } = setup('linux', ssh, undefined, { relaunch });
    expect(await call('loadkit:developer:setDevtools', true)).toEqual({ ok: false, error: "Couldn't keep access through the restart" });
    expect(ssh.stop).toHaveBeenCalledWith('off');
    expect(store.read()).toMatchObject({ devtools: false });
    expect(store.read().relaunchKeepUntil).toBeUndefined();
    expect(relaunch).toHaveBeenCalledTimes(1);
    expect(service.keepsUnitOnQuit()).toBe(false);
  });
  it('a throwing relaunch resets the flag, clears the keep time and disarms the guard', async () => {
    const ssh = onSsh();
    const { call, store, service } = setup('linux', ssh, undefined, { relaunch: () => { throw new Error('boom'); } });
    const r = await call('loadkit:developer:setDevtools', true) as { ok: boolean };
    expect(r.ok).toBe(false);
    expect(service.keepsUnitOnQuit()).toBe(false);
    expect(store.read().relaunchKeepUntil).toBeUndefined();
    expect(ssh.disarmGuard).toHaveBeenCalled();
  });
  it('hide with access on turns access off first and clears devtools', async () => {
    const ssh = fakeSsh({ on: true });
    const { call, store } = setup('linux', ssh);
    store.write({ unlocked: true, devtools: true });
    await call('loadkit:developer:hide');
    expect(ssh.stop).toHaveBeenCalledWith('off');
    expect(store.read()).toMatchObject({ unlocked: false, devtools: false });
  });
  it('hide stays unlocked when access cannot be turned off', async () => {
    const ssh = fakeSsh({ on: true });
    ssh.stop = vi.fn(async () => undefined);
    const { call, store } = setup('linux', ssh);
    store.write({ unlocked: true });
    await call('loadkit:developer:hide');
    expect(store.read().unlocked).toBe(true);
  });
  it('clearLogs reports failure when the sink says it failed', async () => {
    const h = setup('linux', undefined, (() => false) as never);
    expect(await h.call('loadkit:developer:clearLogs')).toEqual({ ok: false, error: "Couldn't clear developer logs." });
  });
});
