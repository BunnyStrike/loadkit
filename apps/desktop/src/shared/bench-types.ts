// The desktop's copy of the wire shape served by GET /api/v1/benchmark-targets (loadkit-catalog's
// Task 2 route). Lives in its own file rather than shared/types.ts for two reasons: it is a
// separate concern (rigbench, not the app catalog), and lane/loadkit-assets is concurrently
// editing types.ts — colliding with that file here would block both lanes for no reason.
//
// Deliberately re-declared rather than imported across apps/loadkit-catalog/lib/benchmark-target-entry.ts
// (separate app, separate deploy — no cross-app import), same convention as AppEntry mirroring
// CatalogEntry. Must be kept structurally in lockstep with that mapper's toBenchmarkTarget output,
// field-for-field, since the route serializes it verbatim as the wire JSON. A drift here silently
// yields undefined fields at runtime, not a type error.
export interface BenchmarkTarget {
  id: string;
  gameSlug: string;
  // The Steam app id the target's game is attached to, when known. Optional because a target can
  // exist before its game has a Steam app id filled in — see benchmark-target-entry.ts.
  steamAppId?: string;
  rigbenchRecipeId: string;
  recipeBody: string;
  routeBody?: string;
  appliesTo: string[];
  minRigbenchVersion?: string;
  requiresSession: 'game' | 'desktop' | 'any';
  verifiedBuildId?: string;
  verifiedBuildLabel?: string;
  buildMismatchPolicy: 'refuse' | 'warn';
}

// The desktop's copy of the wire shape served by GET /api/v1/runner-release (loadkit-catalog's
// Task 2 route, RunnerReleaseResponse in that file). Re-declared rather than imported across apps
// — same convention and same reasons as BenchmarkTarget above.
//
// `platform` is deliberately 'linux' | 'windows' only — no 'darwin'. There is no rigbench darwin
// build and there never will be; runner.ts's ensureRunner returns ok:false on macOS before this
// feed is ever consulted, so the enum simply has no macOS value to offer.
export type RunnerPlatform = 'linux' | 'windows';
export type RunnerArch = 'amd64' | 'arm64';

export interface RunnerArtifact {
  platform: RunnerPlatform;
  arch: RunnerArch;
  url: string;
  sha256: string;
}

export interface RunnerRelease {
  version: string;
  artifacts: RunnerArtifact[];
}
