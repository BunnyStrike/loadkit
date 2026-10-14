import { effectiveProfile, TOGGLES, validateLayer, type EffectiveProfile, type LaunchProfile, type LayerError, type ProfileLayer } from '../../shared/launch-profile';
import type { LaunchProfileStore as StoreKind, LaunchProfileView, UserLayerInput } from '../../shared/launch-profile-api';
import type { InstallJob } from '../game-install/journal';
import type { RunnerRegistry } from '../runtime/registry';
import { RUNNER_METADATA, type RunnerMetadata } from '../runtime/runner-metadata';
import { RunnerDowngradeError } from '../runtime/service';
import type { LaunchProfileStore } from './store';

export const LEGACY_RUNNER_TEXT = 'This installation predates runner choice; reinstall it to choose a Proton build.';
const BUSY = 'Launch settings cannot be changed while the game is running or being installed.';
const NOT_FOUND = 'This game is not a Loadkit-managed installation.';
const UNKNOWN_RUNNER = 'That Proton build is not available for this installation.';

type Notice = NonNullable<LaunchProfileView['notice']>;
export type SwitchOptions = { allowDowngrade: boolean; lastRunOrder?: number; prefixTouchedOrder?: number };

/** Messages are fixed, user-safe wording. `errors` is data for the panel. */
export class LaunchProfileError extends Error {
  constructor(readonly code: 'invalid' | 'downgrade' | 'busy' | 'not-found', message: string, readonly errors?: LayerError[]) {
    super(message);
    this.name = 'LaunchProfileError';
  }
}

export interface LaunchProfileService {
  view(store: StoreKind, gameId: string): Promise<LaunchProfileView | null>;
  setUser(store: StoreKind, gameId: string, layer: UserLayerInput | null, options?: { allowDowngrade?: boolean }): Promise<LaunchProfileView>;
  /** Reconciles the runner under the installation lease, then returns the effective profile (undefined when there are no layers).
   * Rejects when the profile cannot be read: the caller launches without a profile. */
  effectiveForLaunch(job: InstallJob): Promise<EffectiveProfile | undefined>;
  recordRun(job: InstallJob): Promise<void>;
}

export interface LaunchProfileServiceDependencies {
  store: Pick<LaunchProfileStore, 'get' | 'peek' | 'setUserLayer' | 'recordRun' | 'recordPrefixTouched'>;
  registry: Pick<RunnerRegistry, 'byReleaseId'>;
  metadata?: readonly RunnerMetadata[];
  /** The installation behind a store/game id for the signed-in owner, in any non-canceled state. */
  findJob(store: StoreKind, gameId: string): Promise<InstallJob | undefined>;
  /** The journal's current copy of a job (a runner switch changes it). */
  refresh(job: InstallJob): InstallJob | undefined;
  isLaunched(jobId: string): boolean;
  /** Must be backed by switchInstallationRunner. */
  switchRunner(job: InstallJob, releaseId: string, options: SwitchOptions): Promise<{ job: InstallJob; preparedOrder: number }>;
}

const GAME_ID = { gog: /^\d+$/, epic: /^[A-Za-z0-9][A-Za-z0-9_.-]*$/ } as const;

