import type { BenchmarkOutcome, BenchmarkStartResult, BenchmarkTarget, ReattachResult } from '../../shared/bench-types';
import type { DeviceClassSlug, OSPlatform } from '../../shared/types';
import { preflight, type PreflightContext } from './preflight';
import { findTargetForSlug } from './targets';

// Orchestrates Tasks 3-6 (targets/runner/preflight/license/run) into the three operations Task 7
// exposes over IPC (see main/index.ts's createBenchmarkService() call and preload/index.ts).
// Deliberately its OWN small interface for every dependency, exactly like run.ts's RunDeps and
// installer/index.ts's InstallerDeps — the Electron-coupled pieces (destroying/recreating the
// window, spawning rigbench, touching the filesystem) live in main/index.ts's wiring, so this
// module runs and is unit-tested without Electron.

/** The subset of PlatformInfo (platform.ts) preflight actually needs, translated to the
 *  'game' | 'desktop' vocabulary BenchmarkTarget.requiresSession already uses by the caller (see
 *  main/index.ts) rather than here — this module doesn't know what `isGameMode` means, only what
 *  `session` means, mirroring preflight.ts's own PreflightContext.session doc comment. */
export interface PlatformSnapshot {
  os: OSPlatform;
  deviceClass: DeviceClassSlug;
  session: 'game' | 'desktop';
}

export interface BenchmarkServiceDeps {
  /** Live-fetch + TTL-cached benchmark targets (targets.ts's loadBenchmarkTargets). Never throws;
   *  fails open to []. */
  loadTargets: () => Promise<BenchmarkTarget[]>;
  getPlatform: () => Promise<PlatformSnapshot>;
  /** steam-build.ts's readInstalledBuildId, pre-bound to a Steam root lookup — null for "unknown"
   *  (unreadable/absent/unparseable manifest, or no steamAppId to look up at all), which
   *  preflight.ts already treats identically to a genuine mismatch. Takes `undefined` because a
   *  target's `steamAppId` is itself optional (see bench-types.ts's BenchmarkTarget comment: a
   *  target can exist before its game has one filled in). */
  getInstalledBuildId: (steamAppId: string | undefined) => string | null;
  /** license.ts's checkBenchmarkPermitted().permitted — always true in Layer 1 (see that file's
   *  header comment on why the seam exists anyway). */
  checkPermitted: () => boolean;
  /** run.ts's reattach(), pre-bound to real fs/process deps. Called at the START of start() too
   *  (not only by the renderer's own on-mount check) so a second, independent call site cannot
   *  race past a genuinely in-progress run — see ReattachResult's doc comment for why two drivers
   *  on one box produce bogus timeouts and phantom bundles. */
  reattach: () => Promise<ReattachResult>;
  /** runner.ts's ensureRunner(), pre-bound to real fetch/fs deps for this platform/arch. */
  ensureRunner: () => Promise<{ ok: true; path: string } | { ok: false; error: string }>;
  /** Runs `<binaryPath> doctor --json` and reports whether it reported a failing check.
   *  `undefined` (not merely `false`) means "couldn't run doctor at all" — preflight.ts treats a
   *  missing doctorOk as passing (see its own doc comment), which is correct here: a binary
   *  ensureRunner just verified but that doesn't support `doctor` yet (or a machine doctor
   *  legitimately can't run on) must not be reported as a FAILING check, which is a stronger,
   *  more specific claim than "we couldn't check". */
  runDoctor: (binaryPath: string) => boolean | undefined;
  /** Writes target.recipeBody (and routeBody, if present) to disk and returns where, so the run
   *  can point rigbench's `--recipes`/`--routes` at them. May throw (e.g. an invalid
   *  rigbenchRecipeId from a blind-cast HTTP feed) — start() catches this and reports it as a
   *  'failed' outcome rather than letting it escape as a rejected IPC call. */
  materializeRecipe: (target: BenchmarkTarget) => { recipesDir: string; routesDir?: string };
  /** Spawns rigbench detached, destroys/recreates the window, and reads the status file once —
   *  run.ts's startBenchmark, pre-bound to the target's materialized recipe location and the
   *  verified binary path. Never rejects (see run.ts's own "never rejects" contract). */
  runBenchmark: (
    target: BenchmarkTarget,
    binaryPath: string,
    materialized: { recipesDir: string; routesDir?: string },
  ) => Promise<BenchmarkOutcome>;
}

