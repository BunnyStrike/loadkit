// @vitest-environment node
import { expect, it } from 'vitest';
import { canonicalJson, configurationDigest, manifestDigest, runnerReleaseSchema } from './manifest';
import { UMU_RUNNER_RELEASE } from './registry';

it('canonicalizes validated JSON with sorted keys, ordered arrays and UTF-8', () => {
  const release = structuredClone(UMU_RUNNER_RELEASE);
  const reordered = Object.fromEntries(Object.entries(release).reverse());
  expect(manifestDigest(reordered)).toBe(manifestDigest(release));
  expect(canonicalJson({ z: 'é', a: [2, 1] })).toBe('{"a":[2,1],"z":"é"}');
  expect(manifestDigest({ ...release, components: [...release.components].reverse() })).not.toBe(manifestDigest(release));
  expect(configurationDigest({ ...release, notes: ['Different annotation'] })).toBe(configurationDigest(release));
  expect(() => canonicalJson({ value: 1.1 })).toThrow();
  expect(() => canonicalJson({ value: undefined })).toThrow();
});

it.each([
  { schemaVersion: 2 }, { releaseId: 'unnamespaced' }, { adapterId: 'wine' }, { adapterContractVersion: 2 }, { surprise: true },
  { host: { os: 'linux', arch: 'arm64' } }, { host: { os: 'macos', arch: 'arm64' } },
  { minimumClientVersion: 'not-semver' },
])('rejects unsupported manifest contracts: %j', patch => {
  expect(runnerReleaseSchema.safeParse({ ...UMU_RUNNER_RELEASE, ...patch }).success).toBe(false);
});

it('rejects unsafe artifact metadata and duplicate identifiers', () => {
  const first = UMU_RUNNER_RELEASE.components[0];
  for (const path of ['../escape', '/absolute', 'a/../b', 'C:/bad', 'a\\b', './a', 'a//b', 'a\0b']) {
    expect(runnerReleaseSchema.safeParse({ ...UMU_RUNNER_RELEASE,
      components: [{ ...first, entrypoint: { ...first.entrypoint, path } }, UMU_RUNNER_RELEASE.components[1]] }).success).toBe(false);
  }
  for (const download of [{ ...first.download, url: 'http://example.test/a' }, { ...first.download, sha256: 'bad' }, { ...first.download, size: 1.2 }]) {
    expect(runnerReleaseSchema.safeParse({ ...UMU_RUNNER_RELEASE, components: [{ ...first, download }, UMU_RUNNER_RELEASE.components[1]] }).success).toBe(false);
  }
  expect(runnerReleaseSchema.safeParse({ ...UMU_RUNNER_RELEASE, components: [first, first] }).success).toBe(false);
  expect(runnerReleaseSchema.safeParse({ ...UMU_RUNNER_RELEASE, dependencies: [...UMU_RUNNER_RELEASE.dependencies, ...UMU_RUNNER_RELEASE.dependencies] }).success).toBe(false);
});
