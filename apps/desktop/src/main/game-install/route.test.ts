// @vitest-environment node
import { expect, it } from 'vitest';
import { NATIVE_RUNNER_RELEASE, UMU_RUNNER_RELEASE } from '../runtime/registry';
import { configurationDigest } from '../runtime/manifest';
import { managedGogRoute } from './route';

it('selects native Apple Silicon content without a translation runtime', () => {
  expect(managedGogRoute('darwin', 'arm64')).toMatchObject({ hostOs: 'macos', contentOs: 'macos', gameArch: 'arm64',
    runtime: { kind: 'native', profile: NATIVE_RUNNER_RELEASE.releaseId } });
});

it('selects pinned Windows content through managed Proton on x64 Linux', () => {
  expect(managedGogRoute('linux', 'x64')).toMatchObject({ hostOs: 'linux', contentOs: 'windows', gameArch: 'x64',
    runtime: { kind: 'proton', profile: UMU_RUNNER_RELEASE.releaseId, version: '10.0-4', configurationHash: configurationDigest(UMU_RUNNER_RELEASE) } });
});

it('does not invent unqualified Intel Mac, ARM Linux, or Windows routes', () => {
  expect(managedGogRoute('darwin', 'x64')).toBeNull();
  expect(managedGogRoute('linux', 'arm64')).toBeNull();
  expect(managedGogRoute('win32', 'x64')).toBeNull();
});
