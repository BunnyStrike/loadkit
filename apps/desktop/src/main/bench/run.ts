import { join, resolve, sep } from 'node:path';
import type { BenchmarkTarget, BenchmarkOutcome, ReattachResult, SealedBundle } from '../../shared/bench-types';
import {
  argvClaimsCacheWarmed, argvFlagValue, missingRequiredFlags,
  FLAG_BUNDLES, FLAG_STORE, REQUIRED_GAMERUN_FLAGS,
} from './rigbench-argv';
import { deriveOutcome } from './status';
import type { StatusEvent, StatusSnapshot } from './status';

// This is the load-bearing file of the whole loadkit-rigbench-bench feature. Read the spec's
// "Renderer suspension" section (docs/superpowers/specs/2026-08-02-loadkit-rigbench-local-benchmark-
// design.md) before touching it.
//
// WHY: a Chromium renderer running on the device under test during a capture is a compositor
// process competing for the exact GPU and CPU budget the benchmark is measuring. It does not merely
// add noise — it silently biases fps_avg and especially the 1%/0.1% lows, which are the product. A
// number captured beside a live Electron renderer is *evidenced but wrong*, and an evidenced wrong
// number is worse than no number, because it carries a hash and looks trustworthy.
//
// So startBenchmark deliberately gets out of the way, in this exact order:
//   0. VALIDATE the target has a usable gameSlug/rigbenchRecipeId — fail closed before touching
//      anything (no status path generated, no window destroyed, no intent written) if not. See the
//      module's fix-round-3 note below for why this specific check exists.
//   1. Compute a FRESH, per-run-unique status file path and clear anything already sitting at it,
//      then persist run intent (target slug, recipe id, status-file path) so a killed Loadkit can
//      reattach. Written BEFORE the window is destroyed, so even a crash between here and spawn
//      still leaves a breadcrumb (see intentFilePath / RunIntent below). pid/startedAt can't be
//      known until the child exists, so they are filled in with a second write immediately after
//      spawn returns — see the comment at that call site.
//   2. DESTROY the BrowserWindow — never hide or minimize it. A hidden Chromium renderer still
//      composites and still costs GPU; only destroying the window actually frees that budget.
//   2b. OPTIONALLY run one full DISCARDED warm-up pass (RunDeps.warmup / runWarmupPass), with the
//      window still destroyed and never restored in between, and record whether it actually
//      completed. That answer — and nothing else — decides whether the measured run is allowed to
//      pass `--cache-warmed`. See WarmupDeps for why a cold pass is a different series, not a
//      caveat.
//   3. Spawn rigbench detached + unref()'d, so the run survives Loadkit dying (e.g. the user closing
//      Loadkit mid-benchmark, or a crash) — see the spec's capture-continuity requirement.
//   4. WAIT ON CHILD EXIT (OR SPAWN ERROR) ONLY. No polling, no timers, no IPC while the run is in
//      flight — the Node main process sitting idle is not a meaningful load; the renderer is. This
//      function does not start a single setTimeout/setInterval between spawn and the child settling.
//   5. Recreate the window (retrying — see tryCreateWindow), read the status file ONCE (never tail
//      it — rigbench writes temp+rename, which replaces the inode, so a follower silently watches a
//      dead file forever), confirm the snapshot actually belongs to THIS invocation (see
//      looksLikeThisRun), delete the status file ONLY if it was trusted or absent (fix round 3 — see
//      below), clear the intent file, and return the derived outcome.
//
// Every dependency below is injected specifically so this whole sequence is unit-testable without
// Electron or a real child_process — see RunDeps. And per a hard lesson from an earlier task in
// this plan (ensureRunner, runner.ts): startBenchmark and reattach both promise to NEVER reject —
// every single injected call, including ones inside catch blocks and helpers, is wrapped so a
// misbehaving dependency degrades to a BenchmarkOutcome/ReattachResult (usually 'unknown', 'failed',
// or 'abandoned') instead of an unhandled rejection or a crash.
//
// FIX ROUND 1 (review not-approved, 2 critical + 3 important) closed here:
//   - CRITICAL 1: a stale status file from a PRIOR run could be read as THIS run's success. Closed
//     three ways at once ("belt and braces", per review): the status path is now freshly randomized
//     per call (uniqueStatusPath), cleared before spawn (clearStatus), AND the read-back snapshot's
//     run_id is checked against this invocation's recipe id before being trusted at all
//     (looksLikeThisRun / deriveTrustedOutcome).
//   - CRITICAL 2: an async spawn failure (EACCES/EAGAIN/ENOMEM — Node emits 'error', never 'exit',
//     for these) left the wait promise unsettled forever with no window. waitForChild now races
//     'exit' against 'error'.
//   - IMPORTANT 3: a throwing createWindow lost the window permanently with no signal.tryCreateWindow
//     now retries, and BenchmarkOutcome.windowRestoreFailed surfaces a still-failed restoration.
//   - IMPORTANT 4: reattach's bare `null` conflated "nothing to reattach" with "still running",
//     which is exactly the two-drivers-on-one-box hazard the hardware notes warn about. reattach now
//     returns a ReattachResult with an explicit 'in-progress' case.
//   - IMPORTANT 5: a recycled pid read as a live benchmark forever. RunIntent now also records
//     startedAt, and reattach compares it against the OS's own process start time
//     (isRecordedProcessAlive), not bare pid existence.
//
// FIX ROUND 2 (review not-approved, 1 critical + 4 important) closed here:
//   - CRITICAL: `looksLikeThisRun`'s bare `recipeId.length` threw on a `recipeId` that wasn't a
//     string — reachable from a LEGACY on-disk intent file (recipeId is new in round 1 and
//     `readIntent` was never validated, unlike status.ts's rigorous toStatusSnapshot) and from a
//     `target.rigbenchRecipeId` that a blind-cast HTTP feed (targets.ts) can omit. The throw
//     propagated out of `reattach` — a promise that MUST resolve at app start, before any window
//     exists — reopening the exact windowless-hang failure mode Critical 2 fixed through a
//     different door. Closed at the root: `looksLikeThisRun` now type-guards `recipeId`, AND a new
//     `toRunIntent` validator (mirroring status.ts's rigor) makes a malformed/legacy intent file
//     degrade to "no intent" rather than ever being trusted partially.
//   - IMPORTANT: `buildArgs` was fully caller-supplied with nothing confirming the argv actually
//     referenced `statusPath` — a bug there would silently defeat two of Critical-1's three
//     defenses. startBenchmark now refuses to spawn if `args` doesn't include `statusPath`.
//   - IMPORTANT: status files were never deleted — every run left one behind forever. Both
//     startBenchmark and reattach now delete the status file (via the same `clearStatus` dep) once
//     they're done reading it.
//   - IMPORTANT: `String(rawId)` silently turned a degenerate `randomId` (returning `undefined`/
//     `null`/non-string) into the FIXED path `status-undefined.json`, quietly defeating per-run
//     uniqueness. `uniqueStatusPath` now rejects a non-string/empty id outright.
//   - IMPORTANT: the recipe-id-prefix check (Critical 1's third defense) rejected a DIFFERENT game's
//     snapshot but would accept the PREVIOUS run of the SAME game — not actually independent of the
//     path-based defenses it exists to back up. `looksLikeThisRun` now also cross-checks run_id's
//     own trailing unix timestamp against the recorded `startedAt`, which the path-based defenses
//     have no part in producing.
//   - Minor: the unused `RunDeps.readIntent` field is removed (dead — startBenchmark never read
//     it). A double-settle test (`'exit'` and `'error'` both firing) pins waitForChild's latch.
//
// FIX ROUND 3 (review not-approved, 2 important) closed here. Framing that matters for anyone
// touching this file next: rounds 1-2 were each a fix that tightened READING a persisted shape
// while leaving WRITING it unvalidated, which reopened the same class of bug through a new door
// (round 1's recipeId fix → round 2's reattach-throws-on-legacy-intent; round 2's toRunIntent
// read-side validator → round 3's write-side gap below). The lesson: validate at the DOOR data
// enters the system, not only where it's read back out.
//   - IMPORTANT 1: `startBenchmark` wrote `recipeId: target.rigbenchRecipeId` without validating
//     it — a JSON-backed `writeIntent` silently DROPS a key whose value is `undefined`
//     (`JSON.stringify({a:undefined})` → `"{}"`), so a malformed target (targets.ts blind-casts the
//     HTTP feed) produced an on-disk intent that round 2's own `toRunIntent` then rejected as
//     legacy/malformed — hiding a genuinely LIVE run from `reattach` (`{status:'none'}`, intent
//     never cleared), reopening round 1's two-drivers hazard. Fixed at the write door: `gameSlug`/
//     `rigbenchRecipeId` are validated as non-empty strings as the very FIRST thing startBenchmark
//     does, before anything else is touched, and it fails closed if they aren't. A round-trip
//     invariant test (`toRunIntent` accepts everything `writeIntent` is ever called with) pins this.
//   - IMPORTANT 2: the status file was deleted unconditionally after the trust check, including
//     when the check REJECTED the snapshot as not-ours — destroying a result that (per finding 1)
//     might genuinely have been this run's own, or that belongs to whatever produced it. The status
//     file is now deleted only when the snapshot was trusted (or absent to begin with); an untrusted
//     snapshot is left in place rather than erased, since deleting evidence we've just concluded we
//     can't attribute is strictly worse than leaving it for a human to look at.
//   - Minor: the `buildArgs` guard checked `args.includes(statusPath)`, which is positional-blind —
//     it now checks the value immediately after the `--status-file` flag specifically. Added an
//     accept-side test for the run_id-timestamp tolerance (every prior trust-passing fixture used an
//     EXACT timestamp match, so the tolerance's accept path was unexercised). Added
//     `sweepOrphanedStatusFiles`, an opt-in utility (not wired into reattach's hot path) for a later
//     task to invoke occasionally, covering the one leak path reattach() itself structurally cannot
//     close: an unreadable/malformed intent file never reveals a statusPath to clean up. (That
//     utility is REMOVED in round 4 — see the note where it used to live, at the end of this file.)
//
// FIX ROUND 4 (review not-approved: 1 critical + 2 important + 3 minor) — READ THIS BEFORE EDITING.
// Four consecutive rounds have now failed to close ONE class of bug, each fix reopening it through
// a new door. The class, stated once:
//
//     A value crosses a boundary — disk, JSON, or an injected dependency's return — and ONE side of
//     that boundary is validated while the other is left to drift. The two sides then disagree, and
//     the disagreement is silent: a live run becomes invisible, or a rejection escapes reattach()
//     and leaves Loadkit windowless.
//
// Round 1 wrote `recipeId` and read it unguarded. Round 2 validated the READ side (toRunIntent) and
// left the WRITE side open, so we wrote intents our own validator rejected. Round 3 validated the
// write side FIELD BY FIELD — and missed `startedAt`, whose `NaN` is a `number` in memory and
// `null` on disk, so the round-trip invariant test round 3 added to prove the class closed passed
// while the bug shipped: that test compared IN-MEMORY objects and never serialized, which is
// exactly the mechanism the class turns on. Meanwhile round 3's own refactor narrowed the try/catch
// that used to wrap `deriveOutcome` down to `looksLikeThisRun`, putting a bare `deriveOutcome` on
// reattach's escape path again.
//
// The rule this round adopts, which replaces "remember to validate the new field":
//
//     EVERY boundary gets a `to*` validator, and BOTH sides of the boundary go through it. Nothing
//     is written that its own reader would not accept back UNCHANGED AFTER ACTUAL SERIALIZATION,
//     and nothing that comes back across is touched field-by-field before the validator has run.
//
// Concretely: `isPersistableIntent` (the write door) is defined AS `toRunIntent(JSON.parse(
// JSON.stringify(x)))` deep-equalling `x`, over a GENERIC key comparison rather than a hand-written
// field list — so a field added later is covered without anyone remembering to cover it, and
// `intentFieldsMatch` refuses outright on any shape it cannot compare. `toValidatedSnapshot` (the
// status-snapshot read door) is the exact analogue of `toRunIntent` for the OTHER persisted shape
// this module consumes, which until now was validated on disk by status.ts but never as it entered
// this module through an injected `readStatus`. Individually closed this round:
//   - CRITICAL: bare `deriveOutcome(...)` in both entry points — a snapshot missing `events` made
//     `extractBundles` do `events.length` and threw a TypeError out of `reattach`, the one promise
//     that must resolve before a window exists (round 2's windowless hang, third door). Closed at
//     the root by toValidatedSnapshot, and again by safeDeriveOutcome.
//   - IMPORTANT: `startedAt` had NO write-door validation (the field round 3 left out). A
//     `now()` returning NaN wrote an intent that serialized to `startedAt: null`, which toRunIntent
//     dropped, which made isRecordedProcessAlive report a LIVE detached run as abandoned and delete
//     its status file. safeNow now falls back to the real clock on a non-finite value exactly as it
//     does on a throw; safeChildPid applies the same discipline to `pid`.
//   - IMPORTANT: `sweepOrphanedStatusFiles` could delete a live run's status file, and its own
//     safety argument was false — removed, with the reasoning kept at the end of this file.
//   - MINOR: the `abandoned` branch deleted the status file with no trust check (the "delete without
//     judging" shape round 3 fixed everywhere else); `args.indexOf` and `snapshot.terminal` were
//     property accesses on injected values sitting OUTSIDE their try blocks.

