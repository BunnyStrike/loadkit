import { canonicalJson } from '../runtime/manifest';
import { RunnerDowngradeError, RunnerSwitchError, type RunnerService, type RunnerSwitchResult } from '../runtime/service';
import { restoreMarkerAfterInterruptedSwitch, rewriteMarkerForRunnerSwitch } from './executor';
import type { InstallIdentity, InstallJob, InstallJournal } from './journal';

const FAILED = 'The Proton build could not be switched.';
type Runner = Pick<RunnerService, 'isSwitchTarget' | 'reconcilePrefixProfile'>;

/** Self-heal after a crash or failed rollback mid-switch (install marker and/or prefix marker ahead of the journal).
 * The journal is authoritative: markers that differ from it only in the Proton build go back to it. No-op when consistent.
 * Call under the mutation lease with a job freshly read from the journal. */
export async function reconcileRunnerSwitch(job: InstallJob, deps: { runner: Runner }): Promise<boolean> {
  if (job.state !== 'ready' || job.recovery || !job.selection || job.selection.layout !== 'managed') return false;
  const folder = await restoreMarkerAfterInterruptedSwitch(job, profile => deps.runner.isSwitchTarget(job, profile));
  const prefix = await deps.runner.reconcilePrefixProfile(job);
  return folder || prefix;
}

/** Low-level commit; prefer switchInstallationRunner. Order: folder marker, then journal. A launch that sees the marker
 * ahead of the journal fails closed (owner mismatch), never half-switched. Rollbacks only touch what this call changed. */
export async function commitRunnerSwitch(job: InstallJob, result: RunnerSwitchResult,
  deps: { journal: Pick<InstallJournal, 'switchSelection' | 'list'> }): Promise<InstallJob> {
  const identity = { ...job.identity, runtimeProfile: result.selection.releaseId } as InstallIdentity;
  // A refused rewrite proves nothing about ownership, so nothing is rolled back here.
  // Only a marker this call actually wrote is this call's to roll back (an already-matching marker may belong to a newer commit).
  const wrote = await rewriteMarkerForRunnerSwitch(job, identity);
  try { return await deps.journal.switchSelection(job.id, job.attempt, result.selection, result.launch); }
  catch (error) {
    // The journal publishes before its final directory sync, so a reported failure can still be a committed switch.
    const saved = deps.journal.list().find(value => value.id === job.id);
    if (saved?.selection && canonicalJson(saved.selection) === canonicalJson(result.selection)) return saved;
    if (wrote) {
      await rewriteMarkerForRunnerSwitch({ ...job, identity }, job.identity).catch(() => {});
      await result.restorePrefix().catch(() => {});
    }
    throw error;
  }
}

/** Heals an interrupted earlier switch under the installation lease, for launches that are not switching anything. The lease
 * refuses while the game runs ("in use"), in which case nothing is touched. Errors are the caller's to swallow. */
export async function reconcileInstallationRunner(d: {
  runner: RunnerService; journal: Pick<InstallJournal, 'list'>; jobId: string;
}): Promise<boolean> {
  return d.runner.processes.withMutation(d.jobId, async () => {
    const job = d.journal.list().find(value => value.id === d.jobId);
    return job ? reconcileRunnerSwitch(job, d) : false;
  });
}

/** THE entry point for switching a Proton build. Callers must use this, not switchRunner/commitRunnerSwitch directly:
 * it holds the installation lease (a second concurrent switch or a running game is refused with "in use"), re-reads the job,
 * heals any interrupted earlier switch, prepares, commits, and re-arms drift detection.
 * Errors are fixed strings; nothing from the filesystem, journal or network reaches the caller. */
export async function switchInstallationRunner(d: {
  runner: RunnerService; journal: Pick<InstallJournal, 'switchSelection' | 'list' | 'finalizeSelection'>;
  jobId: string; releaseId: string; signal?: AbortSignal;
  options: { allowDowngrade: boolean; lastRunOrder?: number; prefixTouchedOrder?: number };
}): Promise<{ job: InstallJob; preparedOrder: number }> {
  const fresh = () => d.journal.list().find(value => value.id === d.jobId);
  return d.runner.processes.withMutation(d.jobId, async () => {
    const signal = d.signal ?? new AbortController().signal;
    try {
      let job = fresh();
      if (!job) throw new RunnerSwitchError('The installation was not found.');
      if (await reconcileRunnerSwitch(job, d)) job = fresh() ?? job;
      const result = await d.runner.switchRunner(job, d.releaseId, signal, d.options);
      let committed = await commitRunnerSwitch(job, result, d);
      try {
        const facts = await d.runner.inspectInstallation(committed);
        if (facts.dependencyStatus === 'resolved' && facts.instanceId) committed = await d.journal.finalizeSelection(committed.id, committed.attempt, facts.instanceId);
      } catch { /* the switch is committed; drift detection re-arms on the next inspection */ }
      return { job: committed, preparedOrder: result.preparedOrder };
    } catch (error) {
      const latest = fresh();
      if (latest) await reconcileRunnerSwitch(latest, d).catch(() => {});
      if (error instanceof RunnerDowngradeError || error instanceof RunnerSwitchError || signal.aborted) throw error;
      throw new RunnerSwitchError(FAILED);
    }
  });
}
