import { posix, win32 } from 'node:path';
import { z } from 'zod';
import { gameInstallRequestSchema, planGameInstall, type GameInstallPlan } from '../../shared/game-install';

/** Source-contract pin, not a claim that packaged downloads or game launches are qualified. */
export const GOGDL_REVISION = '4fe373914d625cbce75973e92f6c5c4faf9815e2';
const requestSchema = gameInstallRequestSchema.extend({
  backend: z.object({ revision: z.string(), available: z.boolean() }).strict(),
  libraryRoot: z.string().min(1).max(4096),
  language: z.string().regex(/^[a-zA-Z]{2,3}(?:-[a-zA-Z0-9]{2,8})*$/),
});
type GogRequest = z.infer<typeof requestSchema>;
const discoveryRequestSchema = z.object({
  gameId: z.string().regex(/^\d+$/),
  host: z.object({ os: z.enum(['macos', 'windows', 'linux']) }).strict(),
  contentOs: z.enum(['macos', 'windows', 'linux']),
  libraryRoot: z.string().min(1).max(4096),
}).strict();
const platform = { macos: 'osx', windows: 'windows', linux: 'linux' } as const;

// Treat backend metadata as untrusted path input on every host. This is deliberately
// portable: a folder cannot acquire a different meaning when an install is moved to Windows.
const folder = z.string().min(1).max(255).refine((name) =>
  !/[\x00-\x1f\x7f/\\:<>"|?*]/.test(name) && !/[. ]$/.test(name)
  && !/^(CON|PRN|AUX|NUL|COM[0-9]|LPT[0-9])(?:\.|$)/i.test(name));
const infoSchema = z.object({
  buildId: z.string().min(1).max(200), folder_name: folder,
  dependencies: z.array(z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,199}$/)).max(200),
});

export type GogInstallPlan = Omit<GameInstallPlan, 'reason'> & {
  reason?: GameInstallPlan['reason'] | 'invalid-metadata' | 'build-mismatch';
  target?: {
    gameId: string; buildId: string; contentPlatform: 'windows' | 'osx' | 'linux';
    installDir: string; language: string; dependencyIds: string[];
  };
};

function paths(r: GogRequest) { return r.host.os === 'windows' ? win32 : posix; }
function validAbsoluteForHost(value: string, os: GogRequest['host']['os']): boolean {
  const pathApi = os === 'windows' ? win32 : posix;
  return !/[\x00-\x1f\x7f]/.test(value) && pathApi.isAbsolute(value);
}
function validAbsolute(value: string, r: GogRequest): boolean {
  return validAbsoluteForHost(value, r.host.os);
}
function parseRequest(input: unknown): GogRequest | null {
  const parsed = requestSchema.safeParse(input);
  if (!parsed.success) return null;
  const r = parsed.data;
  if (!validAbsolute(r.libraryRoot, r)) return null;
  const normalized = paths(r).normalize(r.libraryRoot);
  if (normalized === paths(r).parse(normalized).root) return null;
  return { ...r, libraryRoot: normalized };
}
function invalid(reason: GogInstallPlan['reason']): GogInstallPlan {
  return { status: 'blocked', reason, compatibility: 'untested', requirements: [] };
}

/** Read-only qualification. Execution must recheck ownership, manifest and filesystem paths. */
export function preflightGogInstall(input: unknown, rawInfo: unknown): GogInstallPlan {
  const r = parseRequest(input);
  if (!r) return invalid('invalid-request');
  const plan = planGameInstall({ game: r.game, host: r.host, ownership: r.ownership,
    runtime: r.runtime, evidence: r.evidence,
    backend: { available: r.backend.available, qualified: r.backend.revision === GOGDL_REVISION },
  });
  if (plan.status === 'blocked' || plan.status === 'needs-information') return plan;
  const parsed = infoSchema.safeParse(rawInfo);
  if (!parsed.success) return invalid('invalid-metadata');
  const info = parsed.data;
  // gogdl's manager can select the default build when a requested build is absent.
  if (info.buildId !== r.game.buildId) return invalid('build-mismatch');
  const dependencyIds = [...new Set(info.dependencies)];
  const requirements = [...plan.requirements];
  if (dependencyIds.length) requirements.push('install-dependencies');
  return { ...plan, status: requirements.length ? 'setup-required' : 'ready', requirements,
    target: { gameId: r.game.id, buildId: info.buildId, contentPlatform: platform[r.game.os],
      installDir: paths(r).join(r.libraryRoot, info.folder_name), language: r.language, dependencyIds },
  };
}

function args(input: unknown, authConfigPath: string, command: 'info' | 'download'): string[] {
  const r = parseRequest(input);
  if (!r || r.backend.revision !== GOGDL_REVISION || !validAbsolute(authConfigPath, r))
    throw new Error('Invalid GOG request');
  // Metadata probes may inspect a content OS different from the host. These arrays
  // are not permission to download; the executor must require successful preflight.
  const result = ['--auth-config-path', authConfigPath, command, r.game.id,
    '--platform', platform[r.game.os], '--build', r.game.buildId,
    '--lang', r.language, '--skip-dlcs'];
  if (command === 'download') result.push('--path', r.libraryRoot);
  return result;
}

export function gogInfoArgs(request: unknown, authConfigPath: string): string[] {
  return args(request, authConfigPath, 'info');
}
export function gogDownloadArgs(request: unknown, authConfigPath: string): string[] {
  return args(request, authConfigPath, 'download');
}

/** Resolve GOG's current public build before creating an install identity. Deliberately omits
 * `--build`: gogdl returns the selected current build in its bounded JSON response. The result
 * is then pinned into the journal and every later info/download call includes that exact id.
 */
export function gogDiscoveryArgs(input: unknown, authConfigPath: string): string[] {
  const parsed = discoveryRequestSchema.safeParse(input);
  if (!parsed.success) throw new Error('Invalid GOG discovery request');
  const request = parsed.data;
  const pathApi = request.host.os === 'windows' ? win32 : posix;
  if (!validAbsoluteForHost(request.libraryRoot, request.host.os) || !validAbsoluteForHost(authConfigPath, request.host.os)
    || pathApi.normalize(request.libraryRoot) === pathApi.parse(pathApi.normalize(request.libraryRoot)).root)
    throw new Error('Invalid GOG discovery request');
  return ['--auth-config-path', authConfigPath, 'info', request.gameId,
    '--platform', platform[request.contentOs], '--skip-dlcs'];
}
