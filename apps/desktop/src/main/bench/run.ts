import { join } from 'node:path';
import type { BenchmarkTarget, BenchmarkOutcome } from '../../shared/bench-types';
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
//   1. Persist run intent (target slug, status-file path, pid) so a killed Loadkit can reattach.
//      Written BEFORE the window is destroyed, so even a crash between here and spawn still leaves
//      a breadcrumb (see intentFilePath / RunIntent below). The pid field can't be known until the
//      child exists, so it is filled in with a second write immediately after spawn returns — see
//      the comment at that call site.
//   2. DESTROY the BrowserWindow — never hide or minimize it. A hidden Chromium renderer still
//      composites and still costs GPU; only destroying the window actually frees that budget.
//   3. Spawn rigbench detached + unref()'d, so the run survives Loadkit dying (e.g. the user closing
//      Loadkit mid-benchmark, or a crash) — see the spec's capture-continuity requirement.
//   4. WAIT ON CHILD EXIT ONLY. No polling, no timers, no IPC while the run is in flight — the Node
//      main process sitting idle is not a meaningful load; the renderer is. This function does not
///     start a single setTimeout/setInterval between spawn and the child's 'exit' event.
//   5. Recreate the window, read the status file ONCE (never tail it — rigbench writes temp+rename,
//      which replaces the inode, so a follower silently watches a dead file forever), clear the
///     intent file, and return the derived outcome.
//
// Every dependency below is injected specifically so this whole sequence is unit-testable without
// Electron or a real child_process — see RunDeps. And per a hard lesson from an earlier task in
// this plan (ensureRunner, runner.ts): startBenchmark and reattach both promise to NEVER reject —
// every single injected call, including ones inside catch blocks and helpers, is wrapped so a
// misbehaving dependency degrades to a BenchmarkOutcome (usually 'unknown' or 'failed') instead of
// an unhandled rejection or a crash.

/** Where run intent is persisted: `<userData>/loadkit/bench/in-progress.json`, exactly as specced.
 *  A pure path-builder (like runner.ts's runnerCachePath) so the real fs-backed readIntent/
 *  writeIntent wiring (a later task) and any test fixture agree on the one true location instead of
 *  each re-deriving it. */
export function intentFilePath(userDataDir: string): string {
  return join(userDataDir, 'loadkit', 'bench', 'in-progress.json');
}

/** What gets persisted so a restarted Loadkit can find an in-progress (or abandoned) run. `pid` is
 *  the SPAWNED RIGBENCH PROCESS's pid, not Loadkit's own — Loadkit's own pid is useless here: by
 *  construction reattach() only ever runs in a NEW process, so the old Loadkit pid is always gone.
 *  What reattach actually needs to know is whether the detached rigbench child is still alive,
 *  which is exactly what a stale pid answers (see reattach below). Optional because it is not yet
 *  known at the very first write (see the sequence comment above). */
export interface RunIntent {
  targetSlug: string;
  statusPath: string;
  pid?: number;
}

/** The subset of a spawned child process startBenchmark actually uses. Deliberately its own small
 *  interface rather than node:child_process's ChildProcess (which carries stdio streams, signal
 *  methods, etc. this file has no business touching) — same "smallest interface that does the job"
 *  convention as appimage.ts's local FetchResult. */
export interface RigbenchChild {
  pid?: number;
  on(event: 'exit', listener: (code: number | null, signal: string | null) => void): unknown;
  unref(): unknown;
}

export type SpawnFn = (command: string, args: string[], options: { detached: boolean; stdio: string }) => RigbenchChild;

