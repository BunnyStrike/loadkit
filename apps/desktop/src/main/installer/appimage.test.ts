import { describe, it, expect, vi } from 'vitest';
import { appImagePath, isAppImageInstalled, downloadAppImage, runAppImage, removeAppImage, appImageRunner } from './appimage';
import type { AppImageDeps } from './appimage';
import { NotImplementedError } from './types';

async function* body(chunks: Uint8Array[]) { for (const c of chunks) yield c; }
const chunk = (n: number) => new Uint8Array(n);

const GOOD_SHA = 'abc123';

function fakeHasher(digest = GOOD_SHA) {
  return { update: vi.fn(), digest: vi.fn(() => digest) };
}

function fakeDeps(over: Partial<AppImageDeps> = {}): AppImageDeps & { written: number } {
  const state = { written: 0 };
  return {
    written: 0,
    fetch: vi.fn(async () => ({ ok: true, status: 200, contentLength: 100, body: body([chunk(50), chunk(50)]), url: 'https://x/app.AppImage' })),
    ensureDir: vi.fn(),
    writeChunk: vi.fn((_p, c) => { state.written += c.length; }),
    chmod: vi.fn(),
    remove: vi.fn(),
    exists: vi.fn(() => false),
    createHash: vi.fn(() => fakeHasher()),
    get _w() { return state.written; },
    ...over,
  } as any;
}

// Records the interleaving of remove()/writeChunk() calls so we can assert ordering
// (e.g. the stale-file clear happens BEFORE any bytes are written).
function fakeDepsWithCallOrder(over: Partial<AppImageDeps> = {}) {
  const order: string[] = [];
  const deps = fakeDeps({
    remove: vi.fn(() => { order.push('remove'); }),
    writeChunk: vi.fn(() => { order.push('writeChunk'); }),
    ...over,
  });
  return { deps, order };
}