// 2026-08-09 — THE WARM-UP PASS, added with the rigbench-invocation fix. Read this before touching
// runWarmupPass, because it is a new injected dep on the one path this module's four fix rounds
// were about, and it was written to the rule those rounds arrived at rather than around it:
//
//   - It calls FIVE injected deps (randomId, buildArgs, spawn, now, writeIntent) plus three fs-ish
//     ones (clearStatus, readStatus), every single one through this module's existing safe*
//     wrappers or its own try/catch, INCLUDING inside its own failure branches. `startBenchmark`
//     must never reject; a warm-up is not a licence to reopen that.
//   - It introduces NO new persisted shape and NO new field on RunIntent, deliberately. The write
//     door (isPersistableIntent) is generic over RunIntent's keys, so a new field would have been
//     covered — but the warm-up needs no new field to be represented honestly, and the fewer
//     shapes crossing the disk boundary the fewer sides there are to drift. See runWarmupPass's
//     doc comment for how the existing pid/statusPath pair already expresses "a warm-up is live".
//   - Its ONE output is a boolean that is only ever true in the exact success case, and
//     startBenchmark independently re-checks the argv against it. Two guards for one claim, because
//     the claim (`--cache-warmed`) is not about this run's plumbing — it is about which population
//     the resulting numbers get published into.

/** Where run intent is persisted: `<userData>/loadkit/bench/in-progress.json`, exactly as specced.
 *  A pure path-builder (like runner.ts's runnerCachePath) so the real fs-backed readIntent/
 *  writeIntent wiring (a later task) and any test fixture agree on the one true location instead of
 *  each re-deriving it. */
export function intentFilePath(userDataDir: string): string {
  return join(userDataDir, 'loadkit', 'bench', 'in-progress.json');
}

/** Builds `<statusDir>/status-<sanitized id>.json`, contained under statusDir — same
 *  sanitize-then-contain discipline as runner.ts's tempDownloadPath/runnerCachePath, applied here
 *  because `rawId` is an injected value (RunDeps.randomId) and the result is handed straight to
 *  `spawn` (as a CLI argument) and `clearStatus` (as a filesystem path). Per-call uniqueness is
 *  what makes CRITICAL-1's fix structural rather than best-effort: two calls, even for the same
 *  target back to back, can never end up reading each other's leftovers — which is exactly why a
 *  non-string/empty `rawId` is rejected OUTRIGHT (fix round 2, Important) rather than coerced via
 *  `String(rawId)`: `String(undefined)` is the perfectly valid-looking string `"undefined"`, which
 *  would silently turn "unique per call" into "the same fixed path every time", with no error
 *  anywhere to notice it by. */
export function uniqueStatusPath(statusDir: string, rawId: string): string {
  if (typeof rawId !== 'string' || rawId.length === 0) {
    throw new Error('invalid status file id: randomId must return a non-empty string');
  }
  const safeId = rawId.replace(/[^A-Za-z0-9._-]/g, '_');
  if (!safeId || safeId.startsWith('.') || safeId.includes('..')) {
    throw new Error('invalid status file id');
  }
  const base = resolve(statusDir);
  const name = `status-${safeId}.json`;
  const full = resolve(join(base, name));
  if (full !== base + sep + name && !full.startsWith(base + sep)) {
    throw new Error('status path escape');
  }
  return full;
}

/** What gets persisted so a restarted Loadkit can find an in-progress (or abandoned) run.
 *
 *  `pid` is the SPAWNED RIGBENCH PROCESS's pid, not Loadkit's own — Loadkit's own pid is useless
 *  here: by construction reattach() only ever runs in a NEW process, so the old Loadkit pid is
 *  always gone. What reattach actually needs to know is whether the detached rigbench child is
 *  still alive.
 *
 *  `startedAt` (ms since epoch) is recorded alongside `pid` and is load-bearing, not decorative
 *  (fix round 1, Important 5): a bare pid is not a stable identity. After the process is killed and
 *  the OS eventually recycles that small integer to something completely unrelated, a liveness
 *  check on `pid` ALONE would read that unrelated process as "the benchmark is still running"
 *  forever — the intent would never resolve to abandoned, and the file would never clear. Comparing
 *  the OS's reported start time for `pid` against this field is what tells a live-but-different
 *  process apart from the one Loadkit actually spawned — see isRecordedProcessAlive. It is ALSO
 *  what makes looksLikeThisRun's run_id-timestamp cross-check possible (fix round 2, Important).
 *
 *  `recipeId` (target.rigbenchRecipeId) is what looksLikeThisRun checks a read-back snapshot
 *  against — see that function. It is validated as a non-empty string at startBenchmark's very
 *  first step (fix round 3, Important 1) precisely so this field is NEVER `undefined` here — a
 *  JSON-backed `writeIntent` silently drops an `undefined`-valued key, which produced an on-disk
 *  intent that round 2's own `toRunIntent` validator then rejected as legacy/malformed, hiding a
 *  genuinely live run from `reattach`. Validating at the write door (here) means this field is
 *  always present in anything this module ever persists.
 *
 *  `pid`/`startedAt` are optional because they are not yet known at the very first write (see the
 *  module header's sequence comment). This type describes what THIS module writes — what a given
 *  `readIntent()` call actually returns is untrusted on-disk JSON and is re-validated by
 *  `toRunIntent` before anything here trusts it (fix round 2, Critical). */
export interface RunIntent {
  targetSlug: string;
  recipeId: string;
  statusPath: string;
  pid?: number;
  startedAt?: number;
}

function asNonEmptyString(v: unknown): string | null {
  return typeof v === 'string' && v.length > 0 ? v : null;
}

/** A number that actually SURVIVES a JSON round trip. `typeof v === 'number'` does not imply that:
 *  `JSON.stringify({a: NaN})` is `'{"a":null}'`, and the same is true of ±Infinity. Fix round 4's
 *  fourth instance of the recurring class was exactly this — a `NaN` startedAt satisfied
 *  `typeof === 'number'` on both sides of an in-memory comparison, so the round-trip invariant test
 *  passed, while the value that actually reached disk was `null` and got dropped by toRunIntent. */
function asFiniteNumber(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
}

/** Validates whatever `readIntent()` returns before trusting it as a RunIntent — mirrors
 *  status.ts's toStatusSnapshot rigor, and for the same reason: this crosses an untrusted boundary
 *  (on-disk JSON that could be hand-edited, truncated, or — the case that actually broke reattach
 *  in fix round 1 — written by an OLDER build that predates a field this module now depends on,
 *  like `recipeId`). A malformed or legacy intent degrades to "no intent" (null) rather than being
 *  trusted partially or, worse, thrown on: `looksLikeThisRun`'s bare `recipeId.length` on a
 *  `recipeId: undefined` intent was exactly fix round 2's Critical finding, and it broke `reattach`
 *  — the one function that MUST resolve before Loadkit even has a window.
 *
 *  Exported (fix round 3) specifically so the write side can be pinned against it: see
 *  run.test.ts's round-trip invariant test, which asserts every RunIntent object startBenchmark
 *  ever passes to `writeIntent` is itself accepted by this function. Round 3's Important 1 finding
 *  was exactly a violation of that invariant — this module wrote a shape its own reader rejected. */
export function toRunIntent(v: unknown): RunIntent | null {
  if (!v || typeof v !== 'object') return null;
  const r = v as Record<string, unknown>;
  const targetSlug = asNonEmptyString(r.targetSlug);
  const recipeId = asNonEmptyString(r.recipeId);
  const statusPath = asNonEmptyString(r.statusPath);
  if (targetSlug === null || recipeId === null || statusPath === null) return null;
  return { targetSlug, recipeId, statusPath, pid: asFiniteNumber(r.pid), startedAt: asFiniteNumber(r.startedAt) };
}

/** Field-by-field equality for two flat RunIntent-shaped records, treating an absent key and an
 *  `undefined` value as the same thing (toRunIntent always materializes `pid`/`startedAt`, the
 *  first write never does).
 *
 *  Deliberately GENERIC over the union of both objects' keys rather than a hand-written list of the
 *  five fields RunIntent has today — that is what makes isPersistableIntent close the CLASS instead
 *  of its current instances. Add a sixth field to RunIntent and forget to teach toRunIntent about
 *  it, and this mismatches immediately and loudly (the write is refused and the invariant test
 *  fails) instead of silently persisting a field the reader drops. A non-null object value returns
 *  false for the same reason: RunIntent is flat and primitive today, and a future nested field must
 *  be given a deliberate deep check here rather than passing on reference identity. */
function intentFieldsMatch(a: Record<string, unknown>, b: Record<string, unknown>): boolean {
  for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
    const av = a[key];
    const bv = b[key];
    if (av === undefined && bv === undefined) continue;
    if ((typeof av === 'object' && av !== null) || (typeof bv === 'object' && bv !== null)) return false;
    if (av !== bv) return false;
  }
  return true;
}

/** THE WRITE DOOR (fix round 4). Whether `intent` would still be `intent` after actually being
 *  persisted and read back — i.e. `toRunIntent(JSON.parse(JSON.stringify(intent)))` deep-equals it.
 *
 *  Rounds 1-3 each tightened one side of a persisted shape and left the other side to drift, and
 *  round 3's own round-trip invariant test could not catch the drift because it compared IN-MEMORY
 *  objects and never serialized — which is precisely the mechanism this class of bug turns on
 *  (`NaN` is a `number` in memory and `null` on disk). Serializing for real is the whole point: this
 *  is not a validation of the fields we happen to remember, it is a proof that the exact bytes this
 *  module hands to `writeIntent` are the bytes its own reader accepts unchanged. Every persisted
 *  field is covered by construction, including ones added later. */
export function isPersistableIntent(intent: RunIntent): boolean {
  let roundTripped: unknown;
  try {
    // JSON.stringify itself can throw (a circular value, a throwing toJSON, a BigInt) — a shape we
    // cannot even serialize is by definition not persistable.
    roundTripped = JSON.parse(JSON.stringify(intent));
  } catch {
    return false;
  }
  const readBack = toRunIntent(roundTripped);
  if (readBack === null) return false;
  return intentFieldsMatch(intent as unknown as Record<string, unknown>, readBack as unknown as Record<string, unknown>);
}

function toValidatedEvent(v: unknown): StatusEvent | null {
  if (!v || typeof v !== 'object') return null;
  const r = v as Record<string, unknown>;
  if (typeof r.at !== 'string' || typeof r.kind !== 'string') return null;
  return { at: r.at, kind: r.kind, detail: typeof r.detail === 'string' ? r.detail : undefined };
}

