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

// The desktop's copy of rigbench's `--status-file` JSON contract (rigbench's
// internal/gamerun/status.go, Status/Event structs — see that file's header comment for why the
// file is written temp+rename and why events[] is cumulative). Field names are translated from the
// wire's snake_case (`run_id`) to this codebase's camelCase convention (`runId`) by status.ts's
// parser; nothing here is serialized back out, so there is no round-trip concern.
//
// Lives here rather than status.ts alone because run.ts's BenchmarkOutcome (below) is exposed to
// the renderer over IPC (Task 7), and bench-types.ts is the shared, Electron-free home for every
// type that crosses that boundary — same reasoning as BenchmarkTarget/RunnerRelease above.
export interface StatusEvent {
  at: string;
  kind: string;
  detail?: string;
}

export interface StatusSnapshot {
  runId: string;
  phase: string;
  terminal: boolean;
  ok: boolean;
  error?: string;
  events: StatusEvent[];
}

// One sealed bundle produced by a run, as recovered from a terminal, ok:true status snapshot's
// events[] (see status.ts's deriveOutcome / extractBundles). A single-pass run produces one; a
// multi-pass ladder run (e.g. a standalone_benchmark's rungs) can produce several — the array
// carries all of them rather than collapsing to "the last one", so a caller can tell "one pass" from
// "several" (the honesty rule "one pass is not three" — see Task 7).
//
// runId here is the SEALED BUNDLE's own run id (import-<device>-<platform>-<workload>-p<N>-<hash>,
// also the bundle's directory name and sqlite index key — rigbench's `pass_imported` event detail),
// distinct from StatusSnapshot.runId, which names the whole gamerun invocation, not any one bundle.
export interface SealedBundle {
  runId: string;
  bundleHash: string;
}

// What a benchmark run resolved to, once Loadkit's renderer is back and it has read the status file
// exactly once. Deliberately only these four kinds — see the status-file semantics in run.ts's
// header comment for why each case maps here and nowhere else. Every path a run can take fails
// toward 'unknown' or 'abandoned' rather than toward fabricating a result.
//
// `windowRestoreFailed` is an ADDITIVE, orthogonal signal (fix round 1 — Important 3): recreating
// the window after a run is best-effort-with-retries (see run.ts's tryCreateWindow), and if every
// attempt still fails, the caller (Task 7) needs to know Loadkit is headless even though the
// benchmark itself may have produced a perfectly good result — it is not a fifth outcome kind, just
// a flag any of the four can carry. Absent (not merely `false`) means restoration succeeded or was
// never needed to be reported as failed.
//
// `warmup` is additive in the same way. 'warm': the discarded warm-up completed and the measured
// passes ran with `--cache-warmed`. 'cold': a warm-up was configured but the measured passes ran
// without that claim (the warm-up didn't finish, or the claim couldn't be made), so rigbench marks
// the aggregate invalid: a cold shader cache under-reports. Absent: not known (no warm-up was
// configured, or the outcome came back through crash recovery, which never saw the warm-up).
export type BenchmarkOutcome = (
  | { kind: 'unknown' }
  | { kind: 'abandoned' }
  | { kind: 'failed'; error: string; events: StatusEvent[] }
  | { kind: 'success'; runId: string; bundles: SealedBundle[]; events: StatusEvent[] }
) & { windowRestoreFailed?: boolean; warmup?: 'warm' | 'cold' };

