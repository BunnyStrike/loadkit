import type { ManagedGameInstall, ManagedGameInstallState } from '../shared/game-install';
import type { JobSummary } from '../shared/types';

// One merged list of managed installs (GOG + Epic) for the Downloads page. Pure: callers pass each
// store's jobs (Task 2's views(userId): every non-canceled job, newest first).

const CANCELABLE: ReadonlySet<ManagedGameInstallState> = new Set(['queued', 'preflight', 'downloading', 'adopting', 'verifying', 'configuring']);
const RETRYABLE: ReadonlySet<ManagedGameInstallState> = new Set(['interrupted', 'failed']);

export function listJobs(
  gog: { list(): ManagedGameInstall[] },
  epic: { list(): ManagedGameInstall[] },
  titles: (gameKey: string) => string,
): JobSummary[] {
  return [...gog.list(), ...epic.list()].map((job): JobSummary => {
    const gameKey = `${job.store}:${job.gameId}`;
    return {
      id: job.id, store: job.store, gameKey,
      title: titles(gameKey) || job.name || job.gameId,
      state: job.state,
      ...(job.progress ? { percent: job.progress.percent, writtenBytes: job.progress.writtenBytes, totalBytes: job.progress.totalBytes } : {}),
      canCancel: CANCELABLE.has(job.state),
      canRetry: RETRYABLE.has(job.state),
    };
  });
}
