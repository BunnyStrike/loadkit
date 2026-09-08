import { describe, expect, it, vi } from 'vitest';
import { planArtifact, writeArtifact, type ArtifactFetchResponse, type ArtifactWriteDeps } from './artifact';
import type { StepEntry } from '../../shared/types';
import type { MachineFacts, PlannedChange } from './types';

const facts: MachineFacts = { installDir: '/games/foo' };

const ARTIFACT = { name: 'fixup.dll', originUrl: 'https://origin.example/fixup.dll', sha256: 'ABCDEF01' };

const step = (overrides: Partial<StepEntry> = {}): StepEntry => ({
  kind: 'artifact',
  artifact: ARTIFACT,
  artifactDest: 'plugins/fixup.dll',
  ...overrides,
});

describe('planArtifact — required fields', () => {
  it('returns manual when artifact is missing', () => {
    const r = planArtifact(step({ artifact: undefined }), 0, facts);
    expect(r.status).toBe('manual');
  });

  it('returns manual when artifactDest is missing', () => {
    const r = planArtifact(step({ artifactDest: undefined }), 0, facts);
    expect(r.status).toBe('manual');
  });
});

describe('planArtifact — path traversal guard', () => {
  it('refuses an artifactDest that escapes the install dir', () => {
    const r = planArtifact(step({ artifactDest: '../../etc/cron.d/x' }), 0, facts);
    expect(r.status).toBe('refused');
  });

  it('refuses an absolute-looking escape via nested traversal', () => {
    const r = planArtifact(step({ artifactDest: 'sub/../../outside.dll' }), 0, facts);
    expect(r.status).toBe('refused');
  });
});

describe('planArtifact — happy path', () => {
  it('plans a download to the resolved target path', () => {
    const r = planArtifact(step(), 3, facts);
    expect(r.status).toBe('planned');
    if (r.status !== 'planned') return;
    if (r.change.kind !== 'artifact') return;
    expect(r.change.stepIndex).toBe(3);
    expect(r.change.targetPath).toBe('/games/foo/plugins/fixup.dll');
    expect(r.change.artifact).toEqual(ARTIFACT);
    expect(r.change.summary).toMatch(/fixup\.dll/);
    expect(r.change.summary).toMatch(/plugins\/fixup\.dll/);
  });
});

describe('planArtifact — the <downloads>/ token', () => {
  const withDownloads: MachineFacts = { installDir: '/games/foo', downloadsDir: '/home/deck/Downloads' };

  it('resolves under the Downloads folder, never inside the game folder', () => {
    const r = planArtifact(step({ artifactDest: '<downloads>/XTEAther-standalone.zip' }), 0, withDownloads);
    expect(r.status).toBe('planned');
    if (r.status !== 'planned' || r.change.kind !== 'artifact') return;
    expect(r.change.targetPath).toBe('/home/deck/Downloads/XTEAther-standalone.zip');
    expect(r.change.targetPath).not.toContain('<downloads>');
    expect(r.change.summary).toMatch(/<downloads>\/XTEAther-standalone\.zip/);
  });

  it('applies the same escape guard to the Downloads folder', () => {
    const r = planArtifact(step({ artifactDest: '<downloads>/../.bashrc' }), 0, withDownloads);
    expect(r.status).toBe('refused');
  });

  it('falls back to manual (not refused) when no Downloads folder is known', () => {
    const r = planArtifact(step({ artifactDest: '<downloads>/x.zip' }), 0, facts);
    expect(r.status).toBe('manual');
    if (r.status !== 'manual') return;
    expect(r.reason).toMatch(/Downloads/);
  });

  it('only recognises the token as a leading path segment', () => {
    // A file that merely CONTAINS the text stays relative to the install dir, guarded as before.
    const r = planArtifact(step({ artifactDest: 'mods/<downloads>/x.zip' }), 0, withDownloads);
    expect(r.status).toBe('planned');
    if (r.status !== 'planned' || r.change.kind !== 'artifact') return;
    expect(r.change.targetPath).toBe('/games/foo/mods/<downloads>/x.zip');
  });
});

describe('planArtifact — purity', () => {
  it('takes no fetch-capable deps at all (signature has no deps param)', () => {
    // planArtifact(step, stepIndex, facts) — 3 args, none of which is a deps object with fetch.
    expect(planArtifact.length).toBe(3);
  });
});

function fakeChange(overrides: Partial<Extract<PlannedChange, { kind: 'artifact' }>> = {}) {
  return {
    kind: 'artifact' as const,
    stepIndex: 0,
    targetPath: '/games/foo/plugins/fixup.dll',
    artifact: ARTIFACT,
    summary: 'Download fixup.dll to plugins/fixup.dll',
    ...overrides,
  };
}

function okResponse(url: string, bytes: Buffer): ArtifactFetchResponse {
  return { ok: true, status: 200, url, arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer };
}

