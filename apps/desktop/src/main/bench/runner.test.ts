import { describe, it, expect, vi } from 'vitest';
import { ensureRunner, runnerCachePath, selectRunnerArtifact, fetchRunnerRelease, resolveReleaseUrl, tempDownloadPath } from './runner';
import type { RunnerDeps } from './runner';
import type { RunnerArtifact, RunnerRelease } from '../../shared/bench-types';

async function* body(chunks: Uint8Array[]) { for (const c of chunks) yield c; }
const chunk = (n: number) => new Uint8Array(n);

// Must be a well-formed 64-hex sha256 shape: fetchRunnerRelease's feed-boundary validator now
// drops any artifact whose sha256 doesn't match /^[0-9a-f]{64}$/i, and these constants double as
// the sha256 value used to build test artifacts throughout this file.
const GOOD_SHA = 'a1b2c3d4e5f6a1b2'.repeat(4);
const CACHE_PATH = '/home/deck/loadkit/bench/rigbench-0.4.2';
// fakeDeps' default randomId always returns 'r0', so the temp path is deterministic for tests
// that don't care about concurrency; the one concurrency test below overrides randomId itself.
const TEMP_PATH = `${CACHE_PATH}.part.r0`;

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
    randomId: vi.fn(() => 'r0'),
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
  it('returns undefined (never throws) when artifacts is not an array', () => {
    expect(selectRunnerArtifact(undefined as unknown as RunnerArtifact[], 'linux', 'amd64')).toBeUndefined();
    expect(selectRunnerArtifact(null as unknown as RunnerArtifact[], 'linux', 'amd64')).toBeUndefined();
  });
  it('returns undefined (never throws) when the array contains a garbage entry', () => {
    const garbage = [null, undefined, 42, ARTIFACT] as unknown as RunnerArtifact[];
    expect(selectRunnerArtifact(garbage, 'linux', 'amd64')).toBe(ARTIFACT);
  });
});

describe('tempDownloadPath', () => {
  it('builds <path>.part.<sanitized id>, contained in the same directory as path', () => {
    expect(tempDownloadPath(CACHE_PATH, 'r0')).toBe(TEMP_PATH);
  });
  it('sanitizes special characters in the id', () => {
    const p = tempDownloadPath(CACHE_PATH, 'ab/cd ef');
    expect(p).toBe(`${CACHE_PATH}.part.ab_cd_ef`);
    expect(p.startsWith('/home/deck/loadkit/bench/')).toBe(true);
  });
  it('throws on an empty id', () => {
    expect(() => tempDownloadPath(CACHE_PATH, '')).toThrow(/invalid temp download id/);
  });
  it('throws on an id that sanitizes down to a traversal-shaped string', () => {
    // Same defense as runnerCachePath's version guard, applied to the per-call random token —
    // closes the trust asymmetry the security review flagged: a bad/adversarial randomId() must
    // not be able to write outside the cache directory just because nothing checked it.
    expect(() => tempDownloadPath(CACHE_PATH, '../../etc/passwd')).toThrow(/invalid temp download id|path escape/);
  });
});

