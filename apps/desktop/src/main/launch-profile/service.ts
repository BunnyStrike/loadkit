import { COMMUNITY_FIXES, effectiveProfile, TOGGLES, validateLayer, type EffectiveProfile, type LaunchProfile, type LayerError, type ProfileLayer } from '../../shared/launch-profile';
import type { LaunchProfileStore as StoreKind, LaunchProfileView, UserLayerInput } from '../../shared/launch-profile-api';
import type { InstallJob } from '../game-install/journal';
import type { RunnerRegistry } from '../runtime/registry';
import { RUNNER_METADATA, type RunnerMetadata } from '../runtime/runner-metadata';
import { RunnerDowngradeError } from '../runtime/service';
import type { LaunchProfileStore } from './store';
import { LaunchBlockedError } from './launch-blocked';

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
  view(store: StoreKind, gameId: string, installDir?: string): Promise<LaunchProfileView | null>;
  setUser(store: StoreKind, gameId: string, layer: UserLayerInput | null, options?: { allowDowngrade?: boolean }, installDir?: string): Promise<LaunchProfileView>;
  /** Heals any interrupted switch, reconciles the runner under the installation lease, then returns the effective profile
   * (undefined when there are no layers). Rejects when the profile cannot be read: the caller launches without a profile.
   * Throws LaunchBlockedError (a fixed player-facing message) when a Proton build switch the player asked for did not happen:
   * the launch must not start. */
  effectiveForLaunch(job: InstallJob, signal?: AbortSignal): Promise<EffectiveProfile | undefined>;
  /** Fixed sentences about what the last `effectiveForLaunch` did (build fallback, reset settings file); handed out once. */
  takeLaunchNotice(jobId: string): string | undefined;
  recordRun(job: InstallJob): Promise<void>;
}
const IN_USE = /in use/i;
/** Fixed launch wording (spec section 9). Labels come from application-owned metadata, never from errors. */
const prepareFailed = (label: string) => `Couldn't prepare ${label}. Check your connection and try again, or pick another Proton build in Launch settings.`;
const SWITCH_BUSY = "The Proton build can't change while the game is running.";
const SWITCH_CANCELLED = 'Switching Proton builds was cancelled.';
const RESET_NOTICE = 'Your launch settings file was damaged and has been reset.';

export interface LaunchProfileServiceDependencies {
  store: Pick<LaunchProfileStore, 'get' | 'peek' | 'setUserLayer' | 'recordRun' | 'recordPrefixTouched' | 'recordSwitch'>;
  registry: Pick<RunnerRegistry, 'byReleaseId' | 'defaultFor'>;
  metadata?: readonly RunnerMetadata[];
  /** The installation behind a store/game id for the signed-in owner, in any non-canceled state. */
  findJob(store: StoreKind, gameId: string, installDir?: string): Promise<InstallJob | undefined>;
  /** The journal's current copy of a job (a runner switch changes it). */
  refresh(job: InstallJob): InstallJob | undefined;
  isLaunched(jobId: string): boolean;
  /** Must be backed by switchInstallationRunner. */
  switchRunner(job: InstallJob, releaseId: string, options: SwitchOptions, signal?: AbortSignal): Promise<{ job: InstallJob; preparedOrder: number }>;
  /** What the installed Proton build knows about the game. Must be backed by the runner service's communityFix. */
  communityFix?(job: InstallJob): Promise<{ hasFix: boolean } | undefined>;
  /** Heals an interrupted earlier runner switch under the installation lease (no-op when consistent). Must be backed by
   *  reconcileInstallationRunner. Best effort: a failure never stops a launch. */
  reconcile?(job: InstallJob): Promise<void>;
}

const GAME_ID = { gog: /^\d+$/, epic: /^[A-Za-z0-9][A-Za-z0-9_.-]*$/ } as const;

