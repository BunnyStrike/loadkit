import { manifestDigest, runnerPlatformSchema, runnerReleaseSchema, sha256Schema, type RunnerPlatform, type RunnerRelease } from './manifest';
import { GE_PROTON, UMU_CONFIGURATION_HASH, UMU_LAUNCHER, UMU_PROTON, UMU_RUNTIME_PROFILE } from './umu';

export interface RunnerDefault { host: RunnerPlatform; content: RunnerPlatform; releaseId: string; manifestDigest: string }
/** Native's historical missing digest stays missing. */
export interface LegacyRunnerMapping { profile: string; releaseId: string; manifestDigest: string; configurationDigest?: string }
function freeze<T>(value: T): T {
  if (value && typeof value === 'object') {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
}
const platformKey = (platform: RunnerPlatform) => `${platform.os}/${platform.arch}`;
const routeKey = (host: RunnerPlatform, content: RunnerPlatform) => `${platformKey(host)}:${platformKey(content)}`;

/** Immutable application-owned allow-list. Receipts request resolve; they never register artifacts.
 * Defaults are separate pointers consulted only for new installation selections.
 */
export class RunnerRegistry {
  private readonly releases = new Map<string, { digest: string; release: RunnerRelease }>();
  private readonly defaults = new Map<string, RunnerRelease>();
  private readonly legacyMappings = new Map<string, LegacyRunnerMapping>();
  constructor(releases: readonly unknown[], defaults: readonly RunnerDefault[], legacyMappings: readonly LegacyRunnerMapping[] = []) {
    for (const input of releases) {
      const release = runnerReleaseSchema.parse(input), digest = manifestDigest(release);
      const existing = this.releases.get(release.releaseId);
      if (existing && existing.digest !== digest) throw new Error(`Changed manifest for release ID ${release.releaseId}`);
      this.releases.set(release.releaseId, { digest, release: freeze(release) });
    }
    for (const pointer of defaults) {
      const host = runnerPlatformSchema.parse(pointer.host), content = runnerPlatformSchema.parse(pointer.content);
      const release = this.resolve(pointer.releaseId, pointer.manifestDigest);
      if (!release || routeKey(host, content) !== routeKey(release.host, release.content)) throw new Error('Invalid runner default identity or capability');
      const key = routeKey(host, content);
      if (this.defaults.has(key)) throw new Error('Duplicate runner default');
      this.defaults.set(key, release);
    }
    for (const mapping of legacyMappings) {
      if (!mapping.profile || mapping.profile.length > 256 || !this.resolve(mapping.releaseId, mapping.manifestDigest)
        || (mapping.configurationDigest !== undefined && !sha256Schema.safeParse(mapping.configurationDigest).success))
        throw new Error('Invalid legacy runner mapping');
      if (this.legacyMappings.has(mapping.profile)) throw new Error('Duplicate legacy runner profile');
      this.legacyMappings.set(mapping.profile, freeze({ ...mapping }));
    }
  }
  /** Unknown/changed identities never fall back to a default. */
  resolve(releaseId: string, digest: string): RunnerRelease | undefined {
    const record = this.releases.get(releaseId);
    return record?.digest === digest ? record.release : undefined;
  }
  /** Application-owned lookup by release id, for explicit runner choice. Never from saved records. */
  byReleaseId(releaseId: string): RunnerRelease | undefined { return this.releases.get(releaseId)?.release; }
  /** New installs only; unsupported or ambiguous routes have no default. */
  defaultFor(host: RunnerPlatform, content?: RunnerPlatform): RunnerRelease | undefined {
    if (!runnerPlatformSchema.safeParse(host).success || (content && !runnerPlatformSchema.safeParse(content).success)) return undefined;
    if (content) return this.defaults.get(routeKey(host, content));
    const candidates = [...this.defaults.values()].filter(release => platformKey(release.host) === platformKey(host));
    return candidates.length === 1 ? candidates[0] : undefined;
  }
  legacy(profile: string): LegacyRunnerMapping | undefined { return this.legacyMappings.get(profile); }
}

export const NATIVE_RUNNER_RELEASE: RunnerRelease = freeze(runnerReleaseSchema.parse({
  schemaVersion: 1, releaseId: 'loadkit:native-macos-arm64-v1', version: '1.0.0', adapterId: 'native', adapterContractVersion: 1,
  host: { os: 'macos', arch: 'arm64' }, content: { os: 'macos', arch: 'arm64' }, components: [], dependencies: [],
  configuration: { schemaVersion: 1, revision: 1, allowedSettings: { runtimeUpdates: false, prefix: 'none' }, inheritedEnvironment: { variables: [], prefixes: [] } },
  minimumClientVersion: '0.1.43', minimumAdapterContractVersion: 1,
  provenance: { publisher: 'Loadkit', sourceUrl: 'https://github.com/BunnyStrike/rig' },
  redistribution: { policy: 'no-artifacts', notes: 'Uses the verified native ARM64 game executable.' }, notes: [],
}));
export const UMU_RUNNER_RELEASE: RunnerRelease = freeze(runnerReleaseSchema.parse({
  schemaVersion: 1, releaseId: `loadkit:umu-${UMU_LAUNCHER.version}-proton-${UMU_PROTON.version}`, version: UMU_LAUNCHER.version,
  adapterId: 'umu', adapterContractVersion: 1, host: { os: 'linux', arch: 'x64' }, content: { os: 'windows', arch: 'x64' },
  components: [
    { id: 'launcher', version: UMU_LAUNCHER.version, download: { url: UMU_LAUNCHER.url, size: UMU_LAUNCHER.size, sha256: UMU_LAUNCHER.archiveSha256 },
      archive: { format: 'tar', root: 'umu' }, entrypoint: { path: 'umu-run', sha256: UMU_LAUNCHER.executableSha256 } },
    { id: 'proton', version: UMU_PROTON.version, download: { url: UMU_PROTON.url, size: UMU_PROTON.size, sha256: UMU_PROTON.archiveSha256 },
      archive: { format: 'tar.gz', root: UMU_PROTON.directory }, entrypoint: { path: 'proton', sha256: UMU_PROTON.executableSha256 } },
  ],
  dependencies: [{ id: 'steam-runtime', policy: 'observed' }],
  configuration: { schemaVersion: 1, revision: 1, allowedSettings: { runtimeUpdates: false, prefix: 'per-game' },
    inheritedEnvironment: {
      variables: ['HOME', 'PATH', 'USER', 'LOGNAME', 'LANG', 'LC_ALL', 'DISPLAY', 'WAYLAND_DISPLAY', 'XAUTHORITY', 'XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS', 'PULSE_SERVER', 'PIPEWIRE_RUNTIME_DIR'],
      prefixes: ['STEAM', 'Steam', 'SDL_', 'GAMESCOPE', 'MANGOHUD', 'VK_', '__GL_'],
    } },
  minimumClientVersion: '0.1.43', minimumAdapterContractVersion: 1,
  provenance: { publisher: 'Open Wine Components', sourceUrl: 'https://github.com/Open-Wine-Components/umu-launcher' },
  redistribution: { policy: 'upstream-download', notes: 'Downloads verified artifacts from upstream; no bundled redistribution.' },
  notes: ['Steam Runtime metadata is observed locally; its content is not pinned by this manifest.'],
}));
/** Interim, non-default: same launcher and configuration as UMU, different Proton. Metadata lives in runner-metadata.ts. */
export const GE_PROTON_RUNNER_RELEASE: RunnerRelease = freeze(runnerReleaseSchema.parse({
  ...UMU_RUNNER_RELEASE, releaseId: `loadkit:umu-${UMU_LAUNCHER.version}-proton-${GE_PROTON.version}`,
  components: [
    UMU_RUNNER_RELEASE.components[0],
    { id: 'proton', version: GE_PROTON.version, download: { url: GE_PROTON.url, size: GE_PROTON.size, sha256: GE_PROTON.archiveSha256 },
      archive: { format: 'tar.gz', root: GE_PROTON.directory }, entrypoint: { path: 'proton', sha256: GE_PROTON.executableSha256 } },
  ],
}));
const defaultReleases = [NATIVE_RUNNER_RELEASE, UMU_RUNNER_RELEASE];
const builtIns = [...defaultReleases, GE_PROTON_RUNNER_RELEASE];
export const builtInRunnerRegistry = new RunnerRegistry(builtIns,
  defaultReleases.map(release => ({ host: release.host, content: release.content, releaseId: release.releaseId, manifestDigest: manifestDigest(release) })),
  [
    { profile: 'native-arm64', releaseId: NATIVE_RUNNER_RELEASE.releaseId, manifestDigest: manifestDigest(NATIVE_RUNNER_RELEASE) },
    { profile: UMU_RUNTIME_PROFILE, releaseId: UMU_RUNNER_RELEASE.releaseId, manifestDigest: manifestDigest(UMU_RUNNER_RELEASE), configurationDigest: UMU_CONFIGURATION_HASH },
  ]);