// reattach()'s result (fix round 1 — Important 4). A bare `BenchmarkOutcome | null` return let a
// caller's natural `if (!outcome) showNormalUI()` treat "still running" the same as "nothing to
// reattach", which is exactly the two-agents-driving-the-same-game hazard the spec's rigbench
// hardware notes warn about (bogus timeouts, phantom bundles). The three cases are NOT
// interchangeable:
//   'none'        - no in-progress run at all; show normal UI, a new benchmark may start freely.
//   'in-progress' - a run is still genuinely alive; the caller MUST NOT start a new benchmark for
//                   this or any target (rigbench only tolerates one driver at a time on a box).
//   'resolved'    - the run reached a terminal state (or was confirmed abandoned); `outcome` is
//                   exactly what startBenchmark would have returned, and the intent has already
//                   been cleared.
// `unverified` on 'resolved' is OPTIONAL and additive (fix round 1, Critical/Important 2): run.ts's
// own reattach() (the crash-recovery path) never sets it — an intent file has nowhere to carry
// preflight's unverified flag, which is computed one layer up, in bench/service.ts, from
// preflight's own ok:true.unverified (see PreflightResult's comment). bench/service.ts's IPC-facing
// reattach() DOES set it when the 'resolved' case comes from a persisted last-result rather than
// run.ts's own crash-recovery path — see PersistedResult in run.ts for why that persistence exists
// at all (a successful run destroys the very renderer that asked for it, so its own IPC response
// can never be delivered; the last outcome is persisted to disk so a LATER renderer mount can still
// show it, and unverified must ride along or a warn-policy unconfirmed-build pass would render
// identically to a confirmed one).
// `gameSlug` on 'resolved' is likewise OPTIONAL and additive (fix round 2, Critical). Both run.ts's
// own reattach() (the crash-recovery path, stamped from RunIntent.targetSlug — always present, see
// toRunIntent) and bench/service.ts's IPC-facing reattach() (stamped from PersistedResult.gameSlug)
// set it now, precisely so a caller asking about game B can never be handed game A's result —
// misattributing measured evidence to the wrong game is strictly worse than losing it, and is
// exactly the class of failure the bundle-hash provenance discipline exists to prevent. Optional
// rather than required because window.loadkit.benchmark.reattach()'s own contract predates this
// field; a caller that doesn't check it is no worse off than before this field existed, but every
// caller in THIS codebase (bench/service.ts) does check it.
export type ReattachResult =
  | { status: 'none' }
  | { status: 'in-progress' }
  | { status: 'resolved'; outcome: BenchmarkOutcome; unverified?: boolean; gameSlug?: string };

// Mirrors preflight.ts's PreflightReason literal-for-literal rather than importing it: shared/
// is the Electron-free boundary every IPC payload crosses (see this file's own header), and
// preflight.ts lives under main/ — importing it here would let a renderer-reachable module pull
// in main-process code. The two unions are kept in lockstep by hand; preflight.ts is the
// definitive source if this list ever changes.
export type BenchmarkRefusalReason =
  | 'unsupported-os'
  | 'device-class'
  | 'session-mode'
  | 'build-mismatch'
  | 'build-unknown'
  | 'runner-unavailable'
  | 'doctor-failed'
  // A served target whose own shape is unusable — e.g. a feed element with no `appliesTo` array at
  // all (final review, Important 4). Distinct from 'no-target' (nothing is published for this
  // game) because something IS published, it just cannot be run; and a refusal rather than a
  // crash, so the user gets an actionable sentence instead of a generic "Something went wrong".
  | 'target-invalid'
  // Loadkit cannot tell what resolution this machine will actually render at, so it cannot write a
  // ladder rung — see main/bench/ladder.ts for the full hazard. The ONE reason in this union that
  // preflight.ts does not produce: it needs the display mode and Steam's GameResolutionGlobal,
  // neither of which is on PreflightContext, and it is raised by bench/service.ts's start() right
  // before the recipe is materialized. Kept in this union rather than given its own channel because
  // it is exactly what the others are — a run that will not be attempted, with one actionable
  // sentence saying why (here: which two values disagree, and what to set them to).
  | 'display-resolution';

/** window.loadkit.benchmark.start()'s result (Task 7). Wraps preflight's own ok:true/ok:false
 *  split (see preflight.ts's PreflightResult) plus the two states preflight itself cannot see:
 *  no matching target at all, and "another run is still driving the game right now" (mirrors
 *  ReattachResult's 'in-progress' — the caller must never offer a second start in that state,
 *  see reattach()'s doc comment for why two drivers on one box produce bogus timeouts and
 *  phantom bundles). `not-permitted` is the seam license.ts documents; Layer 1's
 *  checkBenchmarkPermitted() never actually returns false, but the branch exists now so a future
 *  paid tier is a change to that one function's body, not a scavenger hunt through every caller. */