export function createLaunchProfileService(d: LaunchProfileServiceDependencies): LaunchProfileService {
  const table = d.metadata ?? RUNNER_METADATA;
  const meta = (releaseId: string) => table.find(entry => entry.releaseId === releaseId);
  const capabilities = (releaseId: string | null | undefined): readonly string[] => (releaseId ? meta(releaseId)?.capabilities : undefined) ?? [];
  const pending = new Map<string, Notice[]>();
  /** Launch-hint sentences waiting to ride the launch result (one owner: this service; taken once by the launch path). */
  const launchNotices = new Map<string, string[]>();
  const addLaunchNotice = (id: string, text: string) => { launchNotices.set(id, [...(launchNotices.get(id) ?? []), text]); };
  /** Installations whose reset-settings notice the launch already mentioned this session (the panel still shows its own via `get`). */
  const resetMentioned = new Set<string>();
  const notify = (id: string, notice: Notice) => { pending.set(id, [...(pending.get(id) ?? []).filter(n => n !== notice), notice]); };

  const currentRelease = (job: InstallJob) => job.selection?.releaseId;
  /** A runner can be chosen only on a ready managed umu installation. */
  const canChooseRunner = (job: InstallJob) => job.state === 'ready' && !!job.launch && job.launch.kind === 'umu'
    && !job.recovery && job.selection?.layout === 'managed';
  const reference = (job: InstallJob, profile: LaunchProfile | null) => Math.max(
    profile?.lastRunBy?.order ?? 0, profile?.prefixTouchedOrder ?? 0, meta(currentRelease(job) ?? '')?.order ?? 0);
  const isDowngrade = (job: InstallJob, profile: LaunchProfile | null, target: RunnerMetadata) =>
    target.releaseId !== currentRelease(job) && target.order < reference(job, profile);
  /** The build a new installation of this kind gets: where a runner choice falls back to when no layer names one. */
  const defaultRunner = (job: InstallJob): string | undefined => {
    const release = d.registry.byReleaseId(currentRelease(job) ?? '');
    const found = release && d.registry.defaultFor(release.host, release.content)?.releaseId;
    return found && runnerKnown(found) ? found : undefined;
  };
  /** A user layer that exists only to remember a confirmed downgrade (reset to the default build). */
  const loneConfirmation = (layer: ProfileLayer | undefined) => !!layer && layer.confirmedDowngrade === true
    && Object.keys(layer).every(key => key === 'source' || key === 'confirmedDowngrade');
  const runnerKnown = (releaseId: string) => !!d.registry.byReleaseId(releaseId) && !!meta(releaseId);

  async function locate(store: StoreKind, gameId: string, installDir?: string) {
    if (store !== 'gog' && store !== 'epic') return undefined;
    if (typeof gameId !== 'string' || !GAME_ID[store].test(gameId)) return undefined;
    return d.findJob(store, gameId, installDir);
  }
  const busy = (job: InstallJob) => job.state !== 'ready' || !!job.recovery || d.isLaunched(job.id);

  const sourceLabel = (source: { kind: string; title?: string } | undefined) =>
    !source || source.kind === 'default' ? 'Default' : source.kind === 'user' ? 'You' : source.title ?? 'A recipe';

  async function buildView(job: InstallJob, profile: LaunchProfile | null, storeNotice?: Notice): Promise<LaunchProfileView> {
    const effective = effectiveProfile(profile, id => capabilities(id ?? currentRelease(job)));
    const user = profile?.layers.find(layer => layer.source.kind === 'user');
    let userLayer: LaunchProfileView['userLayer'] = null;
    if (user && !loneConfirmation(user)) { const { source: _source, ...rest } = user; userLayer = rest; }
    const chooser = canChooseRunner(job);
    const runners = chooser ? table.filter(entry => d.registry.byReleaseId(entry.releaseId)?.adapterId === 'umu').map(entry => {
      const downloadBytes = d.registry.byReleaseId(entry.releaseId)?.components.find(c => c.id === 'proton')?.download.size;
      return {
        id: entry.releaseId, label: entry.label, capabilities: [...entry.capabilities], interim: !!entry.interim,
        current: entry.releaseId === currentRelease(job), downgrade: isDowngrade(job, profile, entry),
        ...(downloadBytes ? { downloadBytes } : {}),
      };
    }) : [];
    // The build the next Play switches to: what is in force (user, recipe, or the default after the user's choice was
    // removed) when it is not the installed one. Mirrors reconcileRunner's choice, without switching anything.
    let wanted: string | undefined = effective.runner?.value;
    if (!wanted && profile?.lastSwitchBy === 'user' && chooser) wanted = defaultRunner(job);
    const pendingRunner = chooser && wanted && wanted !== currentRelease(job) && runnerKnown(wanted)
      && d.registry.byReleaseId(wanted)?.adapterId === 'umu' ? wanted : undefined;
    const runnerId = effective.runner?.value ?? currentRelease(job);
    // The next Play uses the pending build, which may not be downloaded yet: offer the choice without claiming what it knows.
    const fix: LaunchProfileView['communityFix'] = pendingRunner ? {} : await d.communityFix?.(job).catch(() => undefined);
    const toggles = TOGGLES.filter(def => def.id !== COMMUNITY_FIXES || fix).map(def => {
      const found = effective.toggles[def.id];
      return { id: def.id, label: def.label, supported: !def.requires || capabilities(runnerId).includes(def.requires),
        on: found ? found.value && found.supported : def.defaultOn === true, source: sourceLabel(found?.source) };
    });
    const queued = [...(pending.get(job.id) ?? []), ...(storeNotice ? [storeNotice] : [])];
    const [notice, ...rest] = queued;
    if (rest.length > 0) pending.set(job.id, rest); else pending.delete(job.id);
    return { installationId: job.id, effective, userLayer, runners, ...(pendingRunner ? { pendingRunner } : {}),
      ...(job.selection?.layout === 'legacy' ? { runnerPickerDisabled: LEGACY_RUNNER_TEXT } : {}),
      toggles, ...(fix ? { communityFix: fix.hasFix === undefined ? {} : { hasFix: fix.hasFix } } : {}), ...(notice ? { notice } : {}), editable: !busy(job) };
  }

  async function view(store: StoreKind, gameId: string, installDir?: string) {
    const job = await locate(store, gameId, installDir);
    if (!job) return null;
    const { profile, notice } = await d.store.get(job.id);
    return buildView(job, profile, notice);
  }

  async function setUser(store: StoreKind, gameId: string, layer: UserLayerInput | null, options?: { allowDowngrade?: boolean }, installDir?: string) {
    const job = await locate(store, gameId, installDir);
    if (!job) throw new LaunchProfileError('not-found', NOT_FOUND);
    if (busy(job)) throw new LaunchProfileError('busy', BUSY);
    let stored: Omit<ProfileLayer, 'source'> | null = null;
    const { profile: before } = await d.store.peek(job.id);
    const existing = before?.layers.find(layer => layer.source.kind === 'user');
    let input: Omit<ProfileLayer, 'source'> | null = null;
    if (layer !== null) {
      // The confirmation is the service's to set, never the renderer's.
      const { confirmedDowngrade: _ignored, ...rest } = layer as UserLayerInput & { confirmedDowngrade?: unknown };
      const errors = validateLayer({ ...rest, source: { kind: 'user' } });
      if (errors.length > 0) throw new LaunchProfileError('invalid', 'Some launch settings are not valid.', errors);
      input = rest;
      if (rest.runner !== undefined) {
        if (job.selection?.layout === 'legacy') throw new LaunchProfileError('invalid', 'Some launch settings are not valid.', [{ field: 'runner', message: LEGACY_RUNNER_TEXT }]);
        if (!meta(rest.runner) || !runnerKnown(rest.runner) || !canChooseRunner(job) || d.registry.byReleaseId(rest.runner)?.adapterId !== 'umu')
          throw new LaunchProfileError('invalid', 'Some launch settings are not valid.', [{ field: 'runner', message: UNKNOWN_RUNNER }]);
      }
    }
    stored = input;
    // The build this save leaves in charge: the user's own choice, else (no recipe names one) the default build.
    const recipeRunner = [...(before?.layers ?? [])].reverse().find(l => l.source.kind === 'recipe' && l.runner !== undefined)?.runner;
    // A save that does not change the runner never asks for (or records) a downgrade confirmation. The default build comes
    // back only when the user's own runner choice is removed; a recipe's runner that disappears leaves the install where it is.
    // "Pending" = the user's switch is still in force and nothing names a runner any more, so the next launch falls back.
    // That stays true across later saves until the fallback switch succeeds, whatever the stored user layer looks like.
    const fallback = canChooseRunner(job) ? defaultRunner(job) : undefined;
    const fallbackPending = input?.runner === undefined && before?.lastSwitchBy === 'user' && recipeRunner === undefined
      && fallback !== undefined && fallback !== currentRelease(job);
    const after = input?.runner ?? (fallbackPending ? fallback : undefined);
    const target = after ? meta(after) : undefined;
    if (target && isDowngrade(job, before, target)) {
      // A confirmation carries for the same runner, or for a pending fallback when it was given to the reset itself (a lone layer).
      const carried = existing?.confirmedDowngrade === true
        && (existing.runner !== undefined ? existing.runner === input?.runner : fallbackPending);
      if (options?.allowDowngrade !== true && !carried)
        throw new LaunchProfileError('downgrade', new RunnerDowngradeError(table.find(entry => entry.order === reference(job, before))?.label ?? 'A newer Proton build').message);
      stored = { ...(input ?? {}), confirmedDowngrade: true };
    }
    await d.store.setUserLayer(job.id, stored);
    pending.delete(job.id);
    const { profile } = await d.store.peek(job.id);
    return buildView(job, profile);
  }

  async function reconcileRunner(job: InstallJob, profile: LaunchProfile, effective: EffectiveProfile, signal?: AbortSignal): Promise<InstallJob> {
    const user = profile.layers.find(layer => layer.source.kind === 'user');
    let desired: { value: string; source: { kind: string } } | null = effective.runner;
    // The user's own runner choice was removed: back to the default build. (A reverted recipe's runner leaves the install as is.)
    if (!desired && profile.lastSwitchBy === 'user' && canChooseRunner(job)) {
      const fallback = defaultRunner(job);
      if (fallback) desired = { value: fallback, source: { kind: 'default' } };
    }
    if (!desired || desired.value === currentRelease(job)) return job;
    const currentLabel = meta(currentRelease(job) ?? '')?.label;
    if (!runnerKnown(desired.value) || !canChooseRunner(job) || d.registry.byReleaseId(desired.value)?.adapterId !== 'umu') {
      // The chosen build no longer exists: the only case that falls back to the current build and still launches.
      notify(job.id, 'runner-unavailable');
      const chosen = meta(desired.value)?.label;
      addLaunchNotice(job.id, chosen && currentLabel ? `${chosen} isn't available; using ${currentLabel}.`
        : currentLabel ? `The chosen Proton build isn't available; using ${currentLabel}.` : "The chosen Proton build isn't available.");
      return job;
    }
    const label = meta(desired.value)?.label ?? 'the chosen Proton build';
    // Only a user-chosen runner (or the default after a confirmed reset) may go backwards; recipes never downgrade.
    const allowDowngrade = (desired.source.kind === 'user' || desired.source.kind === 'default') && user?.confirmedDowngrade === true;
    let switched: { job: InstallJob; preparedOrder: number };
    try {
      switched = await d.switchRunner(job, desired.value, { allowDowngrade, lastRunOrder: profile.lastRunBy?.order, prefixTouchedOrder: profile.prefixTouchedOrder }, signal);
    } catch (error) {
      // A build the player asked for that could not be put in place fails the launch (nothing is spawned, nothing changes):
      // quietly launching on another build would drop the options that need the chosen one.
      if (signal?.aborted) { notify(job.id, 'runner-switch-cancelled'); throw new LaunchBlockedError(SWITCH_CANCELLED); }
      if (error instanceof RunnerDowngradeError) {
        // Nothing was changed and the current (newer) build is safe for the saves: launch on it and say so.
        notify(job.id, 'runner-downgrade-blocked');
        addLaunchNotice(job.id, `Kept ${currentLabel ?? 'the current Proton build'}: ${label} is older than a build this game already used.`);
        return job;
      }
      if (error instanceof Error && IN_USE.test(error.message)) { notify(job.id, 'runner-busy'); throw new LaunchBlockedError(SWITCH_BUSY); }
      notify(job.id, 'runner-unavailable');
      throw new LaunchBlockedError(prepareFailed(label));
    }
    // The switch ran the target Proton over the prefix: remember how new it was (the downgrade reference only rises).
    await d.store.recordPrefixTouched(job.id, switched.preparedOrder).catch(() => undefined);
    if (desired.source.kind === 'default') {
      await d.store.recordSwitch(job.id, null).catch(() => undefined);
      // The confirmation was for this fallback only: drop it (and the whole layer when nothing else is in it).
      if (user?.confirmedDowngrade === true) {
        const { source: _source, confirmedDowngrade: _confirmed, ...rest } = user;
        await d.store.setUserLayer(job.id, loneConfirmation(user) ? null : rest).catch(() => undefined);
      }
    } else await d.store.recordSwitch(job.id, desired.source.kind === 'user' ? 'user' : 'recipe').catch(() => undefined);
    return switched.job;
  }

  async function effectiveForLaunch(job: InstallJob, signal?: AbortSignal) {
    let live = d.refresh(job) ?? job;
    pending.delete(live.id);
    launchNotices.delete(live.id);
    // Always heal an interrupted switch first (not only when one is wanted): a player who cleared their choice after a crash
    // must not stay stranded on mismatched markers. Under the installation lease; a failure never stops the launch.
    if (d.reconcile && canChooseRunner(live)) {
      await d.reconcile(live).catch(() => undefined);
      live = d.refresh(live) ?? live;
    }
    let profile: LaunchProfile | null;
    try {
      // `peek`, not `get`: the panel is the one consumer of the corrupt-reset notice. The launch mentions it at most once per
      // session per installation (resetMentioned) without consuming it, so the panel still shows its own line.
      const read = await d.store.peek(live.id);
      profile = read.profile;
      if (read.notice === 'corrupt-reset' && !resetMentioned.has(live.id)) { resetMentioned.add(live.id); addLaunchNotice(live.id, RESET_NOTICE); }
    }
    catch (error) { notify(live.id, 'profile-unavailable'); throw error; }
    if (!profile) return undefined;
    const wanted = effectiveProfile(profile, id => capabilities(id ?? currentRelease(live)));
    const ran = await reconcileRunner(live, profile, wanted, signal);
    // The hidden lone confirmation is bookkeeping, not a layer.
    if (profile.layers.every(loneConfirmation)) return undefined;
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

  function takeLaunchNotice(jobId: string) {
    const found = launchNotices.get(jobId);
    launchNotices.delete(jobId);
    return found?.join(' ');
  }

  return { view, setUser, effectiveForLaunch, takeLaunchNotice, recordRun };
}