/** THE READ DOOR for status snapshots (fix round 4), and the exact analogue of `toRunIntent`.
 *
 *  `RunDeps.readStatus`/`ReattachDeps.readStatus` are DECLARED to return `StatusSnapshot | null`,
 *  but that is this module's aspiration for its wiring, not a runtime guarantee — the same
 *  aspiration `ReattachDeps.readIntent` makes, which round 2's Critical finding proved is worth
 *  nothing when the value actually crosses a process/disk/injection boundary. Production wires this
 *  to status.ts's `readStatusFile`, which validates the on-DISK snake_case JSON; nothing validated
 *  the camelCase object as it entered THIS module, so a snapshot missing `events` reached
 *  `deriveOutcome` -> `extractBundles` -> `events.length` and threw a TypeError straight out of
 *  `reattach` — the windowless hang again, through yet another door.
 *
 *  Normalization matches status.ts's `toStatusSnapshot` field for field (fail-closed on the
 *  load-bearing `terminal`/`ok`, fail-per-element within `events`) so the two doors cannot disagree
 *  about what a valid snapshot is. */
function toValidatedSnapshot(v: unknown): StatusSnapshot | null {
  if (!v || typeof v !== 'object') return null;
  const r = v as Record<string, unknown>;
  const runId = asNonEmptyString(r.runId);
  const phase = typeof r.phase === 'string' ? r.phase : null;
  if (runId === null || phase === null) return null;
  if (typeof r.terminal !== 'boolean' || typeof r.ok !== 'boolean') return null;
  const events = Array.isArray(r.events)
    ? r.events.map(toValidatedEvent).filter((e): e is StatusEvent => e !== null)
    : [];
  return { runId, phase, terminal: r.terminal, ok: r.ok, error: typeof r.error === 'string' ? r.error : undefined, events };
}

// --- PersistedResult (fix round 1 — Critical). ---------------------------------------------
//
// startBenchmark's return value is only ever DELIVERED when the caller's IPC channel is still
// alive to receive it. On the success path it never is: destroyWindow() (step 2 of this module's
// own sequence, above) tears down the exact BrowserWindow/webContents whose renderer issued the
// `benchmark.start` call that led here, so that `ipcRenderer.invoke` promise can never settle —
// there is no bug in the promise chain, the channel itself is gone. `reattach()` alone does not
// cover this: it answers "is a run still in flight, or did Loadkit ITSELF die mid-run", and by the
// time a NEW renderer mounts and calls it, this module's own intent has already been cleared and
// the outcome already computed and handed back into the void — reattach() correctly, but
// unhelpfully, reports `{status:'none'}`. The bundle hash, pass count, and `unverified` flag were
// simply discarded on the one path (a clean, successful run) that matters most.
//
// The fix: persist the outcome — a SIBLING of the intent file, not folded into RunIntent itself,
// because an intent describes a run that MAY still be in flight while a PersistedResult describes
// one that has already finished and is waiting for a renderer to collect it — and have the next
// renderer mount pick it up. bench/service.ts's IPC-facing reattach() is what actually merges this
// in (see that module): if run.ts's own reattach() says 'none', it then checks for a persisted
// result and, if present, returns it as `{status:'resolved', outcome, unverified}` and clears the
// file — exactly mirroring how an intent is cleared once its outcome has been delivered.
//
// Same discipline as RunIntent throughout: a `to*` validator at the boundary (toPersistedResult),
// and a round-trip proof against ACTUAL serialization (isPersistableResult) rather than an
// in-memory shape check — see isPersistableIntent's doc comment for why round 4 insists on this
// specifically (a value can look valid in memory and still not survive JSON, e.g. NaN -> null).

/** Where the last completed run's outcome is persisted — `<userData>/loadkit/bench/
 *  last-result.json`, a sibling of intentFilePath's `in-progress.json` in the same directory. */
export function lastResultFilePath(userDataDir: string): string {
  return join(userDataDir, 'loadkit', 'bench', 'last-result.json');
}

/** What gets persisted once an outcome has been derived but before it's handed back to a caller
 *  that may already be gone. `unverified` rides alongside the outcome because it is computed one
 *  layer up (bench/service.ts, from preflight's own `ok:true.unverified`) and this module has no
 *  other channel to carry it across the same destroy/recreate boundary — see
 *  bench-types.ts's PreflightResult comment for why an unverified pass must never render
 *  identically to a build-confirmed one.
 *
 *  `gameSlug` (fix round 2, Critical) is load-bearing, not decorative: without it, a result waits
 *  here anonymously, and whoever next calls reattach() — for ANY game — would receive it,
 *  regardless of which game it actually belongs to. Loadkit only ever has one window/one
 *  in-flight run, so this file is a single-slot mailbox shared across every game; the slot itself
 *  carries no identity unless this field puts one there. Misattributing measured evidence to the
 *  wrong game is worse than losing it outright — it is exactly the class of failure the
 *  bundle-hash provenance discipline exists to prevent (see the honesty rules in Task 7's brief).
 *  Stamped from `target.gameSlug` in bench/service.ts's start(), and checked against the caller's
 *  own asked-for slug before ever being delivered — see that module's reattach(). */
export interface PersistedResult {
  gameSlug: string;
  outcome: BenchmarkOutcome;
  unverified: boolean;
}

function toValidatedBundle(v: unknown): SealedBundle | null {
  if (!v || typeof v !== 'object') return null;
  const r = v as Record<string, unknown>;
  const runId = asNonEmptyString(r.runId);
  const bundleHash = asNonEmptyString(r.bundleHash);
  if (runId === null || bundleHash === null) return null;
  return { runId, bundleHash };
}

/** THE READ DOOR for a persisted BenchmarkOutcome — the exact analogue of toValidatedSnapshot, for
 *  the same reason: `PersistedResultDeps`-typed readers are this module's ASPIRATION for what
 *  comes back off disk, not a runtime guarantee, and `deriveOutcome`'s own four kinds are never
 *  reconstructed from untrusted JSON anywhere else in this codebase. Fails closed to null on
 *  anything that doesn't shape up, INCLUDING a `kind` outside the four this module ever produces —
 *  never guess at a fifth. `windowRestoreFailed` is read back only when it actually survived as a
 *  boolean; a bare `Boolean(r.windowRestoreFailed)` would silently turn a corrupted non-boolean
 *  value into `false` (a confident, wrong claim that window restoration succeeded) instead of the
 *  honest "we don't know, so don't say" the rest of this field's design goes to lengths for. */
function toValidatedOutcome(v: unknown): BenchmarkOutcome | null {
  if (!v || typeof v !== 'object') return null;
  const r = v as Record<string, unknown>;
  const flags: Pick<BenchmarkOutcome, 'windowRestoreFailed' | 'warmup'> = {
    ...(typeof r.windowRestoreFailed === 'boolean' ? { windowRestoreFailed: r.windowRestoreFailed } : {}),
    // Same rule: only a value this module writes survives; anything else reads as "not known".
    ...(r.warmup === 'warm' || r.warmup === 'cold' ? { warmup: r.warmup } : {}),
  };
  if (r.kind === 'unknown') return { kind: 'unknown', ...flags };
  if (r.kind === 'abandoned') return { kind: 'abandoned', ...flags };
  if (r.kind === 'failed') {
    if (typeof r.error !== 'string') return null;
    const events = Array.isArray(r.events) ? r.events.map(toValidatedEvent).filter((e): e is StatusEvent => e !== null) : [];
    return { kind: 'failed', error: r.error, events, ...flags };
  }
  if (r.kind === 'success') {
    const runId = asNonEmptyString(r.runId);
    if (runId === null) return null;
    const bundles = Array.isArray(r.bundles) ? r.bundles.map(toValidatedBundle).filter((b): b is SealedBundle => b !== null) : [];
    const events = Array.isArray(r.events) ? r.events.map(toValidatedEvent).filter((e): e is StatusEvent => e !== null) : [];
    return { kind: 'success', runId, bundles, events, ...flags };
  }
  return null;
}

/** THE READ DOOR for PersistedResult as a whole. Exported so bench/service.ts's wiring (the
 *  caller that actually reads whatever JSON is on disk) never trusts it un-normalized — same
 *  reasoning as toRunIntent. `gameSlug` is validated exactly like RunIntent.targetSlug
 *  (asNonEmptyString) — a persisted result with no game identity is not a legitimate persisted
 *  result at all (fix round 2, Critical) and must fail closed to "nothing here", never be
 *  silently delivered to whichever caller happens to ask next. */
export function toPersistedResult(v: unknown): PersistedResult | null {
  if (!v || typeof v !== 'object') return null;
  const r = v as Record<string, unknown>;
  const gameSlug = asNonEmptyString(r.gameSlug);
  if (gameSlug === null) return null;
  if (typeof r.unverified !== 'boolean') return null;
  const outcome = toValidatedOutcome(r.outcome);
  if (outcome === null) return null;
  return { gameSlug, outcome, unverified: r.unverified };
}

/** Generic structural equality, recursing through plain objects and arrays, ignoring OBJECT KEY
 *  ORDER at every level (fix round 2, Important 3 — see isPersistableResult's doc comment for why
 *  this replaced a JSON-string comparison). Array ELEMENT order still matters and is compared
 *  positionally: `events`/`bundles` are ordered sequences (arrival order, pass number), unlike an
 *  object's own key order, which JSON never guarantees a reader cares about. Not a general-purpose
 *  deep-equal — deliberately narrow to what PersistedResult can ever actually contain (no Dates,
 *  Maps, Sets, or NaN/Infinity anywhere in BenchmarkOutcome's shape), so `a === b` correctly closes
 *  out every primitive case without needing NaN-specific handling the way RunIntent's numeric
 *  fields (pid/startedAt) do. */
function deepEqualIgnoringKeyOrder(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every((v, i) => deepEqualIgnoringKeyOrder(v, b[i]));
  }
  const ao = a as Record<string, unknown>;
  const bo = b as Record<string, unknown>;
  const keys = new Set([...Object.keys(ao), ...Object.keys(bo)]);
  for (const k of keys) {
    if (!deepEqualIgnoringKeyOrder(ao[k], bo[k])) return false;
  }
  return true;
}

/** THE WRITE DOOR for PersistedResult (mirrors isPersistableIntent's PURPOSE exactly: whether
 *  `result` would still be `result` after actually being persisted and read back). Fix round 2,
 *  Important 3: the previous implementation compared `JSON.stringify(validated) === json` — two
 *  SERIALIZED strings — which is key-order sensitive. `toValidatedOutcome`/`toPersistedResult`
 *  construct their return value with a FIXED key order that has nothing to do with whatever order
 *  the caller happened to build `result` in; a value with the exact same fields in a different
 *  literal order (e.g. `{unverified, outcome, gameSlug}` instead of `{gameSlug, outcome,
 *  unverified}`, or `windowRestoreFailed` written before `kind` inside outcome) would produce a
 *  different string and this would refuse to persist a perfectly good result — silently reopening
 *  fix round 1's Critical the moment anyone reorders an object literal for readability. Compares
 *  `result` (the ORIGINAL, pre-serialization value) against the round-tripped-and-revalidated
 *  value with deepEqualIgnoringKeyOrder instead, exactly analogous to isPersistableIntent's
 *  intentFieldsMatch but recursive — PersistedResult nests arrays (bundles[], events[]), unlike
 *  RunIntent's flat shape, which is why intentFieldsMatch itself (deliberately non-recursive, see
 *  its own doc comment) isn't reused here. */
export function isPersistableResult(result: PersistedResult): boolean {
  let roundTripped: unknown;
  try {
    // JSON.stringify itself can throw (a circular value, a throwing toJSON, a BigInt) — a shape
    // we cannot even serialize is by definition not persistable.
    roundTripped = JSON.parse(JSON.stringify(result));
  } catch {
    return false;
  }
  const validated = toPersistedResult(roundTripped);
  if (validated === null) return false;
  return deepEqualIgnoringKeyOrder(result as unknown as Record<string, unknown>, validated as unknown as Record<string, unknown>);
}

/** The subset of a spawned child process startBenchmark actually uses. Deliberately its own small
 *  interface rather than node:child_process's ChildProcess (which carries stdio streams, signal
 *  methods, etc. this file has no business touching) — same "smallest interface that does the job"
 *  convention as appimage.ts's local FetchResult. Declares BOTH 'exit' and 'error' (fix round 1,
 *  Critical 2): Node emits 'error', never 'exit', when the child could not be spawned or killed at
 *  all (EACCES on a not-yet-executable binary, EAGAIN, ENOMEM, ...) — a real and, for a
 *  freshly-downloaded rigbench binary, not even rare failure mode. */