function fakeWriteDeps(overrides: Partial<ArtifactWriteDeps> = {}): ArtifactWriteDeps & {
  calls: { writeFile: [string, Buffer][]; rename: [string, string][]; mkdirSync: [string, object][]; fetch: string[] };
} {
  const calls = {
    writeFile: [] as [string, Buffer][],
    rename: [] as [string, string][],
    mkdirSync: [] as [string, object][],
    fetch: [] as string[],
  };
  const bytes = Buffer.from('verified-bytes');
  const base: ArtifactWriteDeps = {
    fetch: vi.fn(async (url: string) => {
      calls.fetch.push(url);
      return okResponse(url, bytes);
    }),
    sha256: vi.fn(() => 'abcdef01'),
    writeFile: vi.fn((p: string, b: Buffer) => void calls.writeFile.push([p, b])),
    mkdirSync: vi.fn((p: string, o: object) => void calls.mkdirSync.push([p, o])),
    rename: vi.fn((from: string, to: string) => void calls.rename.push([from, to])),
  };
  return { ...base, ...overrides, calls };
}

describe('writeArtifact — happy path', () => {
  it('verifies the digest and writes via temp+rename to targetPath', async () => {
    const deps = fakeWriteDeps();
    const change = fakeChange();
    await writeArtifact(change, deps);

    expect(deps.calls.fetch).toEqual(['https://origin.example/fixup.dll']);
    expect(deps.calls.mkdirSync).toEqual([['/games/foo/plugins', { recursive: true }]]);
    expect(deps.calls.writeFile).toHaveLength(1);
    expect(deps.calls.writeFile[0][0]).toBe('/games/foo/plugins/fixup.dll.tmp');
    expect(deps.calls.writeFile[0][1].toString()).toBe('verified-bytes');
    expect(deps.calls.rename).toEqual([['/games/foo/plugins/fixup.dll.tmp', '/games/foo/plugins/fixup.dll']]);
  });

  it('prefers hostedUrl over originUrl when both are present', async () => {
    const deps = fakeWriteDeps();
    const change = fakeChange({
      artifact: { ...ARTIFACT, hostedUrl: 'https://cdn.example/fixup.dll' },
    });
    await writeArtifact(change, deps);
    expect(deps.calls.fetch).toEqual(['https://cdn.example/fixup.dll']);
  });

  it('sha256 compare is case-insensitive', async () => {
    const deps = fakeWriteDeps({ sha256: vi.fn(() => 'aBcDeF01') }); // mixed case vs. ARTIFACT.sha256's 'ABCDEF01'
    const change = fakeChange();
    await expect(writeArtifact(change, deps)).resolves.toBeUndefined();
  });
});

describe('writeArtifact — sha256 verification', () => {
  it('throws on a mismatch and never writes anything', async () => {
    const deps = fakeWriteDeps({ sha256: vi.fn(() => 'ffffffff') });
    const change = fakeChange();
    await expect(writeArtifact(change, deps)).rejects.toThrow(/sha256 mismatch/i);
    expect(deps.calls.writeFile).toHaveLength(0);
    expect(deps.calls.rename).toHaveLength(0);
    expect(deps.calls.mkdirSync).toHaveLength(0);
  });
});

describe('writeArtifact — https enforcement', () => {
  it('rejects a non-https originUrl before ever calling fetch', async () => {
    const deps = fakeWriteDeps();
    const change = fakeChange({ artifact: { ...ARTIFACT, originUrl: 'http://origin.example/fixup.dll' } });
    await expect(writeArtifact(change, deps)).rejects.toThrow(/https/i);
    expect(deps.calls.fetch).toHaveLength(0);
    expect(deps.calls.writeFile).toHaveLength(0);
  });

  it('rejects a non-https hostedUrl before ever calling fetch', async () => {
    const deps = fakeWriteDeps();
    const change = fakeChange({ artifact: { ...ARTIFACT, hostedUrl: 'http://cdn.example/fixup.dll' } });
    await expect(writeArtifact(change, deps)).rejects.toThrow(/https/i);
    expect(deps.calls.fetch).toHaveLength(0);
  });

  it('rejects a malformed URL the same way as non-https', async () => {
    const deps = fakeWriteDeps();
    const change = fakeChange({ artifact: { ...ARTIFACT, originUrl: 'not-a-url' } });
    await expect(writeArtifact(change, deps)).rejects.toThrow(/https/i);
    expect(deps.calls.fetch).toHaveLength(0);
  });

  it('rejects when the response redirected to a non-https final URL, after fetch was called', async () => {
    const deps = fakeWriteDeps({
      fetch: vi.fn(async (url: string) => ({
        ok: true,
        status: 200,
        url: 'http://mitm.example/fixup.dll', // redirected off https
        arrayBuffer: async () => Buffer.from('bytes').buffer as ArrayBuffer,
      })),
    });
    const change = fakeChange();
    await expect(writeArtifact(change, deps)).rejects.toThrow(/https/i);
    expect(deps.calls.writeFile).toHaveLength(0);
    expect(deps.calls.rename).toHaveLength(0);
  });
});

describe('writeArtifact — fetch failure', () => {
  it('throws when the response is not ok, and never writes', async () => {
    const deps = fakeWriteDeps({
      fetch: vi.fn(async (url: string) => ({
        ok: false,
        status: 404,
        url,
        arrayBuffer: async () => Buffer.from('').buffer as ArrayBuffer,
      })),
    });
    const change = fakeChange();
    await expect(writeArtifact(change, deps)).rejects.toThrow(/404/);
    expect(deps.calls.writeFile).toHaveLength(0);
  });
});
