import { describe, it, expect, vi } from 'vitest';
import { ensureRunner, runnerCachePath, selectRunnerArtifact, fetchRunnerRelease } from './runner';
import type { RunnerDeps } from './runner';
import type { RunnerArtifact, RunnerRelease } from '../../shared/bench-types';

async function* body(chunks: Uint8Array[]) { for (const c of chunks) yield c; }
const chunk = (n: number) => new Uint8Array(n);

// Must be a well-formed 64-hex sha256 shape: fetchRunnerRelease's feed-boundary validator now
// drops any artifact whose sha256 doesn't match /^[0-9a-f]{64}$/i, and these constants double as
// the sha256 value used to build test artifacts throughout this file.
const GOOD_SHA = 'a1b2c3d4e5f6a1b2'.repeat(4);
const CACHE_PATH = '/home/deck/loadkit/bench/rigbench-0.4.2';
const TEMP_PATH = `${CACHE_PATH}.part`;

function fakeHasher(digest = GOOD_SHA) {
  return { update: vi.fn(), digest: vi.fn(() => digest) };
}

const ARTIFACT: RunnerArtifact = { platform: 'linux', arch: 'amd64', url: 'https://x/rigbench', sha256: GOOD_SHA };
const RELEASE: RunnerRelease = { version: '0.4.2', artifacts: [ARTIFACT] };

function fakeDeps(over: Partial<RunnerDeps> = {}): RunnerDeps {
  return {
    platform: 'linux',
    arch: 'x64',
    home: '/home/deck',
    fetchRelease: vi.fn(async () => RELEASE),
    readCachedRelease: vi.fn(() => null),
    writeCachedRelease: vi.fn(),
    fetch: vi.fn(async () => ({ ok: true, status: 200, contentLength: 100, body: body([chunk(50), chunk(50)]), url: ARTIFACT.url })),
    ensureDir: vi.fn(),
    writeChunk: vi.fn(),
    chmod: vi.fn(),
    remove: vi.fn(),
    rename: vi.fn(),
    exists: vi.fn(() => false),
    readFile: vi.fn(() => new Uint8Array()),
    createHash: vi.fn(() => fakeHasher()),
    ...over,
  };
}

describe('runnerCachePath', () => {
  it('builds <home>/loadkit/bench/rigbench-<version>', () => {
    expect(runnerCachePath('0.4.2', '/home/deck')).toBe(CACHE_PATH);
  });
  it('throws on a traversal version', () => {
    expect(() => runnerCachePath('../../etc/cron.d/x', '/home/deck')).toThrow(/invalid runner version|path escape/);
  });
  it('sanitizes special characters and stays under loadkit/bench', () => {
    const p = runnerCachePath('0.4.2 (beta)', '/home/deck');
    expect(p).toBe('/home/deck/loadkit/bench/rigbench-0.4.2__beta_');
    expect(p.startsWith('/home/deck/loadkit/bench/')).toBe(true);
  });
  it('throws on a version that sanitizes down to a traversal-shaped string', () => {
    // '/' -> '_', so "0.4.2/../evil" becomes "0.4.2_.._evil" — still contains "..", still refused.
    expect(() => runnerCachePath('0.4.2/../evil', '/home/deck')).toThrow(/invalid runner version|path escape/);
  });
});

describe('selectRunnerArtifact', () => {
  it('matches platform and arch', () => {
    const other: RunnerArtifact = { platform: 'windows', arch: 'amd64', url: 'https://x/win', sha256: 'x' };
    expect(selectRunnerArtifact([other, ARTIFACT], 'linux', 'amd64')).toBe(ARTIFACT);
  });
  it('returns undefined when nothing matches', () => {
    expect(selectRunnerArtifact([ARTIFACT], 'windows', 'arm64')).toBeUndefined();
  });
});

