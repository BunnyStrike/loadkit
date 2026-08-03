import { join, resolve, sep } from 'node:path';
import type { BenchmarkTarget, BenchmarkOutcome, ReattachResult } from '../../shared/bench-types';
import { deriveOutcome } from './status';
import type { StatusSnapshot } from './status';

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
//     close: an unreadable/malformed intent file never reveals a statusPath to clean up.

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
  const pid = typeof r.pid === 'number' ? r.pid : undefined;
  const startedAt = typeof r.startedAt === 'number' ? r.startedAt : undefined;
  return { targetSlug, recipeId, statusPath, pid, startedAt };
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
   *  unparseable/malformed, exactly as status.ts documents. */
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
   *  as targets.ts's `now`; if this itself throws, startBenchmark falls back to the real Date.now()
   *  rather than leaving startedAt unset (see safeNow), because an unset startedAt would make every
   *  future reattach() call for this run fail closed to "not alive" even while it is. */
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
   *  weaker recipe-id/timestamp check to catch it. */
  buildArgs: (statusPath: string) => string[];
  /** Directory the per-run status file is created under, e.g. `<userData>/loadkit/bench/status`. */
  statusDir: string;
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
function safeWriteIntent(deps: Pick<RunDeps, 'writeIntent'>, intent: RunIntent | null): void {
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

function safeReadStatus(deps: Pick<RunDeps, 'readStatus'>, path: string): StatusSnapshot | null {
  try {
    return deps.readStatus(path);
  } catch {
    // A throwing readStatus is indistinguishable from "no snapshot" — deriveOutcome(null) is
    // 'unknown', which is exactly right: we don't know what happened, so we must not guess.
    return null;
  }
}

function safeNow(deps: Pick<RunDeps, 'now'>): number {
  try {
    return deps.now();
  } catch (err) {
    console.warn('[loadkit] deps.now() threw, falling back to Date.now():', describeError(err));
    return Date.now();
  }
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

/** Guarded read of `child.pid` — the last unwrapped injected-dep touch flagged in fix round 1
 *  (minor): even a property access can throw if the injected child object has a throwing getter. */
function safeChildPid(child: RigbenchChild): number | undefined {
  try {
    return typeof child.pid === 'number' ? child.pid : undefined;
  } catch {
    return undefined;
  }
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
    statusPath = uniqueStatusPath(deps.statusDir, deps.randomId());
  } catch (err) {
    // Nothing has been written or spawned yet — there is no intent to clear and no window to
    // restore.
    return failed(`could not prepare a status file path: ${describeError(err)}`);
  }

  safeClearStatus(deps, statusPath);

  const baseIntent: RunIntent = { targetSlug, recipeId, statusPath };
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

  let args: string[];
  try {
    args = deps.buildArgs(statusPath);
  } catch (err) {
    return recoverAfterFailedLaunch(deps, statusPath, `could not build the rigbench command line: ${describeError(err)}`);
  }
  // Positional, not just "does this string appear anywhere in argv" (fix round 3, Minor) — the
  // latter would pass for e.g. ['--status-file', '/elsewhere', '--recipe-dir', statusPath], where
  // statusPath is some OTHER flag's value and --status-file points rigbench somewhere else entirely.
  const statusFlagIndex = Array.isArray(args) ? args.indexOf('--status-file') : -1;
  if (statusFlagIndex === -1 || args[statusFlagIndex + 1] !== statusPath) {
    // buildArgs must actually point rigbench at the status path WE generated and already cleared —
    // otherwise two of Critical-1's three defenses (uniqueStatusPath, clearStatus) silently do
    // nothing, leaving only the weaker recipe-id/timestamp check to catch a mismatch (fix round 2,
    // Important). Fail closed rather than spawn with an argv that doesn't even reference the path
    // we're about to read back.
    return recoverAfterFailedLaunch(deps, statusPath, "rigbench argv's --status-file does not point at the status path we generated — refusing to spawn");
  }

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
  const outcome = deriveOutcome(trusted ? snapshot : null);
  clearTrustedStatus(deps, statusPath, trusted); // fix round 3: never delete a snapshot we just distrusted
  safeWriteIntent(deps, null);
  return withWindowRestoreFlag(outcome, restored);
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

  let snapshot: StatusSnapshot | null;
  try {
    snapshot = deps.readStatus(intent.statusPath);
  } catch {
    snapshot = null;
  }

  if (snapshot && snapshot.terminal) {
    const trusted = safeIsTrustedSnapshot(snapshot, intent.recipeId, intent.startedAt);
    const outcome = deriveOutcome(trusted ? snapshot : null);
    clearTrustedStatus(deps, intent.statusPath, trusted); // fix round 3: never delete a distrusted snapshot
    safeWriteIntent(deps, null);
    return { status: 'resolved', outcome };
  }

  // Non-terminal (or no snapshot at all yet): whether this is "still legitimately running" or
  // "died without ever writing a terminal state" hinges on whether the recorded pid is still THE
  // SAME process — see isRecordedProcessAlive for why bare pid existence isn't enough.
  if (isRecordedProcessAlive(intent, deps)) {
    return { status: 'in-progress' };
  }

  // Abandoned: no result was ever derived FROM this snapshot's content (there is no terminal
  // snapshot to distrust — see the branch above for the case where there is), so there is nothing
  // Important-2-shaped to protect by leaving the file in place.
  safeClearStatus(deps, intent.statusPath);
  safeWriteIntent(deps, null);
  return { status: 'resolved', outcome: { kind: 'abandoned' } };
}

/** Best-effort cleanup of orphaned status files under `statusDir` (fix round 3, Minor). This closes
 *  the ONE leak path startBenchmark/reattach's own cleanup structurally cannot reach: if the intent
 *  file is unreadable or fails toRunIntent's validation, reattach() correctly returns
 *  `{status:'none'}` (see toRunIntent's doc comment) rather than guessing at a statusPath to clean
 *  up — but that means the one status file that run was using has no other route to deletion.
 *
 *  Deliberately NOT called from reattach() itself: reattach runs on every app start and must stay
 *  fast and minimal-side-effect; a directory listing + sweep is a heavier, periodic-maintenance
 *  operation better suited to an occasional caller (a later task) than every launch.
 *
 *  Safe to call at any time with no staleness/age check needed: by the time ANY caller invokes
 *  this, every status file this module itself ever creates has ALREADY been consumed and deleted by
 *  startBenchmark's or reattach's own cleanup (or deliberately left behind because it failed the
 *  trust check — see Important 2 above, which this function does NOT touch, precisely because a
 *  left-behind file was left behind ON PURPOSE for diagnosis, not orphaned). What legitimately
 *  remains after all of that is, by definition, orphaned: a run whose intent file was never
 *  readable at all. The `status-*.json` naming filter additionally ensures this only ever touches
 *  files this module itself created. */
export function sweepOrphanedStatusFiles(deps: {
  statusDir: string;
  listStatusFiles: () => string[];
  clearStatus: (path: string) => void;
}): void {
  let names: string[];
  try {
    names = deps.listStatusFiles();
  } catch (err) {
    console.warn('[loadkit] failed to list status files for cleanup:', describeError(err));
    return;
  }
  if (!Array.isArray(names)) return;
  for (const name of names) {
    if (typeof name !== 'string' || !/^status-[A-Za-z0-9._-]+\.json$/.test(name)) continue;
    safeClearStatus(deps, join(deps.statusDir, name));
  }
}
