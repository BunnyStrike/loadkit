import { UMU_CONFIGURATION_HASH, UMU_PROTON, UMU_RUNTIME_PROFILE } from '../runtime/umu';

export type ManagedGogRoute = {
  hostOs: 'macos' | 'linux';
  contentOs: 'macos' | 'windows';
  gameArch: 'arm64' | 'x64';
  runtime: {
    kind: 'native' | 'proton'; profile: string; version?: string; configurationHash?: string;
  };
};

/** Explicit routes only. An OS label never implies CPU translation or a usable runner. */
export function managedGogRoute(platform: NodeJS.Platform, arch: string): ManagedGogRoute | null {
  if (platform === 'darwin' && arch === 'arm64') return {
    hostOs: 'macos', contentOs: 'macos', gameArch: 'arm64', runtime: { kind: 'native', profile: 'native-arm64' },
  };
  if (platform === 'linux' && arch === 'x64') return {
    hostOs: 'linux', contentOs: 'windows', gameArch: 'x64',
    runtime: { kind: 'proton', profile: UMU_RUNTIME_PROFILE,
      version: `UMU-Proton-${UMU_PROTON.version}`, configurationHash: UMU_CONFIGURATION_HASH },
  };
  return null;
}
