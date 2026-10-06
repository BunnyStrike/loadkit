import { GOGDL_REVISION } from './preflight';
/** Official release artifact, verified locally with --version. Real game qualification is separate. */
export const GOG_MAC_ARM_ARTIFACT = {
  revision: GOGDL_REVISION,
  version: '1.3.0',
  sha256: 'a85ae9ef80a3e7840b19a416dd4b3c5db2054508c6147315f1c22faa63a29b38',
  url: 'https://github.com/Heroic-Games-Launcher/heroic-gogdl/releases/download/v1.3.0/gogdl_macos_arm64',
} as const;

export const GOG_LINUX_X64_ARTIFACT = {
  revision: GOGDL_REVISION,
  version: '1.3.0',
  sha256: 'cba013d42767c808237c437335ab1d56f58405d07e8f37b3324d264ea5c49655',
  url: 'https://github.com/Heroic-Games-Launcher/heroic-gogdl/releases/download/v1.3.0/gogdl_linux_x86_64',
} as const;

export function gogBackendArtifact(platform: NodeJS.Platform, arch: string) {
  if (platform === 'darwin' && arch === 'arm64') return GOG_MAC_ARM_ARTIFACT;
  if (platform === 'linux' && arch === 'x64') return GOG_LINUX_X64_ARTIFACT;
  return null;
}
