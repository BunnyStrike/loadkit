import type { ManagedGameInstallState } from '../shared/game-install';
import type { ActivityKind } from '../shared/types';
import type { RigResultsResponse } from '../shared/bench-types';

/** Decides which managed-install state changes become activity entries. A transition is recorded when the
 *  state differs from the last one seen for that job AND the new state is terminal, so repeated ticks in one
 *  state record once, a retry cycle (failed, queued, failed) records twice, and jobs that merely loaded in a
 *  terminal state at startup (`initial`) record nothing until they change. A job first seen during this run
 *  has no prior state, so a fast finish is recorded. */
export function createJobTransitionTracker(initial: { id: string; state: string }[]) {
  const seen = new Map<string, string>(initial.map(job => [job.id, job.state]));
  return (job: { id: string; state: ManagedGameInstallState }): ActivityKind | undefined => {
    const previous = seen.get(job.id);
    seen.set(job.id, job.state);
    if (previous === job.state) return undefined;
    return job.state === 'ready' ? 'install-finished' : job.state === 'failed' ? 'install-failed'
      : job.state === 'recovery-needed' ? 'repair-needed' : undefined;
  };
}

/** The history line's detail for a benchmark that ran. Verdict bands mirror rig-ui's verdictFor (60+ Great,
 *  30 to 60 Playable, under 30 Rough); main cannot import that React package. */
export function benchmarkActivityDetail(outcomeKind: 'success' | 'failed' | 'unknown' | 'abandoned', results: RigResultsResponse | null): string {
  if (outcomeKind === 'failed') return 'Benchmark failed';
  if (outcomeKind !== 'success') return 'Benchmark did not finish';
  if (results?.status === 'ok') {
    const fps = results.result.fpsAvg;
    // A frame-capped result measures the cap, not the rig: rig-ui shows neutral "Capped" and "at least N fps", never a verdict.
    if (results.result.frameCapHz != null) return `Capped · at least ${Math.round(fps)} fps`;
    return `${fps >= 60 ? 'Great' : fps >= 30 ? 'Playable' : 'Rough'} · ${Math.round(fps)} fps`;
  }
  return 'Benchmark finished';
}