describe('ensureRunner', () => {
  it('downloads to a .part temp file, verifies, chmods the temp file, renames atomically, and returns the final cache path', async () => {
    const deps = fakeDeps({ createHash: vi.fn(() => fakeHasher(GOOD_SHA)) });
    const res = await ensureRunner(deps);
    expect(res).toEqual({ ok: true, path: CACHE_PATH });
    expect(deps.writeChunk).toHaveBeenCalledWith(TEMP_PATH, expect.anything());
    expect(deps.chmod).toHaveBeenCalledWith(TEMP_PATH, 0o755);
    expect(deps.rename).toHaveBeenCalledWith(TEMP_PATH, CACHE_PATH);
    // The final path itself is never chmod'd or written directly on the download path.
    expect(deps.chmod).not.toHaveBeenCalledWith(CACHE_PATH, expect.anything());
    expect(deps.writeChunk).not.toHaveBeenCalledWith(CACHE_PATH, expect.anything());
  });

  it('persists the release doc alongside a successfully verified download', async () => {
    const deps = fakeDeps({ createHash: vi.fn(() => fakeHasher(GOOD_SHA)) });
    await ensureRunner(deps);
    expect(deps.writeCachedRelease).toHaveBeenCalledWith(RELEASE);
  });

  it('refuses a release with no sha256', async () => {
    const deps = fakeDeps({
      fetchRelease: vi.fn(async () => ({ version: '0.4.2', artifacts: [{ ...ARTIFACT, sha256: '' }] })),
    });
    const res = await ensureRunner(deps);
    expect(res.ok).toBe(false);
    expect(res.ok === false && res.error).toMatch(/sha256/i);
    expect(deps.fetch).not.toHaveBeenCalled();
  });

  it('refuses a non-https url', async () => {
    const deps = fakeDeps({
      fetchRelease: vi.fn(async () => ({ version: '0.4.2', artifacts: [{ ...ARTIFACT, url: 'http://x/rigbench' }] })),
    });
    const res = await ensureRunner(deps);
    expect(res.ok).toBe(false);
    expect(res.ok === false && res.error).toMatch(/https/i);
    expect(deps.fetch).not.toHaveBeenCalled();
  });

  it('refuses a redirect that downgrades to a non-https final URL, does NOT chmod', async () => {
    const deps = fakeDeps({
      fetch: vi.fn(async () => ({ ok: true, status: 200, contentLength: 100, body: body([chunk(50)]), url: 'http://evil/x' })),
    });
    const res = await ensureRunner(deps);
    expect(res.ok).toBe(false);
    expect(res.ok === false && res.error).toMatch(/https/i);
    expect(deps.chmod).not.toHaveBeenCalled();
    expect(deps.writeChunk).not.toHaveBeenCalled();
    expect(deps.rename).not.toHaveBeenCalled();
  });

  it('refuses when the download hash does not match, removes the partial temp file, never renames', async () => {
    const deps = fakeDeps({ createHash: vi.fn(() => fakeHasher('deadbeef')) });
    const res = await ensureRunner(deps);
    expect(res.ok).toBe(false);
    expect(res.ok === false && res.error).toMatch(/sha256 mismatch/i);
    expect(deps.remove).toHaveBeenCalledWith(TEMP_PATH);
    expect(deps.rename).not.toHaveBeenCalled();
  });

  it('does not chmod +x when verification fails', async () => {
    const chmod = vi.fn();
    const deps = fakeDeps({ chmod, createHash: vi.fn(() => fakeHasher('deadbeef')) });
    await ensureRunner(deps);
    expect(chmod).not.toHaveBeenCalled();
  });

  it('clears the temp path before writing any bytes (truncate stale/partial .part file)', async () => {
    const order: string[] = [];
    const deps = fakeDeps({
      remove: vi.fn(() => { order.push('remove'); }),
      writeChunk: vi.fn(() => { order.push('writeChunk'); }),
      createHash: vi.fn(() => fakeHasher(GOOD_SHA)),
    });
    const res = await ensureRunner(deps);
    expect(res.ok).toBe(true);
    const firstRemove = order.indexOf('remove');
    const firstWrite = order.indexOf('writeChunk');
    expect(firstRemove).toBeGreaterThanOrEqual(0);
    expect(firstWrite).toBeGreaterThanOrEqual(0);
    expect(firstRemove).toBeLessThan(firstWrite);
  });

  it('reuses an already-cached matching binary without downloading, and defensively re-chmods it', async () => {
    const deps = fakeDeps({
      exists: vi.fn(() => true),
      readFile: vi.fn(() => new Uint8Array([1, 2, 3])),
      createHash: vi.fn(() => fakeHasher(GOOD_SHA)),
    });
    const res = await ensureRunner(deps);
    expect(res).toEqual({ ok: true, path: CACHE_PATH });
    expect(deps.fetch).not.toHaveBeenCalled();
    // Must chmod on reuse too — a prior run could have crashed after the final write but before
    // chmod, leaving a complete, hash-matching, but non-executable file at this exact path.
    expect(deps.chmod).toHaveBeenCalledWith(CACHE_PATH, 0o755);
  });

  it('recovers a run that was interrupted between writing and chmod: a hash-matching cached file with stale/missing permissions is still returned ok, re-chmod, and never re-downloaded', async () => {
    // Simulates the exact crash window this fix closes: a previous ensureRunner call finished
    // writing complete, correct bytes to `path` but was killed (OOM/power loss/quit) before its
    // chmod call. Because the digest is over the file's actual bytes (matched here via readFile),
    // the reuse check must still succeed — it must not require the file to already be executable,
    // since chmod is precisely the step recovery needs to (re-)apply.
    const chmod = vi.fn();
    const deps = fakeDeps({
      exists: vi.fn(() => true),
      readFile: vi.fn(() => new Uint8Array([9, 9, 9])),
      createHash: vi.fn(() => fakeHasher(GOOD_SHA)),
      chmod,
    });
    const res = await ensureRunner(deps);
    expect(res).toEqual({ ok: true, path: CACHE_PATH });
    expect(chmod).toHaveBeenCalledWith(CACHE_PATH, 0o755);
    expect(deps.fetch).not.toHaveBeenCalled();
  });

  it('re-downloads when a cached file exists but its hash does not match', async () => {
    const deps = fakeDeps({
      exists: vi.fn(() => true),
      readFile: vi.fn(() => new Uint8Array([9, 9, 9])),
      createHash: vi.fn()
        .mockReturnValueOnce(fakeHasher('stale-hash')) // cache-hit check
        .mockReturnValueOnce(fakeHasher(GOOD_SHA)), // fresh streamed download
    });
    const res = await ensureRunner(deps);
    expect(res).toEqual({ ok: true, path: CACHE_PATH });
    expect(deps.fetch).toHaveBeenCalled();
    expect(deps.chmod).toHaveBeenCalledWith(TEMP_PATH, 0o755);
    expect(deps.rename).toHaveBeenCalledWith(TEMP_PATH, CACHE_PATH);
  });

  it('selects the artifact matching this platform and arch', async () => {
    const winArtifact: RunnerArtifact = { platform: 'windows', arch: 'amd64', url: 'https://x/win.exe', sha256: GOOD_SHA };
    const deps = fakeDeps({
      platform: 'win32',
      fetchRelease: vi.fn(async () => ({ version: '0.4.2', artifacts: [ARTIFACT, winArtifact] })),
      fetch: vi.fn(async (url: string) => ({ ok: true, status: 200, contentLength: 50, body: body([chunk(50)]), url })),
      createHash: vi.fn(() => fakeHasher(GOOD_SHA)),
    });
    const res = await ensureRunner(deps);
    expect(res.ok).toBe(true);
    expect(deps.fetch).toHaveBeenCalledWith('https://x/win.exe');
  });

  it('returns ok:false when no artifact matches this platform/arch', async () => {
    const deps = fakeDeps({
      fetchRelease: vi.fn(async () => ({ version: '0.4.2', artifacts: [{ ...ARTIFACT, arch: 'arm64' as const }] })),
    });
    const res = await ensureRunner(deps);
    expect(res.ok).toBe(false);
    expect(deps.fetch).not.toHaveBeenCalled();
  });

  it('returns ok:false on macOS — no darwin build exists, never fetches the release or the binary', async () => {
    const deps = fakeDeps({ platform: 'darwin' });
    const res = await ensureRunner(deps);
    expect(res.ok).toBe(false);
    expect(deps.fetchRelease).not.toHaveBeenCalled();
    expect(deps.fetch).not.toHaveBeenCalled();
  });

  it('surfaces a fetchRelease failure as ok:false when no cached release is available', async () => {
    const deps = fakeDeps({ fetchRelease: vi.fn(async () => { throw new Error('offline'); }) });
    const res = await ensureRunner(deps);
    expect(res.ok).toBe(false);
    expect(deps.readCachedRelease).toHaveBeenCalled();
  });

  it('offline with a valid cached release + a valid cached binary still succeeds without any network access', async () => {
    const deps = fakeDeps({
      fetchRelease: vi.fn(async () => { throw new Error('ENETUNREACH'); }),
      readCachedRelease: vi.fn(() => RELEASE),
      exists: vi.fn(() => true),
      readFile: vi.fn(() => new Uint8Array([1, 2, 3])),
      createHash: vi.fn(() => fakeHasher(GOOD_SHA)),
    });
    const res = await ensureRunner(deps);
    expect(res).toEqual({ ok: true, path: CACHE_PATH });
    expect(deps.fetch).not.toHaveBeenCalled();
  });

  it('falls back to a cached release but still fully re-verifies the binary hash — a mismatch on the offline path is still refused', async () => {
    const deps = fakeDeps({
      fetchRelease: vi.fn(async () => { throw new Error('offline'); }),
      readCachedRelease: vi.fn(() => RELEASE),
      exists: vi.fn(() => true),
      readFile: vi.fn(() => new Uint8Array([1, 2, 3])),
      createHash: vi.fn(() => fakeHasher('wrong-hash')),
    });
    const res = await ensureRunner(deps);
    // No network to fall back to for a fresh download either, so this correctly stays ok:false —
    // the point under test is that the mismatching cache is never trusted, not that it succeeds.
    expect(res.ok).toBe(false);
    expect(deps.chmod).not.toHaveBeenCalled();
  });

  it('returns ok:false when no release is current (empty version)', async () => {
    const deps = fakeDeps({ fetchRelease: vi.fn(async () => ({ version: '', artifacts: [] })) });
    const res = await ensureRunner(deps);
    expect(res.ok).toBe(false);
  });
});

