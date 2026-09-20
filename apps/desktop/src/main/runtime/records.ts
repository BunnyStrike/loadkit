import { createHash } from 'node:crypto';
import { z } from 'zod';
import { canonicalJson, manifestDigest, releaseIdSchema, runnerIdSchema, runnerReleaseSchema, sha256Schema, type RunnerRelease } from './manifest';

const revision = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);
const localPath = z.string().min(1).max(4096).refine(value => value.startsWith('/') && !/[\x00-\x1f\x7f]/.test(value), 'Expected an absolute local path');
/** Local pointer, never artifact authority: resolve exact identity in the built-in registry. */
export const installationSelectionSchema = z.object({
  schemaVersion: z.literal(1), installationId: z.string().uuid(), generation: revision,
  releaseId: releaseIdSchema, manifestDigest: sha256Schema, instanceId: sha256Schema,
  configurationRevision: revision, configurationDigest: sha256Schema,
  prefixId: z.string().uuid().optional(), layout: z.enum(['managed', 'legacy']),
}).strict();
export type InstallationSelection = z.infer<typeof installationSelectionSchema>;
const metadata = z.record(z.string().min(1).max(128).regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/), z.string().min(1).max(1024))
  .refine(value => Object.keys(value).length >= 1 && Object.keys(value).length <= 128, 'Expected bounded, nonempty observed metadata');
export const dependencyObservationSchema = z.discriminatedUnion('status', [
  z.object({ id: runnerIdSchema, status: z.literal('known'), metadata }).strict(),
  z.object({ id: runnerIdSchema, status: z.literal('unknown') }).strict(),
]);
export type DependencyObservation = z.infer<typeof dependencyObservationSchema>;
const observationsSchema = z.array(dependencyObservationSchema).max(16).refine(values => new Set(values.map(value => value.id)).size === values.length, 'Duplicate dependency observations');
/** Local observations only. Adapters recheck paths and verification claims; receipts supply no URLs or hashes. */
export const runtimeInstanceSchema = z.object({
  schemaVersion: z.literal(1), instanceId: sha256Schema, releaseId: releaseIdSchema, manifestDigest: sha256Schema,
  state: z.enum(['pending', 'provisioning', 'ready', 'damaged', 'unresolved']),
  componentPaths: z.record(runnerIdSchema, localPath).refine(paths => Object.keys(paths).length <= 16),
  dataRoot: localPath.optional(), cacheRoot: localPath.optional(),
  verificationLevel: z.enum(['none', 'entrypoints', 'archive-and-entrypoints']), verifiedAt: z.string().datetime().optional(),
  dependencyObservations: observationsSchema,
}).strict().superRefine((instance, context) => {
  if (instance.verificationLevel !== 'none' && !instance.verifiedAt)
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['verifiedAt'], message: 'Checked instances require a verification timestamp' });
});
export type RuntimeInstance = z.infer<typeof runtimeInstanceSchema>;
export type DependencyIdentity = { status: 'resolved'; instanceId: string } | { status: 'unresolved'; unresolvedDependencyIds: string[]; instanceId?: never };

/** Pure identity derivation from adapter observations. Unknown dependencies stay unresolved.
 * Metadata contributes identity without claiming cryptographic verification of the dependency.
 */
export function dependencyIdentity(release: RunnerRelease, input: readonly DependencyObservation[]): DependencyIdentity {
  const validated = runnerReleaseSchema.parse(release), observations = observationsSchema.parse(input);
  if (observations.some(observation => !validated.dependencies.some(dependency => dependency.id === observation.id)))
    throw new Error('Unexpected dependency observation');
  const unresolvedDependencyIds = validated.dependencies.filter(dependency =>
    !observations.some(observation => observation.id === dependency.id && observation.status === 'known')).map(dependency => dependency.id);
  if (unresolvedDependencyIds.length) return { status: 'unresolved', unresolvedDependencyIds };
  const identity = { manifestDigest: manifestDigest(validated), dependencies: [...observations].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0) };
  return { status: 'resolved', instanceId: createHash('sha256').update(canonicalJson(identity), 'utf8').digest('hex') };
}
