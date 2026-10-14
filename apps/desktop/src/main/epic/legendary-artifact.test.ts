import { describe, expect, it } from 'vitest';
import { LEGENDARY_LINUX_X64_ARTIFACT, LEGENDARY_REVISION, legendaryBackendArtifact } from './legendary-artifact';

describe('legendaryBackendArtifact', () => {
  it('pins 0.21.1 for x64 Linux only', () => {
    expect(legendaryBackendArtifact('linux', 'x64')).toBe(LEGENDARY_LINUX_X64_ARTIFACT);
    expect(legendaryBackendArtifact('linux', 'arm64')).toBeNull();
    expect(legendaryBackendArtifact('darwin', 'arm64')).toBeNull();
    expect(LEGENDARY_LINUX_X64_ARTIFACT).toEqual({ revision: LEGENDARY_REVISION, version: '0.21.1',
      sha256: 'dbed33bbe96031e65858233e4badf0a1d401bb6cb0cc995d1237cf3a0c826a45',
      url: 'https://github.com/legendary-gl/legendary/releases/download/0.21.1/legendary_linux_x64' });
  });
});