export interface RigbenchChild {
  pid?: number;
  on(event: 'exit', listener: (code: number | null, signal: string | null) => void): unknown;
  on(event: 'error', listener: (err: Error) => void): unknown;
  unref(): unknown;
}

// `stdio` narrowed to the literal 'ignore' (fix round 1, minor) rather than `string` — the whole
// point of detached+unref is that the child can outlive Loadkit; a future edit passing 'inherit'
// here would silently tether it to Loadkit's own stdio and reopen exactly the failure mode this
// file exists to prevent. `detached` is narrowed to the literal `true` for the same reason: this
// module has no code path that spawns any other way.
export type SpawnFn = (
  command: string,
  args: string[],
  options: { detached: true; stdio: 'ignore' },
) => RigbenchChild;

export interface RunDeps {
  // --- Electron/OS-coupled, side-effecting: injected so this whole module runs without Electron. ---
  /** Destroy (not hide, not minimize) the BrowserWindow. Called BEFORE spawn — see the sequence
   *  comment above. If this throws, startBenchmark aborts before ever spawning rather than risk
   *  measuring next to a window that may still be alive. */
  destroyWindow: () => void;
  /** Recreate the window once the child has settled (exited, or failed to spawn at all). Retried by
   *  tryCreateWindow — see BenchmarkOutcome.windowRestoreFailed for what happens if every attempt
   *  still fails. */
  createWindow: () => void;
  spawn: SpawnFn;
  /** Read+parse the status file at `path` (typically `readStatusFile` from status.ts, composed with
   *  a real fs.readFileSync by the production wiring) — returns null for absent/unreadable/
   *  unparseable/malformed, exactly as status.ts documents. That is this module's ASPIRATION for its
   *  wiring, not a runtime guarantee, so whatever comes back is re-validated by toValidatedSnapshot
   *  before any field of it is touched — see that function (fix round 4). */
  readStatus: (path: string) => StatusSnapshot | null;
  /** Removal of any file at `path`. Called on the FRESH per-run status path before spawn (fix round
   *  1, Critical 1 — belt-and-braces alongside uniqueStatusPath and looksLikeThisRun), and again
   *  after the outcome has been derived — but ONLY when the read-back snapshot was trusted or
   *  absent (fix round 3, Important 2: deleting an UNTRUSTED snapshot destroys evidence that may
   *  belong to something else, or — per finding 1 — may genuinely have been this run's own result
   *  misfiled by a bug elsewhere). Typically `(p) => fs.rmSync(p, { force: true })` (force: true
   *  makes "already absent" a silent no-op, which is the common case for the pre-spawn call). */
  clearStatus: (path: string) => void;
  /** Persist `intent`, or clear the intent file when passed null. One function instead of a
   *  separate clear/remove — "no intent" and "some intent" are the same write path with a
   *  different value, not two different operations. A real fs-backed implementation is typically
   *  JSON.stringify + writeFileSync — which is exactly why every RunIntent passed here is validated
   *  BEFORE this is ever called (see startBenchmark's first step and toRunIntent's doc comment):
   *  JSON.stringify silently drops undefined-valued keys, so an unvalidated intent could produce
   *  on-disk JSON this module's own reader then rejects. */
  writeIntent: (intent: RunIntent | null) => void;
  /** Current time, ms since epoch — used only to stamp RunIntent.startedAt (fix round 1,
   *  Important 5). Injected instead of calling Date.now() directly for the same testability reason
   *  as targets.ts's `now`; if this throws OR returns a non-finite number, startBenchmark falls back
   *  to the real Date.now() rather than leaving startedAt unset or unwritable (see safeNow), because
   *  an unset startedAt would make every future reattach() call for this run fail closed to "not
   *  alive" even while it is — and a NaN one produces the same result via JSON (fix round 4). */
  now: () => number;
  /** A token that is DIFFERENT on every call — see runner.ts's identical `randomId` doc — used to
   *  build a per-run-unique status file name (uniqueStatusPath) so two runs, even back to back for
   *  the same target, can never share a status file. MUST return a non-string/empty value only by
   *  mistake, never as a valid "no id" signal — uniqueStatusPath rejects that outright rather than
   *  silently coercing it into a constant path (fix round 2, Important). */
  randomId: () => string;
  // --- Plain invocation data. Not "injected" for testability — building the REST of the rigbench
  // argv (binary path from ensureRunner, recipe/route dirs from the target's materialized recipe)
  // is a later task's job (the IPC handler that wires this module up); startBenchmark only owns the
  // detach/destroy/wait/reattach protocol and the status-file path, not how to invoke rigbench for
  // a specific target's recipe. ---
  command: string;
  /** Build rigbench's full argv GIVEN this run's fresh, unique status path, e.g.
   *  `(statusPath) => ['gamerun', '--game', target.rigbenchRecipeId, '--status-file', statusPath, ...]`.
   *  A function rather than a precomputed array because the status path is only known once
   *  startBenchmark has generated it (uniqueStatusPath) — the caller could not have pre-built a
   *  complete argv before calling startBenchmark even if it wanted to. The returned argv MUST place
   *  `statusPath` immediately after a literal `'--status-file'` flag — startBenchmark checks this
   *  specifically (not merely "does the argv contain this string anywhere", which a positional
   *  argument for something else could satisfy by coincidence — fix round 3, Minor) and refuses to
   *  spawn otherwise: an argv that points `--status-file` somewhere else would silently defeat two
   *  of Critical-1's three redundant defenses (uniqueStatusPath, clearStatus), leaving only the
   *  weaker recipe-id/timestamp check to catch it.
   *
   *  `options.cacheWarmed` is decided HERE, not by the caller: it is true only when this module's
   *  own discarded warm-up pass (see `warmup` below) actually ran to a trusted, terminal, ok
   *  completion. The argv is re-checked against that answer before spawning — an argv that claims
   *  `--cache-warmed` when the warm-up did NOT complete is refused outright (see startBenchmark),
   *  because that flag is a claim about a measurement's population, not a formatting detail. */
  buildArgs: (statusPath: string, options: BuildArgsOptions) => string[];
  /** Directory the per-run status file is created under, e.g. `<userData>/loadkit/bench/status`. */
  statusDir: string;
  /** Create `statusDir` (recursively) if it doesn't exist. rigbench writes its status file as a
   *  temp file in that directory plus a rename, and does not create the directory itself, so
   *  without this every status write fails silently. The run still captures, but LoadKit can't
   *  read how it ended ('unknown') and never counts the warm-up. That is exactly what the first
   *  Steam Machine run did on 2026-09-23. May throw; startBenchmark reports that as a failed run
   *  before anything is spawned. */
  ensureDir: (dir: string) => void;
  /** OPTIONAL discarded warm-up pass, run immediately before the measured one (see
   *  runWarmupPass). Omit it and this module behaves exactly as it did before warm-ups existed:
   *  no extra spawn, and `buildArgs` is called with `cacheWarmed: false`, which correctly marks the
   *  resulting aggregate invalid rather than claiming a warm-up that never happened. */
  warmup?: WarmupDeps;
}

export interface BuildArgsOptions {
  /** Whether the discarded warm-up pass ACTUALLY COMPLETED. See RunDeps.buildArgs. */
  cacheWarmed: boolean;
}

/** The discarded warm-up pass.
 *
 *  WHY IT EXISTS. A first run on a cold shader cache under-reports — badly, and worst exactly where
 *  the product is (the 1% / 0.1% lows). rigbench models this honestly: `--cache-warmed` defaults
 *  FALSE and a false aggregate is marked INVALID. The console session's real data then went one
 *  step further — 9 warm and 6 cold 4K passes shared a resolution, so `cache_warmed` had to enter
 *  the comparability key. A cold run is not a warm run with a caveat; it is a DIFFERENT SERIES.
 *
 *  So Loadkit runs one full pass whose result is thrown away, purely to populate the cache, and
 *  only then measures. The warm-up MUST NOT be able to contaminate the real evidence, which is why
 *  its argv is built separately: main/index.ts points it at a different `--bundles` directory and a
 *  different `--store`, so anything it seals is written somewhere the real index never reads. Its
 *  status file is its own, is never derived into a BenchmarkOutcome, and is never persisted or
 *  shown.
 *
 *  THE ONE RULE: `--cache-warmed` is passed to the measured run ONLY if this pass genuinely
 *  completed. If it fails, times out, or is interrupted, the measured run goes without it and the
 *  aggregate is correctly invalid. Asserting a warm-up that did not happen is the single thing the
 *  flag exists to prevent, and it is enforced twice — once by what runWarmupPass returns, and again
 *  by startBenchmark re-inspecting the argv it was handed. */
export interface WarmupDeps {
  /** Same contract as RunDeps.buildArgs (including the positional `--status-file` requirement),
   *  for the warm-up's OWN status path, and pointed at a throwaway bundles dir + store. Never
   *  receives a `cacheWarmed` option: a warm-up cannot itself claim a warmed cache. */
  buildArgs: (statusPath: string) => string[];
}

function describeError(err: unknown): string {
  // String(err) can itself throw for an object with a throwing toString() — a real, if rare,
  // failure mode. Guarded so a hostile/broken error value can never turn a documented
  // {kind:'failed', ...} return into an unhandled rejection.
  try {
    return String(err);
  } catch {
    return 'unknown error';
  }
}

function failed(error: string): BenchmarkOutcome {
  return { kind: 'failed', error, events: [] };
}

// rigbench's own run_id is `<gameID>-<unixTimestamp>` (cmd/rigbench/gamerun_cmd.go's runGamerun),
// stamped at time.Now().Unix() when rigbench itself starts running — normally a handful of seconds
// after Loadkit's own recorded `startedAt` (process spawn -> Go runtime init -> flag parsing ->
// this line), occasionally longer on a slow/cold-starting machine. This tolerance is generous
// enough to absorb that startup latency while still rejecting the PREVIOUS run of the same recipe,
// whose timestamp will almost always be many minutes older (fix round 2, Important — see
// looksLikeThisRun).
const RUN_ID_TIMESTAMP_TOLERANCE_MS = 2 * 60 * 1000;

/** Whether `snapshot` could plausibly have come from THIS invocation. Two independent checks, both
 *  required when possible:
 *
 *  1. `snapshot.runId` must start with `<recipeId>-` — rigbench's own run_id format, where gameID
 *     is always `recipeId` for anything this module spawns. A snapshot for a DIFFERENT game fails
 *     here. `recipeId` is type-guarded (fix round 2, Critical) rather than assumed to be a string:
 *     it can arrive here two ways that both bypass TypeScript's static guarantee — reattach's
 *     `intent.recipeId` from on-disk JSON (now re-validated by toRunIntent, but this guard is
 *     independent defense), and startBenchmark's `target.rigbenchRecipeId`, which comes straight
 *     from targets.ts's blind `targets as BenchmarkTarget[]` cast over an HTTP response with no
 *     field validation at all. A non-string must fail the check, never throw out of it.
 *
 *  2. When `startedAt` is available, `snapshot.runId`'s OWN trailing unix timestamp must be within
 *     tolerance of it (fix round 2, Important: the prefix check ALONE is not independent of the
 *     path-based defenses — it rejects a different game's leftover snapshot, but would happily
 *     accept the PREVIOUS run of the SAME game sitting at the same path). This is what makes the
 *     check genuinely a THIRD, independent defense: even if a degenerate randomId produced a
 *     constant path AND clearStatus silently failed, the timestamp embedded in the stale run_id
 *     itself won't agree with this invocation's recorded start time. */
function looksLikeThisRun(snapshot: StatusSnapshot, recipeId: string, startedAt?: number): boolean {
  if (typeof recipeId !== 'string' || recipeId.length === 0) return false;
  const prefix = `${recipeId}-`;
  if (!snapshot.runId.startsWith(prefix)) return false;
  if (typeof startedAt !== 'number') return true; // no independent timestamp available to cross-check
  const runTimestampSec = Number(snapshot.runId.slice(prefix.length));
  if (!Number.isFinite(runTimestampSec)) return false; // trailing part isn't a real timestamp — don't trust it
  return Math.abs(runTimestampSec * 1000 - startedAt) <= RUN_ID_TIMESTAMP_TOLERANCE_MS;
}