describe('fetchRunnerRelease', () => {
  const res = (b: unknown, ok = true, status = 200) => ({ ok, status, json: async () => b }) as Response;

  it('parses a well-formed body', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(res({ version: '0.4.2', artifacts: [ARTIFACT] }));
    await expect(fetchRunnerRelease({ fetchImpl, url: 'https://x' })).resolves.toEqual(RELEASE);
  });
  it('throws on non-200', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(res({}, false, 500));
    await expect(fetchRunnerRelease({ fetchImpl, url: 'https://x' })).rejects.toThrow();
  });
  it('throws on a malformed body (no artifacts array)', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(res({ version: '0.4.2' }));
    await expect(fetchRunnerRelease({ fetchImpl, url: 'https://x' })).rejects.toThrow();
  });
  it('drops an artifact whose sha256 is too short to be a real hex-64 digest, keeps valid siblings', async () => {
    const bad = { platform: 'linux', arch: 'amd64', url: 'https://x/rigbench', sha256: 'ab' };
    const fetchImpl = vi.fn().mockResolvedValue(res({ version: '0.4.2', artifacts: [bad, ARTIFACT] }));
    const release = await fetchRunnerRelease({ fetchImpl, url: 'https://x' });
    expect(release.artifacts).toEqual([ARTIFACT]);
  });
  it('drops an artifact whose sha256 contains non-hex characters', async () => {
    const bad = { platform: 'linux', arch: 'amd64', url: 'https://x/rigbench', sha256: 'z'.repeat(64) };
    const fetchImpl = vi.fn().mockResolvedValue(res({ version: '0.4.2', artifacts: [bad] }));
    const release = await fetchRunnerRelease({ fetchImpl, url: 'https://x' });
    expect(release.artifacts).toEqual([]);
  });
  it('drops an artifact whose sha256 is not a string at all, without throwing', async () => {
    const bad = { platform: 'linux', arch: 'amd64', url: 'https://x/rigbench', sha256: true };
    const fetchImpl = vi.fn().mockResolvedValue(res({ version: '0.4.2', artifacts: [bad] }));
    await expect(fetchRunnerRelease({ fetchImpl, url: 'https://x' })).resolves.toEqual({ version: '0.4.2', artifacts: [] });
  });
  it('drops an artifact with an unrecognized platform (e.g. a stray "darwin")', async () => {
    const bad = { platform: 'darwin', arch: 'amd64', url: 'https://x/rigbench', sha256: GOOD_SHA };
    const fetchImpl = vi.fn().mockResolvedValue(res({ version: '0.4.2', artifacts: [bad] }));
    const release = await fetchRunnerRelease({ fetchImpl, url: 'https://x' });
    expect(release.artifacts).toEqual([]);
  });
  it('drops a non-object artifact entry', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(res({ version: '0.4.2', artifacts: [null, 'nope', 42] }));
    const release = await fetchRunnerRelease({ fetchImpl, url: 'https://x' });
    expect(release.artifacts).toEqual([]);
  });
});
