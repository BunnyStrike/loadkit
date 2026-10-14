/** Upstream release asset, sha256 from the GitHub release API (2026-10-13). A Python zipapp:
 *  run it as `/usr/bin/python3 -I <file>`, never directly, so PATH cannot pick the interpreter. */
export const LEGENDARY_REVISION = 'legendary-0.21.1';
export const LEGENDARY_LINUX_X64_ARTIFACT = {
  revision: LEGENDARY_REVISION,
  version: '0.21.1',
  sha256: 'dbed33bbe96031e65858233e4badf0a1d401bb6cb0cc995d1237cf3a0c826a45',
  url: 'https://github.com/legendary-gl/legendary/releases/download/0.21.1/legendary_linux_x64',
} as const;
export function legendaryBackendArtifact(platform: NodeJS.Platform, arch: string) {
  return platform === 'linux' && arch === 'x64' ? LEGENDARY_LINUX_X64_ARTIFACT : null;
}
