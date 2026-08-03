import { describe, it, expect, vi } from 'vitest';
import { ensureRunner, runnerCachePath, selectRunnerArtifact, fetchRunnerRelease } from './runner';
import type { RunnerDeps } from './runner';
import type { RunnerArtifact, RunnerRelease } from '../../shared/bench-types';

async function* body(chunks: Uint8Array[]) { for (const c of chunks) yield c; }
const chunk = (n: number) => new Uint8Array(n);

const GOOD_SHA = 'abc123';
const CACHE_PATH = '/home/deck/loadkit/bench/rigbench-0.4.2';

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
    fetch: vi.fn(async () => ({ ok: true, status: 200, contentLength: 100, body: body([chunk(50), chunk(50)]), url: ARTIFACT.url })),
    ensureDir: vi.fn(),
    writeChunk: vi.fn(),
    chmod: vi.fn(),
    remove: vi.fn(),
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
  it('downloads, verifies, chmods +x, and returns the cache path on success', async () => {
    const deps = fakeDeps({ createHash: vi.fn(() => fakeHasher(GOOD_SHA)) });
    const res = await ensureRunner(deps);
    expect(res).toEqual({ ok: true, path: CACHE_PATH });
    expect(deps.chmod).toHaveBeenCalledWith(CACHE_PATH, 0o755);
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
  });

  it('refuses when the download hash does not match, removes the partial file', async () => {
    const deps = fakeDeps({ createHash: vi.fn(() => fakeHasher('deadbeef')) });
    const res = await ensureRunner(deps);
    expect(res.ok).toBe(false);
    expect(res.ok === false && res.error).toMatch(/sha256 mismatch/i);
    expect(deps.remove).toHaveBeenCalledWith(CACHE_PATH);
  });

  it('does not chmod +x when verification fails', async () => {
    const chmod = vi.fn();
    const deps = fakeDeps({ chmod, createHash: vi.fn(() => fakeHasher('deadbeef')) });
    await ensureRunner(deps);
    expect(chmod).not.toHaveBeenCalled();
  });

  it('clears the target path before writing any bytes (truncate stale/partial file)', async () => {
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

  it('reuses an already-cached matching binary without downloading', async () => {
    const deps = fakeDeps({
      exists: vi.fn(() => true),
      readFile: vi.fn(() => new Uint8Array([1, 2, 3])),
      createHash: vi.fn(() => fakeHasher(GOOD_SHA)),
    });
    const res = await ensureRunner(deps);
    expect(res).toEqual({ ok: true, path: CACHE_PATH });
    expect(deps.fetch).not.toHaveBeenCalled();
    expect(deps.chmod).not.toHaveBeenCalled();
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
    expect(deps.chmod).toHaveBeenCalledWith(CACHE_PATH, 0o755);
  });

  it('selects the artifact matching this platform and arch', async () => {
    const winArtifact: RunnerArtifact = { platform: 'windows', arch: 'amd64', url: 'https://x/win.exe', sha256: 'win-sha' };
    const deps = fakeDeps({
      platform: 'win32',
      fetchRelease: vi.fn(async () => ({ version: '0.4.2', artifacts: [ARTIFACT, winArtifact] })),
      fetch: vi.fn(async (url: string) => ({ ok: true, status: 200, contentLength: 50, body: body([chunk(50)]), url })),
      createHash: vi.fn(() => fakeHasher('win-sha')),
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

  it('surfaces a fetchRelease failure as ok:false', async () => {
    const deps = fakeDeps({ fetchRelease: vi.fn(async () => { throw new Error('offline'); }) });
    const res = await ensureRunner(deps);
    expect(res.ok).toBe(false);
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
});
