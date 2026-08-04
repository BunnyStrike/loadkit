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
   *  verified binary path. Never rejects (see run.ts's own "never rejects" contract).
   *
   *  CRITICAL (fix round 1): this call destroys the exact BrowserWindow/webContents whose
   *  renderer issued the `benchmark.start` IPC call that led here — so once this resolves,
   *  RETURNING its outcome up the call stack does NOT mean the original caller will ever receive
   *  it. That channel is gone, permanently, on every successful run. `writeLastResult` (below) is
   *  what actually gets the result to the user; the return value from `start()` is best-effort
   *  only, for the (fast, no-window-destruction) refusal paths where the same renderer really is
   *  still there to receive it. */
  runBenchmark: (
    target: BenchmarkTarget,
    binaryPath: string,
    materialized: { recipesDir: string; routesDir?: string },
  ) => Promise<BenchmarkOutcome>;
  /** Reads the last completed run's outcome (run.ts's PersistedResult), or null if none is
   *  waiting. Consulted by reattach() ONLY when run.ts's own reattach() says 'none' — see that
   *  method's doc comment for why a persisted result and an in-progress/crash-recovered run are
   *  deliberately checked in that order and never conflated. */
  readLastResult: () => { outcome: BenchmarkOutcome; unverified: boolean } | null;
  /** Persists (or, passed null, clears) the last completed run's outcome — run.ts's
   *  PersistedResult, written wherever main/index.ts's wiring puts it (a sibling of the intent
   *  file). Called unconditionally after EVERY runBenchmark() call, success or not, since
   *  runBenchmark's return value may never reach any renderer (see that field's own comment) —
   *  and cleared by reattach() the moment a result has actually been delivered, so a later mount
   *  doesn't show the same result forever. */
  writeLastResult: (result: { outcome: BenchmarkOutcome; unverified: boolean } | null) => void;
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

  /** Whether a benchmark is still running, or a result is waiting to be shown (fix round 1,
   *  Critical). run.ts's own reattach() is checked FIRST and, if it reports anything other than
   *  'none' (a genuinely in-progress run, or its own crash-recovery 'resolved'), that answer wins
   *  outright — a persisted result must never be allowed to mask "a run is still driving the
   *  game right now". Only when run.ts's reattach() has nothing to say does this fall through to
   *  the persisted-result channel that exists SPECIFICALLY because a successful run destroys the
   *  very renderer that asked for it (see runBenchmark's doc comment) — reattach() alone cannot
   *  see that case, because by the time a new renderer calls it, the intent is already cleared
   *  and the outcome already (uselessly) returned into a dead IPC channel. `unverified` rides
   *  along on the SAME record so a warn-policy unconfirmed-build pass never renders identically
   *  to a confirmed one on this path either (fix round 1, Important 2). The result is consumed
   *  (cleared) the moment it's read, exactly like an intent is cleared once delivered — a second
   *  mount must not see the same result forever. */
  async function reattachWithLastResult(): Promise<ReattachResult> {
    const r = await deps.reattach();
    if (r.status !== 'none') return r;
    const last = deps.readLastResult();
    if (!last) return r;
    deps.writeLastResult(null);
    return { status: 'resolved', outcome: last.outcome, unverified: last.unverified };
  }

  return {
    getTarget,
    reattach: reattachWithLastResult,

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
      // Persisted UNCONDITIONALLY, before returning — see runBenchmark's own doc comment for why
      // this return value is best-effort-only: destroyWindow() (inside runBenchmark, on the
      // success path) tears down the renderer that issued this very IPC call, so the `{status:
      // 'ran', ...}` below has nowhere reliable to go. This is the one and only place a
      // PersistedResult is ever written — reattachWithLastResult() is the one place it's read.
      deps.writeLastResult({ outcome, unverified: pf.unverified });
      return { status: 'ran', unverified: pf.unverified, outcome };
    },
  };
}