export type BenchmarkStartResult =
  | { status: 'no-target' }
  | { status: 'not-permitted' }
  | { status: 'in-progress' }
  | { status: 'refused'; reason: BenchmarkRefusalReason; detail: string }
  | { status: 'ran'; unverified: boolean; outcome: BenchmarkOutcome };

/** What an uncapped run will lift, and what it can't (Press Play's confirm sheet). */
export interface LimiterPlan {
  lift: { layer: 'game' | 'proton'; label: string }[];
  cannot: { layer: 'game' | 'proton'; reason: string }[];
}

/** window.loadkit.benchmark.check()'s result: start()'s own gate, run without starting anything,
 *  so Press Play's confirm sheet can show what was checked before the player commits. Every
 *  refusal start() can give before it touches the runner is given here too, with the same reason
 *  and sentence. The runner download and `rigbench doctor` are NOT part of it: a check must stay
 *  cheap (it writes only the resolution ladder start() would write anyway), and those two happen
 *  after Start, while LoadKit's window is still up. */
export type BenchmarkCheckResult =
  | { status: 'no-target' }
  | { status: 'not-permitted' }
  | { status: 'in-progress' }
  | { status: 'refused'; reason: BenchmarkRefusalReason; detail: string }
  | {
      status: 'ready';
      /** The run would go ahead on a build the recipe was not verified against (a `warn` target). */
      unverified: boolean;
      /** The session the recipe requires, which this machine is in ('any' when it has no rule). */
      session: 'game' | 'desktop' | 'any';
      /** Whether the target names a verified build at all (so there was a build to check). */
      buildChecked: boolean;
      /** What an uncapped run would lift on this machine right now — see LimiterPlan. */
      limiters: LimiterPlan;
    };

/** A finished Press Play run, waiting for the window LoadKit recreated after it. A measured run
 *  destroys the window that pressed Start (Invariant P), so the answer to that press can only be
 *  collected by the next renderer: window.loadkit.benchmark.takeReveal() hands it over once. */
export interface BenchmarkReveal {
  gameSlug: string;
  gameName: string;
  outcome: BenchmarkOutcome;
  unverified: boolean;
}

// What the "On this rig" readout shows: this machine's own sealed rigbench evidence for one game,
// read straight from the bundles on disk (main/bench/results.ts), never from the network.
//
// The summary covers the NEWEST settings group only: every bundle for the game's recipe whose
// device, settings hash and Steam build match the newest bundle's. Mixing settings would average
// numbers that aren't comparable. Figures are medians across that group's passes, and `passes`
// is carried so the UI can say when there are too few to be authoritative ("one pass is not
// three", Benchmark.tsx's AUTHORITATIVE_PASS_COUNT).
export interface RigResult {
  passes: number;
  fpsAvg: number;
  /** null when any pass is an aggregate-only capture (metrics.json `aggregate: true`), whose
   *  lows and frametimes are zero-filled rather than measured. Never show those as 0. */
  fps1Low: number | null;
  frametimeP50Ms: number | null;
  /** Hz of a hard frame cap detected in any pass. When set, the fps measures the cap, not the rig. */
  frameCapHz: number | null;
  /** The newest bundle's `settings` map (resolution, preset, upscaler … as the recipe wrote them). */
  settings: Record<string, string>;
  /** The newest bundle's `started_at` (RFC 3339). rigbench stamps this at seal time. */
  measuredAt: string;
  /** The newest bundle's run id and bundle hash, for the provenance line. */
  runId: string;
  bundleHash: string;
  /** Bundles for this game that failed their integrity check (a file or the manifest no longer
   *  matches its seal) and were left out. Surfaced so a dropped result is never silent. */
  rejected: number;
}

export type RigResultsResponse =
  /** The feed was reached and publishes no benchmark for this game. */
  | { status: 'no-target' }
  /** Couldn't tell: the feed was unreachable and this machine has never recorded which recipe
   *  the game uses, or reading failed. Never presented as "can't benchmark". */
  | { status: 'unavailable' }
  /** No usable result on this machine. `runnable` is true only when a live target exists right
   *  now, so the UI offers "Run a benchmark" only when pressing it can actually start one. */
  | { status: 'none'; rejected: number; runnable: boolean }
  /** `runnable`, as on 'none': a live target exists right now, so "Run again" can start a run.
   *  Optional because a main process from before this field answered without it. */
  | { status: 'ok'; result: RigResult; runnable?: boolean };

