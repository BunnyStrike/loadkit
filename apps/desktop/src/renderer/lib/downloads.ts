import { useEffect, useState } from 'react';
import type { InstallProgress, JobSummary, UpdateStatus } from '@shared/types';

/** Managed-install states that are actively working (the Downloads page's "Now"). */
const RUNNING = new Set<JobSummary['state']>(['preflight', 'downloading', 'adopting', 'verifying', 'configuring']);
export const isRunningJob = (job: JobSummary): boolean => RUNNING.has(job.state);

export function formatBytes(bytes: number): string {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
  if (bytes >= 1024 ** 2) return `${Math.round(bytes / 1024 ** 2)} MB`;
  return `${Math.max(0, Math.round(bytes / 1024))} KB`;
}

/** App installs (Flatpak, etc.) in flight, keyed by app id. A `done`/`error` phase ends one. */
export function useAppInstalls(): Map<string, InstallProgress> {
  const [installs, setInstalls] = useState<Map<string, InstallProgress>>(new Map());
  useEffect(() => {
    const subscribe = window.loadkit?.onInstallProgress;
    if (!subscribe) return;
    return subscribe((p) => setInstalls((prev) => {
      const next = new Map(prev);
      if (p.phase === 'done' || p.phase === 'error') next.delete(p.id); else next.set(p.id, p);
      return next;
    }));
  }, []);
  return installs;
}

/** True while anything is downloading or installing: a managed game job, an app install, or a
 *  Loadkit update download. Drives the active dot on the top bar's Downloads button. */
export function useDownloadsActive(updateStatus: UpdateStatus | undefined, installs: Map<string, InstallProgress>): boolean {
  const [running, setRunning] = useState(false);
  useEffect(() => {
    const subscribe = window.loadkit?.onJobsChanged;
    if (!subscribe) return;
    return subscribe((jobs) => setRunning(jobs.some(isRunningJob)));
  }, []);
  return running || installs.size > 0 || updateStatus?.kind === 'downloading';
}