describe('ensureRunner', () => {
  it('downloads to a per-call .part.<id> temp file, verifies, chmods the temp file, renames atomically, and returns the final cache path', async () => {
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

  it('reuses an already-cached matching binary without downloading, defensively re-chmods it, and clears any stray legacy .part', async () => {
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
    expect(deps.remove).toHaveBeenCalledWith(`${CACHE_PATH}.part`);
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

  it('returns ok:false, not a throw, when a persisted release doc has no artifacts array (corrupted/hand-edited cache)', async () => {
    const deps = fakeDeps({
      fetchRelease: vi.fn(async () => { throw new Error('offline'); }),
      readCachedRelease: vi.fn(() => ({ version: '0.4.2' } as unknown as RunnerRelease)),
    });
    await expect(ensureRunner(deps)).resolves.toEqual({ ok: false, error: expect.any(String) });
  });

  it('returns ok:false, not a throw, when the LIVE feed response is missing its artifacts array (defense in depth, same guard)', async () => {
    const deps = fakeDeps({
      fetchRelease: vi.fn(async () => ({ version: '0.4.2' } as unknown as RunnerRelease)),
    });
    await expect(ensureRunner(deps)).resolves.toEqual({ ok: false, error: expect.any(String) });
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

  it('returns ok:false, not a rejection, when readCachedRelease itself throws', async () => {
    const deps = fakeDeps({
      fetchRelease: vi.fn(async () => { throw new Error('offline'); }),
      readCachedRelease: vi.fn(() => { throw new Error('cache file is corrupt JSON'); }),
    });
    await expect(ensureRunner(deps)).resolves.toEqual({ ok: false, error: expect.any(String) });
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
    // The cache-hit check fails (its digest is 'wrong-hash', not GOOD_SHA), so this falls through
    // to a fresh download attempt. fakeDeps' default `fetch` succeeds, but createHash is still the
    // SAME 'wrong-hash' mock, so the freshly-"downloaded" content also fails verification — the
    // point under test is that neither the stale cache NOR a download that can't produce a
    // matching digest is ever trusted, not that there was literally no network available.
    expect(res.ok).toBe(false);
    expect(deps.chmod).not.toHaveBeenCalled();
  });

  it('returns ok:false when no release is current (empty version)', async () => {
    const deps = fakeDeps({ fetchRelease: vi.fn(async () => ({ version: '', artifacts: [] })) });
    const res = await ensureRunner(deps);
    expect(res.ok).toBe(false);
  });

  // Round 3: three injected calls were found sitting outside any try/catch — since ensureRunner
  // is async, a throw at any of them rejects the returned promise instead of resolving
  // {ok:false}, breaking the "never rejects" contract the rest of this file already assumes.
  // `.resolves.toEqual(...)` is the meaningful assertion in each of these: it fails loudly if the
  // promise rejects instead of resolving, which is exactly the bug being covered.

  it('never rejects when deps.exists() throws during the reuse check — falls through to a download attempt', async () => {
    const deps = fakeDeps({
      exists: vi.fn(() => { throw new Error('fs blew up'); }),
      // Also fail the fallback download so the outcome is deterministic: the point under test is
      // that exists() throwing doesn't crash ensureRunner, not that the fallback succeeds.
      fetch: vi.fn(async () => { throw new Error('network down'); }),
    });
    await expect(ensureRunner(deps)).resolves.toEqual({ ok: false, error: expect.any(String) });
  });

  it('never rejects when the reuse-hit chmod throws — does not trust the file, falls through to a download attempt', async () => {
    const deps = fakeDeps({
      exists: vi.fn(() => true),
      readFile: vi.fn(() => new Uint8Array([1, 2, 3])),
      createHash: vi.fn(() => fakeHasher(GOOD_SHA)), // cache-hit digest matches
      chmod: vi.fn(() => { throw new Error('EPERM'); }), // the reuse-hit chmod itself throws
      fetch: vi.fn(async () => { throw new Error('network down'); }), // deterministic outcome
    });
    await expect(ensureRunner(deps)).resolves.toEqual({ ok: false, error: expect.any(String) });
  });

  it('never rejects when deps.randomId() throws — returns ok:false directly, without attempting a download', async () => {
    const deps = fakeDeps({ randomId: vi.fn(() => { throw new Error('crypto unavailable'); }) });
    const res = await ensureRunner(deps);
    expect(res.ok).toBe(false);
    expect(deps.fetch).not.toHaveBeenCalled();
  });

  it('rejects a randomId whose value sanitizes down to a traversal-shaped temp path, without attempting a download', async () => {
    const deps = fakeDeps({ randomId: vi.fn(() => '../../etc/passwd') });
    const res = await ensureRunner(deps);
    expect(res.ok).toBe(false);
    expect(deps.fetch).not.toHaveBeenCalled();
  });

  it('two concurrent ensureRunner calls for the same version each get their own temp path and both end up verified', async () => {
    let counter = 0;
    const randomId = vi.fn(() => `r${counter++}`);
    const writeChunkPaths: string[] = [];
    const chmodPaths: string[] = [];
    const renameCalls: Array<[string, string]> = [];
    const deps = fakeDeps({
      randomId,
      createHash: vi.fn(() => fakeHasher(GOOD_SHA)),
      writeChunk: vi.fn((p: string) => { writeChunkPaths.push(p); }),
      chmod: vi.fn((p: string) => { chmodPaths.push(p); }),
      rename: vi.fn((from: string, to: string) => { renameCalls.push([from, to]); }),
    });

    const [res1, res2] = await Promise.all([ensureRunner(deps), ensureRunner(deps)]);

    expect(res1).toEqual({ ok: true, path: CACHE_PATH });
    expect(res2).toEqual({ ok: true, path: CACHE_PATH });

    // The two calls must never have shared a temp file — each wrote to, chmod'd, and renamed its
    // own uniquely-suffixed path. If they'd shared one fixed ".part" name, this would collapse to
    // a set of size 1 instead of 2.
    const distinctTempPaths = new Set(writeChunkPaths);
    expect(distinctTempPaths.size).toBe(2);
    expect(new Set(chmodPaths)).toEqual(distinctTempPaths);
    expect(renameCalls).toHaveLength(2);
    for (const [from, to] of renameCalls) {
      expect(distinctTempPaths.has(from)).toBe(true);
      expect(to).toBe(CACHE_PATH);
    }
  });
});

describe('resolveReleaseUrl (final review, Important 3)', () => {
  const PROD = 'https://api.getloadkit.com/api/v1/runner-release';

  it('uses the baked-in https feed when the override is unset or blank', () => {
    expect(resolveReleaseUrl(undefined)).toBe(PROD);
    expect(resolveReleaseUrl('   ')).toBe(PROD);
  });

  it('honours an https override', () => {
    expect(resolveReleaseUrl('https://staging.example/api/v1/runner-release')).toBe('https://staging.example/api/v1/runner-release');
  });

  it('THE ATTACK IT CLOSES: a plaintext http override is refused, not used', () => {
    // This feed is the ONE env override that terminates in chmod +x. Over http, an on-path
    // attacker supplies BOTH halves of the trust decision — an https artifact URL they control
    // AND its sha256 — so every downstream defence (https per redirect hop, digest verified
    // before chmod) still passes while executing the attacker's binary, because it was verified
    // against the attacker's own hash.
    expect(resolveReleaseUrl('http://evil.test/runner-release')).toBe(PROD);
  });

  it.each(['http://localhost:3000/api/v1/runner-release', 'ftp://x/release', 'file:///tmp/release.json', 'not a url', 'javascript:alert(1)'])(
    'refuses %s and falls back to the trusted default',
    (bad) => { expect(resolveReleaseUrl(bad)).toBe(PROD); },
  );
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
