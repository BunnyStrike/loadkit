import { z } from 'zod';

const os = z.enum(['linux', 'macos', 'windows']);
const label = z.string().trim().min(1).max(200);
const host = z.object({
  os, arch: z.enum(['x64', 'arm64']), osVersion: label.optional(), deviceClass: label.optional(),
}).strict();
const game = z.object({
  store: z.literal('gog'), id: z.string().regex(/^\d+$/),
  buildId: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,199}$/),
  os, arch: z.enum(['x86', 'x64', 'arm64', 'unknown']),
}).strict();
const runtimeKind = z.enum(['native', 'proton', 'wine-macos']);
const configurationHash = z.string().regex(/^[a-f0-9]{64}$/);

/** Facts must be re-read in main before execution. This shared schema is not an IPC authority. */
export const gameInstallRequestSchema = z.object({
  game, host, ownership: z.enum(['current', 'stale', 'missing']),
  backend: z.object({ qualified: z.boolean(), available: z.boolean() }).strict(),
  runtime: z.object({
    kind: runtimeKind, version: label.optional(), configurationHash: configurationHash.optional(),
    available: z.boolean(), provisionable: z.boolean(),
  }).strict(),
  evidence: z.object({
    status: z.enum(['tested', 'reported', 'known-issues', 'blocked']), game,
    host: host.extend({ osVersion: label, deviceClass: label }),
    runtime: z.object({ kind: runtimeKind, version: label.optional(), configurationHash }).strict(),
    checkedAt: z.string().datetime(), observed: label,
  }).strict().optional(),
}).strict();

export type GameInstallRequest = z.infer<typeof gameInstallRequestSchema>;
export type InstallRequirement = 'install-backend' | 'install-runtime' | 'install-dependencies';
export type InstallPlanReason = 'invalid-request' | 'ownership-required' | 'backend-unqualified'
  | 'runtime-platform' | 'content-platform' | 'architecture-route' | 'runtime-unqualified'
  | 'runtime-version' | 'runtime-unavailable' | 'known-blocker';
export interface GameInstallPlan {
  /** Ready means a plan can proceed. It never means installed, playable or verified. */
  status: 'ready' | 'setup-required' | 'needs-information' | 'blocked';
  reason?: InstallPlanReason;
  requirements: InstallRequirement[];
  compatibility: 'untested' | 'needs-recheck' | 'tested' | 'reported' | 'known-issues' | 'blocked';
}

export type ManagedGameInstallState = 'queued' | 'preflight' | 'downloading' | 'adopting' | 'verifying'
  | 'configuring' | 'ready' | 'interrupted' | 'failed' | 'canceled' | 'recovery-needed';
export interface ManagedGameInstall {
  id: string;
  store: 'gog' | 'epic';
  gameId: string;
  name: string;
  state: ManagedGameInstallState;
  installDir: string;
  progress: { writtenBytes: number; totalBytes: number; percent: number } | null;
  message?: string;
  cloud?: 'remote-newer';
  /** A newer Epic build exists than the installed one (checked at most hourly). */
  updateAvailable?: string;
  origin?: 'download' | 'adopted';
}
export interface ManagedGameInstallApi {
  get(gameId: string): Promise<ManagedGameInstall | null>;
  start(gameId: string): Promise<ManagedGameInstall>;
  retry(jobId: string): Promise<ManagedGameInstall>;
  cancel(jobId: string): Promise<void>;
}

/** Renderer-facing managed Epic API. Errors reaching the renderer carry only fixed, user-safe wording. */
export interface ManagedEpicInstallApi extends ManagedGameInstallApi {
  adopt(appName: string): Promise<ManagedGameInstall>;
  update(jobId: string): Promise<ManagedGameInstall>;
  repair(jobId: string): Promise<ManagedGameInstall>;
  resolveCloud(jobId: string, choice: 'keep-local' | 'use-cloud'): Promise<ManagedGameInstall>;
  /** Heroic-installed games Loadkit can take over. */
  adoptable(): Promise<{ appName: string; title: string }[]>;
}

function evidenceMatches(r: GameInstallRequest): boolean {
  const e = r.evidence;
  return !!e && e.game.store === r.game.store && e.game.id === r.game.id
    && e.game.buildId === r.game.buildId && e.game.os === r.game.os && e.game.arch === r.game.arch
    && e.host.os === r.host.os && e.host.arch === r.host.arch
    && e.host.osVersion === r.host.osVersion && e.host.deviceClass === r.host.deviceClass
    && e.runtime.kind === r.runtime.kind && e.runtime.version === r.runtime.version
    && e.runtime.configurationHash === r.runtime.configurationHash;
}

/** No I/O: callers can show exactly the same route decision that main enforces. */
export function planGameInstall(input: unknown): GameInstallPlan {
  const parsed = gameInstallRequestSchema.safeParse(input);
  const result: GameInstallPlan = { status: 'ready', requirements: [], compatibility: 'untested' };
  const refuse = (status: 'blocked' | 'needs-information', reason: InstallPlanReason): GameInstallPlan =>
    ({ ...result, status, reason });
  if (!parsed.success) return refuse('blocked', 'invalid-request');
  const r = parsed.data;
  if (r.ownership !== 'current') return refuse('needs-information', 'ownership-required');
  if (!r.backend.qualified) return refuse('blocked', 'backend-unqualified');

  if (r.runtime.kind === 'native') {
    if (r.game.os !== r.host.os) return refuse('blocked', 'content-platform');
    const windows32 = r.host.os === 'windows' && r.host.arch === 'x64' && r.game.arch === 'x86';
    if (r.game.arch !== r.host.arch && !windows32) return refuse('needs-information', 'architecture-route');
  } else if (r.runtime.kind === 'proton') {
    if (r.host.os !== 'linux') return refuse('blocked', 'runtime-platform');
    if (r.game.os !== 'windows') return refuse('blocked', 'content-platform');
    // ARM routes need their own qualification; no implied CPU translation from an OS label.
    if (r.host.arch !== 'x64' || !['x86', 'x64'].includes(r.game.arch))
      return refuse('needs-information', 'architecture-route');
  } else {
    if (r.host.os !== 'macos') return refuse('blocked', 'runtime-platform');
    return refuse('blocked', 'runtime-unqualified');
  }
  if (r.runtime.kind !== 'native' && !r.runtime.version) return refuse('needs-information', 'runtime-version');
  if (r.evidence) result.compatibility = evidenceMatches(r) ? r.evidence.status : 'needs-recheck';
  if (result.compatibility === 'blocked') return refuse('blocked', 'known-blocker');
  if (!r.backend.available) result.requirements.push('install-backend');
  if (!r.runtime.available) {
    if (!r.runtime.provisionable) return refuse('blocked', 'runtime-unavailable');
    result.requirements.push('install-runtime');
  }
  result.status = result.requirements.length ? 'setup-required' : 'ready';
  return result;
}
