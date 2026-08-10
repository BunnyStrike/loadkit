import { describe, it, expect, vi } from 'vitest';
import { initUpdater, type AutoUpdaterLike } from './index';
import type { UpdateStatus } from '../../shared/types';

function fakeAutoUpdater() {
  const handlers = new Map<string, (...args: any[]) => void>();
  const au: AutoUpdaterLike & { fire: (e: string, ...a: any[]) => void; feed?: unknown } = {
    autoDownload: false,
    autoInstallOnAppQuit: false,
    setFeedURL(o) { au.feed = o; },
    on(event, cb) { handlers.set(event, cb); },
    checkForUpdates: vi.fn().mockResolvedValue(null),
    fire(event, ...args) { handlers.get(event)?.(...args); },
  };
  return au;
}

function harness(over: Partial<Parameters<typeof initUpdater>[0]> = {}) {
  const emitted: UpdateStatus[] = [];
  const written: string[] = [];
  const autoUpdater = fakeAutoUpdater();
  const handle = initUpdater({
    autoUpdater,
    platform: 'linux',
    currentVersion: '0.2.0',
    readLastSeen: () => '0.1.0',
    writeLastSeen: (v) => { written.push(v); },
    emit: (s) => { emitted.push(s); },
    log: () => {},
    ...over,
  });
  return { autoUpdater, emitted, written, handle };
}

describe('initUpdater', () => {
  it('enables auto download and install-on-quit on Linux', () => {
    const { autoUpdater } = harness();
    expect(autoUpdater.autoDownload).toBe(true);
    expect(autoUpdater.autoInstallOnAppQuit).toBe(true);
  });

  // Squirrel.Mac verifies the code signature before swapping the app. On an unsigned
  // build the download would succeed and the install would refuse, so we never download.
  it('never downloads on macOS', () => {
    const { autoUpdater } = harness({ platform: 'darwin' });
    expect(autoUpdater.autoDownload).toBe(false);
    expect(autoUpdater.autoInstallOnAppQuit).toBe(false);
  });

  it('points at the R2 feed', () => {
    const { autoUpdater } = harness();
    expect(autoUpdater.feed).toEqual({
      provider: 'generic',
      url: 'https://dl.getloadkit.com/releases',
    });
  });

  it('announces a completed update and records the running version', () => {
    const { emitted, written, handle } = harness();
    expect(emitted[0]).toEqual({ kind: 'just-updated', version: '0.2.0' });
    expect(written).toEqual(['0.2.0']);
    expect(handle.getStatus()).toEqual({ kind: 'just-updated', version: '0.2.0' });
  });

  it('announces nothing on a first-ever launch', () => {
    const { emitted, written } = harness({ readLastSeen: () => null });
    expect(emitted).toEqual([]);
    expect(written).toEqual(['0.2.0']);
  });

  it('maps an available update to downloading on Linux', () => {
    const { autoUpdater, handle } = harness({ readLastSeen: () => '0.2.0' });
    autoUpdater.fire('update-available', { version: '0.3.0' });
    expect(handle.getStatus()).toEqual({ kind: 'downloading', version: '0.3.0' });
    autoUpdater.fire('update-downloaded', { version: '0.3.0' });
    expect(handle.getStatus()).toEqual({ kind: 'ready', version: '0.3.0' });
  });

  it('maps an available update to manual-only on macOS', () => {
    const { autoUpdater, handle } = harness({ platform: 'darwin', readLastSeen: () => '0.2.0' });
    autoUpdater.fire('update-available', { version: '0.3.0' });
    expect(handle.getStatus()).toEqual({ kind: 'available-manual', version: '0.3.0' });
  });

  it('logs an updater error and shows nothing', () => {
    const logged: string[] = [];
    const { autoUpdater, handle } = harness({
      readLastSeen: () => '0.2.0',
      log: (m) => { logged.push(m); },
    });
    autoUpdater.fire('error', new Error('ENOTFOUND'));
    expect(handle.getStatus()).toEqual({ kind: 'idle' });
    expect(logged.length).toBe(1);
  });

  it('does not throw when the check itself rejects', async () => {
    const autoUpdater = fakeAutoUpdater();
    autoUpdater.checkForUpdates = vi.fn().mockRejectedValue(new Error('offline'));
    const handle = initUpdater({
      autoUpdater, platform: 'linux', currentVersion: '0.2.0',
      readLastSeen: () => '0.2.0', writeLastSeen: () => {},
      emit: () => {}, log: () => {},
    });
    await new Promise((r) => setImmediate(r));
    expect(handle.getStatus()).toEqual({ kind: 'idle' });
  });
});
