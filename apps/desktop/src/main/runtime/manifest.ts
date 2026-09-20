import { createHash } from 'node:crypto';
import { z } from 'zod';

export const sha256Schema = z.string().regex(/^[a-f0-9]{64}$/);
export const runnerIdSchema = z.string().min(1).max(160).regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/);
export const releaseIdSchema = z.string().max(200).regex(/^[a-z][a-z0-9-]*:[a-zA-Z0-9][a-zA-Z0-9._-]*$/);
const label = z.string().min(1).max(256);
const positiveInteger = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);
const semver = z.string().max(64).regex(/^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?$/);
const httpsUrl = z.string().url().max(2048).refine(value => {
  const url = new URL(value);
  return url.protocol === 'https:' && !url.username && !url.password && !url.hash;
}, 'URLs must use HTTPS without credentials or fragments');
export const relativePathSchema = z.string().min(1).max(1024).refine(value =>
  !/[\\:\x00-\x1f\x7f]/.test(value) && value.split('/').every(part => part !== '' && part !== '.' && part !== '..'),
'Expected a safe relative POSIX path');
export const runnerPlatformSchema = z.object({
  os: z.enum(['macos', 'linux', 'windows']), arch: z.enum(['arm64', 'x64', 'x86']),
}).strict();
export type RunnerPlatform = z.infer<typeof runnerPlatformSchema>;
const componentSchema = z.object({
  id: runnerIdSchema, version: label,
  download: z.object({ url: httpsUrl, size: positiveInteger, sha256: sha256Schema }).strict(),
  archive: z.object({ format: z.enum(['tar', 'tar.gz']), root: relativePathSchema }).strict(),
  entrypoint: z.object({ path: relativePathSchema, sha256: sha256Schema }).strict(),
}).strict();
const dependencySchema = z.object({ id: runnerIdSchema, policy: z.literal('observed') }).strict();
const environmentName = z.string().min(1).max(128).regex(/^[A-Za-z_][A-Za-z0-9_]*$/);
const configurationSchema = z.object({
  schemaVersion: z.literal(1), revision: positiveInteger,
  allowedSettings: z.object({ runtimeUpdates: z.literal(false), prefix: z.enum(['per-game', 'none']) }).strict(),
  inheritedEnvironment: z.object({ variables: z.array(environmentName).max(64), prefixes: z.array(environmentName).max(32) }).strict(),
}).strict();

/** Application-owned executable contract. A receipt or remote JSON must never register one. */
export const runnerReleaseSchema = z.object({
  schemaVersion: z.literal(1), releaseId: releaseIdSchema, version: label,
  adapterId: z.enum(['native', 'umu']), adapterContractVersion: z.literal(1),
  host: runnerPlatformSchema, content: runnerPlatformSchema,
  components: z.array(componentSchema).max(16), dependencies: z.array(dependencySchema).max(16),
  configuration: configurationSchema,
  minimumClientVersion: semver, minimumAdapterContractVersion: z.literal(1),
  provenance: z.object({ publisher: label, sourceUrl: httpsUrl }).strict(),
  redistribution: z.object({ policy: z.enum(['upstream-download', 'no-artifacts']), notes: z.string().max(4096) }).strict(),
  notes: z.array(z.string().max(4096)).max(32),
}).strict().superRefine((release, context) => {
  for (const key of ['components', 'dependencies'] as const) {
    const ids = release[key].map(value => value.id);
    if (new Set(ids).size !== ids.length) context.addIssue({ code: z.ZodIssueCode.custom, path: [key], message: 'Duplicate IDs' });
  }
  const native = release.adapterId === 'native';
  const compatible = native
    ? release.host.os === 'macos' && release.host.arch === 'arm64' && release.content.os === 'macos' && release.content.arch === 'arm64'
    : release.host.os === 'linux' && release.host.arch === 'x64' && release.content.os === 'windows' && release.content.arch === 'x64';
  if (!compatible) context.addIssue({ code: z.ZodIssueCode.custom, path: ['host'], message: 'Unsupported adapter host/content capability' });
  if (native && (release.components.length || release.dependencies.length || release.configuration.allowedSettings.prefix !== 'none'))
    context.addIssue({ code: z.ZodIssueCode.custom, message: 'Native adapter requires no artifacts, dependencies or prefix' });
  if (!native && (release.configuration.allowedSettings.prefix !== 'per-game' || release.components.length !== 2
    || !release.components.some(c => c.id === 'launcher' && c.archive.format === 'tar')
    || !release.components.some(c => c.id === 'proton' && c.archive.format === 'tar.gz')
    || release.dependencies.length !== 1 || release.dependencies[0]?.id !== 'steam-runtime'))
    context.addIssue({ code: z.ZodIssueCode.custom, message: 'umu adapter requires launcher, Proton and observed Steam Runtime' });
});
export type RunnerRelease = z.infer<typeof runnerReleaseSchema>;

/** Sorted object keys, significant array order, UTF-8 encoding, safe-integer numbers only. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'number' && Number.isSafeInteger(value)) return JSON.stringify(value);
  if (Array.isArray(value)) return `[${Array.from(value, canonicalJson).join(',')}]`;
  if (typeof value === 'object' && value !== null && Object.getPrototypeOf(value) === Object.prototype) {
    return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonicalJson((value as Record<string, unknown>)[key])}`).join(',')}}`;
  }
  throw new Error('Canonical JSON only supports JSON objects, arrays, strings, booleans, null and safe integers');
}
export function manifestDigest(release: unknown): string {
  return createHash('sha256').update(canonicalJson(runnerReleaseSchema.parse(release)), 'utf8').digest('hex');
}
/** Store/account/game context is deliberately absent from runner configuration identity. */
export function configurationDigest(release: RunnerRelease): string {
  return createHash('sha256').update(canonicalJson(runnerReleaseSchema.parse(release).configuration), 'utf8').digest('hex');
}