/** Whether `snapshot` is safe to both REPORT AS this run's outcome and DELETE. `null` (nothing
 *  read) is trivially trusted — there is nothing to misattribute or destroy. A non-null snapshot is
 *  trusted only when looksLikeThisRun agrees; any throw out of that (belt-and-braces — it's already
 *  internally guarded and shouldn't throw, but see the "never rejects" note) fails closed to NOT
 *  trusted, which — critically, fix round 3, Important 2 — means NOT deleted either. Deleting a
 *  snapshot we've just concluded isn't ours would destroy evidence that may belong to a different
 *  run, or (per Important 1) may genuinely have been THIS run's own result, misfiled by a bug
 *  elsewhere — either way, erasing it is strictly worse than leaving it for a human to look at. */
function safeIsTrustedSnapshot(snapshot: StatusSnapshot | null, recipeId: string, startedAt?: number): boolean {
  if (!snapshot) return true;
  try {
    return looksLikeThisRun(snapshot, recipeId, startedAt);
  } catch (err) {
    console.error('[loadkit] looksLikeThisRun threw unexpectedly:', describeError(err));
    return false;
  }
}

/** Every one of these best-effort wrappers exists for the same reason: an injected dependency call
 *  can throw, and neither startBenchmark nor reattach may ever let that become an unhandled
 *  rejection — see the module header's "never rejects" note. */
/** The ONLY call site of `deps.writeIntent` in this module — deliberately, so that every persisted
 *  intent passes isPersistableIntent first (fix round 4). Writing a shape this module's own reader
 *  would reject is not a degraded write, it is an INVISIBLE LIVE RUN: reattach reads it back, gets
 *  `null` from toRunIntent, reports `{status:'none'}`, and the still-running detached rigbench child
 *  is never accounted for (round 3's Important 1, reopened by round 3 itself through `startedAt`).
 *  Refusing to write is the lesser evil of the two and, unlike writing garbage, it is LOUD. */
function safeWriteIntent(deps: Pick<RunDeps, 'writeIntent'>, intent: RunIntent | null): void {
  if (intent !== null && !isPersistableIntent(intent)) {
    console.error(
      '[loadkit] refusing to persist a run intent that this module\'s own reader would not accept back unchanged — a field did not survive JSON serialization:',
      Object.keys(intent).join(','),
    );
    return;
  }
  try {
    deps.writeIntent(intent);
  } catch (err) {
    console.warn('[loadkit] failed to persist benchmark run intent:', describeError(err));
  }
}

function safeClearStatus(deps: Pick<RunDeps, 'clearStatus'>, path: string): void {
  try {
    deps.clearStatus(path);
  } catch (err) {
    console.warn('[loadkit] failed to clear the status file:', describeError(err));
  }
}

/** Delete the status file at `path` only if `trusted` — see safeIsTrustedSnapshot's doc comment for
 *  why an untrusted snapshot must be left in place instead (fix round 3, Important 2). */
function clearTrustedStatus(deps: Pick<RunDeps, 'clearStatus'>, path: string, trusted: boolean): void {
  if (trusted) {
    safeClearStatus(deps, path);
  } else {
    console.warn(
      '[loadkit] status file did not pass the run-identity trust check — leaving it in place for diagnosis instead of deleting a result that may not be (or may actually be) this run\'s own:',
      path,
    );
  }
}

/** Read the status file once and re-validate what comes back (toValidatedSnapshot) before ANY other
 *  code in this module touches a field of it. The try covers the validation too, not just the dep
 *  call: a hostile/broken snapshot object can throw from a property getter, and a throw here is
 *  indistinguishable from "no snapshot" — deriveOutcome(null) is 'unknown', which is exactly right:
 *  we don't know what happened, so we must not guess. */
function safeReadStatus(deps: Pick<RunDeps, 'readStatus'>, path: string): StatusSnapshot | null {
  try {
    return toValidatedSnapshot(deps.readStatus(path));
  } catch {
    return null;
  }
}

/** Second, structural line of defense behind toValidatedSnapshot (fix round 4). `deriveOutcome` is
 *  a pure function over a VALIDATED snapshot and should no longer be reachable with a shape that
 *  makes it throw — but round 3 narrowed the try/catch that used to wrap it down to
 *  `looksLikeThisRun` alone, and the bare calls that left behind put a TypeError on the escape path
 *  of both `startBenchmark` and, fatally, `reattach`, which runs at app start BEFORE a window
 *  exists: a rejection there leaves Loadkit alive with zero windows and no way to get one. This
 *  wrapper is cheap; the failure it prevents is unrecoverable. */
function safeDeriveOutcome(snapshot: StatusSnapshot | null): BenchmarkOutcome {
  try {
    return deriveOutcome(snapshot);
  } catch (err) {
    console.error('[loadkit] deriveOutcome threw unexpectedly — reporting no result:', describeError(err));
    return { kind: 'unknown' };
  }
}

/** `startedAt`'s write door (fix round 4 — the one field round 3's write-side validation left out).
 *  Falls back to the real clock BOTH when `deps.now()` throws AND when it returns something that
 *  isn't a finite number: `NaN`/`Infinity` are `typeof 'number'`, so they pass every in-memory
 *  check, but `JSON.stringify` writes them as `null` and toRunIntent then drops the field — which
 *  makes isRecordedProcessAlive report a genuinely LIVE detached run as abandoned and delete its
 *  status file. An unset/unusable startedAt is not a survivable degradation here (see RunDeps.now),
 *  so this returns a usable timestamp or nothing at all. */
function safeNow(deps: Pick<RunDeps, 'now'>): number {
  let value: number;
  try {
    value = deps.now();
  } catch (err) {
    console.warn('[loadkit] deps.now() threw, falling back to Date.now():', describeError(err));
    return Date.now();
  }
  if (!Number.isFinite(value)) {
    console.warn('[loadkit] deps.now() returned a non-finite value, falling back to Date.now():', String(value));
    return Date.now();
  }
  return value;
}

const WINDOW_RESTORE_ATTEMPTS = 3;

/** Recreate the window, retrying a bounded number of times (fix round 1, Important 3) — a single
 *  throw (e.g. a transient Electron hiccup right as the run finishes) must not permanently strand
 *  the user with no UI after a run that can take many minutes. All attempts are synchronous/
 *  immediate: no timers are introduced here either, though the "no polling/timers" guarantee this
 *  file makes is specifically about the IN-FLIGHT wait phase (see waitForChild) — by the time this
 *  runs, the child has already settled and normal main-process operation (including this retry
 *  loop) has resumed. Returns whether restoration ultimately succeeded, which callers fold into
 *  BenchmarkOutcome.windowRestoreFailed so a still-failed restoration is never silently swallowed. */
function tryCreateWindow(deps: Pick<RunDeps, 'createWindow'>): boolean {
  for (let attempt = 1; attempt <= WINDOW_RESTORE_ATTEMPTS; attempt++) {
    try {
      deps.createWindow();
      return true;
    } catch (err) {
      console.error(`[loadkit] failed to recreate the window (attempt ${attempt}/${WINDOW_RESTORE_ATTEMPTS}):`, describeError(err));
    }
  }
  return false;
}

function withWindowRestoreFlag(outcome: BenchmarkOutcome, restored: boolean): BenchmarkOutcome {
  return restored ? outcome : { ...outcome, windowRestoreFailed: true };
}

type WaitResult = { type: 'exit'; code: number | null; signal: string | null } | { type: 'error'; error: unknown };

/** Wait for `child` to settle — EITHER it exits normally OR Node reports it could never really run
 *  at all — resolving exactly once. No timers, no polling (fix round 1, Critical 2 closed the
 *  missing half of this: Node emits 'error', never 'exit', for a spawn that fails asynchronously —
 *  EACCES on a not-yet-chmod'd binary, EAGAIN, ENOMEM. Racing both events is what makes those
 *  failures resolve at all instead of leaving startBenchmark's await unsettled forever with the
 *  window already destroyed.) If registering the 'exit' listener itself throws (a badly-behaved
 *  injected spawn), resolves immediately as an error rather than hanging startBenchmark forever. A
 *  failure to register the 'error' listener specifically does NOT resolve early — 'exit' may still
 *  come and remains trustworthy, so only a warning is logged. The `settled` latch means whichever
 *  of 'exit'/'error' fires FIRST wins outright — a second, later event (a badly-behaved child
 *  firing both) is a no-op; see run.test.ts's double-settle test. */
function waitForChild(child: RigbenchChild): Promise<WaitResult> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (result: WaitResult) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    try {
      child.on('exit', (code, signal) => finish({ type: 'exit', code, signal }));
    } catch (err) {
      finish({ type: 'error', error: err });
      return;
    }
    try {
      child.on('error', (err) => finish({ type: 'error', error: err }));
    } catch (err) {
      console.warn('[loadkit] failed to register the rigbench child error handler:', describeError(err));
    }
  });
}

function safeUnref(child: RigbenchChild): void {
  try {
    child.unref();
  } catch (err) {
    console.warn('[loadkit] rigbench child.unref() failed (run may keep Loadkit alive if it quits):', describeError(err));
  }
}

/** `pid`'s write door. Guarded read of `child.pid` — the last unwrapped injected-dep touch flagged
 *  in fix round 1 (minor): even a property access can throw if the injected child object has a
 *  throwing getter. Fix round 4 additionally requires a real pid (a positive integer) rather than
 *  merely `typeof 'number'`: a `NaN`/`Infinity`/fractional pid cannot survive JSON (see
 *  asFiniteNumber) and is not a pid any OS would hand back. Unlike `startedAt` there is nothing to
 *  fall back to, so an unusable pid is simply not recorded — an intent with neither pid nor
 *  startedAt is a valid intent that isRecordedProcessAlive correctly reads as "gone". */
function safeChildPid(child: RigbenchChild): number | undefined {
  let pid: unknown;
  try {
    pid = child.pid;
  } catch {
    return undefined;
  }
  return typeof pid === 'number' && Number.isInteger(pid) && pid > 0 ? pid : undefined;
}

/** Whether `args` actually points rigbench's `--status-file` at the path we generated and cleared.
 *  Positional, not `args.includes(statusPath)` (fix round 3, Minor) — the latter would pass for e.g.
 *  `['--status-file', '/elsewhere', '--recipe-dir', statusPath]`, where statusPath is some OTHER
 *  flag's value and --status-file sends rigbench somewhere else entirely.
 *
 *  Fully guarded (fix round 4): `args` comes from an injected `buildArgs`, and neither the
 *  `Array.isArray` check nor the `indexOf` call is safe on an exotic array-like (a Proxy, a subclass
 *  with an overridden `indexOf`) — this ran OUTSIDE buildArgs's own try/catch, so a throw here
 *  escaped startBenchmark with the window already destroyed. Fails closed to "does not match". */
function argvTargetsStatusPath(args: unknown, statusPath: string): boolean {
  try {
    if (!Array.isArray(args)) return false;
    const flagIndex = args.indexOf('--status-file');
    return flagIndex !== -1 && args[flagIndex + 1] === statusPath;
  } catch (err) {
    console.error('[loadkit] could not inspect the rigbench argv:', describeError(err));
    return false;
  }
}

/** Where a given argv tells rigbench to write its evidence: the sealed-bundle directory and the
 *  sqlite index. Read positionally (argvFlagValue), never by "does this string appear anywhere".
 *
 *  `undefined` for either is NOT treated as "the default is fine": rigbench's defaults for both are
 *  resolved against the PROCESS CWD, so an absent flag means the evidence lands wherever Electron
 *  happened to be started from. buildAndGuardArgs refuses an argv missing them (they are in
 *  REQUIRED_GAMERUN_FLAGS), and warmupIsolationError treats undefined-vs-undefined as a COLLISION
 *  for exactly that reason — two argvs that both omit the flag point at the same directory. */
function evidencePathsOf(args: string[]): EvidencePaths {
  return { bundles: argvFlagValue(args, FLAG_BUNDLES), store: argvFlagValue(args, FLAG_STORE) };
}

interface EvidencePaths { bundles?: string; store?: string }