export function createLaunchProfileService(d: LaunchProfileServiceDependencies): LaunchProfileService {
  const table = d.metadata ?? RUNNER_METADATA;
  const meta = (releaseId: string) => table.find(entry => entry.releaseId === releaseId);
  const capabilities = (releaseId: string | null | undefined): readonly string[] => (releaseId ? meta(releaseId)?.capabilities : undefined) ?? [];
  const pending = new Map<string, Notice[]>();
  const notify = (id: string, notice: Notice) => { pending.set(id, [...(pending.get(id) ?? []).filter(n => n !== notice), notice]); };

  const currentRelease = (job: InstallJob) => job.selection?.releaseId;
  /** A runner can be chosen only on a ready managed umu installation. */
  const canChooseRunner = (job: InstallJob) => job.state === 'ready' && !!job.launch && job.launch.kind === 'umu'
    && !job.recovery && job.selection?.layout === 'managed';
  const reference = (job: InstallJob, profile: LaunchProfile | null) => Math.max(
    profile?.lastRunBy?.order ?? 0, profile?.prefixTouchedOrder ?? 0, meta(currentRelease(job) ?? '')?.order ?? 0);
  const isDowngrade = (job: InstallJob, profile: LaunchProfile | null, target: RunnerMetadata) =>
    target.releaseId !== currentRelease(job) && target.order < reference(job, profile);
  const runnerKnown = (releaseId: string) => !!d.registry.byReleaseId(releaseId) && !!meta(releaseId);

  async function locate(store: StoreKind, gameId: string) {
    if (store !== 'gog' && store !== 'epic') return undefined;
    if (typeof gameId !== 'string' || !GAME_ID[store].test(gameId)) return undefined;
    return d.findJob(store, gameId);
  }
  const busy = (job: InstallJob) => job.state !== 'ready' || !!job.recovery || d.isLaunched(job.id);

  const sourceLabel = (source: { kind: string; title?: string } | undefined) =>
    !source || source.kind === 'default' ? 'Default' : source.kind === 'user' ? 'You' : source.title ?? 'A recipe';

  async function buildView(job: InstallJob, profile: LaunchProfile | null, storeNotice?: Notice): Promise<LaunchProfileView> {
    const effective = effectiveProfile(profile, id => capabilities(id ?? currentRelease(job)));
    const user = profile?.layers.find(layer => layer.source.kind === 'user');
    let userLayer: LaunchProfileView['userLayer'] = null;
    if (user) { const { source: _source, ...rest } = user; userLayer = rest; }
    const chooser = canChooseRunner(job);
    const runners = chooser ? table.filter(entry => d.registry.byReleaseId(entry.releaseId)?.adapterId === 'umu').map(entry => ({
      id: entry.releaseId, label: entry.label, capabilities: [...entry.capabilities], interim: !!entry.interim,
      current: entry.releaseId === currentRelease(job), downgrade: isDowngrade(job, profile, entry),
    })) : [];
    const runnerId = effective.runner?.value ?? currentRelease(job);
    const toggles = TOGGLES.map(def => {
      const found = effective.toggles[def.id];
      return { id: def.id, label: def.label, supported: !def.requires || capabilities(runnerId).includes(def.requires),
        on: found?.value === true && found.supported, source: sourceLabel(found?.source) };
    });
    const queued = [...(pending.get(job.id) ?? []), ...(storeNotice ? [storeNotice] : [])];
    const [notice, ...rest] = queued;
    if (rest.length > 0) pending.set(job.id, rest); else pending.delete(job.id);
    return { installationId: job.id, effective, userLayer, runners,
      ...(job.selection?.layout === 'legacy' ? { runnerPickerDisabled: LEGACY_RUNNER_TEXT } : {}),
      toggles, ...(notice ? { notice } : {}), editable: !busy(job) };
  }

  async function view(store: StoreKind, gameId: string) {
    const job = await locate(store, gameId);
    if (!job) return null;
    const { profile, notice } = await d.store.get(job.id);
    return buildView(job, profile, notice);
  }

  async function setUser(store: StoreKind, gameId: string, layer: UserLayerInput | null, options?: { allowDowngrade?: boolean }) {
    const job = await locate(store, gameId);
    if (!job) throw new LaunchProfileError('not-found', NOT_FOUND);
    if (busy(job)) throw new LaunchProfileError('busy', BUSY);
    let stored: Omit<ProfileLayer, 'source'> | null = null;
    if (layer !== null) {
      // The confirmation is the service's to set, never the renderer's.
      const { confirmedDowngrade: _ignored, ...input } = layer as UserLayerInput & { confirmedDowngrade?: unknown };
      const errors = validateLayer({ ...input, source: { kind: 'user' } });
      if (errors.length > 0) throw new LaunchProfileError('invalid', 'Some launch settings are not valid.', errors);
      stored = input;
      if (input.runner !== undefined) {
        const target = meta(input.runner);
        if (job.selection?.layout === 'legacy') throw new LaunchProfileError('invalid', 'Some launch settings are not valid.', [{ field: 'runner', message: LEGACY_RUNNER_TEXT }]);
        if (!target || !runnerKnown(input.runner) || !canChooseRunner(job) || d.registry.byReleaseId(input.runner)?.adapterId !== 'umu')
          throw new LaunchProfileError('invalid', 'Some launch settings are not valid.', [{ field: 'runner', message: UNKNOWN_RUNNER }]);
        const { profile } = await d.store.peek(job.id);
        if (isDowngrade(job, profile, target) && options?.allowDowngrade !== true)
          throw new LaunchProfileError('downgrade', new RunnerDowngradeError(table.find(entry => entry.order === reference(job, profile))?.label ?? 'A newer Proton build').message);
        if (options?.allowDowngrade === true) stored = { ...input, confirmedDowngrade: true };
      }
    }
    await d.store.setUserLayer(job.id, stored);
    pending.delete(job.id);
    const { profile } = await d.store.get(job.id);
    return buildView(job, profile);
  }

  async function reconcileRunner(job: InstallJob, profile: LaunchProfile, effective: EffectiveProfile): Promise<InstallJob> {
    const desired = effective.runner;
    if (!desired || desired.value === currentRelease(job)) return job;
    if (!runnerKnown(desired.value) || !canChooseRunner(job) || d.registry.byReleaseId(desired.value)?.adapterId !== 'umu') {
      notify(job.id, 'runner-unavailable');
      return job;
    }
    const user = profile.layers.find(layer => layer.source.kind === 'user');
    // Only a runner the user chose AND confirmed at save time may go backwards; recipes never downgrade.
    const allowDowngrade = desired.source.kind === 'user' && user?.confirmedDowngrade === true;
    let switched: { job: InstallJob; preparedOrder: number };
    try {
      switched = await d.switchRunner(job, desired.value, { allowDowngrade, lastRunOrder: profile.lastRunBy?.order, prefixTouchedOrder: profile.prefixTouchedOrder });
    } catch (error) {
      notify(job.id, error instanceof RunnerDowngradeError ? 'runner-downgrade-blocked' : 'runner-unavailable');
      return job;
    }
    // The switch ran the target Proton over the prefix: remember how new it was (the downgrade reference only rises).
    await d.store.recordPrefixTouched(job.id, switched.preparedOrder).catch(() => undefined);
    return switched.job;
  }

  async function effectiveForLaunch(job: InstallJob) {
    const live = d.refresh(job) ?? job;
    pending.delete(live.id);
    let profile: LaunchProfile | null;
    try { profile = (await d.store.peek(live.id)).profile; }
    catch (error) { notify(live.id, 'profile-unavailable'); throw error; }
    if (!profile || profile.layers.length === 0) return undefined;
    const wanted = effectiveProfile(profile, id => capabilities(id ?? currentRelease(live)));
    const ran = await reconcileRunner(live, profile, wanted);
    const actual = currentRelease(ran);
    if (wanted.runner && wanted.runner.value !== actual) {
      // The launch runs on the current build: judge toggles against it and keep the hash honest.
      const effective = effectiveProfile(profile, () => capabilities(actual));
      effective.runner = null;
      return effective;
    }
    return effectiveProfile(profile, id => capabilities(id ?? actual));
  }

  async function recordRun(job: InstallJob) {
    const live = d.refresh(job) ?? job;
    const releaseId = currentRelease(live);
    if (!releaseId) return;
    await d.store.recordRun(live.id, { runner: releaseId, order: meta(releaseId)?.order ?? 0 });
  }

  return { view, setUser, effectiveForLaunch, recordRun };
}
