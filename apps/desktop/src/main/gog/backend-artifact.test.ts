// @vitest-environment node
import { expect, it } from 'vitest';
import { GOG_LINUX_X64_ARTIFACT, GOG_MAC_ARM_ARTIFACT, gogBackendArtifact } from './backend-artifact';

it('pins the qualified gogdl artifact for each managed host route', () => {
  expect(gogBackendArtifact('darwin', 'arm64')).toBe(GOG_MAC_ARM_ARTIFACT);
  expect(gogBackendArtifact('linux', 'x64')).toBe(GOG_LINUX_X64_ARTIFACT);
  expect(gogBackendArtifact('linux', 'arm64')).toBeNull();
  expect(gogBackendArtifact('win32', 'x64')).toBeNull();
});
