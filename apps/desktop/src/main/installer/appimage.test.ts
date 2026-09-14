import { describe, it, expect, vi } from 'vitest';
import { appImagePath, isAppImageInstalled, downloadAppImage, updateAppImage, runAppImage, removeAppImage, appImageRunner } from './appimage';
import type { AppImageDeps } from './appimage';
import type { RunnerDeps, RunnerTarget } from './types';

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
    rename: vi.fn(),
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

// A full RunnerDeps for exercising appImageRunner (as opposed to the standalone functions,
// which take their individual deps directly).
function fakeRunnerDeps(over: Partial<RunnerDeps> = {}, appImageOver: Partial<AppImageDeps> = {}): RunnerDeps {
  return {
    run: vi.fn(() => ({ status: 0 })),
    spawnStream: vi.fn(),
    spawn: vi.fn(() => ({ on: vi.fn(), unref: vi.fn() })),
    home: '/home/deck',
    env: {},
    onProgress: vi.fn(),
    appImage: fakeDeps(appImageOver),
    ...over,
  };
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
  it('downloadAppImage streams byte-progress, writes+chmods a temp file, then atomically renames it into place', async () => {
    const seen: (number | null)[] = [];
    const deps = fakeDeps({ createHash: vi.fn(() => fakeHasher(GOOD_SHA)) });
    const res = await downloadAppImage('https://x/app.AppImage', '/home/deck/Applications/app.AppImage', GOOD_SHA, deps, (p) => seen.push(p.percent));
    expect(res.ok).toBe(true);
    // Writes/chmods the temp file, never the live path directly — publishing is one atomic rename.
    expect(deps.chmod).toHaveBeenCalledWith('/home/deck/Applications/app.AppImage.loadkit-new', 0o755);
    expect(deps.rename).toHaveBeenCalledWith(
      '/home/deck/Applications/app.AppImage.loadkit-new',
      '/home/deck/Applications/app.AppImage',
    );
    expect(seen).toEqual([50, 100]); // 50/100 then 100/100
  });
  it('downloadAppImage returns ok:false on !res.ok, without touching any file (bails before ever writing)', async () => {
    const deps = fakeDeps({ fetch: vi.fn(async () => ({ ok: false, status: 404, contentLength: null, body: body([]), url: 'https://x' })) });
    const res = await downloadAppImage('https://x', '/p', GOOD_SHA, deps, () => {});
    expect(res.ok).toBe(false);
    expect(deps.remove).not.toHaveBeenCalled();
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
  it('downloadAppImage clears stale bytes at the TEMP path before writing (never the live path)', async () => {
    const { deps, order } = fakeDepsWithCallOrder({ createHash: vi.fn(() => fakeHasher(GOOD_SHA)) });
    const LIVE = '/home/deck/Applications/app.AppImage';
    const res = await downloadAppImage('https://x/app.AppImage', LIVE, GOOD_SHA, deps, () => {});
    expect(res.ok).toBe(true);
    const firstRemove = order.indexOf('remove');
    const firstWrite = order.indexOf('writeChunk');
    expect(firstRemove).toBeGreaterThanOrEqual(0);
    expect(firstWrite).toBeGreaterThanOrEqual(0);
    expect(firstRemove).toBeLessThan(firstWrite);
    expect(deps.remove).toHaveBeenCalledWith(`${LIVE}.loadkit-new`);
    expect(deps.remove).not.toHaveBeenCalledWith(LIVE);
    expect(deps.writeChunk).not.toHaveBeenCalledWith(LIVE, expect.anything());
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
  it('downloadAppImage on sha256 mismatch removes only the temp file — the live path is untouched, no chmod', async () => {
    const deps = fakeDeps({ createHash: vi.fn(() => fakeHasher('deadbeef')) });
    const res = await downloadAppImage('https://x/app.AppImage', '/p', GOOD_SHA, deps, () => {});
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/sha256 mismatch/i);
    expect(deps.remove).toHaveBeenCalledWith('/p.loadkit-new');
    expect(deps.remove).not.toHaveBeenCalledWith('/p');
    expect(deps.chmod).not.toHaveBeenCalled();
  });
  // CRITICAL hazard this task was escalated over: a write failure partway through the chunk
  // loop (disk full, permission error, process killed) must not destroy a working install.
  // Before the temp+rename fix, downloadAppImage cleared the LIVE path first, then streamed
  // into it — so an interrupted write left the live path deleted-and-partial. Now the write
  // loop only ever touches the disposable temp file; a mid-loop throw is caught, the temp
  // file is cleaned up, and the live path was never read, removed, or written.
  it('a writeChunk failure partway through the download leaves the existing install completely untouched', async () => {
    const LIVE = '/home/deck/Applications/app.AppImage';
    let writes = 0;
    const deps = fakeDeps({
      createHash: vi.fn(() => fakeHasher(GOOD_SHA)),
      writeChunk: vi.fn(() => {
        writes += 1;
        if (writes === 2) throw new Error('ENOSPC: no space left on device'); // 2nd of 2 chunks
      }),
    });
    const res = await downloadAppImage('https://x/app.AppImage', LIVE, GOOD_SHA, deps, () => {});
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/ENOSPC/);
    expect(deps.remove).not.toHaveBeenCalledWith(LIVE);
    expect(deps.writeChunk).not.toHaveBeenCalledWith(LIVE, expect.anything());
    expect(deps.chmod).not.toHaveBeenCalledWith(LIVE, expect.anything());
    expect(deps.rename).not.toHaveBeenCalled();
    expect(deps.remove).toHaveBeenCalledWith(`${LIVE}.loadkit-new`); // temp file cleaned up
  });
  describe('updateAppImage', () => {
    it('streams byte-progress, writes+chmods a temp file, then atomically renames it into place', async () => {
      const seen: (number | null)[] = [];
      const deps = fakeDeps({ createHash: vi.fn(() => fakeHasher(GOOD_SHA)) });
      const res = await updateAppImage('https://x/app.AppImage', '/home/deck/Applications/app.AppImage', GOOD_SHA, deps, (p) => seen.push(p.percent));
      expect(res.ok).toBe(true);
      expect(deps.chmod).toHaveBeenCalledWith('/home/deck/Applications/app.AppImage.loadkit-new', 0o755);
      expect(deps.rename).toHaveBeenCalledWith(
        '/home/deck/Applications/app.AppImage.loadkit-new',
        '/home/deck/Applications/app.AppImage',
      );
      expect(seen).toEqual([50, 100]);
    });
    // The requirement this task exists to satisfy: a failed update must NOT destroy a
    // working install. Bytes DO land on disk during download (streamed to the disposable
    // temp file, for memory efficiency) — what must never happen is the LIVE path being
    // removed, written, or chmodded before a fully-verified replacement is ready to publish.
    it('on sha256 mismatch, the live path is never removed, written, or chmodded — only the temp file is (and then cleaned up)', async () => {
      const LIVE = '/home/deck/Applications/app.AppImage';
      const deps = fakeDeps({ createHash: vi.fn(() => fakeHasher('deadbeef')) });
      const res = await updateAppImage('https://x/app.AppImage', LIVE, GOOD_SHA, deps, () => {});
      expect(res.ok).toBe(false);
      expect(res.error).toMatch(/sha256 mismatch/i);
      expect(deps.remove).not.toHaveBeenCalledWith(LIVE);
      expect(deps.writeChunk).not.toHaveBeenCalledWith(LIVE, expect.anything());
      expect(deps.chmod).not.toHaveBeenCalledWith(LIVE, expect.anything());
      expect(deps.rename).not.toHaveBeenCalled();
      expect(deps.remove).toHaveBeenCalledWith(`${LIVE}.loadkit-new`);
    });
    // CRITICAL hazard (the reason this task was escalated over a review round): a write
    // failure partway through the chunk loop must not destroy a working install. Mutation-
    // verified below (see fix report) by reverting to the old remove-then-write ordering and
    // confirming this exact test fails.
    it('a writeChunk failure partway through the download leaves the existing install completely untouched', async () => {
      const LIVE = '/home/deck/Applications/app.AppImage';
      let writes = 0;
      const deps = fakeDeps({
        createHash: vi.fn(() => fakeHasher(GOOD_SHA)),
        writeChunk: vi.fn(() => {
          writes += 1;
          if (writes === 2) throw new Error('ENOSPC: no space left on device');
        }),
      });
      const res = await updateAppImage('https://x/app.AppImage', LIVE, GOOD_SHA, deps, () => {});
      expect(res.ok).toBe(false);
      expect(res.error).toMatch(/ENOSPC/);
      expect(deps.remove).not.toHaveBeenCalledWith(LIVE);
      expect(deps.writeChunk).not.toHaveBeenCalledWith(LIVE, expect.anything());
      expect(deps.chmod).not.toHaveBeenCalledWith(LIVE, expect.anything());
      expect(deps.rename).not.toHaveBeenCalled();
      expect(deps.remove).toHaveBeenCalledWith(`${LIVE}.loadkit-new`);
    });
    it('on download failure (!res.ok), leaves the existing file untouched', async () => {
      const deps = fakeDeps({ fetch: vi.fn(async () => ({ ok: false, status: 500, contentLength: null, body: body([]), url: 'https://x' })) });
      const res = await updateAppImage('https://x/app.AppImage', '/p', GOOD_SHA, deps, () => {});
      expect(res.ok).toBe(false);
      expect(deps.remove).not.toHaveBeenCalled();
      expect(deps.writeChunk).not.toHaveBeenCalled();
    });
    it('rejects a non-https URL without fetching or touching the file', async () => {
      const deps = fakeDeps();
      const res = await updateAppImage('http://x/app.AppImage', '/p', GOOD_SHA, deps, () => {});
      expect(res.ok).toBe(false);
      expect(res.error).toMatch(/https/i);
      expect(deps.fetch).not.toHaveBeenCalled();
      expect(deps.remove).not.toHaveBeenCalled();
    });
    it('rejects a missing sha256 without fetching (no version concept — sha256 is the only integrity check)', async () => {
      const deps = fakeDeps();
      const res = await updateAppImage('https://x/app.AppImage', '/p', undefined, deps, () => {});
      expect(res.ok).toBe(false);
      expect(res.error).toMatch(/sha256/i);
      expect(deps.fetch).not.toHaveBeenCalled();
    });
    it('rejects a redirect that downgrades to a non-https final URL, does not touch the file', async () => {
      const deps = fakeDeps({
        fetch: vi.fn(async () => ({ ok: true, status: 200, contentLength: 100, body: body([chunk(50), chunk(50)]), url: 'http://evil/x' })),
      });
      const res = await updateAppImage('https://x/app.AppImage', '/p', GOOD_SHA, deps, () => {});
      expect(res.ok).toBe(false);
      expect(res.error).toMatch(/https/i);
      expect(deps.remove).not.toHaveBeenCalled();
      expect(deps.writeChunk).not.toHaveBeenCalled();
      expect(deps.chmod).not.toHaveBeenCalled();
    });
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

  describe('appImageRunner', () => {
    const target: RunnerTarget = { installSource: 'https://x/app.AppImage', sha256: GOOD_SHA, name: 'OBS Studio' };
    const PATH = '/home/deck/Applications/OBS Studio.AppImage';

    it('isInstalled resolves the path from target.name + deps.home and checks deps.appImage.exists', () => {
      const deps = fakeRunnerDeps({}, { exists: vi.fn(() => true) });
      expect(appImageRunner.isInstalled(target, deps)).toBe(true);
      expect((deps.appImage.exists as ReturnType<typeof vi.fn>)).toHaveBeenCalledWith(PATH);
    });

    it('install downloads from target.installSource to the resolved path, verifying target.sha256', async () => {
      const deps = fakeRunnerDeps({}, { createHash: vi.fn(() => fakeHasher(GOOD_SHA)) });
      const res = await appImageRunner.install(target, deps);
      expect(res).toEqual({ ok: true });
      expect(deps.appImage.chmod).toHaveBeenCalledWith(`${PATH}.loadkit-new`, 0o755);
      expect(deps.appImage.rename).toHaveBeenCalledWith(`${PATH}.loadkit-new`, PATH);
    });

    it('install fails closed on a sha256 mismatch (delegates real verification, not a stub)', async () => {
      const deps = fakeRunnerDeps({}, { createHash: vi.fn(() => fakeHasher('deadbeef')) });
      const res = await appImageRunner.install(target, deps);
      expect(res.ok).toBe(false);
      expect(res.error).toMatch(/sha256 mismatch/i);
    });

    it('uninstall removes the resolved path via deps.appImage.remove', async () => {
      const deps = fakeRunnerDeps();
      await expect(appImageRunner.uninstall(target, deps)).resolves.toEqual({ ok: true });
      expect(deps.appImage.remove).toHaveBeenCalledWith(PATH);
    });

    it('update re-downloads from target.installSource, verifies target.sha256, atomically replaces the resolved path', async () => {
      const deps = fakeRunnerDeps({}, { createHash: vi.fn(() => fakeHasher(GOOD_SHA)) });
      const res = await appImageRunner.update(target, deps);
      expect(res).toEqual({ ok: true });
      expect(deps.appImage.chmod).toHaveBeenCalledWith(`${PATH}.loadkit-new`, 0o755);
      expect(deps.appImage.rename).toHaveBeenCalledWith(`${PATH}.loadkit-new`, PATH);
    });

    it('update on sha256 mismatch never touches the live path (writes only ever land on the temp file)', async () => {
      const deps = fakeRunnerDeps({}, { createHash: vi.fn(() => fakeHasher('deadbeef')) });
      const res = await appImageRunner.update(target, deps);
      expect(res.ok).toBe(false);
      expect(res.error).toMatch(/sha256 mismatch/i);
      expect(deps.appImage.remove).not.toHaveBeenCalledWith(PATH);
      expect(deps.appImage.writeChunk).not.toHaveBeenCalledWith(PATH, expect.anything());
      expect(deps.appImage.chmod).not.toHaveBeenCalledWith(PATH, expect.anything());
      expect(deps.appImage.rename).not.toHaveBeenCalled();
    });

    // CRITICAL hazard, exercised at the Runner layer too (not just the standalone function):
    // a write failure partway through must not destroy a working install reached via
    // appImageRunner.update, the actual call path a future dispatcher will use.
    it('update: a writeChunk failure partway through leaves the existing install completely untouched', async () => {
      let writes = 0;
      const deps = fakeRunnerDeps({}, {
        createHash: vi.fn(() => fakeHasher(GOOD_SHA)),
        writeChunk: vi.fn(() => {
          writes += 1;
          if (writes === 2) throw new Error('ENOSPC: no space left on device');
        }),
      });
      const res = await appImageRunner.update(target, deps);
      expect(res.ok).toBe(false);
      expect(deps.appImage.remove).not.toHaveBeenCalledWith(PATH);
      expect(deps.appImage.writeChunk).not.toHaveBeenCalledWith(PATH, expect.anything());
      expect(deps.appImage.chmod).not.toHaveBeenCalledWith(PATH, expect.anything());
      expect(deps.appImage.rename).not.toHaveBeenCalled();
      expect(deps.appImage.remove).toHaveBeenCalledWith(`${PATH}.loadkit-new`);
    });

    it('launch resolves the AppImage under ~/Applications from target.name and spawns it', () => {
      const child = { on: vi.fn(), unref: vi.fn() };
      const spawn = vi.fn(() => child);
      const deps = fakeRunnerDeps({ spawn });
      appImageRunner.launch(target, deps);
      expect(spawn).toHaveBeenCalledWith(PATH, [], { detached: true, stdio: 'ignore' });
    });
  });
});