/** Whether the warm-up's argv would write its throwaway, COLD passes into the same place the
 *  measured run writes its real ones — and if so, which flag (fix round 1, Important 1).
 *
 *  This is the same shape of guard as the status-path check, applied to the thing that actually
 *  matters most. The warm-up's isolation was previously documented in main/index.ts's wiring and
 *  enforced NOWHERE: changing one `argsFor('warmup')` to `argsFor('measured')` there would have
 *  poisoned the real `bundles/` and `index.sqlite` with cold, discarded passes — the evidence the
 *  whole product rests on — with every test still green. Isolation asserted in a comment is not
 *  isolation; this makes it a precondition of spawning a warm-up at all.
 *
 *  Returns null when the two are properly separated. Comparison is by exact string, deliberately:
 *  this cannot resolve symlinks or `..` (it is a pure function with no fs), so it catches the
 *  realistic miswiring — the same path from the same builder — rather than pretending to prove
 *  filesystem-level disjointness it has no way to establish. */
function evidenceCollision(a: EvidencePaths, b: EvidencePaths): string | null {
  // `undefined === undefined` deliberately counts as a COLLISION: two argvs that both omit the flag
  // both resolve it against the process CWD, i.e. the same directory. Unreachable by construction
  // now — guardArgv runs on BOTH argvs before this is ever consulted, and it refuses an argv missing
  // either flag — but kept so that "unreachable" is enforced rather than assumed, exactly as
  // startBenchmark's isPersistableIntent check is.
  if (a.bundles === b.bundles) return FLAG_BUNDLES;
  if (a.store === b.store) return FLAG_STORE;
  return null;
}

// --- THE ONE ARGV GATE ---------------------------------------------------------------------------
//
// FIX ROUND 2, IMPORTANT. Read this before adding another argv check anywhere.
//
// Round 1 added `missingRequiredFlags` to the MEASURED branch, and the isolation check to the
// WARM-UP branch. Each was individually correct; the hole was between them. The warm-up argv was
// never checked for required flags, so a warm-up missing `--bundles`/`--store` SPAWNED and wrote its
// cold throwaway bundles and a sqlite index into the process CWD — the exact defect this whole
// change set exists to close, reached through the other door. (An absent flag also read as
// "isolated" to the inequality check: `undefined !== '/real/bundles'`.)
//
// That was the fifth consecutive round of a fix closing one instance of this class and opening
// another. The rule this round adopts, which replaces "remember to add the new check to both
// branches":
//
//     THE WARM-UP ARGV IS A FULL ARGV. It passes EVERY guard the measured argv passes, through the
//     same function, not a subset chosen by whichever guard happened to be added when.
//
// So there is exactly one gate — `guardArgv` — and both call sites go through it. A check added
// here is a check both passes get, with no second edit and nothing to remember.

/** Every pre-spawn check that applies to ANY rigbench argv this module is about to spawn. Returns a
 *  message naming the problem, or null when the argv may be spawned.
 *
 *  ORDER MATTERS and is deliberate:
 *   1. `--status-file` positional check (fix rounds 2/3) — FIRST, and it must stay first. It is the
 *      one flag this module itself owns, and keeping it ahead of the flag inventory is what keeps
 *      round 4's "an argv whose own indexOf throws" regression test actually exercising
 *      argvTargetsStatusPath's own try/catch rather than short-circuiting inside
 *      safeMissingRequiredFlags (fix round 2, Minor 1 — the test had started passing for the wrong
 *      reason, so that guard could have been deleted with the suite still green).
 *   2. `missingRequiredFlags` — rigbench refuses `--ladder` (exit 2) and silently CWD-resolves
 *      `--bundles`/`--store`. The argv builder validates its own inputs and the contract test runs
 *      its output past a real binary, but NOTHING checked the argv main/index.ts's untested wiring
 *      actually hands over — which is exactly where the original missing-`--ladder` defect lived.
 *      This checks the bytes about to be spawned, whoever produced them.
 *   3. the `--cache-warmed` claim, in the dangerous direction only. */
function guardArgv(args: string[], statusPath: string, cacheWarmed: boolean, label: string): string | null {
  if (!argvTargetsStatusPath(args, statusPath)) {
    // buildArgs must actually point rigbench at the status path WE generated and already cleared —
    // otherwise two of Critical-1's three defenses (uniqueStatusPath, clearStatus) silently do
    // nothing, leaving only the weaker recipe-id/timestamp check to catch a mismatch (fix round 2,
    // Important). Fail closed rather than spawn with an argv that doesn't even reference the path
    // we're about to read back.
    return `${label}'s --status-file does not point at the status path we generated`;
  }
  const missing = safeMissingRequiredFlags(args);
  if (missing.length > 0) {
    return `${label} is missing ${missing.join(', ')} — it would exit 2, or write its evidence to the process working directory`;
  }
  // `--cache-warmed` is a CLAIM about the population this run's numbers belong to, not a formatting
  // detail: rigbench puts cache_warmed in the comparability key, so affirming it falsely publishes
  // cold numbers into the warm series. This module is the only thing that knows whether the warm-up
  // actually completed, so it checks the argv it was handed against its own answer. Claiming MORE
  // than happened is refused outright — a run that would seal a lie is worse than no run. For a
  // WARM-UP this is passed `false` unconditionally: a warm-up is the thing that would justify the
  // claim, so it can never itself affirm it.
  if (!cacheWarmed && argvClaimsCacheWarmed(args)) {
    return `${label} affirms --cache-warmed but no warm-up pass completed — it would label cold numbers as warm`;
  }
  return null;
}

type BuiltArgs = { ok: true; args: string[] } | { ok: false; error: string };

/** Build the MEASURED argv and put it through the one argv gate. */
function buildAndGuardArgs(deps: RunDeps, statusPath: string, cacheWarmed: boolean): BuiltArgs {
  let args: string[];
  try {
    args = deps.buildArgs(statusPath, { cacheWarmed });
  } catch (err) {
    return { ok: false, error: `could not build the rigbench command line: ${describeError(err)}` };
  }
  const problem = guardArgv(args, statusPath, cacheWarmed, 'rigbench argv');
  if (problem !== null) return { ok: false, error: `${problem} — refusing to spawn` };
  return { ok: true, args };
}

/** missingRequiredFlags, wrapped. `args` comes from an injected `buildArgs` and can be an exotic
 *  array-like whose own `indexOf` throws, and a throw on this path would escape with the window
 *  already destroyed.
 *
 *  THIS CATCH IS CURRENTLY UNREACHABLE, and saying so is the point (fix round 3, Minor 2 — the
 *  previous version of this comment claimed the catch was what produced the fail-closed verdict,
 *  which was false, and an inaccurate comment above a passing test is exactly how the original
 *  missing-`--ladder` defect survived seven tasks). `missingRequiredFlags` reaches the argv only
 *  through `argvFlagValue`, which has its own try/catch and already answers `undefined` for a flag
 *  it cannot inspect — so a hostile `indexOf` is swallowed a layer below and every flag is reported
 *  missing, which is the same fail-closed verdict, reached without this catch. Replacing the body
 *  below with a `throw` leaves the suite green; that was measured, not assumed.
 *
 *  Kept anyway, on the same terms as this module's other structurally-unreachable guards (see
 *  startBenchmark's isPersistableIntent check and evidenceCollision's undefined branch): it depends
 *  on a try/catch in a DIFFERENT module staying where it is, and that is a cross-module invariant
 *  nothing here enforces. The fallback value is deliberately identical to what `argvFlagValue`'s own
 *  guard produces, so the two layers cannot disagree about the verdict. */
function safeMissingRequiredFlags(args: unknown): string[] {
  try {
    return missingRequiredFlags(args);
  } catch (err) {
    console.error('[loadkit] could not inspect the rigbench argv for required flags:', describeError(err));
    return [...REQUIRED_GAMERUN_FLAGS];
  }
}

/** The argv for a measured run that HAS earned `--cache-warmed`, or — if anything about the rebuilt
 *  one is unusable — the conservative argv that was already built and guarded before the warm-up ran.
 *
 *  WHY IT REBUILDS AT ALL rather than appending `--cache-warmed` to the argv already checked:
 *  `buildArgs` is an injected dependency, free to return something completely different for a
 *  different option. The argv that gets spawned must be the argv that was guarded.
 *
 *  WHY IT FALLS BACK RATHER THAN ABORTING (fix round 3, Minor 1). Every other guard in this module
 *  degrades gracefully — skip the warm-up, measure without the claim — and this one used to take the
 *  harshest action available, `recoverAfterFailedLaunch`, AFTER a completed warm-up and a full game
 *  launch. The user waited roughly twice as long and got nothing. But a perfectly good argv is
 *  sitting right here: `fallback` passed the same gate, is correctly isolated from the warm-up's
 *  evidence paths, and makes no claim it hasn't earned. Spawning it yields a valid measured run
 *  minus the `--cache-warmed` flag, which marks the aggregate invalid — the module's standard "we
 *  cannot honestly assert this" degradation, and strictly better than no run at all.
 *
 *  Note the asymmetry with the warm-up's own isolation check, which DOES refuse: there, a collision
 *  would seal cold throwaway passes into the real index (evidence poisoned). Here it would put real,
 *  warm evidence into the throwaway store (evidence lost, nothing corrupted). Losing a claim beats
 *  losing a capture, and both beat publishing something false. */
function warmedArgsOrFallback(
  deps: RunDeps,
  statusPath: string,
  fallback: string[],
  warmupEvidence: EvidencePaths | null,
): string[] {
  const rebuilt = buildAndGuardArgs(deps, statusPath, true);
  if (!rebuilt.ok) {
    console.warn(
      `[loadkit] the warm-up completed but the rigbench argv could not be rebuilt to claim it (${rebuilt.error}) —`,
      'measuring with the already-verified argv instead, so this run\'s aggregate will be marked invalid',
    );
    return fallback;
  }
  const collision = warmupEvidence ? evidenceCollision(warmupEvidence, evidencePathsOf(rebuilt.args)) : null;
  if (collision !== null) {
    console.warn(
      `[loadkit] the cache-warmed argv's ${collision} is the same as the discarded warm-up's, so this run's evidence would land in the throwaway store —`,
      'measuring with the already-verified argv instead, so this run\'s aggregate will be marked invalid',
    );
    return fallback;
  }
  if (!argvClaimsCacheWarmed(rebuilt.args)) {
    // Claiming LESS than happened is only a warning: the aggregate is merely marked invalid, and
    // throwing away a whole capture (minutes, plus a game launch) over a conservative argv would
    // cost the user far more than it protects them from. The reverse — claiming MORE — is refused
    // outright inside guardArgv.
    console.warn('[loadkit] the warm-up completed but the rigbench argv does not pass --cache-warmed — this run\'s aggregate will be marked invalid');
  }
  return rebuilt.args;
}

/** Recovery path shared by every "the window is already destroyed but the run never actually
 *  started" failure (buildArgs throwing or returning an argv that doesn't correctly reference
 *  statusPath, spawn throwing synchronously, spawn settling with an 'error' instead of an 'exit') —
 *  restores the window (with retry), deletes whatever might be sitting at `statusPath` (this path
 *  never read it, so there's nothing to have "decided isn't ours" — always safe to clear), clears
 *  the now-stale intent, and returns a 'failed' outcome carrying windowRestoreFailed if restoration
 *  itself still failed. */
function recoverAfterFailedLaunch(deps: RunDeps, statusPath: string, message: string): BenchmarkOutcome {
  const restored = tryCreateWindow(deps);
  safeClearStatus(deps, statusPath);
  safeWriteIntent(deps, null);
  return withWindowRestoreFlag(failed(message), restored);
}

