import type { BenchmarkCheckResult, BenchmarkOutcome, BenchmarkStartResult, BenchmarkTarget, ReattachResult } from '../../shared/bench-types';
import type { DeviceClassSlug, OSPlatform } from '../../shared/types';
import { preflight, type PreflightContext, type PreflightResult } from './preflight';
import { planLimiters } from './recipe-limiters';
import { findTargetForSlug } from './targets';
// Type-only: a `type` import erases entirely at compile time, so this does NOT pull run.ts's
// actual logic (or Electron) into this module's runtime/tests — only its shape. Importing the
// ONE canonical PersistedResult (rather than re-declaring an equivalent-looking object type here,
// as round 1 originally did) is exactly the lesson round 1's own Minor finding was about: two
// hand-typed shapes that are SUPPOSED to match drift silently the moment one of them gains a
// field and the other doesn't, and round 2 needed to add `gameSlug` to this exact shape.
import type { PersistedResult } from './run';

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

/** prepareLadder's answer: where the generated ladder was written, or a sentence saying which
 *  values disagreed. Deliberately allowed to be delivered asynchronously (see the dep below) —
 *  main/index.ts reads Electron's `screen` module, which must be loaded dynamically because it
 *  cannot be touched before the app's `ready` event. */
export type LadderPrepared = { ok: true; path: string } | { ok: false; error: string };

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
   *  on one box produce bogus timeouts and phantom bundles. UNSCOPED by game — 'in-progress'
   *  correctly blocks starting ANY new run while ANY run is live, regardless of which game either
   *  one is for (rigbench only tolerates one driver at a time on a box); only 'resolved' needs
   *  game-scoping, which reattachWithLastResult (below) applies on top of this raw signal. */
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
  /** Determine the resolution THIS machine will actually render at, write a single-rung ladder for
   *  it, and return where — or refuse, with a sentence naming the values that disagree.
   *
   *  `rigbench gamerun` requires `--ladder` for every non-fixed-route recipe (exit 2, before
   *  anything launches), and its import gate refuses to seal a bundle whose rung disagrees with what
   *  the game's own result file says it ran at — AFTER a full capture. The rung therefore cannot be
   *  shipped in a catalog target; it is a property of the box. See main/bench/ladder.ts for the
   *  three interacting values (rung, SteamOS's GameResolutionGlobal, the display mode) and why an
   *  unset GameResolutionGlobal in game mode is a refusal rather than a default.
   *
   *  `session` is passed in rather than read here because GameResolutionGlobal is a GAME MODE
   *  clamp with no effect on a desktop-session launch, and this module already knows which session
   *  it is in (PlatformSnapshot.session) — deriving it twice would let the two answers drift.
   *
   *  MAY THROW; start() catches it and reports the same 'display-resolution' refusal, never a
   *  rejected IPC call. */
  prepareLadder: (
    target: BenchmarkTarget,
    session: 'game' | 'desktop',
  ) => LadderPrepared | Promise<LadderPrepared>;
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
    materialized: { recipesDir: string; routesDir?: string; ladderPath: string; uncap: boolean },
  ) => Promise<BenchmarkOutcome>;
  /** Reads the last completed run's outcome (run.ts's PersistedResult), or null if none is
   *  waiting. Consulted by reattach(gameSlug) ONLY when run.ts's own reattach() says 'none' — see
   *  that method's doc comment for why a persisted result and an in-progress/crash-recovered run
   *  are deliberately checked in that order and never conflated. MAY THROW — this module never
   *  calls it bare (see safeReadLastResult); production wiring (main/index.ts) is also expected to
   *  guard its own fs calls, but this module does not rely on that alone (fix round 2,
   *  Important 1 — "never rejects" is a promise this LAYER makes, not only the layer below it). */
  readLastResult: () => PersistedResult | null;
  /** Persists (or, passed null, clears) the last completed run's outcome — run.ts's
   *  PersistedResult, written wherever main/index.ts's wiring puts it (a sibling of the intent
   *  file). Called unconditionally after EVERY runBenchmark() call, success or not, since
   *  runBenchmark's return value may never reach any renderer (see that field's own comment). MAY
   *  THROW — always called through safeWriteLastResult (fix round 2, Important 1), for the same
   *  reason as readLastResult above. */
  writeLastResult: (result: PersistedResult | null) => void;
}

