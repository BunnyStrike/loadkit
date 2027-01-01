import { findCommunityFix, type CommunityFix } from './community-fixes';
import { nativeEnvironment } from './environment';
import { makeDirectory } from './filesystem';
import { createLifetimeStore } from './lifetime';
import { randomUUID } from 'node:crypto';
import { access, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { constants } from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';
import type { InstallJob, ManagedLaunch } from '../game-install/journal';
import { canonicalJson, configurationDigest, manifestDigest, type RunnerPlatform, type RunnerRelease } from './manifest';
import { dependencyIdentity, installationSelectionSchema, runtimeInstanceSchema, type InstallationSelection, type RuntimeInstance } from './records';
import { builtInRunnerRegistry, type LegacyRunnerMapping, type RunnerRegistry } from './registry';
import { applyProfileToPlan } from '../launch-profile/apply-to-plan';
import { profileHash } from '../launch-profile/profile-hash';
import { communityFixesOn, type EffectiveProfile } from '../../shared/launch-profile';
import { REQUIRED_UMU_ENV, ensureManagedUmuRuntime, managedUmuEnvironment, type ManagedUmuRuntime, type RuntimeProgress, type UmuDependencies } from './umu';
import { createProcessService, type BeforeSpawn, type LaunchPlan, type ProcessService, type RuntimeDiagnostic, type RuntimeSpawn } from './process';
import { digest, directory, regular, runtimePaths, trustedEntrypoint, verifyContent, type VerifiedContent } from './paths';
import { observeSteamRuntime } from './observation';
import { RUNNER_METADATA, type RunnerMetadata } from './runner-metadata';
export type { VerifiedContent } from './paths';
import type { LegacyReadyVerification } from './migration';
/** Safe to show: names only the newer build's label. */
export class RunnerDowngradeError extends Error {
  constructor(label: string) {
    super(`${label} has already run this game. Choosing an older Proton build may break its prefix. Confirm to switch anyway.`);
    this.name = 'RunnerDowngradeError';
  }
}
/** Fixed, safe wording for switch failures. */
export class RunnerSwitchError extends Error { constructor(message: string) { super(message); this.name = 'RunnerSwitchError'; } }
const LEGACY_SWITCH = 'This installation predates runner choice; reinstall it to choose a Proton build.';
const SWITCH_FAILED = 'The Proton build could not be switched. The previous build is still selected.';
export interface RunnerSwitchResult {
  selection: InstallationSelection; launch: ManagedLaunch;
  /** Order of the prepared build. Persist it as the prefix's high-water mark: preparation ran this Proton over the prefix. */
  preparedOrder: number;
  /** Puts the prefix owner marker back on the previous build if the caller's journal write fails. Best effort. */
  restorePrefix(): Promise<void>;
}
export interface RunnerServiceDependencies {
  root: string; host: RunnerPlatform; clientVersion: string; env: NodeJS.ProcessEnv;
  registry?: RunnerRegistry; fetch: UmuDependencies['fetch']; spawn: RuntimeSpawn;
  extractProton?: UmuDependencies['extractProton']; processService?: ProcessService;
  /** Test/platform boundary; defaults check installed executable prerequisites read-only. */
  checkPrerequisites?: () => Promise<void>;
  /** Presentation and ordering data; defaults to the built-in table. */
  metadata?: readonly RunnerMetadata[];
  /** Receives spawn/exit/failure events: {event, code, exitCode?, profileHash?} only. Ignored when `processService` is given. */
  diagnostic?: (event: RuntimeDiagnostic) => void;
  onLaunchedChanged?: () => void;
}
export function createRunnerService(d: RunnerServiceDependencies) {
  const registry = d.registry ?? builtInRunnerRegistry;
  const processes = d.processService ?? createProcessService({ spawn: d.spawn, lifetime: createLifetimeStore(join(d.root, 'use-leases')), diagnostic: d.diagnostic, onLaunchedChanged: d.onLaunchedChanged });
  function resolve(job: InstallJob) {
    const selection = installationSelectionSchema.parse(job.selection);
    const release = registry.resolve(selection.releaseId, selection.manifestDigest);
    const mapping = selection.layout === 'legacy' ? registry.legacy(job.identity.runtimeProfile) : undefined;
    if (!release || job.recovery || selection.installationId !== job.id
      || (selection.layout === 'managed' && job.identity.runtimeProfile !== release.releaseId)
      || selection.configurationRevision !== release.configuration.revision
      || selection.configurationDigest !== (mapping?.configurationDigest ?? configurationDigest(release))
      || (selection.layout === 'legacy' && (!mapping || mapping.releaseId !== selection.releaseId || mapping.manifestDigest !== selection.manifestDigest))
      || (release.adapterId === 'umu' ? selection.prefixId !== job.id : selection.prefixId !== undefined)) throw new Error('The saved runner selection is invalid.');
    return { selection, release };
  }
  async function inspectHost(selection: InstallationSelection) {
    const release = registry.resolve(selection.releaseId, selection.manifestDigest);
    const current = d.clientVersion.split('.').map(Number), minimum = release?.minimumClientVersion.split('.').map(Number);
    const newer = minimum && minimum.findIndex((n, i) => n !== current[i]);
    if (!release || d.host.os !== release.host.os || d.host.arch !== release.host.arch
      || current.length !== 3 || current.some(n => !Number.isSafeInteger(n)) || !minimum || minimum.some(n => !Number.isSafeInteger(n))
      || (newer !== undefined && newer >= 0 && current[newer] < minimum[newer]) || release.minimumAdapterContractVersion > 1)
      throw new Error('This runner does not support the current host or client.');
    if (release.adapterId === 'umu') await (d.checkPrerequisites ?? (async () => {
      await access('/usr/bin/python3', constants.X_OK); await access('/usr/bin/tar', constants.X_OK);
    }))();
    return { supported: true as const, adapterId: release.adapterId };
  }
  function selectionFor(id: string, requested: RunnerRelease): InstallationSelection {
    const release = registry.resolve(requested.releaseId, manifestDigest(requested));
    if (!release) throw new Error('Unknown runner release.');
    const selected = { schemaVersion: 1 as const, installationId: id, generation: 1, releaseId: release.releaseId,
      manifestDigest: manifestDigest(release), instanceId: digest(canonicalJson({ kind: 'pending', installationId: id, manifestDigest: manifestDigest(release) })),
      configurationRevision: release.configuration.revision, configurationDigest: configurationDigest(release),
      ...(release.adapterId === 'umu' ? { prefixId: id } : {}), layout: 'managed' as const };
    return installationSelectionSchema.parse(selected);
  }
  function paths(job: InstallJob) { const { selection, release } = resolve(job); return runtimePaths(d.root, job, release, selection); }
  async function checkComponents(job: InstallJob) {
    const { release } = resolve(job), p = paths(job); await directory(d.root);
    for (const component of release.components) await trustedEntrypoint(p.componentPaths[component.id], component.entrypoint.sha256);
    if (release.adapterId === 'umu') {
      const marker = join(p.protonRoot, '.loadkit-runtime.json'); await regular(marker, 4096);
      const saved = JSON.parse(await readFile(marker, 'utf8'));
      if (saved.product !== 'loadkit-managed-umu-proton' || saved.archiveSha256 !== release.components.find(c => c.id === 'proton')!.download.sha256) throw new Error('The selected runtime is damaged.');
      await directory(p.dataRoot); await directory(p.cacheRoot);
    }
    return p;
  }
  async function checkPrefix(job: InstallJob) {
    const { selection } = resolve(job), p = paths(job); await directory(p.prefixPath);
    const marker = `${p.prefixPath}.loadkit-owner.json`; await regular(marker, 16384);
    const owner = JSON.parse(await readFile(marker, 'utf8'));
    if (owner.jobId !== job.id || owner.gameId !== job.identity.gameId || owner.installDir !== job.identity.installDir
      || owner.profile !== (selection.layout === 'legacy' ? job.identity.runtimeProfile : selection.releaseId)) throw new Error('The prefix belongs to another installation.');
  }
  async function observation(job: InstallJob) {
    const { release, selection } = resolve(job), p = paths(job);
    const dependencyObservations = release.adapterId === 'native' ? [] : [await observeSteamRuntime(p.protonRoot, p.dataRoot)];
    const identity = dependencyIdentity(release, dependencyObservations);
    // Legacy IDs were finalized by migration without a per-install hash; receipts remain per installation.
    const instanceId = identity.status === 'resolved' ? selection.layout === 'legacy' ? identity.instanceId
      : digest(canonicalJson({ installationId: job.id, generation: selection.generation, dependencyIdentity: identity.instanceId })) : selection.instanceId;
    return { dependencyObservations, identity, instanceId };
  }
  async function saveReceipt(job: InstallJob): Promise<RuntimeInstance> {
    const { selection, release } = resolve(job), p = paths(job), observed = await observation(job);
    if (job.selectionFinalized && observed.identity.status === 'resolved' && observed.instanceId !== selection.instanceId) throw new Error('The observed runtime has changed.');
    const receipt = runtimeInstanceSchema.parse({ schemaVersion: 1, instanceId: observed.instanceId, releaseId: release.releaseId,
      manifestDigest: selection.manifestDigest, state: observed.identity.status === 'resolved' ? 'ready' : 'unresolved',
      componentPaths: p.componentPaths, ...(release.adapterId === 'umu' ? { dataRoot: p.dataRoot, cacheRoot: p.cacheRoot } : {}),
      verificationLevel: 'entrypoints', verifiedAt: new Date().toISOString(), dependencyObservations: observed.dependencyObservations });
    await makeDirectory(dirname(p.receipt)); await directory(dirname(p.receipt));
    const temporary = `${p.receipt}.${randomUUID()}.tmp`;
    try { await writeFile(temporary, JSON.stringify(receipt), { flag: 'wx', mode: 0o600 }); await rename(temporary, p.receipt); }
    finally { await rm(temporary, { force: true }); }
    return receipt;
  }
  async function ensureInstance(job: InstallJob, signal: AbortSignal, progress?: (value: RuntimeProgress) => void): Promise<ManagedUmuRuntime | undefined> {
    const { release, selection } = resolve(job); await inspectHost(selection); signal.throwIfAborted();
    if (selection.layout === 'legacy' && job.state === 'ready') { await checkComponents(job); return undefined; }
    if (!isAbsolute(d.root)) throw new Error('Invalid managed runtime root.');
    await makeDirectory(d.root); await directory(d.root);
    if (release.adapterId === 'native') { await saveReceipt(job); return undefined; }
    const p = paths(job), launcher = release.components.find(c => c.id === 'launcher')!, proton = release.components.find(c => c.id === 'proton')!;
    const runtime = await ensureManagedUmuRuntime({ root: p.componentRoot, env: d.env, dataRoots: p,
      environmentPolicy: release.configuration.inheritedEnvironment, profile: selection.layout === 'legacy' ? job.identity.runtimeProfile : release.releaseId, fetch: d.fetch,
      spawn: d.spawn as UmuDependencies['spawn'], extractProton: d.extractProton, artifacts: {
        launcher: { version: launcher.version, root: selection.layout === 'legacy' ? `umu-${launcher.version}` : launcher.archive.root, archiveRoot: launcher.archive.root, entrypoint: launcher.entrypoint.path,
          url: launcher.download.url, size: launcher.download.size, archiveSha256: launcher.download.sha256, executableSha256: launcher.entrypoint.sha256 },
        proton: { version: proton.version, directory: proton.archive.root, entrypoint: proton.entrypoint.path,
          url: proton.download.url, size: proton.download.size, archiveSha256: proton.download.sha256, executableSha256: proton.entrypoint.sha256 },
      } }, signal, progress);
    await checkComponents(job); await saveReceipt(job); return runtime;
  }
  /** Call under the install mutation lease only after GOG metadata/build validation. */
  async function prepareInstallation(job: InstallJob, verifiedContent: VerifiedContent, signal: AbortSignal,
    options: { contentOwner?: InstallJob; previousProfile?: string } = {}): Promise<ManagedLaunch> {
    const { release, selection } = resolve(job); await inspectHost(selection);
    // A runner switch has not rewritten the folder marker yet, so game content is verified against the saved job.
    const candidate = { ...(options.contentOwner ?? job), launch: verifiedContent }; await verifyContent(candidate, release);
    if (release.adapterId === 'native') { await ensureInstance(job, signal); return { ...verifiedContent, kind: 'native' }; }
    if (selection.layout === 'legacy' && job.state === 'ready') { await planLaunch(job); return job.launch!; }
    const runtime = await ensureInstance(job, signal); if (!runtime) throw new Error('Runtime unavailable.');
    const p = paths(job);
    await runtime.preparePrefix({ jobId: job.id, gameId: job.identity.gameId, installDir: job.identity.installDir,
      storageRoot: job.identity.storage.path, prefixPath: p.prefixPath, signal, store: job.identity.store,
      ...(options.previousProfile !== undefined ? { previousProfile: options.previousProfile } : {}) });
    await saveReceipt(job);
    return { ...verifiedContent, kind: 'umu', runnerPath: runtime.launcherPath, runnerSha256: runtime.launcherSha256,
      protonPath: runtime.protonPath, protonSha256: runtime.protonSha256, prefixPath: p.prefixPath,
      dataRoot: p.dataRoot, cacheRoot: p.cacheRoot, configurationHash: selection.configurationDigest };
  }
  /** Moves the prefix owner marker between two builds. Same job, game and folder only; anything else is left alone. */
  async function setPrefixProfile(job: InstallJob, from: string, to: string) {
    const marker = `${paths(job).prefixPath}.loadkit-owner.json`;
    await regular(marker, 16384);
    const owner = JSON.parse(await readFile(marker, 'utf8'));
    if (owner.jobId !== job.id || owner.gameId !== job.identity.gameId || owner.installDir !== job.identity.installDir || owner.profile !== from) return;
    const temporary = `${marker}.${randomUUID()}.tmp`;
    try {
      await writeFile(temporary, JSON.stringify({ jobId: owner.jobId, gameId: owner.gameId, installDir: owner.installDir, profile: to }), { flag: 'wx', mode: 0o600 });
      await rename(temporary, marker);
    } finally { await rm(temporary, { force: true }); }
  }
  /** True when the id is a registry umu release on the same host and content route as the job's saved release. */
  function isSwitchTarget(job: InstallJob, releaseId: string) {
    try {
      const { release } = resolve(job), other = registry.byReleaseId(releaseId);
      return !!other && other.adapterId === 'umu' && release.adapterId === 'umu' && other.host.os === release.host.os && other.host.arch === release.host.arch
        && other.content.os === release.content.os && other.content.arch === release.content.arch;
    } catch { return false; }
  }
  /** Self-heal after an interrupted switch: the prefix owner marker follows the journal's saved selection again.
   * Only for this job's own marker (jobId, gameId, installDir) naming another same-route umu build. Call under the mutation lease. */
  async function reconcilePrefixProfile(job: InstallJob): Promise<boolean> {
    const { selection } = resolve(job);
    if (selection.layout === 'legacy') return false;
    const marker = `${paths(job).prefixPath}.loadkit-owner.json`;
    try { await regular(marker, 16384); } catch { return false; }
    const owner = JSON.parse(await readFile(marker, 'utf8'));
    if (owner.profile === selection.releaseId || typeof owner.profile !== 'string' || !isSwitchTarget(job, owner.profile)) return false;
    await setPrefixProfile(job, owner.profile, selection.releaseId);
    return true;
  }
  /** Prepares another Proton build for a ready managed installation. Never writes the journal or the folder marker:
   * the caller commits the result (see commitRunnerSwitch) under the mutation lease. Any failure leaves the previous selection usable. */
  async function switchRunner(job: InstallJob, releaseId: string, signal: AbortSignal,
    options: { allowDowngrade: boolean; lastRunOrder?: number; prefixTouchedOrder?: number }): Promise<RunnerSwitchResult> {
    const table = d.metadata ?? RUNNER_METADATA;
    const { selection: current, release: currentRelease } = resolve(job);
    if (current.layout === 'legacy') throw new RunnerSwitchError(LEGACY_SWITCH);
    if (job.state !== 'ready' || !job.launch || job.launch.kind !== 'umu') throw new RunnerSwitchError('The installation is not ready.');
    const target = registry.byReleaseId(releaseId), targetMeta = table.find(entry => entry.releaseId === releaseId), currentMeta = table.find(entry => entry.releaseId === current.releaseId);
    const sameRoute = (a: RunnerPlatform, b: RunnerPlatform) => a.os === b.os && a.arch === b.arch;
    if (!target || !targetMeta || !currentMeta || target.adapterId !== 'umu' || currentRelease.adapterId !== 'umu'
      || !sameRoute(target.host, currentRelease.host) || !sameRoute(target.content, currentRelease.content)) throw new RunnerSwitchError('That Proton build is not available for this installation.');
    if (target.releaseId === current.releaseId) throw new RunnerSwitchError('That Proton build is already selected.');
    // Newest build known to have touched this prefix; naming it (never the older target) in the warning.
    const reference = Math.max(options.lastRunOrder ?? 0, options.prefixTouchedOrder ?? 0, currentMeta.order);
    if (targetMeta.order < reference && !options.allowDowngrade) {
      const newer = table.find(entry => entry.order === reference);
      throw new RunnerDowngradeError(newer?.label ?? 'A newer Proton build');
    }
    const next = installationSelectionSchema.parse({ ...selectionFor(job.id, target), generation: current.generation + 1, prefixId: current.prefixId });
    const candidate: InstallJob = { ...job, identity: { ...job.identity, runtimeProfile: target.releaseId }, selection: next, selectionFinalized: false };
    const { kind: _kind, executable, args, workingDir, confidence } = job.launch;
    const content = { kind: 'umu' as const, executable, args, workingDir, confidence };
    // Rollback may touch the prefix marker only once this call has proven it owns the installation as saved.
    let owned = false;
    try {
      await verifyContent({ ...job, launch: content }, target); owned = true;
      const launch = await prepareInstallation(candidate, content, signal, { contentOwner: job, previousProfile: current.releaseId });
      return { selection: next, launch, preparedOrder: targetMeta.order, restorePrefix: () => setPrefixProfile(candidate, target.releaseId, current.releaseId) };
    } catch (error) {
      if (owned) await setPrefixProfile(candidate, target.releaseId, current.releaseId).catch(() => {});
      if (signal.aborted || error instanceof RunnerSwitchError) throw error;
      throw new RunnerSwitchError(SWITCH_FAILED);
    }
  }
  /** What the job's selected Proton build knows about its game. Undefined for native games and games it does not know; never throws. */
  async function communityFix(job: InstallJob): Promise<CommunityFix | undefined> {
    try {
      if (resolve(job).release.adapterId !== 'umu') return undefined;
      return await findCommunityFix(paths(job).protonRoot, job.identity.store, job.identity.gameId);
    } catch { return undefined; }
  }
  async function planLaunch(job: InstallJob, umuId?: string): Promise<LaunchPlan> {
    const { release, selection } = resolve(job); await inspectHost(selection); await verifyContent(job, release);
    const route = job.launch!;
    if (release.adapterId === 'native') return { command: route.executable, args: [...route.args], cwd: route.workingDir, env: nativeEnvironment(d.env) };
    const p = await checkComponents(job); await checkPrefix(job);
    const protonPath = p.protonRoot;
    if (route.kind !== 'umu' || route.runnerPath !== p.componentPaths.launcher || route.protonPath !== protonPath
      || route.prefixPath !== p.prefixPath || route.dataRoot !== p.dataRoot || route.cacheRoot !== p.cacheRoot
      || route.configurationHash !== selection.configurationDigest
      || route.runnerSha256 !== release.components.find(c => c.id === 'launcher')!.entrypoint.sha256
      || route.protonSha256 !== release.components.find(c => c.id === 'proton')!.entrypoint.sha256) throw new Error('The saved runtime route is invalid.');
    return { command: p.componentPaths.launcher, args: [route.executable, ...route.args], cwd: route.workingDir,
      env: managedUmuEnvironment(d.env, { dataRoot: p.dataRoot, cacheRoot: p.cacheRoot, protonPath,
        prefixPath: p.prefixPath, storageRoot: job.identity.storage.path, gameId: job.identity.gameId, store: job.identity.store, umuId }, release.configuration.inheritedEnvironment) };
  }
  async function inspectInstallation(job: InstallJob) {
    try {
      await planLaunch(job);
      const { release, selection } = resolve(job), observed = await observation(job);
      let receipt: RuntimeInstance | undefined;
      try { await regular(paths(job).receipt, 128 * 1024); receipt = runtimeInstanceSchema.parse(JSON.parse(await readFile(paths(job).receipt, 'utf8'))); } catch { /* missing receipts cannot authorize facts */ }
      const drifted = !!job.selectionFinalized && observed.identity.status === 'resolved' && observed.instanceId !== selection.instanceId;
      const receiptMatches = receipt?.releaseId === release.releaseId && receipt.manifestDigest === selection.manifestDigest
        && canonicalJson(receipt.dependencyObservations) === canonicalJson(observed.dependencyObservations);
      return { integrity: 'intact' as const, dependencyStatus: drifted ? 'drifted' as const : observed.identity.status === 'resolved' && (release.adapterId === 'native' || receiptMatches || selection.layout === 'legacy') ? 'resolved' as const : 'unresolved' as const,
        instanceId: observed.instanceId, dependencyObservations: observed.dependencyObservations,
        runnerVersion: !drifted && observed.identity.status === 'resolved' && (release.adapterId === 'native' || receiptMatches || selection.layout === 'legacy') ? release.adapterId === 'umu' ? release.components.find(c => c.id === 'proton')!.version : release.version : undefined };
    } catch { return { integrity: 'damaged' as const, dependencyStatus: 'unresolved' as const }; }
  }
  async function verifyLegacy(job: InstallJob, release: RunnerRelease, mapping: LegacyRunnerMapping): Promise<LegacyReadyVerification> {
    try {
      const trusted = registry.legacy(job.identity.runtimeProfile);
      if (!trusted || canonicalJson(trusted) !== canonicalJson(mapping) || manifestDigest(release) !== mapping.manifestDigest) throw new Error();
      const selection: InstallationSelection = { ...selectionFor(job.id, release), layout: 'legacy',
        configurationDigest: mapping.configurationDigest ?? configurationDigest(release) };
      const candidate = { ...job, selection, recovery: undefined }; await planLaunch(candidate);
      return { status: 'verified', dependencyObservations: (await observation(candidate)).dependencyObservations };
    } catch { return { status: 'recovery', message: 'The existing game or legacy runner could not be verified. Restore its original files and configuration before retrying.' }; }
  }
  return { selectionFor, paths, inspectHost, ensureInstance, prepareInstallation, switchRunner, isSwitchTarget, reconcilePrefixProfile, communityFix, planLaunch, inspectInstallation, verifyLegacy,
    processes, launch: (job: InstallJob, signal?: AbortSignal, beforeSpawn?: BeforeSpawn, extraArgs: readonly string[] = [], profile?: EffectiveProfile) => {
      if (job.state !== 'ready') return Promise.reject(new Error('The installation is not ready.'));
      // Transient args (e.g. a one-time Epic exchange code) live only in this closure: never stored or logged.
      const transient = [...extraArgs];
      return processes.launch(job.id, async () => {
        const umuId = communityFixesOn(profile) ? (await communityFix(job))?.umuId : undefined;
        const plan = applyProfileToPlan(await planLaunch(job, umuId), transient, profile, REQUIRED_UMU_ENV);
        return profile ? { ...plan, profileHash: profileHash(profile) } : plan;
      }, signal, beforeSpawn);
    } };
}
export type RunnerService = ReturnType<typeof createRunnerService>;
