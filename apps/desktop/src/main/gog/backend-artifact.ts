import { GOGDL_REVISION } from './preflight';
/** Official release artifact, verified locally with --version. Real game qualification is separate. */
export const GOG_MAC_ARM_ARTIFACT = {
  revision: GOGDL_REVISION,
  version: '1.3.0',
  sha256: 'a85ae9ef80a3e7840b19a416dd4b3c5db2054508c6147315f1c22faa63a29b38',
  url: 'https://github.com/Heroic-Games-Launcher/heroic-gogdl/releases/download/v1.3.0/gogdl_macos_arm64',
} as const;
