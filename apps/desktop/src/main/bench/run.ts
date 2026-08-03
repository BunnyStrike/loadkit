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
//      looksLikeThisRun), clear the intent file, and return the derived outcome.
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
 *  target back to back, can never end up reading each other's leftovers. */
export function uniqueStatusPath(statusDir: string, rawId: string): string {
  const safeId = String(rawId).replace(/[^A-Za-z0-9._-]/g, '_');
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
 *  process apart from the one Loadkit actually spawned — see isRecordedProcessAlive.
 *
 *  `recipeId` (target.rigbenchRecipeId) is what looksLikeThisRun checks a read-back snapshot
 *  against — see that function.
 *
 *  `pid`/`startedAt` are optional because they are not yet known at the very first write (see the
 *  module header's sequence comment). */
export interface RunIntent {
  targetSlug: string;
  recipeId: string;
  statusPath: string;
  pid?: number;
  startedAt?: number;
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
  /** Best-effort removal of any file at `path`, called on the FRESH per-run status path before
   *  spawn (fix round 1, Critical 1) — belt-and-braces alongside uniqueStatusPath and
   *  looksLikeThisRun: even if two calls somehow computed the same path, this guarantees rigbench
   *  starts from a clean slate rather than an old terminal snapshot. Typically
   *  `(p) => fs.rmSync(p, { force: true })` (force: true makes "already absent" a silent no-op,
   *  which is the overwhelmingly common case here). */
  clearStatus: (path: string) => void;
  readIntent: () => RunIntent | null;
  /** Persist `intent`, or clear the intent file when passed null. One function instead of a
   *  separate clear/remove — "no intent" and "some intent" are the same write path with a
   *  different value, not two different operations. */
  writeIntent: (intent: RunIntent | null) => void;
  /** Current time, ms since epoch — used only to stamp RunIntent.startedAt (fix round 1,
   *  Important 5). Injected instead of calling Date.now() directly for the same testability reason
   *  as targets.ts's `now`; if this itself throws, startBenchmark falls back to the real Date.now()
   *  rather than leaving startedAt unset (see safeNow), because an unset startedAt would make every
   *  future reattach() call for this run fail closed to "not alive" even while it is. */
  now: () => number;
  /** A token that is DIFFERENT on every call — see runner.ts's identical `randomId` doc — used to
   *  build a per-run-unique status file name (uniqueStatusPath) so two runs, even back to back for
   *  the same target, can never share a status file. */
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
   *  complete argv before calling startBenchmark even if it wanted to. */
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

/** rigbench's own run_id is `<gameID>-<unixTimestamp>` (cmd/rigbench/gamerun_cmd.go's runGamerun),
 *  where gameID is whatever `--game` value this invocation passed — always `recipeId` for anything
 *  this module spawns. A snapshot whose run_id doesn't even start with the recipe id we invoked
 *  could not have come from THIS invocation, no matter what path it was read from (fix round 1,
 *  Critical 1 — the last of the three redundant defenses). Loadkit cannot check for exact equality:
 *  rigbench picks the trailing timestamp itself, with no flag to pin it. */
function looksLikeThisRun(snapshot: StatusSnapshot, recipeId: string): boolean {
  return recipeId.length > 0 && snapshot.runId.startsWith(`${recipeId}-`);
}

/** deriveOutcome (status.ts), guarded by looksLikeThisRun. Shared by startBenchmark and reattach so
 *  the trust check can never be applied in one path and forgotten in the other. */
function deriveTrustedOutcome(snapshot: StatusSnapshot | null, recipeId: string): BenchmarkOutcome {
  if (snapshot && !looksLikeThisRun(snapshot, recipeId)) {
    // A foreign/stale snapshot must never be reported as this run's outcome — see looksLikeThisRun.
    return deriveOutcome(null);
  }
  return deriveOutcome(snapshot);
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
    console.warn('[loadkit] failed to clear the previous status file before spawning rigbench:', describeError(err));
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
 *  come and remains trustworthy, so only a warning is logged. */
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
 *  started" failure (buildArgs throwing, spawn throwing synchronously, spawn settling with an
 *  'error' instead of an 'exit') — restores the window (with retry), clears the now-stale intent,
 *  and returns a 'failed' outcome carrying windowRestoreFailed if restoration itself still failed. */
function recoverAfterFailedLaunch(deps: RunDeps, message: string): BenchmarkOutcome {
  const restored = tryCreateWindow(deps);
  safeWriteIntent(deps, null);
  return withWindowRestoreFlag(failed(message), restored);
}

/** Spawn rigbench detached, with the renderer destroyed, wait ONLY on the child settling, then
 *  recreate the window and read the status file once. See the module header for the full required
 *  sequence, the fix-round-1 hardening, and why each step exists. Never rejects: every path returns
 *  a BenchmarkOutcome, including dependency failures at any step — every one of those fails toward
 *  'failed' or 'unknown', never toward fabricating a success. */
export async function startBenchmark(target: BenchmarkTarget, deps: RunDeps): Promise<BenchmarkOutcome> {
  let statusPath: string;
  try {
    statusPath = uniqueStatusPath(deps.statusDir, deps.randomId());
  } catch (err) {
    // Nothing has been written or spawned yet — there is no intent to clear and no window to
    // restore.
    return failed(`could not prepare a status file path: ${describeError(err)}`);
  }

  safeClearStatus(deps, statusPath);

  const baseIntent: RunIntent = { targetSlug: target.gameSlug, recipeId: target.rigbenchRecipeId, statusPath };
  safeWriteIntent(deps, baseIntent);

  try {
    deps.destroyWindow();
  } catch (err) {
    // Never spawn without a confirmed-destroyed renderer — see the sequence comment. Nothing was
    // launched, so there is nothing to reattach to; clear the intent we just wrote. The window may
    // or may not actually be gone (the throw could be from anywhere in destroyWindow), so this does
    // NOT call createWindow — doing so on an uncertain window state risks creating a duplicate.
    safeWriteIntent(deps, null);
    return failed(`could not suspend the renderer for measurement: ${describeError(err)}`);
  }

  let args: string[];
  try {
    args = deps.buildArgs(statusPath);
  } catch (err) {
    return recoverAfterFailedLaunch(deps, `could not build the rigbench command line: ${describeError(err)}`);
  }

  let child: RigbenchChild;
  try {
    child = deps.spawn(deps.command, args, { detached: true, stdio: 'ignore' });
  } catch (err) {
    return recoverAfterFailedLaunch(deps, `could not launch rigbench: ${describeError(err)}`);
  }

  // pid/startedAt can only be known now — update the intent with them (still well before the "no
  // polling, no IPC" wait phase begins below, so this does not weaken that guarantee). See
  // RunIntent's comment for why this is the rigbench child's pid, not Loadkit's own, and why
  // startedAt matters at all.
  const pid = safeChildPid(child);
  if (typeof pid === 'number') {
    safeWriteIntent(deps, { ...baseIntent, pid, startedAt: safeNow(deps) });
  }
  safeUnref(child);

  const result = await waitForChild(child);

  if (result.type === 'error') {
    // Node emitted 'error' instead of 'exit': rigbench never actually ran (or died in a way that
    // doesn't even count as a normal exit). The (already-cleared) status file has nothing to say
    // about this attempt, so there's no point reading it — report the spawn error directly.
    return recoverAfterFailedLaunch(deps, `rigbench process error: ${describeError(result.error)}`);
  }

  const restored = tryCreateWindow(deps);
  const snapshot = safeReadStatus(deps, statusPath);
  const outcome = deriveTrustedOutcome(snapshot, target.rigbenchRecipeId);
  safeWriteIntent(deps, null);
  return withWindowRestoreFlag(outcome, restored);
}

export interface ReattachDeps {
  readIntent: () => RunIntent | null;
  writeIntent: (intent: RunIntent | null) => void;
  readStatus: (path: string) => StatusSnapshot | null;
  /** The OS's own start time for `pid`, ms since epoch, or null when no such process exists.
   *  Production wiring is expected to read e.g. /proc/<pid>/stat on Linux (an equivalent exists on
   *  Windows). Paired with RunIntent.startedAt by isRecordedProcessAlive (see there) to defeat pid
   *  recycling (fix round 1, Important 5) — a bare `process.kill(pid, 0)` existence check is not
   *  enough, because pids get reused after a reboot or enough process churn. */
  getProcessStartedAt: (pid: number) => number | null;
}

function safeReadIntent(deps: Pick<ReattachDeps, 'readIntent'>): RunIntent | null {
  try {
    return deps.readIntent();
  } catch (err) {
    console.warn('[loadkit] failed to read benchmark run intent:', describeError(err));
    return null;
  }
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
 *  same reason as startBenchmark. */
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
    const outcome = deriveTrustedOutcome(snapshot, intent.recipeId);
    safeWriteIntent(deps, null);
    return { status: 'resolved', outcome };
  }

  // Non-terminal (or no snapshot at all yet): whether this is "still legitimately running" or
  // "died without ever writing a terminal state" hinges on whether the recorded pid is still THE
  // SAME process — see isRecordedProcessAlive for why bare pid existence isn't enough.
  if (isRecordedProcessAlive(intent, deps)) {
    return { status: 'in-progress' };
  }

  safeWriteIntent(deps, null);
  return { status: 'resolved', outcome: { kind: 'abandoned' } };
}