export interface RunDeps {
  // --- Electron/OS-coupled, side-effecting: injected so this whole module runs without Electron. ---
  /** Destroy (not hide, not minimize) the BrowserWindow. Called BEFORE spawn — see the sequence
   *  comment above. If this throws, startBenchmark aborts before ever spawning rather than risk
   *  measuring next to a window that may still be alive. */
  destroyWindow: () => void;
  /** Recreate the window once the child has exited. */
  createWindow: () => void;
  spawn: SpawnFn;
  /** Read+parse the status file at `path` (typically `readStatusFile` from status.ts, composed with
   *  a real fs.readFileSync by the production wiring) — returns null for absent/unreadable/
   *  unparseable/malformed, exactly as status.ts documents. */
  readStatus: (path: string) => StatusSnapshot | null;
  readIntent: () => RunIntent | null;
  /** Persist `intent`, or clear the intent file when passed null. One function instead of a
   *  separate clear/remove — "no intent" and "some intent" are the same write path with a
   *  different value, not two different operations. */
  writeIntent: (intent: RunIntent | null) => void;
  // --- Plain invocation data. Not "injected" for testability — building the actual rigbench
  // command (binary path from ensureRunner, argv from the target's materialized recipe) is a later
  // task's job (the IPC handler that wires this module up); startBenchmark only owns the
  // detach/destroy/wait/reattach protocol, not how to invoke rigbench for a specific target. `args`
  // is expected to already include `--status-file <statusPath>` — `statusPath` is ALSO passed
  // separately here because startBenchmark needs the raw value itself (to read it back after exit
  // and to persist it in the intent file), not just to hand opaquely to spawn. ---
  command: string;
  args: string[];
  statusPath: string;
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

function safeCreateWindow(deps: Pick<RunDeps, 'createWindow'>): void {
  try {
    deps.createWindow();
  } catch (err) {
    console.error('[loadkit] failed to recreate the window after a benchmark run:', describeError(err));
  }
}

function safeReadStatus(deps: Pick<RunDeps, 'readStatus' | 'statusPath'>): StatusSnapshot | null {
  try {
    return deps.readStatus(deps.statusPath);
  } catch {
    // A throwing readStatus is indistinguishable from "no snapshot" — deriveOutcome(null) is
    // 'unknown', which is exactly right: we don't know what happened, so we must not guess.
    return null;
  }
}

/** Wait for `child` to exit, resolving once — no timers, no polling. If `child.on` itself throws
 *  (a badly-behaved injected spawn), resolves immediately rather than hanging startBenchmark
 *  forever: an unobservable child is a 'unknown'-outcome situation, not a reason to freeze the app. */
function waitForExit(child: RigbenchChild): Promise<void> {
  return new Promise((resolve) => {
    try {
      child.on('exit', () => resolve());
    } catch {
      resolve();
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

/** Spawn rigbench detached, with the renderer destroyed, wait ONLY on child exit, then recreate the
 *  window and read the status file once. See the module header for the full required sequence and
 *  why each step exists. Never rejects: every path returns a BenchmarkOutcome, including dependency
 *  failures at any step (destroyWindow throwing, spawn throwing, a child that never reports pid,
 *  etc.) — every one of those fails toward 'failed' or 'unknown', never toward fabricating a
 *  success. */
export async function startBenchmark(target: BenchmarkTarget, deps: RunDeps): Promise<BenchmarkOutcome> {
  const baseIntent: RunIntent = { targetSlug: target.gameSlug, statusPath: deps.statusPath };
  safeWriteIntent(deps, baseIntent);

  try {
    deps.destroyWindow();
  } catch (err) {
    // Never spawn without a confirmed-destroyed renderer — see the sequence comment. Nothing was
    // launched, so there is nothing to reattach to; clear the intent we just wrote.
    safeWriteIntent(deps, null);
    return failed(`could not suspend the renderer for measurement: ${describeError(err)}`);
  }

  let child: RigbenchChild;
  try {
    child = deps.spawn(deps.command, deps.args, { detached: true, stdio: 'ignore' });
  } catch (err) {
    // The window IS gone at this point (destroyWindow succeeded above) and no benchmark is
    // actually running — recreate it so the app isn't left with no UI, and clear the now-stale
    // intent.
    safeCreateWindow(deps);
    safeWriteIntent(deps, null);
    return failed(`could not launch rigbench: ${describeError(err)}`);
  }

  // pid can only be known now — update the intent with it (still well before the "no polling, no
  // IPC" wait phase begins below, so this does not weaken that guarantee). See RunIntent's comment
  // for why this is the rigbench child's pid, not Loadkit's own.
  if (typeof child.pid === 'number') {
    safeWriteIntent(deps, { ...baseIntent, pid: child.pid });
  }
  safeUnref(child);

  await waitForExit(child);

  safeCreateWindow(deps);
  const snapshot = safeReadStatus(deps);
  const outcome = deriveOutcome(snapshot);
  safeWriteIntent(deps, null);
  return outcome;
}

export interface ReattachDeps {
  readIntent: () => RunIntent | null;
  writeIntent: (intent: RunIntent | null) => void;
  readStatus: (path: string) => StatusSnapshot | null;
  /** Whether the process at `pid` is still alive. Production wiring is expected to implement this
   *  with `process.kill(pid, 0)` (throws ESRCH if gone; an EPERM throw means it exists but is owned
   *  by another user, which should still read as "alive" — see node's docs for signal 0's "check
   *  existence" idiom). Kept as a single injected predicate here, rather than this module reaching
   *  for `process.kill` itself, for the same testability reason as every other RunDeps/ReattachDeps
   *  entry. */
  isAlive: (pid: number) => boolean;
}

function safeReadIntent(deps: Pick<ReattachDeps, 'readIntent'>): RunIntent | null {
  try {
    return deps.readIntent();
  } catch (err) {
    console.warn('[loadkit] failed to read benchmark run intent:', describeError(err));
    return null;
  }
}

function safeIsAlive(pid: number, deps: Pick<ReattachDeps, 'isAlive'>): boolean {
  try {
    return deps.isAlive(pid);
  } catch {
    // Can't confirm liveness -> treat as gone. Between "assume a dead run is still running forever"
    // and "assume a live run has died", the latter is the one that still fails toward 'abandoned'
    // (no number) rather than toward silently leaving a phantom in-progress run nothing will ever
    // resolve.
    return false;
  }
}

/** Called at app start (before, or instead of, the normal startup window) to find a run that was
 *  in flight when Loadkit last quit or crashed. Returns null when there is nothing to reattach to —
 *  no stale intent, or a stale intent whose rigbench process is still genuinely running (in which
 *  case there is nothing new to report yet, and the intent is deliberately left in place so a later
 *  call can check again). Never rejects, for the same reason as startBenchmark. */
export async function reattach(deps: ReattachDeps): Promise<BenchmarkOutcome | null> {
  const intent = safeReadIntent(deps);
  if (!intent) return null;

  let snapshot: StatusSnapshot | null;
  try {
    snapshot = deps.readStatus(intent.statusPath);
  } catch {
    snapshot = null;
  }

  if (snapshot && snapshot.terminal) {
    const outcome = deriveOutcome(snapshot);
    safeWriteIntent(deps, null);
    return outcome;
  }

  // Non-terminal (or no snapshot at all yet): whether this is "still legitimately running" or
  // "died without ever writing a terminal state" hinges entirely on whether the recorded pid is
  // still alive. A pid that was never recorded (Loadkit died between persisting intent and spawn
  // succeeding — see startBenchmark) is treated the same as "gone": there is nothing running.
  const alive = typeof intent.pid === 'number' && safeIsAlive(intent.pid, deps);
  if (alive) return null;

  safeWriteIntent(deps, null);
  return { kind: 'abandoned' };
}