/** Run the discarded warm-up pass and report whether it ACTUALLY COMPLETED — see WarmupDeps for
 *  why this pass exists and why its answer is load-bearing rather than advisory.
 *
 *  Returns `false` for every degradation without exception: no warm-up configured, a path that
 *  couldn't be built, an argv that threw or didn't reference its own status path, a spawn that
 *  threw, a non-zero exit, a spawn error, a missing/non-terminal/not-ok status file, or a status
 *  file that fails the run-identity trust check. `false` is not a failure of this function — it is
 *  the honest answer "we cannot say the cache was warmed", and the measured run then goes without
 *  `--cache-warmed` and is correctly marked invalid. Only the exact success case returns true.
 *
 *  NEVER THROWS and never rejects, exactly like everything else on startBenchmark's path: every
 *  injected call (`buildArgs`, `spawn`, `now`, `randomId`, `writeIntent`, `clearStatus`,
 *  `readStatus`) goes through the module's existing safe* wrappers or its own try. A throw here
 *  would escape with the window already destroyed, which is the contract-break this module's fix
 *  rounds 1-4 kept reopening.
 *
 *  THE INTENT FILE during the warm-up (deliberate, and the only subtle part): the recorded pid is
 *  the WARM-UP child's, while `statusPath` stays the MEASURED run's. Both fields do exactly their
 *  documented job under that pairing. If Loadkit dies mid-warm-up, reattach() finds a live pid and
 *  correctly reports 'in-progress', so no second run can be started while a detached rigbench is
 *  still driving the game (the two-drivers hazard). If instead the warm-up died too, reattach()
 *  reads the MEASURED status path — which nothing has written yet — and resolves to 'abandoned'.
 *  That is precisely right: it is impossible for the warm-up's own result to be recovered and shown
 *  as the run's outcome, which is the "never imported, never shown" rule holding even on the
 *  crash-recovery path. Pointing the intent at the warm-up's status path instead would have
 *  surfaced a discarded pass as a real result. */
/** What a warm-up attempt tells startBenchmark. Two fields, because two later decisions depend on
 *  it: whether the measured run may claim `--cache-warmed`, and — since the measured argv is REBUILT
 *  once the claim is earned — whether that rebuilt argv still writes somewhere the warm-up did not
 *  (fix round 2, Minor 2). `evidence` is null only when no warm-up argv was ever produced. */
interface WarmupOutcome {
  cacheWarmed: boolean;
  evidence: EvidencePaths | null;
}

const NO_WARMUP: WarmupOutcome = { cacheWarmed: false, evidence: null };

async function runWarmupPass(
  deps: RunDeps,
  baseIntent: RunIntent,
  recipeId: string,
  measuredEvidence: EvidencePaths,
): Promise<WarmupOutcome> {
  const warmup = deps.warmup;
  if (!warmup) return NO_WARMUP;

  let warmupStatusPath: string;
  try {
    warmupStatusPath = uniqueStatusPath(deps.statusDir, deps.randomId());
  } catch (err) {
    console.warn('[loadkit] could not prepare a warm-up status path — measuring without a warm-up:', describeError(err));
    return NO_WARMUP;
  }
  // Must not collide with the measured run's path: a degenerate randomId returning a constant
  // would otherwise have the warm-up write into the file the measured run reads back.
  if (warmupStatusPath === baseIntent.statusPath) {
    console.warn('[loadkit] warm-up status path collided with the measured run\'s — measuring without a warm-up');
    return NO_WARMUP;
  }
  safeClearStatus(deps, warmupStatusPath);

  let args: string[];
  try {
    args = warmup.buildArgs(warmupStatusPath);
  } catch (err) {
    console.warn('[loadkit] could not build the warm-up command line — measuring without a warm-up:', describeError(err));
    return NO_WARMUP;
  }
  // THE SAME GATE THE MEASURED ARGV PASSES (fix round 2, Important). Not a subset: the warm-up argv
  // is a full rigbench argv, and round 1's omission of the required-flags check here is precisely
  // how a warm-up missing --bundles/--store spawned and wrote cold throwaway evidence into the
  // process CWD. `cacheWarmed: false` is unconditional — a warm-up can never affirm the claim it
  // exists to justify.
  const problem = guardArgv(args, warmupStatusPath, false, "the warm-up's rigbench argv");
  if (problem !== null) {
    console.error(`[loadkit] ${problem} — measuring without a warm-up`);
    return NO_WARMUP;
  }
  // THE ISOLATION PRECONDITION (fix round 1, Important 1). Checked BEFORE the spawn, because after
  // it there is nothing left to protect: the throwaway cold passes would already be in the real
  // index. Skipping the warm-up entirely is the right degradation — the measured run then goes
  // ahead without --cache-warmed and is correctly marked invalid, which costs a claim, not evidence.
  // Runs AFTER guardArgv so both sides are known to actually carry the flags (see evidenceCollision).
  const evidence = evidencePathsOf(args);
  const collision = evidenceCollision(evidence, measuredEvidence);
  if (collision !== null) {
    console.error(
      `[loadkit] the warm-up's ${collision} is the same as the measured run's — a discarded, COLD pass would be sealed into the real evidence store. ` +
      'Measuring without a warm-up rather than poisoning the index.',
    );
    return NO_WARMUP;
  }

  let child: RigbenchChild;
  try {
    child = deps.spawn(deps.command, args, { detached: true, stdio: 'ignore' });
  } catch (err) {
    console.warn('[loadkit] could not launch the warm-up pass — measuring without one:', describeError(err));
    return { cacheWarmed: false, evidence };
  }

  const pid = safeChildPid(child);
  let startedAt: number | undefined;
  if (typeof pid === 'number') {
    startedAt = safeNow(deps);
    safeWriteIntent(deps, { ...baseIntent, pid, startedAt });
  }
  safeUnref(child);

  const result = await waitForChild(child);

  const snapshot = safeReadStatus(deps, warmupStatusPath);
  const trusted = safeIsTrustedSnapshot(snapshot, recipeId, startedAt);
  // Every one of these must hold. `trusted` is included because a snapshot that is not
  // demonstrably THIS warm-up's is not evidence that THIS warm-up finished — the same reasoning the
  // measured path applies before reporting an outcome, applied to a claim that is arguably more
  // dangerous, since it silently relabels a whole population.
  const completed =
    result.type === 'exit' && result.code === 0 &&
    snapshot !== null && snapshot.terminal && snapshot.ok && trusted;

  // ALWAYS cleared, unlike the measured path's trust-gated delete (fix round 1, Minor). Round 3's
  // "never delete a snapshot you just distrusted" rule protects EVIDENCE — a result that may
  // genuinely be this run's own, misfiled. A warm-up has no evidence to protect: nothing is ever
  // derived from this file, reported from it, or persisted from it, by construction. So the only
  // thing a trust-gated delete would achieve here is an unbounded leak of one JSON file per warm-up
  // into <benchRoot>/status, since every warm-up gets a fresh unique path that no later run will
  // ever revisit. The diagnostic content survives as a logged warning below, which is what the
  // preserved file was for.
  if (!trusted && snapshot) {
    console.warn(
      '[loadkit] the warm-up status file did not pass the run-identity trust check before being cleared — run_id was',
      snapshot.runId, 'at', warmupStatusPath,
    );
  }
  safeClearStatus(deps, warmupStatusPath);
  // Restore the pre-warm-up intent: the warm-up child is gone, so leaving its pid recorded would
  // have reattach() consult a dead (or, after recycling, unrelated) process for this run's liveness.
  safeWriteIntent(deps, baseIntent);

  if (!completed) {
    console.warn(
      '[loadkit] the warm-up pass did not complete — measuring WITHOUT --cache-warmed, so the aggregate is correctly marked invalid.',
      `exit=${result.type === 'exit' ? String(result.code) : 'error'} terminal=${String(snapshot?.terminal)} ok=${String(snapshot?.ok)} trusted=${String(trusted)}`,
    );
  }
  return { cacheWarmed: completed, evidence };
}

/** Spawn rigbench detached, with the renderer destroyed, wait ONLY on the child settling, then
 *  recreate the window and read the status file once. See the module header for the full required
 *  sequence, the fix-round hardening, and why each step exists. Never rejects: every path returns
 *  a BenchmarkOutcome, including dependency failures at any step — every one of those fails toward
 *  'failed' or 'unknown', never toward fabricating a success. */
export async function startBenchmark(target: BenchmarkTarget, deps: RunDeps): Promise<BenchmarkOutcome> {
  // Step 0 (fix round 3, Important 1): validate BEFORE touching anything — no status path
  // generated, no intent written, no window destroyed. `target` can come from a blind-cast HTTP
  // feed (targets.ts) with no field validation, and an intent written with an invalid recipeId is
  // silently unrecoverable: JSON.stringify drops an undefined-valued key, so the on-disk file would
  // have no recipeId at all, which round 2's own toRunIntent then rejects as "no intent" — hiding a
  // genuinely live run from reattach(). Validating here, at the door, means this module can never
  // again write an intent its own reader would reject.
  const recipeId = asNonEmptyString(target.rigbenchRecipeId);
  const targetSlug = asNonEmptyString(target.gameSlug);
  if (recipeId === null || targetSlug === null) {
    return failed('benchmark target is missing a valid game slug or rigbench recipe id — refusing to start');
  }

  let statusPath: string;
  try {
    deps.ensureDir(deps.statusDir);
    statusPath = uniqueStatusPath(deps.statusDir, deps.randomId());
  } catch (err) {
    // Nothing has been written or spawned yet — there is no intent to clear and no window to
    // restore.
    return failed(`could not prepare a status file path: ${describeError(err)}`);
  }

  safeClearStatus(deps, statusPath);

  const baseIntent: RunIntent = { targetSlug, recipeId, statusPath };
  // Fix round 4: prove the intent is persistable BEFORE the window is destroyed and a detached
  // child is spawned. safeWriteIntent would refuse to write an unpersistable intent anyway, but
  // refusing after the spawn would leave a live, detached rigbench run with no breadcrumb at all —
  // exactly the state reattach() exists to prevent. Step 0's validation should make this
  // unreachable; it is here so that "unreachable" is enforced rather than assumed.
  if (!isPersistableIntent(baseIntent)) {
    return failed('run intent would not survive being written and read back — refusing to start a run reattach could never find');
  }
  safeWriteIntent(deps, baseIntent);

  try {
    deps.destroyWindow();
  } catch (err) {
    // Never spawn without a confirmed-destroyed renderer — see the sequence comment. Nothing was
    // launched, so there is nothing to reattach to; clear the intent we just wrote. The window may
    // or may not actually be gone (the throw could be from anywhere in destroyWindow), so this does
    // NOT call createWindow — doing so on an uncertain window state risks creating a duplicate.
    safeClearStatus(deps, statusPath);
    safeWriteIntent(deps, null);
    return failed(`could not suspend the renderer for measurement: ${describeError(err)}`);
  }

  // The discarded warm-up pass runs HERE — after the window is destroyed (a live renderer would
  // compete for the same GPU budget the warm-up is populating a cache for, and would sit on top of
  // the game rigbench is driving) and before the measured spawn, with the window never restored in
  // between. Never throws and never rejects; a warm-up that could not be run at all simply answers
  // `false`. See runWarmupPass.
  //
  // The `deps.warmup ? await ... : false` ternary is deliberate and must NOT be simplified into a
  // bare `await runWarmupPass(...)`: when no warm-up is configured there is then no await at all,
  // and startBenchmark still runs SYNCHRONOUSLY from its entry point through to the spawn and the
  // waitForChild await — which is the ordering guarantee this module's sequencing tests are written
  // against (they call startBenchmark, then synchronously resolve the spawned fake child). An
  // unconditional await on an async function that returns immediately still yields to the microtask
  // queue, which would push the spawn past that point for every caller, warm-up or not.
  //
  // ORDER (fix round 1, Important 1+2): the MEASURED argv is built and fully guarded BEFORE the
  // warm-up is allowed to spawn, not after. Two things depend on that:
  //   * The warm-up's evidence isolation is checked against the measured argv's OWN `--bundles` and
  //     `--store`, which cannot be known until it exists. Checking afterwards would be too late —
  //     the throwaway passes would already have been sealed into the real index.
  //   * An argv problem (a missing required flag, a wrong --status-file, buildArgs throwing) now
  //     costs nothing instead of costing a full warm-up pass first.
  // It is built with `cacheWarmed: false` — the conservative claim, always safe — and rebuilt below
  // only if the warm-up actually earns the flag.
  const built = buildAndGuardArgs(deps, statusPath, false);
  if (!built.ok) return recoverAfterFailedLaunch(deps, statusPath, built.error);

  // The `deps.warmup ? await ... : false` ternary is deliberate and must NOT be simplified into a
  // bare `await runWarmupPass(...)`: when no warm-up is configured there is then no await at all,
  // and startBenchmark still runs SYNCHRONOUSLY from its entry point through to the spawn and the
  // waitForChild await — which is the ordering guarantee this module's sequencing tests are written
  // against (they call startBenchmark, then synchronously resolve the spawned fake child). An
  // unconditional await on an async function that returns immediately still yields to the microtask
  // queue, which would push the spawn past that point for every caller, warm-up or not.
  const warm = deps.warmup
    ? await runWarmupPass(deps, baseIntent, recipeId, evidencePathsOf(built.args))
    : NO_WARMUP;

  const args = warm.cacheWarmed ? warmedArgsOrFallback(deps, statusPath, built.args, warm.evidence) : built.args;

  let child: RigbenchChild;
  try {
    child = deps.spawn(deps.command, args, { detached: true, stdio: 'ignore' });
  } catch (err) {
    return recoverAfterFailedLaunch(deps, statusPath, `could not launch rigbench: ${describeError(err)}`);
  }

  // pid/startedAt can only be known now — update the intent with them (still well before the "no
  // polling, no IPC" wait phase begins below, so this does not weaken that guarantee), and keep
  // `startedAt` in scope for the trust check below (looksLikeThisRun's run_id-timestamp
  // cross-check). See RunIntent's comment for why this is the rigbench child's pid, not Loadkit's
  // own, and why startedAt matters at all.
  const pid = safeChildPid(child);
  let startedAt: number | undefined;
  if (typeof pid === 'number') {
    startedAt = safeNow(deps);
    safeWriteIntent(deps, { ...baseIntent, pid, startedAt });
  }
  safeUnref(child);

  const result = await waitForChild(child);

  if (result.type === 'error') {
    // Node emitted 'error' instead of 'exit': rigbench never actually ran (or died in a way that
    // doesn't even count as a normal exit). The (already-cleared) status file has nothing to say
    // about this attempt, so there's no point reading it — report the spawn error directly.
    return recoverAfterFailedLaunch(deps, statusPath, `rigbench process error: ${describeError(result.error)}`);
  }

  const restored = tryCreateWindow(deps);
  const snapshot = safeReadStatus(deps, statusPath);
  const trusted = safeIsTrustedSnapshot(snapshot, recipeId, startedAt);
  const outcome = safeDeriveOutcome(trusted ? snapshot : null);
  clearTrustedStatus(deps, statusPath, trusted); // fix round 3: never delete a snapshot we just distrusted
  safeWriteIntent(deps, null);
  // Whether the measured passes ran warm, read off the argv that was actually spawned rather than
  // off `warm.cacheWarmed`: warmedArgsOrFallback can fall back to the unwarmed argv after a
  // completed warm-up, and then those passes were measured cold whatever the warm-up did.
  const warmth: Pick<BenchmarkOutcome, 'warmup'> = deps.warmup ? { warmup: argvClaimsCacheWarmed(args) ? 'warm' : 'cold' } : {};
  return withWindowRestoreFlag({ ...outcome, ...warmth }, restored);
}