export interface BenchmarkService {
  getTarget(gameSlug: string): Promise<BenchmarkTarget | null>;
  start(gameSlug: string): Promise<BenchmarkStartResult>;
  reattach(): Promise<ReattachResult>;
}

function toPreflightContext(platform: PlatformSnapshot, installedBuildId: string | null): PreflightContext {
  return { os: platform.os, deviceClass: platform.deviceClass, session: platform.session, installedBuildId };
}

/** Wire Tasks 3-6 into the three operations the renderer calls. See BenchmarkServiceDeps for what
 *  each injected dependency does and why it is its own small interface. */
export function createBenchmarkService(deps: BenchmarkServiceDeps): BenchmarkService {
  async function getTarget(gameSlug: string): Promise<BenchmarkTarget | null> {
    const targets = await deps.loadTargets();
    return findTargetForSlug(targets, gameSlug) ?? null;
  }

  return {
    getTarget,
    reattach: () => deps.reattach(),

    async start(gameSlug: string): Promise<BenchmarkStartResult> {
      // license.ts is the single permission check-point every run entry point passes through
      // (see that file's header comment) — checked first, before anything else does any work.
      if (!deps.checkPermitted()) return { status: 'not-permitted' };

      // Re-checked here, not merely trusted from whatever the renderer last saw on mount: the
      // renderer's own guard (Task 7's UI) can be stale by the time the user presses Start, and
      // two rigbench processes driving the same game at once produces bogus timeouts and phantom
      // bundles (see ReattachResult's doc comment). This is the trust boundary; validate at it.
      const reattachResult = await deps.reattach();
      if (reattachResult.status === 'in-progress') return { status: 'in-progress' };

      const target = await getTarget(gameSlug);
      if (!target) return { status: 'no-target' };

      const platform = await deps.getPlatform();
      const installedBuildId = deps.getInstalledBuildId(target.steamAppId);
      const baseCtx = toPreflightContext(platform, installedBuildId);

      // Cheapest checks first (OS, device class, session, build), exactly as preflight.ts's own
      // doc comment prescribes — runnerAvailable/doctorOk are left unset (they default to
      // "passing", see PreflightContext's comment), so a refusal on any of these five reasons is
      // caught BEFORE ensureRunner potentially downloads a multi-hundred-MB binary for a game
      // that was never going to run here anyway (e.g. the wrong device class).
      const cheapCheck = preflight(target, baseCtx);
      if (!cheapCheck.ok) return { status: 'refused', reason: cheapCheck.reason, detail: cheapCheck.detail };

      const ensureResult = await deps.ensureRunner();
      const doctorOk = ensureResult.ok ? deps.runDoctor(ensureResult.path) : undefined;
      const pf = preflight(target, { ...baseCtx, runnerAvailable: ensureResult.ok, doctorOk });
      if (!pf.ok) return { status: 'refused', reason: pf.reason, detail: pf.detail };
      if (!ensureResult.ok) {
        // Structurally unreachable: preflight's own runner-unavailable check (above) already
        // catches ensureResult.ok === false. Kept as a fail-closed guard rather than a
        // non-null assertion, so a future change to preflight's check order can't silently turn
        // this into a crash on `ensureResult.path` below.
        return { status: 'refused', reason: 'runner-unavailable', detail: ensureResult.error };
      }

      let materialized: { recipesDir: string; routesDir?: string };
      try {
        materialized = deps.materializeRecipe(target);
      } catch (err) {
        // Fails toward "no number", not toward a rejected IPC call — a malformed
        // rigbenchRecipeId (targets.ts blind-casts the HTTP feed) must render as a benchmark
        // that failed, exactly like any other run failure, not crash the start() call.
        return {
          status: 'ran',
          unverified: pf.unverified,
          outcome: { kind: 'failed', error: `could not prepare the recipe: ${String(err)}`, events: [] },
        };
      }

      const outcome = await deps.runBenchmark(target, ensureResult.path, materialized);
      return { status: 'ran', unverified: pf.unverified, outcome };
    },
  };
}