describe('appimage', () => {
  it('appImagePath → ~/Applications/<name>.AppImage', () => {
    expect(appImagePath('OBS Studio', '/home/deck')).toBe('/home/deck/Applications/OBS Studio.AppImage');
  });
  it('appImagePath throws on a traversal name', () => {
    expect(() => appImagePath('../../etc/cron.d/x', '/home/deck')).toThrow(/invalid app name|path escape/);
  });
  it('appImagePath throws on a leading-dot name', () => {
    expect(() => appImagePath('..secret', '/home/deck')).toThrow(/invalid app name|path escape/);
  });
  it('appImagePath sanitizes slashes/special chars and stays under Applications', () => {
    const p = appImagePath('foo/bar:baz', '/home/deck');
    expect(p).toBe('/home/deck/Applications/foo_bar_baz.AppImage');
    expect(p.startsWith('/home/deck/Applications/')).toBe(true);
  });
  it('isAppImageInstalled reflects exists()', () => {
    expect(isAppImageInstalled('/p', () => true)).toBe(true);
  });
  it('downloadAppImage streams byte-progress, writes, chmods +x, resolves ok on sha256 match', async () => {
    const seen: (number | null)[] = [];
    const deps = fakeDeps({ createHash: vi.fn(() => fakeHasher(GOOD_SHA)) });
    const res = await downloadAppImage('https://x/app.AppImage', '/home/deck/Applications/app.AppImage', GOOD_SHA, deps, (p) => seen.push(p.percent));
    expect(res.ok).toBe(true);
    expect(deps.chmod).toHaveBeenCalledWith('/home/deck/Applications/app.AppImage', 0o755);
    expect(seen).toEqual([50, 100]); // 50/100 then 100/100
  });
  it('downloadAppImage returns ok:false + removes partial on !res.ok', async () => {
    const deps = fakeDeps({ fetch: vi.fn(async () => ({ ok: false, status: 404, contentLength: null, body: body([]), url: 'https://x' })) });
    const res = await downloadAppImage('https://x', '/p', GOOD_SHA, deps, () => {});
    expect(res.ok).toBe(false);
    expect(deps.remove).toHaveBeenCalledWith('/p');
  });
  it('downloadAppImage rejects a non-https URL without fetching', async () => {
    const deps = fakeDeps();
    const res = await downloadAppImage('http://x/app.AppImage', '/p', GOOD_SHA, deps, () => {});
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/https/i);
    expect(deps.fetch).not.toHaveBeenCalled();
  });
  it('downloadAppImage rejects a missing sha256 without fetching', async () => {
    const deps = fakeDeps();
    const res = await downloadAppImage('https://x/app.AppImage', '/p', undefined, deps, () => {});
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/sha256/i);
    expect(deps.fetch).not.toHaveBeenCalled();
  });
  it('downloadAppImage clears the target path before writing any bytes (truncate stale/partial file)', async () => {
    const { deps, order } = fakeDepsWithCallOrder({ createHash: vi.fn(() => fakeHasher(GOOD_SHA)) });
    const res = await downloadAppImage('https://x/app.AppImage', '/home/deck/Applications/app.AppImage', GOOD_SHA, deps, () => {});
    expect(res.ok).toBe(true);
    const firstRemove = order.indexOf('remove');
    const firstWrite = order.indexOf('writeChunk');
    expect(firstRemove).toBeGreaterThanOrEqual(0);
    expect(firstWrite).toBeGreaterThanOrEqual(0);
    expect(firstRemove).toBeLessThan(firstWrite);
  });
  it('downloadAppImage rejects a redirect that downgrades to a non-https final URL, does NOT chmod', async () => {
    const deps = fakeDeps({
      fetch: vi.fn(async () => ({ ok: true, status: 200, contentLength: 100, body: body([chunk(50), chunk(50)]), url: 'http://evil/x' })),
    });
    const res = await downloadAppImage('https://x/app.AppImage', '/p', GOOD_SHA, deps, () => {});
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/https/i);
    expect(deps.chmod).not.toHaveBeenCalled();
    expect(deps.writeChunk).not.toHaveBeenCalled();
  });
  it('downloadAppImage on sha256 mismatch removes the file, does NOT chmod, returns ok:false', async () => {
    const deps = fakeDeps({ createHash: vi.fn(() => fakeHasher('deadbeef')) });
    const res = await downloadAppImage('https://x/app.AppImage', '/p', GOOD_SHA, deps, () => {});
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/sha256 mismatch/i);
    expect(deps.remove).toHaveBeenCalledWith('/p');
    expect(deps.chmod).not.toHaveBeenCalled();
  });
  it('runAppImage spawns the file detached with an error handler', () => {
    const child = { on: vi.fn(), unref: vi.fn() };
    const spawn = vi.fn(() => child);
    runAppImage('/p/app.AppImage', spawn);
    expect(spawn).toHaveBeenCalledWith('/p/app.AppImage', [], { detached: true, stdio: 'ignore' });
    expect(child.on).toHaveBeenCalledWith('error', expect.any(Function));
  });
  it('removeAppImage calls rm', () => {
    const rm = vi.fn();
    removeAppImage('/p', rm);
    expect(rm).toHaveBeenCalledWith('/p');
  });

  describe('appImageRunner.launch', () => {
    it('resolves the AppImage under ~/Applications from the app name (src) and spawns it', () => {
      const child = { on: vi.fn(), unref: vi.fn() };
      const spawn = vi.fn(() => child);
      appImageRunner.launch('OBS Studio', { home: '/home/deck', spawn } as never);
      expect(spawn).toHaveBeenCalledWith(
        '/home/deck/Applications/OBS Studio.AppImage',
        [],
        { detached: true, stdio: 'ignore' },
      );
    });
  });

  // isInstalled/install/uninstall/update are NOT wireable to Runner's `(src: string, deps:
  // RunnerDeps) shape without changing that shared interface — RunnerDeps has no `exists`/
  // `remove`/`fetch`/`createHash`/etc, and install+update each need a download url AND a
  // sha256 that have nowhere to travel alongside the single `src` string (which `launch`
  // above already spends on the app name, for path resolution). See appimage.ts and
  // task-2-report.md. These assertions pin the stubs so a future task can't silently no-op.
  describe('appImageRunner — remaining verbs are blocked on RunnerDeps, not yet wireable', () => {
    it('isInstalled still throws NotImplementedError', () => {
      expect(() => appImageRunner.isInstalled('OBS Studio', {} as never)).toThrow(NotImplementedError);
    });
    it('install still throws NotImplementedError', async () => {
      await expect(appImageRunner.install('OBS Studio', {} as never)).rejects.toThrow(NotImplementedError);
    });
    it('uninstall still throws NotImplementedError', async () => {
      await expect(appImageRunner.uninstall('OBS Studio', {} as never)).rejects.toThrow(NotImplementedError);
    });
    it('update still throws NotImplementedError', async () => {
      await expect(appImageRunner.update('OBS Studio', {} as never)).rejects.toThrow(NotImplementedError);
    });
  });
});
