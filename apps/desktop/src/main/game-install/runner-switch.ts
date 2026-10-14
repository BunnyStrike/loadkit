import { canonicalJson } from '../runtime/manifest';
import type { RunnerSwitchResult } from '../runtime/service';
import { rewriteMarkerForRunnerSwitch } from './executor';
import type { InstallIdentity, InstallJob, InstallJournal } from './journal';

/** Commits a prepared runner switch. Call under the install mutation lease with the journal's current job.
 * Order: folder marker, then journal. A launch that sees the marker ahead of the journal fails closed (owner mismatch),
 * never half-switched. If the journal write fails the previous markers are restored. */
export async function commitRunnerSwitch(job: InstallJob, result: RunnerSwitchResult,
  deps: { journal: Pick<InstallJournal, 'switchSelection' | 'list'> }): Promise<InstallJob> {
  const identity = { ...job.identity, runtimeProfile: result.selection.releaseId } as InstallIdentity;
  try { await rewriteMarkerForRunnerSwitch(job, identity); }
  catch (error) { await result.restorePrefix().catch(() => {}); throw error; }
  try { return await deps.journal.switchSelection(job.id, job.attempt, result.selection, result.launch); }
  catch (error) {
    // The journal publishes before its final directory sync, so a reported failure can still be a committed switch.
    const saved = deps.journal.list().find(value => value.id === job.id);
    if (saved?.selection && canonicalJson(saved.selection) === canonicalJson(result.selection)) return saved;
    await rewriteMarkerForRunnerSwitch({ ...job, identity }, job.identity).catch(() => {});
    await result.restorePrefix().catch(() => {});
    throw error;
  }
}
