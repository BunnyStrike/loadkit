import { createHash } from 'node:crypto';
import type { InstallJournal, InstallJob } from '../game-install/journal';
import { canonicalJson, configurationDigest, type RunnerRelease } from './manifest';
import { dependencyIdentity, type DependencyObservation, type InstallationSelection } from './records';
import { builtInRunnerRegistry, type LegacyRunnerMapping, type RunnerRegistry } from './registry';

export type LegacyReadyVerification =
  | { status: 'verified'; dependencyObservations: DependencyObservation[] }
  | { status: 'recovery'; message: string };
export interface LegacyMigrationOptions {
  registry?: RunnerRegistry;
  /** Read-only main-process adapter: recheck actual content, paths, runtime hashes, storage
   * and legacy owner markers. Never provision, download, execute, or trust receipt paths.
   * Returned messages must be safe user-facing text, never raw filesystem/backend errors.
   */
  verifyReady?: (job: InstallJob, release: RunnerRelease, mapping: LegacyRunnerMapping) => Promise<LegacyReadyVerification>;
}

/** Explicit legacy mappings only. Defaults apply exclusively to new installations.
 * Invoke after journal startup recovery, before exposing launch/resume operations.
 * Existing selections are left untouched; runtime validation owns their re-verification.
 */
export async function migrateLegacyInstallJobs(journal: InstallJournal, options: LegacyMigrationOptions = {}): Promise<void> {
  const registry = options.registry ?? builtInRunnerRegistry;
  for (const job of journal.list()) {
    if (job.selection) continue;
    const mapping = registry.legacy(job.identity.runtimeProfile);
    const release = mapping && registry.resolve(mapping.releaseId, mapping.manifestDigest);
    if (!mapping || !release) {
      await journal.markRecovery(job.id, job.attempt, { code: 'unknown-legacy-profile',
        message: 'This installation uses an unrecognized legacy runner. Restore its supported runner configuration before retrying.' });
      continue;
    }
    const contentOS = job.identity.contentPlatform === 'osx' ? 'macos' : job.identity.contentPlatform;
    if (release.content.os !== contentOS || (job.launch && (job.launch.kind !== release.adapterId
      || (job.launch.kind === 'umu' && job.launch.configurationHash !== mapping.configurationDigest)))) {
      await journal.markRecovery(job.id, job.attempt, { code: 'legacy-verification-failed',
        message: 'The legacy runner, configuration or content does not match this installation. Restore the original installation record before retrying.' });
      continue;
    }
    let observations: DependencyObservation[] = [];
    if (job.state === 'ready') {
      if (!options.verifyReady) {
        await journal.markRecovery(job.id, job.attempt, { code: 'legacy-verification-required',
          message: 'Verify this existing game and its legacy runner before launching it.' });
        continue;
      }
      let result: LegacyReadyVerification;
      try {
        result = await options.verifyReady(structuredClone(job), release, mapping);
        if (result.status === 'verified') dependencyIdentity(release, result.dependencyObservations);
      } catch {
        result = { status: 'recovery', message: 'The existing game or legacy runner could not be verified. Restore missing or damaged files before retrying.' };
      }
      if (result.status === 'recovery') {
        await journal.markRecovery(job.id, job.attempt, { code: 'legacy-verification-failed', message: result.message });
        continue;
      }
      observations = result.dependencyObservations;
    }
    const observed = dependencyIdentity(release, observations);
    const selection: InstallationSelection = {
      schemaVersion: 1, installationId: job.id, generation: 1,
      releaseId: mapping.releaseId, manifestDigest: mapping.manifestDigest,
      // A provisional ID is installation-specific bookkeeping, never a reusable resolved instance.
      instanceId: observed.status === 'resolved' ? observed.instanceId : createHash('sha256').update(canonicalJson({
        kind: 'legacy-unresolved', installationId: job.id, manifestDigest: mapping.manifestDigest,
      }), 'utf8').digest('hex'),
      configurationRevision: release.configuration.revision,
      configurationDigest: mapping.configurationDigest ?? configurationDigest(release),
      ...(release.configuration.allowedSettings.prefix === 'per-game' ? { prefixId: job.id } : {}),
      layout: 'legacy',
    };
    await journal.adoptSelection(job.id, job.attempt, selection, { finalized: observed.status === 'resolved' });
  }
}
