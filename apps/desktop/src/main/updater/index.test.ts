import { describe, it, expect, vi } from 'vitest';
import { initUpdater, type AutoUpdaterLike } from './index';
import type { UpdaterLoggerLike } from '../diagnostics/logger';
import type { UpdateStatus } from '../../shared/types';

/** A logger that records nothing but is a valid sink, for the tests that don't care. */
const noopLogger = (): UpdaterLoggerLike => ({ debug() {}, info() {}, warn() {}, error() {} });

function fakeAutoUpdater() {
  const handlers = new Map<string, (...args: any[]) => void>();
  const au: AutoUpdaterLike & { fire: (e: string, ...a: any[]) => void; feed?: unknown } = {
    autoDownload: false,
    autoInstallOnAppQuit: false,
    // Starts null, exactly as the real one does until something assigns it.
    logger: null,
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
    logger: noopLogger(),
    platform: 'linux',
    currentVersion: '0.2.0',
    readLastSeen: () => '0.1.0',
    writeLastSeen: (v) => { written.push(v); },
    emit: (s) => { emitted.push(s); },
    log: () => {},
    now: () => '2026-08-28T00:00:00.000Z',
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
      autoUpdater, logger: noopLogger(), platform: 'linux', currentVersion: '0.2.0',
      readLastSeen: () => '0.2.0', writeLastSeen: () => {},
      emit: () => {}, log: () => {}, now: () => '2026-08-28T00:00:00.000Z',
    });
    await new Promise((r) => setImmediate(r));
    expect(handle.getStatus()).toEqual({ kind: 'idle' });
  });

  // The ordering guard. electron-updater's real checkForUpdates() logs "Checking for update"
  // SYNCHRONOUSLY, before its first await - so a logger attached any later than initUpdater's
  // first statement loses precisely the line that proves a check was attempted, which is the
  // whole point on a device where a check can hang and report nothing. This fake reproduces
  // that timing exactly: move `deps.autoUpdater.logger = deps.logger` below the
  // `checkForUpdates()` call (or back out to the caller) and this test fails while every other
  // test still passes.
  it('attaches the logger before anything can call checkForUpdates', () => {
    const lines: string[] = [];
    const autoUpdater = fakeAutoUpdater();
    autoUpdater.checkForUpdates = vi.fn(() => {
      autoUpdater.logger?.info?.('Checking for update');
      return new Promise(() => {}); // and then hangs, like the 2026-08-11 failure
    });
    initUpdater({
      autoUpdater,
      logger: { debug() {}, info: (m) => { lines.push(String(m)); }, warn() {}, error() {} },
      platform: 'linux', currentVersion: '0.2.0',
      readLastSeen: () => '0.2.0', writeLastSeen: () => {},
      emit: () => {}, log: () => {}, now: () => '2026-08-28T00:00:00.000Z',
    });
    expect(lines).toEqual(['Checking for update']);
  });
});

