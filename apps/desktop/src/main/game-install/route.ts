import { configurationDigest, type RunnerRelease } from '../runtime/manifest';
import { builtInRunnerRegistry, type RunnerRegistry } from '../runtime/registry';

export function runnerHost(platform: NodeJS.Platform, arch: string) {
  if (!['x64', 'arm64'].includes(arch)) return null;
  const os = platform === 'darwin' ? 'macos' : platform === 'linux' ? 'linux' : platform === 'win32' ? 'windows' : null;
  return os ? { os, arch: arch as 'x64' | 'arm64' } as const : null;
}
export function routeForRelease(release: RunnerRelease) {
  return { release, hostOs: release.host.os, contentOs: release.content.os, gameArch: release.content.arch,
    runtime: { kind: release.adapterId === 'native' ? 'native' as const : 'proton' as const, profile: release.releaseId,
      ...(release.adapterId === 'umu' ? { version: release.components.find(component => component.id === 'proton')?.version,
        configurationHash: configurationDigest(release) } : {}) } };
}
/** Defaults select new installations only. Retries resolve their saved registry identity. */
export function managedRoute(platform: NodeJS.Platform, arch: string, registry: RunnerRegistry = builtInRunnerRegistry) {
  const host = runnerHost(platform, arch), release = host && registry.defaultFor(host);
  return release ? routeForRelease(release) : null;
}
/** Alias kept for the GOG service; the route is store-agnostic. */
export const managedGogRoute = managedRoute;
export type ManagedRoute = NonNullable<ReturnType<typeof managedRoute>>;
export type ManagedGogRoute = ManagedRoute;