// The one true shape of window.loadkit.benchmark (fix round 1, Minor). Previously hand-typed
// identically in BOTH preload/index.ts (the runtime implementation) and renderer/window.d.ts (the
// ambient declaration the renderer typechecks against), with nothing checking the two against each
// other — a rename in one would silently drift from the other and surface as a runtime
// `undefined is not a function` rather than a type error. Declared here rather than folded into
// shared/types.ts's LoadkitApi (which lane/loadkit-assets owns concurrently — see window.d.ts's own
// comment on why this is added via a `declare module` augmentation instead of an edit to that
// file); both preload/index.ts and window.d.ts reference THIS interface now, so a rename anywhere
// is a single type error, not a silent split.
export interface BenchmarkApi {
  /** BenchmarkTarget for the game's slug (AppEntry.id / GameEntry.id — both `doc.slug` on the
   *  backend), or null if none is published. Never rejects. */
  getTarget(gameSlug: string): Promise<BenchmarkTarget | null>;
  /** Preflight + run a benchmark for the game's slug. See BenchmarkStartResult for the full
   *  discriminated result — in particular, 'in-progress' means a run is ALREADY driving the game
   *  and no new one was started.
   *
   *  `gameName` is display-only: it names the game on the result reveal the recreated window
   *  shows (see takeReveal). */
  start(gameSlug: string, gameName?: string): Promise<BenchmarkStartResult>;
  /** start()'s gate without starting anything — see BenchmarkCheckResult. Never rejects. */
  check(gameSlug: string): Promise<BenchmarkCheckResult>;
  /** The run this LoadKit process started and whose window it recreated, handed over ONCE (the
   *  next call returns null). Waits for the run's outcome when the new window asks before the run
   *  has finished being read. null when there is nothing to reveal. Never rejects. */
  takeReveal(): Promise<BenchmarkReveal | null>;
  /** Whether a benchmark left running (or just-finished-but-undelivered — see ReattachResult's
   *  own comment) by a previous renderer is still in flight or has a result waiting FOR THIS
   *  GAME. Call this before ever offering to start a new run — see ReattachResult's doc comment
   *  for why 'in-progress' and 'none' must never be treated the same.
   *
   *  `gameSlug` (fix round 2, Critical) scopes the 'resolved' case: a result belonging to a
   *  DIFFERENT game must never be delivered here — Loadkit has one in-flight run and one
   *  single-slot "last result" mailbox at a time, shared across every game, so without this the
   *  first screen to call reattach() after ANY run finishes would display THAT run's result under
   *  whatever game it happened to be looking at. 'in-progress' remains unscoped/global: a run for
   *  any game still correctly blocks starting a new one for any other. */
  reattach(gameSlug: string): Promise<ReattachResult>;
  /** Clear the persisted "last result" mailbox for THIS game, so the next reattach() reports
   *  'none' and the screen can offer to start a new run (final review, Critical 2).
   *
   *  Without this there was no way back to a startable state at all: the mailbox is deliberately
   *  never cleared as a side effect of being read (see bench/service.ts's reattachWithLastResult
   *  for why that idempotence matters), the screen maps a resolved result to its result phase, and
   *  the start affordance only renders from idle — so after ONE successful run a game could never
   *  be benchmarked again. The documented escape hatch ("superseded the next time this same game's
   *  own run completes") was circular: that run could only start from the state the result had
   *  just made unreachable.
   *
   *  Scoped by `gameSlug` for the same reason reattach() is: there is one mailbox shared across
   *  every game, and dismissing "the result" from one game's screen must never throw away a
   *  DIFFERENT game's waiting evidence. A no-op when the slot is empty or holds another game's
   *  result. Never rejects. */
  dismissResult(gameSlug: string): Promise<void>;
  /** This machine's sealed results for the game's benchmark recipe, summarised for the "On this
   *  rig" readout. 'no-target' when no benchmark is published for the game. Never rejects: any
   *  failure reads as 'none'. */
  results(gameSlug: string): Promise<RigResultsResponse>;
}
