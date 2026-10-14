import { describe, expect, it } from 'vitest';
import { manifestDigest } from './manifest';
import { builtInRunnerRegistry, GE_PROTON_RUNNER_RELEASE, NATIVE_RUNNER_RELEASE, UMU_RUNNER_RELEASE } from './registry';
import { RUNNER_METADATA, runnerMetadata } from './runner-metadata';

// Captured at HEAD before this task; existing installs pin these digests.
const UMU_DIGEST_AT_HEAD = '4c7d636092feb6e79edc62cfbce23bf046516298c0d241b07e535457968099e5';
const NATIVE_DIGEST_AT_HEAD = 'c34af625954ba3f494a7bcdf15ae9d283cc328ea13b159910997beb418887e28';
const linux = { os: 'linux', arch: 'x64' } as const, windows = { os: 'windows', arch: 'x64' } as const;

describe('runner metadata and GE-Proton release', () => {
  it('leaves existing manifests byte-identical', () => {
    expect(manifestDigest(UMU_RUNNER_RELEASE)).toBe(UMU_DIGEST_AT_HEAD);
    expect(manifestDigest(NATIVE_RUNNER_RELEASE)).toBe(NATIVE_DIGEST_AT_HEAD);
  });
  it('resolves GE by id+digest but keeps UMU the default', () => {
    expect(builtInRunnerRegistry.resolve(GE_PROTON_RUNNER_RELEASE.releaseId, manifestDigest(GE_PROTON_RUNNER_RELEASE))).toBeDefined();
    expect(GE_PROTON_RUNNER_RELEASE.releaseId).toBe('loadkit:umu-1.4.4-proton-GE-Proton11-9');
    expect(builtInRunnerRegistry.defaultFor(linux, windows)?.releaseId).toBe(UMU_RUNNER_RELEASE.releaseId);
    expect(builtInRunnerRegistry.defaultFor(linux)?.releaseId).toBe(UMU_RUNNER_RELEASE.releaseId);
  });
  it('shares the launcher and configuration with UMU, with its own pinned proton', () => {
    const [launcher, proton] = GE_PROTON_RUNNER_RELEASE.components;
    expect(launcher).toEqual(UMU_RUNNER_RELEASE.components[0]);
    expect(GE_PROTON_RUNNER_RELEASE.configuration).toEqual(UMU_RUNNER_RELEASE.configuration);
    expect(proton).toMatchObject({
      id: 'proton', version: 'GE-Proton11-9',
      download: { size: 564_697_280, sha256: 'b2cf4a632a70ec321cdb9904fa396a2a45d4061129f9fdc89d8a27ea5ceeb9d6' },
      archive: { format: 'tar.gz', root: 'GE-Proton11-9-x86_64' },
      entrypoint: { path: 'proton', sha256: '907e63fe43e8f10b2c35bce4b3c6f382f6b72254891d97ae29c52ed58508a59f' },
    });
    expect(proton!.download.url).toBe('https://github.com/GloriousEggroll/proton-ge-custom/releases/download/GE-Proton11-9/GE-Proton11-9-x86_64.tar.gz');
  });
  it('has metadata for every registry release', () => {
    // Native has no Proton build, so only the umu-adapter releases carry metadata.
    for (const release of [UMU_RUNNER_RELEASE, GE_PROTON_RUNNER_RELEASE]) expect(runnerMetadata(release.releaseId)).toBeDefined();
    expect(runnerMetadata('nope')).toBeUndefined();
  });
  it('carries the specified values', () => {
    expect(runnerMetadata(UMU_RUNNER_RELEASE.releaseId)).toEqual({ releaseId: UMU_RUNNER_RELEASE.releaseId, label: 'UMU-Proton 10.0-4', protonVersion: '10.0-4', order: 1000, capabilities: [] });
    const ge = runnerMetadata(GE_PROTON_RUNNER_RELEASE.releaseId)!;
    expect(ge).toMatchObject({ label: 'GE-Proton 11-9', protonVersion: 'GE-Proton11-9', order: 1109, capabilities: ['fsr4-upgrade'] });
    expect(ge.interim?.removeWhen).toContain('signed catalog');
    expect(new Set(RUNNER_METADATA.map(m => m.releaseId)).size).toBe(RUNNER_METADATA.length);
  });
});