export interface ReattachDeps {
  /** Should return whatever RunIntent-shaped JSON is on disk, or null if there is none — but is
   *  NOT trusted as-is: this is untrusted on-disk data (possibly hand-edited, truncated, or written
   *  by an older build missing a field this module now depends on), so it is re-validated by
   *  toRunIntent before anything here uses it (fix round 2, Critical). */
  readIntent: () => RunIntent | null;
  writeIntent: (intent: RunIntent | null) => void;
  readStatus: (path: string) => StatusSnapshot | null;
  /** Same contract as RunDeps.clearStatus — used here to delete the status file once reattach has
   *  derived a TRUSTED outcome from it (fix round 2, Important: status files must not leak forever;
   *  fix round 3, Important 2: never when the trust check rejected it). */
  clearStatus: (path: string) => void;
  /** The OS's own start time for `pid`, ms since epoch, or null when no such process exists.
   *  Production wiring is expected to read e.g. /proc/<pid>/stat on Linux (an equivalent exists on
   *  Windows). Paired with RunIntent.startedAt by isRecordedProcessAlive (see there) to defeat pid
   *  recycling (fix round 1, Important 5) — a bare `process.kill(pid, 0)` existence check is not
   *  enough, because pids get reused after a reboot or enough process churn. */
  getProcessStartedAt: (pid: number) => number | null;
}

function safeReadIntent(deps: Pick<ReattachDeps, 'readIntent'>): RunIntent | null {
  let raw: RunIntent | null;
  try {
    raw = deps.readIntent();
  } catch (err) {
    console.warn('[loadkit] failed to read benchmark run intent:', describeError(err));
    return null;
  }
  // raw is declared RunIntent | null, but that's ReattachDeps's ASPIRATION, not a runtime
  // guarantee — see toRunIntent's doc comment for why this is re-validated regardless.
  return toRunIntent(raw);
}

// OS process-start-time sources are approximate (e.g. Linux /proc/<pid>/stat reports jiffies since
// boot, converted to wall-clock with unavoidable rounding against RunIntent.startedAt's Date.now()
// timestamp) — generous enough to absorb that skew, while still rejecting a genuinely different
// process, whose start time will almost always differ by far more than a few seconds.
const START_TIME_TOLERANCE_MS = 5000;

/** Whether the process recorded in `intent` is still the SAME process Loadkit spawned — not merely
 *  whether some process currently holds that pid (fix round 1, Important 5: pids get recycled).
 *  Both `pid` and `startedAt` must have been recorded (see RunIntent — a run that died before spawn
 *  ever returned has neither, and is correctly treated as gone), `getProcessStartedAt` must report
 *  a real, non-null start time for that pid, and that start time must be within tolerance of what
 *  was recorded when Loadkit spawned it. Any failure to determine this (the dep throwing, no
 *  process at that pid, a start time that doesn't match) fails closed to "not alive" — between
 *  "wrongly assume a dead run is still running forever" and "wrongly assume a live run has died",
 *  only the latter still resolves to 'abandoned' (no number) rather than leaving a phantom
 *  in-progress run nothing will ever clear. */
function isRecordedProcessAlive(intent: RunIntent, deps: Pick<ReattachDeps, 'getProcessStartedAt'>): boolean {
  if (typeof intent.pid !== 'number' || typeof intent.startedAt !== 'number') return false;
  let actualStartedAt: number | null;
  try {
    actualStartedAt = deps.getProcessStartedAt(intent.pid);
  } catch {
    return false;
  }
  if (actualStartedAt === null) return false;
  return Math.abs(actualStartedAt - intent.startedAt) <= START_TIME_TOLERANCE_MS;
}

/** reattach()'s 'in-progress' rule, read-only: a recorded intent whose status is not terminal and
 *  whose process is still THE SAME process LoadKit spawned. Unlike reattach() it never clears the
 *  intent or a status file, so it can be asked at launch (bench/limiter-restore.ts) without
 *  consuming a crash-recovered result the renderer has yet to take. Never throws. */
export function isRunInProgress(deps: Pick<ReattachDeps, 'readIntent' | 'readStatus' | 'getProcessStartedAt'>): boolean {
  try {
    const intent = safeReadIntent(deps);
    if (!intent) return false;
    const snapshot = safeReadStatus(deps, intent.statusPath);
    if (snapshot && snapshot.terminal) return false;
    return isRecordedProcessAlive(intent, deps);
  } catch {
    return false;
  }
}

/** Called at app start (before, or instead of, the normal startup window) to find a run that was
 *  in flight when Loadkit last quit or crashed. See ReattachResult (shared/bench-types.ts) for why
 *  this is a three-way discriminated result rather than `BenchmarkOutcome | null` (fix round 1,
 *  Important 4) — 'in-progress' specifically exists so a caller cannot mistake "still running" for
 *  "nothing to do" and let the user start a second, conflicting benchmark. Never rejects, for the
 *  same reason as startBenchmark — including against a malformed/legacy intent file, which is what
 *  fix round 2's Critical finding was about (see toRunIntent). */
export async function reattach(deps: ReattachDeps): Promise<ReattachResult> {
  const intent = safeReadIntent(deps);
  if (!intent) return { status: 'none' };

  // safeReadStatus, not a bare deps.readStatus in a try (fix round 4): `snapshot.terminal` below is
  // a property access on a value an injected dep produced, and it sat OUTSIDE that try. Reading it
  // through the validator means every field touched from here on is a real, checked primitive.
  const snapshot = safeReadStatus(deps, intent.statusPath);
  const trusted = safeIsTrustedSnapshot(snapshot, intent.recipeId, intent.startedAt);

  if (snapshot && snapshot.terminal) {
    const outcome = safeDeriveOutcome(trusted ? snapshot : null);
    clearTrustedStatus(deps, intent.statusPath, trusted); // fix round 3: never delete a distrusted snapshot
    safeWriteIntent(deps, null);
    // gameSlug (fix round 2, Critical): this crash-recovery path has EXACTLY the same
    // misattribution shape bench/service.ts's PersistedResult mechanism was fixed for — a caller
    // asking about game B must not receive game A's crash-recovered outcome. intent.targetSlug is
    // always a validated non-empty string here (toRunIntent), so this is a plain field carry, not
    // a guess. bench/service.ts's reattach(gameSlug) is what actually enforces the match; this
    // function stays deliberately unscoped itself (it has no "which game is being asked about"
    // parameter, and giving it one would duplicate the matching logic in two places) — it only
    // ever reports what it found.
    return { status: 'resolved', outcome, gameSlug: intent.targetSlug };
  }

  // Non-terminal (or no snapshot at all yet): whether this is "still legitimately running" or
  // "died without ever writing a terminal state" hinges on whether the recorded pid is still THE
  // SAME process — see isRecordedProcessAlive for why bare pid existence isn't enough.
  if (isRecordedProcessAlive(intent, deps)) {
    return { status: 'in-progress' };
  }

  // Abandoned. No result is derived from this snapshot's content — but "we derived nothing from it"
  // is not a licence to DELETE it (fix round 4). A non-terminal snapshot that fails the trust check
  // is a file some OTHER run is plausibly still writing (a second Loadkit instance, or a detached
  // child of ours whose intent got rewritten): deleting it destroys a live run's only channel for
  // reporting a result. Same rule as every other delete site — judge first, then delete (round 3,
  // Important 2). `snapshot === null` is trivially trusted, so the ordinary "we crashed before
  // rigbench wrote anything" case still cleans up.
  clearTrustedStatus(deps, intent.statusPath, trusted);
  safeWriteIntent(deps, null);
  return { status: 'resolved', outcome: { kind: 'abandoned' }, gameSlug: intent.targetSlug };
}

// REMOVED IN FIX ROUND 4: `sweepOrphanedStatusFiles`. Recorded here rather than silently deleted,
// because the leak it was written for (round 3, Minor) is real and someone will want it back.
//
// It was introduced with the claim that it needs no age or staleness heuristic, because "by the
// time ANY caller invokes this, every status file this module creates has ALREADY been consumed."
// That is false for the central case this module is built around. startBenchmark CREATES the status
// path and rigbench writes to it for the entire duration of the run — minutes — and runs are
// detached specifically so they survive Loadkit's death. So an existing status file routinely means
// "a benchmark is running right now", and the wiring round 3 itself suggested (app start, after
// reattach()) is the worst possible moment to sweep: reattach has just reported `in-progress` for a
// live detached run, and the sweep then deletes the file that run will write its result into. A
// second Loadkit instance sweeps the first one's live run the same way. The `status-*.json` filter
// does not help — it is this module's own naming convention, so it matches precisely the live files,
// and it also matches the untrusted files round 3 had just decided to PRESERVE for diagnosis
// (Important 2), undoing that fix from inside the same commit.
//
// Weighed against that: the leak is one small JSON file, in the single case where the intent file
// was unreadable. Losing a benchmark result — the thing this whole module exists to protect — to a
// speculative cleanup with no caller is not a trade worth making, and the tests it shipped with only
// pinned the name filter and never-throws, so they blessed the dangerous behavior rather than
// constraining it. Deleted until a caller actually exists.
//
// A future implementation must, at minimum: exclude the statusPath of the current intent; require
// an mtime older than a threshold longer than the longest plausible run (rigbench does not rewrite
// the file continuously, so "recently modified" is NOT a proxy for "alive"); hold something like a
// per-directory lock so a concurrent Loadkit instance cannot be swept; and skip files a trust check
// deliberately kept. Given all four, wiring it to an explicit user-initiated "clean up" action is
// far safer than any automatic call.