export interface BenchmarkService {
  getTarget(gameSlug: string): Promise<BenchmarkTarget | null>;
  start(gameSlug: string): Promise<BenchmarkStartResult>;
  /** start()'s gate (permission, a live run, the target, preflight's cheap checks, the resolution
   *  ladder) without starting anything. See BenchmarkCheckResult. */
  check(gameSlug: string): Promise<BenchmarkCheckResult>;
  /** `gameSlug` (fix round 2, Critical) scopes the 'resolved' case: this module claims a pending
   *  result — from either run.ts's own crash-recovery reattach() or the persisted-result
   *  fallback — ONLY when it belongs to the game being asked about. See reattachWithLastResult's
   *  own doc comment for the full reasoning; 'in-progress' remains unscoped/global by design. */
  reattach(gameSlug: string): Promise<ReattachResult>;
  /** Clear the persisted last-result mailbox for `gameSlug`, so the very next reattach(gameSlug)
   *  reports 'none' and the screen can offer a fresh run (final review, Critical 2). See
   *  BenchmarkApi.dismissResult in bench-types.ts for why this operation has to exist at all — the
   *  short version is that a served result otherwise pinned the screen out of its only startable
   *  state permanently, which also made the hardware acceptance gate for repeat runs impossible to
   *  execute. Scoped by game and read-before-write, exactly like reattachWithLastResult: dismissing
   *  from one game's screen must never discard another game's waiting evidence. Never rejects. */
  dismissResult(gameSlug: string): Promise<void>;
}

function toPreflightContext(platform: PlatformSnapshot, installedBuildId: string | null): PreflightContext {
  return { os: platform.os, deviceClass: platform.deviceClass, session: platform.session, installedBuildId };
}

function describeError(err: unknown): string {
  // String(err) can itself throw for an object with a throwing toString() — mirrors run.ts's
  // identical describeError, applied here for the same reason (a hostile/broken error value must
  // never turn a guarded call into an unhandled rejection).
  try {
    return String(err);
  } catch {
    return 'unknown error';
  }
}

/** Fix round 2, Important 1: `deps.readLastResult`/`deps.writeLastResult` are documented as
 *  "may throw" (main/index.ts's real fs-backed implementation can hit EACCES/EBUSY/ENOSPC/etc. —
 *  `rmSync(p,{force:true})` in particular still throws on EPERM/EBUSY/EISDIR, `force` only
 *  suppresses "already doesn't exist"). Without a guard, ANY such failure propagated straight out
 *  of start()/reattach() as a rejection — breaking the "never rejects" contract this whole feature
 *  otherwise goes to lengths to keep, on exactly the calls fix round 1 just added. Mirrors run.ts's
 *  safeWriteIntent/safeReadStatus: a failed persist degrades to "best effort didn't happen", never
 *  an unhandled rejection reaching the renderer. */
function safeReadLastResult(deps: Pick<BenchmarkServiceDeps, 'readLastResult'>): PersistedResult | null {
  try {
    return deps.readLastResult();
  } catch (err) {
    console.warn('[loadkit] failed to read the persisted benchmark result:', describeError(err));
    return null;
  }
}

function safeWriteLastResult(deps: Pick<BenchmarkServiceDeps, 'writeLastResult'>, result: PersistedResult | null): void {
  try {
    deps.writeLastResult(result);
  } catch (err) {
    console.warn('[loadkit] failed to persist the benchmark result:', describeError(err));
  }
}

/** Wire Tasks 3-6 into the three operations the renderer calls. See BenchmarkServiceDeps for what
 *  each injected dependency does and why it is its own small interface. */