// ─────────────────────────────────────────────────────────────────────────────────────────────
// lastCheck. A broken updater was completely undiagnosable before this: `deps.log`'s only sink is
// the diagnostics endpoint, and LOADKIT_DIAGNOSTICS_TOKEN is deliberately unset, so on the Steam
// Machine every updater log line went nowhere. This is the record that survives that.
// ─────────────────────────────────────────────────────────────────────────────────────────────
describe('initUpdater — lastCheck', () => {
  const make = () => {
    const autoUpdater = fakeAutoUpdater();
    const handle = initUpdater({
      autoUpdater, logger: noopLogger(), platform: 'linux', currentVersion: '0.1.8',
      readLastSeen: () => '0.1.8', writeLastSeen: () => {},
      emit: () => {}, log: () => {}, now: () => '2026-08-28T00:00:00.000Z',
    });
    return { autoUpdater, handle };
  };

  it('reports `checking` from the moment the check is attempted', () => {
    // Marked BEFORE checkForUpdates() because that call can hang before its first await ever
    // resolves. A hung check must not leave Settings saying "never".
    const { handle } = make();
    expect(handle.getLastCheck().state).toBe('checking');
    expect(handle.getLastCheck().at).toBe('2026-08-28T00:00:00.000Z');
  });

  it('becomes ok when the feed says there is no update', () => {
    const { autoUpdater, handle } = make();
    autoUpdater.fire('update-not-available');
    expect(handle.getLastCheck().state).toBe('ok');
    expect(handle.getLastCheck().detail).toBeUndefined();
  });

  it('becomes ok when an update IS available', () => {
    const { autoUpdater, handle } = make();
    autoUpdater.fire('update-available', { version: '0.1.9' });
    expect(handle.getLastCheck().state).toBe('ok');
  });

  it('becomes failed, with a reason, when the updater errors', () => {
    const { autoUpdater, handle } = make();
    autoUpdater.fire('error', new Error('getaddrinfo ENOTFOUND dl.getloadkit.com'));
    expect(handle.getLastCheck().state).toBe('failed');
    expect(handle.getLastCheck().detail).toMatch(/ENOTFOUND/);
  });

  // A settings row is read by a person. A stack trace there helps nobody.
  it('keeps the reason to one short line', () => {
    const { autoUpdater, handle } = make();
    const err = new Error(`${'x'.repeat(400)}\nat someFrame\nat another`);
    autoUpdater.fire('error', err);
    const detail = handle.getLastCheck().detail!;
    expect(detail.length).toBeLessThanOrEqual(140);
    expect(detail).not.toContain('\n');
  });

  it('handles a non-Error rejection without throwing', () => {
    const { autoUpdater, handle } = make();
    autoUpdater.fire('error', 'plain string failure');
    expect(handle.getLastCheck().state).toBe('failed');
    expect(handle.getLastCheck().detail).toBe('plain string failure');
  });
});

// ─────────────────────────────────────────────────────────────────────────────────────────────
// recordUpdate. Optional telemetry hook: the updater must keep working with none wired at all,
// but when it is, it reports what actually happened - the outcome of a download, or a failure
// against the last version we knew was available.
// ─────────────────────────────────────────────────────────────────────────────────────────────
describe('initUpdater — recordUpdate', () => {
  it('records the update outcome for telemetry: ok on downloaded, failed on error with the last available version', () => {
    const recorded: { to: string | null; result: 'ok' | 'failed' }[] = [];
    const { autoUpdater } = harness({ recordUpdate: (e) => { recorded.push(e); } });
    autoUpdater.fire('update-available', { version: '0.1.24' });
    autoUpdater.fire('error', new Error('boom'));
    autoUpdater.fire('update-downloaded', { version: '0.1.24' });
    expect(recorded).toEqual([{ to: '0.1.24', result: 'failed' }, { to: '0.1.24', result: 'ok' }]);
  });

  it('error before any available version records to: null', () => {
    const recorded: { to: string | null; result: 'ok' | 'failed' }[] = [];
    const { autoUpdater } = harness({ recordUpdate: (e) => { recorded.push(e); } });
    autoUpdater.fire('error', new Error('boom'));
    expect(recorded).toEqual([{ to: null, result: 'failed' }]);
  });

  it('a rejected checkForUpdates() records failed with the last available version', async () => {
    const recorded: { to: string | null; result: 'ok' | 'failed' }[] = [];
    const autoUpdater = fakeAutoUpdater();
    autoUpdater.checkForUpdates = vi.fn().mockRejectedValue(new Error('offline'));
    initUpdater({
      autoUpdater, logger: noopLogger(), platform: 'linux', currentVersion: '0.2.0',
      readLastSeen: () => '0.2.0', writeLastSeen: () => {},
      emit: () => {}, log: () => {}, now: () => '2026-08-28T00:00:00.000Z',
      recordUpdate: (e) => { recorded.push(e); },
    });
    await new Promise((r) => setImmediate(r));
    expect(recorded).toEqual([{ to: null, result: 'failed' }]);
  });
});
