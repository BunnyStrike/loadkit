import { describe, expect, it } from 'vitest';
import { readArchiveManifestCache, writeArchiveManifestCache } from './archive-manifest-cache';

function fakeFs() {
  const files = new Map<string, Buffer>();
  return {
    files,
    deps: {
      userDataDir: '/u',
      fs: {
        existsSync: (p: string) => files.has(p),
        readFileSync: (p: string) => files.get(p)!,
        writeFileSync: (p: string, b: Buffer | string) => void files.set(p, Buffer.from(b)),
        mkdirSync: () => {},
      },
    },
  };
}

const SHA = 'a'.repeat(64);

describe('archive manifest cache', () => {
  it('stores relative paths by artifact sha and rebases them to the selected install', () => {
    const { deps } = fakeFs();
    writeArchiveManifestCache(SHA, '/games/one', [
      { path: '/games/one/dinput8.dll', size: 2, sha256: 'b'.repeat(64) },
      { path: '/games/one/cfg/patch.ini', size: 5, sha256: 'c'.repeat(64) },
    ], deps);
    expect(readArchiveManifestCache(SHA, '/games/two', deps)).toEqual([
      { path: '/games/two/dinput8.dll', size: 2, sha256: 'b'.repeat(64) },
      { path: '/games/two/cfg/patch.ini', size: 5, sha256: 'c'.repeat(64) },
    ]);
  });

  it('fails closed for invalid shas, corrupt JSON and escaping cached paths', () => {
    const { files, deps } = fakeFs();
    expect(readArchiveManifestCache('../bad', '/games/one', deps)).toBeNull();
    files.set(`/u/loadkit/recipe-manifests/${SHA}.json`, Buffer.from('{bad'));
    expect(readArchiveManifestCache(SHA, '/games/one', deps)).toBeNull();
    files.set(`/u/loadkit/recipe-manifests/${SHA}.json`, Buffer.from(JSON.stringify({ version: 1, files: [{ path: '../escape', size: 1, sha256: SHA }] })));
    expect(readArchiveManifestCache(SHA, '/games/one', deps)).toBeNull();
  });
});
