// A benchmark run that died hard (SIGKILL, OOM, power loss) can leave rigbench's limiter overrides
// in the game's folder, e.g. a dxvk.conf forcing vsync off for normal play. rigbench resolves its
// journal at its next start, but that may be never, so LoadKit runs the restore itself: on launch,
// and again after every run it started (its main process outlives the run, and a Steam Machine can
// go days between LoadKit launches). Never rejects: a failed restore is logged and retried later.
// It no longer only "never blocks startup" — the benchmark check/start IPC handlers await the
// launch-time restore before touching the service, so a hung `rigbench limiters restore` would hang
// every later Press Play for the rest of the app's life. That is why the restore is bounded by
// runWithTimeout below: a timeout reads exactly like a non-zero exit (restore 'failed', retried next
// launch), it just says so in the log.

import type { BenchmarkOutcome } from '../../shared/bench-types';

/** The smallest interface `runWithTimeout` needs from a spawned child — same "smallest interface
 *  that does the job" convention as run.ts's RigbenchChild, minus the parts (pid, unref) this file
 *  has no use for, plus `kill` for the timeout path. */
export interface ChildLike {
  on(event: 'exit', listener: (code: number | null, signal: string | null) => void): unknown;
  on(event: 'error', listener: (err: Error) => void): unknown;
  kill(signal?: string): unknown;
}

/** A restore rewrites at most a couple of small files; 30s is a generous ceiling, not a tuned one. */
export const LIMITER_RESTORE_TIMEOUT_MS = 30_000;

/** Runs a child to completion, but never for longer than `timeoutMs`: past that, it SIGKILLs the
 *  child and resolves `timedOut: true` rather than waiting on a process that may never exit (a
 *  wedged rigbench, a filesystem stuck on a dead network share, ...). Settles exactly once — the
 *  timer is cleared on exit/error, and an exit/error that arrives after the timeout fired is
 *  ignored — so callers never see a double-resolve race. Mirrors the exit/error split from run.ts's
 *  waitForChild: 'error' means the child never ran at all (spawn failure), so it resolves like an
 *  exit with no code rather than a timeout. */
export function runWithTimeout(spawnChild: () => ChildLike, timeoutMs: number): Promise<{ code: number | null; timedOut: boolean }> {
  return new Promise((resolve) => {
    let settled = false;
    const child = spawnChild();
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill('SIGKILL');
      resolve({ code: null, timedOut: true });
    }, timeoutMs);
    child.on('exit', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ code, timedOut: false });
    });
    child.on('error', () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ code: null, timedOut: false });
    });
  });
}

export interface LimiterRestoreDeps {
  /** rigbench's journal, next to the measured store. Named in a failed restore's event. */
  journalPath: string;
  journalExists: () => boolean;
  /** Whether a detached rigbench run is still alive. It survives a LoadKit crash, and restoring
   *  under it would pull dxvk.conf out from under the measured passes. */
  runInProgress: () => Promise<boolean>;
  /** The cached rigbench binary's path, or null when none is cached. */
  cachedRunner: () => string | null;
  storePath: string;
  /** `timedOut` is set when `run` bounded the child with `runWithTimeout` and it hit the ceiling
   *  (see LIMITER_RESTORE_TIMEOUT_MS) rather than exiting on its own; absent/false otherwise. */
  run: (bin: string, args: string[]) => Promise<{ code: number | null; timedOut?: boolean }>;
  log: (msg: string) => void;
}

/** `rigbench limiters restore --store <store>`; pinned against the real binary by
 *  rigbench-contract.test.ts. */
export function limiterRestoreArgv(storePath: string): string[] {
  return ['limiters', 'restore', '--store', storePath];
}

export type LimiterRestoreResult = 'none' | 'restored' | 'failed' | 'no-runner' | 'run-in-progress';

export async function restoreLeftoverLimiters(deps: LimiterRestoreDeps): Promise<LimiterRestoreResult> {
  try {
    if (!deps.journalExists()) return 'none';
    let live: boolean;
    try {
      live = await deps.runInProgress();
    } catch {
      live = true; // can't tell: leaving the overrides one more launch is safer than breaking a live run
    }
    if (live) {
      deps.log('[loadkit] a benchmark is still running; leaving its frame-limiter overrides for it to put back');
      return 'run-in-progress';
    }
    const bin = deps.cachedRunner();
    if (!bin) {
      deps.log('[loadkit] a benchmark left frame-limiter overrides behind, but no rigbench is cached to restore them');
      return 'no-runner';
    }
    const { code, timedOut } = await deps.run(bin, limiterRestoreArgv(deps.storePath));
    if (code === 0) return 'restored';
    if (timedOut) {
      deps.log('[loadkit] rigbench limiters restore timed out after 30s; will retry next launch');
    } else {
      deps.log(`[loadkit] rigbench limiters restore exited ${String(code)}; will retry next launch`);
    }
    return 'failed';
  } catch (err) {
    deps.log(`[loadkit] could not restore benchmark frame limiters: ${err instanceof Error ? err.message : String(err)}`);
    return 'failed';
  }
}

/** Record a post-run restore on the run's outcome so the reveal's timeline shows it ("Frame limits
 *  put back", or the failure naming the journal). Only outcomes that carry events can show it. */
export function withLimiterRestore(outcome: BenchmarkOutcome, result: LimiterRestoreResult, journalPath: string, nowIso: string): BenchmarkOutcome {
  if (outcome.kind !== 'success' && outcome.kind !== 'failed') return outcome;
  if (result === 'restored') {
    return { ...outcome, events: [...outcome.events, { at: nowIso, kind: 'limiter_restored', detail: 'LoadKit put the frame limits back after rigbench stopped early' }] };
  }
  if (result === 'failed') {
    return { ...outcome, events: [...outcome.events, { at: nowIso, kind: 'limiter_restore_failed', detail: `LoadKit couldn’t restore from ${journalPath}` }] };
  }
  return outcome;
}

/** After a run LoadKit started has settled (rigbench has exited, so nothing races it), put back
 *  anything a hard-killed rigbench left behind and note it on the outcome. */
export async function restoreAfterRun(deps: LimiterRestoreDeps, outcome: BenchmarkOutcome, now: () => string): Promise<BenchmarkOutcome> {
  const result = await restoreLeftoverLimiters(deps);
  return withLimiterRestore(outcome, result, deps.journalPath, now());
}