export function createBenchmarkService(deps: BenchmarkServiceDeps): BenchmarkService {
  async function getTarget(gameSlug: string): Promise<BenchmarkTarget | null> {
    const targets = await deps.loadTargets();
    return findTargetForSlug(targets, gameSlug) ?? null;
  }

  /** Whether a benchmark is still running, or a result is waiting to be shown FOR THE GAME BEING
   *  ASKED ABOUT (fix round 1 Critical / fix round 2 Critical / fix round 3 Critical). run.ts's
   *  own reattach() is checked FIRST:
   *    - 'in-progress' wins outright, unscoped — a run for ANY game blocks starting ANY new one
   *      (rigbench only tolerates one driver at a time on a box), so this is never gated on
   *      `gameSlug` and a persisted result is never even consulted in this branch.
   *    - 'resolved' (run.ts's own crash-recovery path) now carries `gameSlug` too (stamped from
   *      RunIntent.targetSlug). If it matches, deliver it directly. If it does NOT match — a
   *      DIFFERENT game's crash-recovered result — this must never be handed to the caller (that
   *      is precisely the misattribution bug fix round 2 closed for the routine path; the
   *      crash-recovery path had the identical shape, just on a rarer trigger). It is persisted
   *      under its OWN game's slug WHEN that can be done safely (see the write-site comment below
   *      for exactly when, and — importantly — when it is instead deliberately, irreversibly
   *      dropped rather than "never lost").
   *
   *  READ BEFORE WRITE, always (fix round 3, Critical): Loadkit has exactly ONE slot for "the
   *  last result", shared across every game. Round 2's fix wrote a mismatched crash-recovered
   *  result into that slot with no regard for what was already sitting there — if the game
   *  actually asking (or any THIRD game) already had its own genuine result waiting, that write
   *  silently destroyed it, permanently, reopening round 1's own Critical through the exact code
   *  written to prevent data loss. `existing` is read on every path that could possibly write —
   *  every path EXCEPT the direct-match fast return just above, which never touches the slot at
   *  all — and is what both decisions below are made from:
   *    1. The mismatched result from `r` is written into the slot ONLY when doing so cannot
   *       destroy anything real — i.e. the slot is EMPTY, or it already holds an EARLIER result
   *       for `r`'s OWN game (a safe self-update, not a clobber). Any other occupant — most
   *       importantly a result belonging to the game actually asking right now — is left
   *       completely untouched. `r.gameSlug` and `gameSlug` can never be equal in this branch (the
   *       function already returned early above when they matched), so this write, when it does
   *       happen, can never be "for" the asking caller — meaning `existing`, captured before the
   *       write, remains valid for deciding what THIS caller receives; no re-read is needed or
   *       correct here.
   *    2. What is returned to the caller is always whatever `existing` says about `gameSlug`
   *       specifically — 'none' if it's empty or belongs to any other game, resolved otherwise.
   *  This is also what makes the persisted-result channel (fix round 1) itself no longer dead code
   *  the way round 2's version was (confirmed by the round-3 review's probe: writing before
   *  reading meant the read afterward could only ever see what was JUST written, i.e. never the
   *  asking game's own data) — `existing` is now the single source of truth for both what gets
   *  preserved and what gets served.
   *
   *  NOT cleared once served (fix round 2, Important 1 — reversing round 1's own choice): clearing
   *  the file as part of COMPUTING this return value, before the caller has actually received it,
   *  created a real loss window — if the React component awaiting this IPC call had already
   *  unmounted by the time the promise resolved (e.g. the user pressed Back), its own "ignore a
   *  late result" guard discards the value locally while this was the only other copy, and it had
   *  already been deleted. Leaving the file in place makes this call idempotent — safe to call any
   *  number of times, always re-serving the same result.
   *
   *  Cleared EXPLICITLY, by dismissResult() (final review, Critical 2 — correcting this comment's
   *  own previous claim). What used to stand here was "naturally superseded the next time THIS
   *  SAME game's own run completes (start(), below, always overwrites whatever was there)". That
   *  escape hatch was circular and, against the only UI that exists, simply unreachable: the
   *  Benchmark screen maps a resolved result to its result phase and renders the start affordance
   *  only from idle, so the run that was supposed to supersede this mailbox could never be started.
   *  A single-game user was permanently locked out after their first result, and the hardware
   *  acceptance gate for repeat runs against an SSH baseline could not be executed at all.
   *  Not-clearing-on-read is still right — the loss window above is real — but it needs a
   *  deliberate, user-driven counterpart, which is what dismissResult() is. */
  async function reattachWithLastResult(gameSlug: string): Promise<ReattachResult> {
    const r = await deps.reattach();
    if (r.status === 'in-progress') return r;
    if (r.status === 'resolved' && r.gameSlug === gameSlug) return r; // direct match — the persisted slot is never touched, read or written, for this fast path

    // Read BEFORE any write — see the doc comment above for why this ordering is the entire fix.
    // Deferred to here (not read unconditionally above) so the common case — a direct match, the
    // path every ordinary crash-recovery-for-the-right-game takes — never touches the persisted
    // slot at all, matching the "no result ever went through the persisted-result mailbox for
    // this call" expectation that path's own tests assert.
    const existing = safeReadLastResult(deps);

    if (r.status === 'resolved') {
      if (r.gameSlug && (!existing || existing.gameSlug === r.gameSlug)) {
        // `unverified` defaults to the honest "uncertain" value here: run.ts's crash-recovery
        // path has no channel to carry preflight's own flag (RunIntent never recorded it, and
        // never should — it is computed one layer up, here, from a fresh preflight() call this
        // recovered run never got to make). Fix round 1, Important 2 already established that
        // "uncertain" and "true" must render identically, so this is not a guess dressed up as
        // data — it is that same honest admission, made one layer earlier.
        safeWriteLastResult(deps, { gameSlug: r.gameSlug, outcome: r.outcome, unverified: r.unverified ?? true });
      }
      // Whether or not the write above happened, `existing` — read before it — is still the
      // correct thing to consult for what THIS caller (`gameSlug`) should see: the write, when it
      // happens, is always for `r.gameSlug`, which by construction cannot equal `gameSlug` here.
      //
      // fix round 4 (comment-only correction): when the condition above is FALSE — the slot is
      // occupied by a THIRD game, neither `gameSlug` nor `r.gameSlug` — `r`'s outcome is dropped
      // here, deliberately and IRREVERSIBLY, not merely "not yet persisted". By the time `r`
      // reached this function, run.ts's own reattach() had already called
      // safeWriteIntent(deps, null) before returning it (see run.ts's reattach — the intent for
      // `r.gameSlug` is cleared unconditionally on every 'resolved' return, terminal or
      // abandoned). There is no second chance: the next reattach() call for `r.gameSlug` will find
      // no intent and no persisted result, and report 'none'. The dropped outcome can be a real
      // terminal success carrying sealed bundles (run.ts's reattach, the `snapshot.terminal`
      // branch), not merely an 'abandoned' with nothing at stake. The earlier doc comment's "never
      // lose it" describes only the branch where the write proceeds; it does not hold here. This
      // is accepted anyway — protecting the incumbent result the CURRENT caller is actively
      // waiting on over a rarely-consulted crash-recovered one for a game nobody is looking at
      // right now is the right trade, per fix round 3's own report — but it is a real, permanent
      // loss on this path, not a deferred delivery, and this comment exists so the next reader
      // does not have to re-derive that from the code.
    }

    if (!existing || existing.gameSlug !== gameSlug) return { status: 'none' };
    return { status: 'resolved', outcome: existing.outcome, unverified: existing.unverified, gameSlug: existing.gameSlug };
  }

  /** Final review, Important 4: `preflight` was called bare, and it reads `target.appliesTo`
   *  with `.includes(...)` on a value that came from targets.ts's blind-cast HTTP feed. A feed
   *  element with no `appliesTo` at all threw a TypeError straight out of the IPC handler, which
   *  the renderer can only render as a generic "Something went wrong" — not the actionable refusal
   *  this whole surface is built to give. preflight itself now fails closed on an unusable target
   *  (see its own 'target-invalid' branch) and targets.ts drops malformed feed elements at the
   *  door, so this should be unreachable; it is here so that "unreachable" is enforced rather than
   *  assumed, exactly like safeReadLastResult/safeWriteLastResult above. */
  function safePreflight(target: BenchmarkTarget, ctx: PreflightContext): PreflightResult {
    try {
      return preflight(target, ctx);
    } catch (err) {
      return {
        ok: false,
        reason: 'target-invalid',
        detail: `this benchmark recipe is malformed and cannot be run: ${describeError(err)}`,
      };
    }
  }

  /** `prepareLadder`, normalized. Two guards in one, both for the same reason every other dep on
   *  this path is wrapped: `start()` must resolve to a BenchmarkStartResult, never reject.
   *
   *  1. A THROW becomes the same 'display-resolution' refusal a returned `{ok:false}` does — the
   *     user's situation is identical either way ("we cannot tell what this box renders at"), so
   *     surfacing one as an actionable sentence and the other as a generic crash would be an
   *     accident of the dep's implementation, not a real distinction.
   *  2. A RETURN VALUE THAT ISN'T THE DECLARED SHAPE fails closed. The declared type is this
   *     module's aspiration for its wiring, not a runtime guarantee — the same thing round 2 of
   *     run.ts's review proved is worth nothing across an injection boundary. Reading `.path` off
   *     an `{ok:true}` that has no `path` would hand rigbench `--ladder undefined` and burn a
   *     capture; refusing is the honest alternative. */
  async function safePrepareLadder(
    deps2: Pick<BenchmarkServiceDeps, 'prepareLadder'>,
    target: BenchmarkTarget,
    session: 'game' | 'desktop',
  ): Promise<LadderPrepared> {
    let result: unknown;
    try {
      // `await` covers BOTH a synchronous throw and a rejected promise — the dep may legitimately
      // be either shape (see LadderPrepared), and only one of the two would have been caught by a
      // try around a bare call.
      result = await deps2.prepareLadder(target, session);
    } catch (err) {
      return { ok: false, error: `Loadkit could not work out what resolution this machine renders at: ${describeError(err)}` };
    }
    if (!result || typeof result !== 'object') {
      return { ok: false, error: 'Loadkit could not work out what resolution this machine renders at.' };
    }
    const r = result as { ok?: unknown; path?: unknown; error?: unknown };
    if (r.ok === true) {
      if (typeof r.path === 'string' && r.path.length > 0) return { ok: true, path: r.path };
      return { ok: false, error: 'Loadkit generated a benchmark ladder but could not say where it wrote it.' };
    }
    return {
      ok: false,
      error: typeof r.error === 'string' && r.error.length > 0
        ? r.error
        : 'Loadkit could not work out what resolution this machine renders at.',
    };
  }

  /** A start() is between its first check and its outcome. See start(). */
  let starting = false;

  /** Everything start() checks before it touches the runner, shared with check() so the confirm
   *  sheet and the run can never disagree about whether a game may run. Ordered cheapest first. */
  async function gate(gameSlug: string): Promise<
    | { ok: false; result: Exclude<BenchmarkCheckResult, { status: 'ready' }> }
    | { ok: true; target: BenchmarkTarget; baseCtx: PreflightContext; ladder: { ok: true; path: string }; unverified: boolean }
  > {
    // license.ts is the single permission check-point every run entry point passes through
    // (see that file's header comment) — checked first, before anything else does any work.
    if (!deps.checkPermitted()) return { ok: false, result: { status: 'not-permitted' } };

    // Re-checked here, not merely trusted from whatever the renderer last saw on mount: the
    // renderer's own guard (Task 7's UI) can be stale by the time the user presses Start, and
    // two rigbench processes driving the same game at once produces bogus timeouts and phantom
    // bundles (see ReattachResult's doc comment). This is the trust boundary; validate at it.
    // Deliberately the RAW, unscoped deps.reattach() — see that field's own doc comment for why
    // 'in-progress' must block a new start regardless of which game either run is for.
    const reattachResult = await deps.reattach();
    if (reattachResult.status === 'in-progress') return { ok: false, result: { status: 'in-progress' } };

    const target = await getTarget(gameSlug);
    if (!target) return { ok: false, result: { status: 'no-target' } };

    const platform = await deps.getPlatform();
    const installedBuildId = deps.getInstalledBuildId(target.steamAppId);
    const baseCtx = toPreflightContext(platform, installedBuildId);

    // Cheapest checks first (OS, device class, session, build), exactly as preflight.ts's own
    // doc comment prescribes — runnerAvailable/doctorOk are left unset (they default to
    // "passing", see PreflightContext's comment), so a refusal on any of these five reasons is
    // caught BEFORE ensureRunner potentially downloads a multi-hundred-MB binary for a game
    // that was never going to run here anyway (e.g. the wrong device class).
    const cheapCheck = safePreflight(target, baseCtx);
    if (!cheapCheck.ok) return { ok: false, result: { status: 'refused', reason: cheapCheck.reason, detail: cheapCheck.detail } };

    // The resolution ladder is resolved HERE — after the cheap, more fundamental refusals (a run
    // that can never happen on this OS/device/session is not a resolution problem), but BEFORE
    // ensureRunner, for the same reason those five checks are: a machine whose render resolution
    // cannot be established can never produce a sealable bundle, so refusing now costs the user a
    // sentence, while refusing after ensureRunner can cost a multi-hundred-MB download — and
    // refusing after the RUN, which is where rigbench's own import gate catches it, costs a full
    // multi-minute capture. See the dep's doc comment for the hazard itself.
    const ladder = await safePrepareLadder(deps, target, platform.session);
    if (!ladder.ok) return { ok: false, result: { status: 'refused', reason: 'display-resolution', detail: ladder.error } };

    return { ok: true, target, baseCtx, ladder, unverified: cheapCheck.unverified };
  }

  return {
    getTarget,
    reattach: reattachWithLastResult,

    async dismissResult(gameSlug: string): Promise<void> {
      // Read before write, for the same reason reattachWithLastResult does it: ONE mailbox is
      // shared across every game, so "dismiss the result I am looking at" must never clear a
      // different game's waiting evidence. A crash-recovered result that never went through the
      // mailbox at all (reattachWithLastResult's direct-match fast path) leaves nothing here to
      // clear — correctly a no-op, since run.ts already cleared that run's intent, so the next
      // reattach reports 'none' anyway.
      const existing = safeReadLastResult(deps);
      if (!existing || existing.gameSlug !== gameSlug) return;
      safeWriteLastResult(deps, null);
    },

    async check(gameSlug: string): Promise<BenchmarkCheckResult> {
      if (starting) return { status: 'in-progress' };
      const g = await gate(gameSlug);
      if (!g.ok) return g.result;
      return {
        status: 'ready',
        unverified: g.unverified,
        session: g.target.requiresSession,
        buildChecked: Boolean(g.target.verifiedBuildId),
        limiters: planLimiters(g.target.recipeBody, { os: g.baseCtx.os, session: g.baseCtx.session }),
      };
    },

    async start(gameSlug: string): Promise<BenchmarkStartResult> {
      // One start at a time, held from the first check to the outcome (review finding). The
      // in-progress gate below reads run.ts's intent file, which is only written once the runner
      // is ready, so a second press during the runner download (a held A button repeats) would
      // pass it and put two rigbench processes on one game.
      if (starting) return { status: 'in-progress' };
      starting = true;
      try {
        const g = await gate(gameSlug);
        if (!g.ok) return g.result;
        const { target, baseCtx, ladder } = g;

        // ensureRunner documents that it never rejects, and goes to real lengths to keep that
        // promise — but it is an INJECTED dependency here, and this module has already learned once
        // (fix round 2, Important 1) that "never rejects" has to be a promise this layer keeps for
        // itself, not one it borrows from the layer below. A rejection escaping here reaches the
        // renderer as a generic "Something went wrong" instead of the runner-unavailable refusal
        // preflight would have produced from the same fact (final review, Important 4).
        let ensureResult: { ok: true; path: string } | { ok: false; error: string };
        try {
          ensureResult = await deps.ensureRunner();
        } catch (err) {
          return {
            status: 'refused',
            reason: 'runner-unavailable',
            detail: `the rigbench runner could not be downloaded or verified: ${describeError(err)}`,
          };
        }

        // `undefined` is doctorOk's documented "couldn't check at all" value (see the dep's own
        // comment), which preflight treats as passing — so a throwing runDoctor degrading to
        // undefined is exactly right: it must never be reported as a FAILING check, which is a
        // stronger claim than "we couldn't check".
        let doctorOk: boolean | undefined;
        try {
          doctorOk = ensureResult.ok ? deps.runDoctor(ensureResult.path) : undefined;
        } catch (err) {
          console.warn('[loadkit] rigbench doctor could not be run:', describeError(err));
          doctorOk = undefined;
        }

        const pf = safePreflight(target, { ...baseCtx, runnerAvailable: ensureResult.ok, doctorOk });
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
            // describeError, not String(err) (final review, Important 4): `err` here can be an
            // arbitrary value from an injected dep, and String() on an object with a throwing
            // toString() would turn this very guard into the unhandled rejection it exists to
            // prevent.
            outcome: { kind: 'failed', error: `could not prepare the recipe: ${describeError(err)}`, events: [] },
          };
        }

        const uncap = planLimiters(target.recipeBody, { os: baseCtx.os, session: baseCtx.session }).lift.length > 0;
        const outcome = await deps.runBenchmark(target, ensureResult.path, { ...materialized, ladderPath: ladder.path, uncap });
        // Persisted UNCONDITIONALLY, before returning — see runBenchmark's own doc comment for why
        // this return value is best-effort-only: destroyWindow() (inside runBenchmark, on the
        // success path) tears down the renderer that issued this very IPC call, so the `{status:
        // 'ran', ...}` below has nowhere reliable to go. Stamped with `target.gameSlug` (fix round
        // 2, Critical) so only THIS game's own future reattach(gameSlug) call can ever claim it.
        // Guarded (fix round 2, Important 1): a write failure here must degrade to "the result
        // wasn't persisted", never reject this whole call and lose the outcome a second way.
        safeWriteLastResult(deps, { gameSlug: target.gameSlug, outcome, unverified: pf.unverified });
        return { status: 'ran', unverified: pf.unverified, outcome };
      } finally {
        starting = false;
      }
    },
  };
}
