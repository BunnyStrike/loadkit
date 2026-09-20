// @vitest-environment node
import { expect, it } from 'vitest';
import { UMU_CONFIGURATION_HASH, UMU_RUNTIME_PROFILE } from '../runtime/umu';
import { managedGogRoute } from './route';

it('selects native Apple Silicon content without a translation runtime', () => {
  expect(managedGogRoute('darwin', 'arm64')).toEqual({ hostOs: 'macos', contentOs: 'macos', gameArch: 'arm64',
    runtime: { kind: 'native', profile: 'native-arm64' } });
});

it('selects pinned Windows content through managed Proton on x64 Linux', () => {
  expect(managedGogRoute('linux', 'x64')).toMatchObject({ hostOs: 'linux', contentOs: 'windows', gameArch: 'x64',
    runtime: { kind: 'proton', profile: UMU_RUNTIME_PROFILE, version: 'UMU-Proton-10.0-4', configurationHash: UMU_CONFIGURATION_HASH } });
});

it('does not invent unqualified Intel Mac, ARM Linux, or Windows routes', () => {
  expect(managedGogRoute('darwin', 'x64')).toBeNull();
  expect(managedGogRoute('linux', 'arm64')).toBeNull();
  expect(managedGogRoute('win32', 'x64')).toBeNull();
});
