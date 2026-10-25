import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { MOD_ID_PATTERN } from '@rig/catalog/mods-format';
import type {
  ModAbout,
  InstalledMod,
  ModDevice,
  ModId,
  ModLibraryMod,
  ModPreview,
  ModPrepareFailure,
  ModRelease,
  ModSetup,
  ModSource,
  ModsMainApi,
  ModsCatalogStatus,
  ModView,
  ModCatalogState,
  SteamChangeResult,
  SteamTileResult,
} from '../../shared/mods';
import { CATALOG_UNAVAILABLE_COPY, STEAM_CHANGE_COPY, modAbout } from '../../shared/mods';
import { ModLedger, type ModIntent, type ModState } from '../apply/mod-ledger';
import { mutableMatcher } from '../apply/mod-plan';
import { prepareModTransaction, commitModTransaction, foreignFiles, recoverModTransaction } from '../apply/mod-transaction';
import { checkedTarget, revalidateInstallation, type ModInstallation } from './installation';
import { digest, regularBytes } from '../apply/mod-files';
import { SteamNotFoundError } from './discovery';
import { type StagedMod } from './import';
import { DOWNLOAD_REFUSAL, ModDownloadError } from './download';
import { releaseFromReceipt } from './receipt-release';
import type { ModRouteStatus } from './launch';
import { createModLease, type Activity } from './activity';
const WITHDRAWN = 'No longer in the catalog. You can still play or remove it.';
/** How mods meet the account: the library they join and the devices that report them (library-sync.ts). Background work, so none of it can fail a mod change. */
export interface ModLibraryLink {
  /** A mod was installed here: it joins the account's library. Removing a mod from a device never takes it out again. */
  added(modId: ModId): void;
  /** What this device has installed changed (install, update, remove, recovery). */
  deviceChanged(): void;
  mods(): Promise<ModId[]>;
  devices(): Promise<ModDevice[]>;
  /** The person added the mod to the library, or took it out (never called by installing or removing a mod). */
  setInLibrary(modId: ModId, on: boolean): Promise<void>;
}
export interface ModServiceDependencies {
  storage: string;
  /** The signed mods catalog. Anything not listed here can only be played or removed, from its receipt. */
  catalog: {
    current(): Promise<ModRelease[]>;
    status(): Promise<ModsCatalogStatus>;
    reset(): Promise<void>;
    refresh?(): Promise<void>;
  };
  /** Mod artwork the renderer may draw: main-verified copies only (mods/art-cache.ts). Absent: no artwork, and pages draw the base game's. */
  art?: { urls(release: ModRelease): ModAbout['artwork']; ensure(releases: ModRelease[]): void };
  scan(): Promise<ModInstallation[]>;
  pickArchive(release: ModRelease): Promise<StagedMod | null>;
  /** Fetch the release from its publisher and stage it; absent where downloading is not offered. */
  downloadArchive?(release: ModRelease): Promise<StagedMod>;
  cancelDownload?(): void;
  route(install: ModInstallation, release: ModRelease): Promise<ModRouteStatus>;
  activity(install: ModInstallation): Promise<Activity>;
  /** A plain process scan, without the remembered launch handoff that `activity` also considers. */
  processActivity?(install: ModInstallation): Promise<Activity>;
  launch(
    install: ModInstallation,
    route: Extract<ModRouteStatus, { supported: true }>,
    release: ModRelease,
  ): Promise<{ ok: boolean; reason?: string; notStarted?: boolean }>;
  otherOwned(install: ModInstallation): Promise<ReadonlySet<string>>;
  openSource(url: string): Promise<void>;
  chooseSteamRoot(): Promise<boolean>;
  /** Outstanding Steam settings for a route that is not ready yet; undefined where none apply. */
  setup?(install: ModInstallation, release: ModRelease): Promise<ModSetup | undefined>;
  /** Make those settings itself; refuses unless that is safe (ModSetup.canConfigure). `restarting`: Steam is being restarted to do
   *  it. With Steam running and no `allowRestart` it does nothing and says `needsRestart`. */
  configureSteam?(install: ModInstallation, release: ModRelease, allowRestart: boolean): Promise<{ restarting: boolean; needsRestart?: boolean } | void>;
  /** Removing the last mod has a Steam setting of ours to put back (it is still what Loadkit set). Only used to word a failure; absent means "assume so". */
  restoresSteamSetting?(install: ModInstallation): Promise<boolean>;
  /** Removing the last mod would restart Steam right now (Steam is running and has a setting of ours to put back). Checked in main at call time. */
  restoreWouldRestartSteam?(install: ModInstallation): Promise<boolean>;
  /** After the last mod on this installation is removed: put back the Steam settings Loadkit changed for it, and take the removed
   *  mod's tile out in the same batch (one Steam restart). Failures become a notice. */
  afterLastModRemoved?(install: ModInstallation, allowRestart: boolean, removedModId: ModId): Promise<{ restarting: boolean; needsRestart?: boolean } | void>;
  /** The mods' own Steam tiles (SteamOS only). */
  steamTiles?: {
    /** The mods that have a tile. Empty where none can be read. */
    present(): Promise<ReadonlySet<ModId>>;
    add(release: ModRelease, allowRestart: boolean): Promise<SteamTileResult>;
    remove(modId: ModId, allowRestart: boolean): Promise<SteamTileResult>;
    /** Taking this mod's tile out would restart Steam right now (it runs, and a restart can work). Checked in main at call time. */
    removalRestartsSteam(modId: ModId): Promise<boolean>;
  };
  /** The outcome of a Steam change that finished while Loadkit restarted, until it has been shown once. */
  steamChange?: { result(): Promise<SteamChangeResult | null>; dismiss(): Promise<void> };
  library?: ModLibraryLink;
  now?(): number;
  markLaunch?(install: ModInstallation): Promise<string>;
  /** Just before the mod starts (e.g. remember the base game's display mode). */
  beforeLaunch?(
    install: ModInstallation,
    route: Extract<ModRouteStatus, { supported: true }>,
    release: ModRelease,
  ): Promise<void>;
  /** When the game is known to be closed (e.g. put that display mode back). Failures are ignored. */
  afterExit?(install: ModInstallation): Promise<void>;
  cancelLaunch?(install: ModInstallation, attempt: string): Promise<void>;
}
export function createModService(d: ModServiceDependencies): ModsMainApi & {
  /** The mods installed on this device with their receipts' releases, for the device report. */
  installedMods(): Promise<InstalledMod[]>;
  withGameMutation<T>(operation: () => Promise<T>): Promise<T>;
  withBaseLaunch<T>(install: ModInstallation, operation: () => Promise<T>): Promise<T>;
  /** The mods that get a tile in Games: in the library or installed on this device. Rejects when what is installed cannot be read. */
  libraryEntries(): Promise<ModLibraryMod[]>;
} {
  const now = d.now ?? Date.now,
    lease = createModLease(d.activity);
  const pending = new Map<
    string,
    { install: ModInstallation; modId: ModId; release: ModRelease; intent: ModIntent; expires: number }
  >();
  const ledger = (i: ModInstallation, modId: ModId) => new ModLedger(d.storage, i.id, modId);
  /** Syncing with the account is background work: whatever it does, the mod change that triggered it stands. */
  const readableId = (modId: string) => modId.split('-').map((word) => word.charAt(0).toUpperCase() + word.slice(1)).join(' ');
  async function changeLibrary(modId: ModId, on: boolean): Promise<void> {
    if (!d.library) throw new Error('Your library is not available here.');
    await d.library.setInLibrary(modId, on);
  }
  const tell = (notify: () => void) => {
    try {
      notify();
    } catch (e) {
      console.warn(`[loadkit] mod library sync failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  };
  /** The catalog's releases, and whether the catalog could be read at all. Empty or failing closed is "unavailable", not "every mod was
   *  withdrawn": nothing is known about a mod then. Starts fetching artwork in the background; never waits for it. */
  async function readCatalog(): Promise<{ releases: ModRelease[]; unavailable: boolean }> {
    let releases: ModRelease[] = [];
    let unavailable = false;
    try {
      [releases, unavailable] = await Promise.all([d.catalog.current(), d.catalog.status().then((s) => s.failing)]);
    } catch (e) {
      console.warn(`[loadkit] mods catalog could not be read: ${e instanceof Error ? e.message : String(e)}`);
      releases = [];
      unavailable = true;
    }
    if (releases.length === 0) unavailable = true;
    d.art?.ensure(releases);
    return { releases: unavailable ? [] : releases, unavailable };
  }
  const catalogReleases = async () => (await readCatalog()).releases;
  const aboutOf = (release: ModRelease) => modAbout(release, d.art?.urls(release));
  /** A mod's history is only read where a ledger folder exists, so asking about a mod never creates one. */
  async function history(i: ModInstallation, modId: ModId, known?: ReadonlySet<string>): Promise<ModState> {
    const ids = known ?? new Set(await ModLedger.modIds(d.storage, i.id));
    return ids.has(modId) ? ledger(i, modId).read() : { receipt: null, intent: null };
  }
  /** What an installed copy's receipt says the release is, for a mod the catalog does not list (or at all). On `only`, that installation
   *  alone and a failure to read it is an error; otherwise every installation, skipping any that cannot be read. */
  async function receiptRelease(modId: ModId, only?: ModInstallation): Promise<ModRelease | undefined> {
    for (const i of only ? [only] : await d.scan().catch(() => [] as ModInstallation[])) {
      const state = only ? await history(i, modId) : await history(i, modId).catch(() => null);
      const receipt = state?.receipt ?? state?.intent?.prior ?? state?.intent?.next;
      if (receipt) return releaseFromReceipt(receipt);
    }
    return undefined;
  }
  /** The release for a mod by id alone: the catalog's, or what an installed copy's receipt says. */
  async function anyRelease(modId: ModId): Promise<ModRelease> {
    const release = (await catalogReleases()).find((r) => r.modId === modId) ?? (await receiptRelease(modId));
    if (!release) throw new Error('Unknown mod');
    return release;
  }
  /** The release to act on: the catalog's, or for an installed mod that has left it, what its receipt says. */
  async function releaseFor(i: ModInstallation, modId: ModId): Promise<{ release: ModRelease; listed: boolean }> {
    const listed = (await catalogReleases()).find((r) => r.modId === modId);
    if (listed) return { release: listed, listed: true };
    const release = await receiptRelease(modId, i);
    if (!release) throw new Error('Unknown mod');
    return { release, listed: false };
  }
  /** Which mods have a Steam tile now; none when tiles are not offered or cannot be read. */
  const tileIds = async (): Promise<ReadonlySet<ModId>> => (await d.steamTiles?.present().catch(() => undefined)) ?? new Set<ModId>();
  async function resolve(id: string) {
    const i = (await d.scan()).find((i) => i.id === id);
    if (!i) throw new Error('This Half-Life installation is no longer available');
    await revalidateInstallation(i);
    return i;
  }
  async function idle(i: ModInstallation) {
    if ((await d.activity(i)) !== 'idle')
      throw new Error('Close Half-Life before changing its mods; its running state must be available.');
  }
  function purge() {
    for (const [token, p] of pending) if (p.expires <= now()) pending.delete(token);
  }
  /** Every installed file must still be the one Loadkit wrote, except the ones the game itself rewrites. */
  async function inspectFiles(i: ModInstallation, release: ModRelease, given?: ModState) {
    const state = given ?? (await ledger(i, release.modId).read());
    if (state.intent) throw new Error('An interrupted mod operation needs recovery');
    const receipt = state.receipt;
    if (receipt) {
      // The installed receipt decides, the same as remove does: a newer catalog release must not change what counts as the game's own files here.
      const mutable = mutableMatcher(receipt.folder, receipt.snapshot?.mutablePaths ?? []);
      for (const f of receipt.files) {
        if (mutable(f.path)) continue;
        let bytes: Buffer;
        try {
          bytes = await regularBytes(await checkedTarget(i, f.path));
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code === 'ENOENT') throw new Error(`Owned file missing: ${f.path}`);
          throw e;
        }
        if (bytes.length !== f.installed.size || digest(bytes) !== f.installed.sha256)
          throw new Error(`Owned file changed: ${f.path}`);
      }
    }
    return state;
  }
  async function describe(
    i: ModInstallation,
    release: ModRelease,
    catalogState: ModCatalogState,
    known: ReadonlySet<string>,
    given?: ModState,
  ): Promise<ModView> {
    const view: ModView = {
      installationId: i.id,
      modId: release.modId,
      title: release.title,
      ...(release.input ? { input: release.input } : {}),
      ...(release.display ? { display: release.display } : {}),
      location: i.canonicalRoot,
      status: 'absent',
      canImport: false,
      canLaunch: false,
      canRemove: false,
      canRecover: false,
      inSteam: false,
      catalogState,
      ...(aboutOf(release) ? { about: aboutOf(release) } : {}),
    };
    try {
      const state = given ?? (await history(i, release.modId, known));
      if (state.intent)
        return {
          ...view,
          status: 'recovery-needed' as const,
          reason: 'An interrupted change needs to be restored.',
          canRecover: true,
        };
      const route = await d.route(i, release);
      const setup = route.supported ? undefined : await d.setup?.(i, release).catch(() => undefined);
      if (setup && !setup.steps.every((step) => step.done)) view.setup = setup;
      if (state.receipt) {
        await inspectFiles(i, release, state);
        const listed = catalogState === 'listed';
        const gone = catalogState === 'unavailable' ? `${CATALOG_UNAVAILABLE_COPY} You can still play or remove it.` : WITHDRAWN;
        const current = state.receipt.releaseId === release.releaseId;
        const playable = route.supported && current;
        return {
          ...view,
          status: 'installed' as const,
          canImport: listed && route.supported,
          canDownload: listed && route.supported && !!d.downloadArchive,
          canRemove: true,
          canLaunch: playable,
          // Shown with Play only; it never decides whether Play is offered.
          ...(route.supported && current ? { tested: route.tested.tested ? { tested: true } : { tested: false, differs: route.tested.differs } } : {}),
          reason: !listed
            ? route.supported
              ? gone
              : `${gone} ${route.reason}`
            : !route.supported
              ? route.reason
              : current
                ? undefined
                : `A newer version of ${release.title} is available. Update it before playing.`,
        };
      }
      // A folder holding only what a removed copy of this mod left for the game (config, saves) is free to install over.
      if ((await foreignFiles(i, release.root, release.mutablePaths))?.length)
        return {
          ...view,
          status: 'external' as const,
          reason: `An existing ${release.root} folder is not managed by Loadkit. Move it aside before importing.`,
        };
      return {
        ...view,
        status: route.supported ? ('absent' as const) : ('unsupported' as const),
        canImport: route.supported,
        canDownload: route.supported && !!d.downloadArchive,
        reason: route.supported ? undefined : route.reason,
      };
    } catch (e) {
      return {
        ...view,
        status: 'recovery-needed' as const,
        reason: e instanceof Error ? e.message : 'Mod information is unavailable',
      };
    }
  }
  /** Mods with history on this installation, and the first state that stops other Half-Life changes. */
  async function managedState(i: ModInstallation) {
    let managed = false,
      interrupted = false;
    for (const modId of await ModLedger.modIds(d.storage, i.id)) {
      const state = await ledger(i, modId).read();
      if (state.receipt || state.intent) managed = true;
      if (state.intent) interrupted = true;
    }
    return { managed, interrupted };
  }
  /** Removing `modId` would restart a running Steam: its tile has to go, or it was the last mod and Steam's setting has to go back. */
  async function removalRestartsSteam(i: ModInstallation, modId: ModId): Promise<boolean> {
    if (await d.steamTiles?.removalRestartsSteam(modId).catch(() => false)) return true;
    if (!d.restoreWouldRestartSteam) return false;
    for (const other of await ModLedger.modIds(d.storage, i.id)) {
      if (other === modId) continue;
      const state = await ledger(i, other).read();
      if (state.receipt || state.intent) return false;
    }
    return d.restoreWouldRestartSteam(i);
  }
  async function withGame<T>(op: () => Promise<T>, mutation: boolean): Promise<T> {
    const installations = await d.scan();
    if (installations.length !== 1)
      throw new Error('Select a single available Half-Life installation before changing or launching it');
    const i = installations[0];
    return lease(
      i,
      async () => {
        await revalidateInstallation(i);
        const { managed, interrupted } = await managedState(i);
        // Legacy recipe writes are excluded while a managed mod owns this install, avoiding
        // a second journal overwriting files without participating in mod ownership.
        if (mutation && managed)
          throw new Error('Remove or recover your Half-Life mods before applying other Half-Life recipes');
        if (interrupted) throw new Error('Recover the interrupted mod operation before launching Half-Life');
        return op();
      },
      mutation,
    );
  }
  /** Rejects when the installations or a ledger cannot be read: "nothing installed" must never be mistaken for the real answer.
   *  The one exception is a device with no Steam at all, where nothing is installed. */
  async function installedMods(): Promise<InstalledMod[]> {
    const found = new Map<ModId, string>();
    let installations: ModInstallation[];
    try {
      installations = await d.scan();
    } catch (e) {
      if (e instanceof SteamNotFoundError) return [];
      throw e;
    }
    for (const i of installations)
      for (const modId of await ModLedger.modIds(d.storage, i.id)) {
        const releaseId = (await ledger(i, modId).read()).receipt?.releaseId;
        // Only what the account accepts: one odd receipt must not stop the whole report.
        if (releaseId && !found.has(modId) && MOD_ID_PATTERN.test(modId) && /^\S{1,128}$/.test(releaseId)) found.set(modId, releaseId);
      }
    return [...found].sort(([a], [b]) => (a < b ? -1 : 1)).slice(0, 200).map(([modId, releaseId]) => ({ modId, releaseId }));
  }
  return {
    installedMods,
    libraryMods: async () => (await d.library?.mods().catch(() => undefined)) ?? [],
    modDevices: async () => (await d.library?.devices().catch(() => undefined)) ?? [],
    // A library that is not there to change is an error, never a success that changed nothing.
    addToLibrary: async (modId) => changeLibrary(modId, true),
    removeFromLibrary: async (modId) => changeLibrary(modId, false),
    async libraryEntries() {
      const [{ releases, unavailable }, library, installed] = await Promise.all([
        readCatalog(),
        d.library?.mods().catch((e) => {
          console.warn(`[loadkit] the mod library could not be read: ${e instanceof Error ? e.message : String(e)}`);
          return [] as ModId[];
        }) ?? Promise.resolve([] as ModId[]),
        installedMods(),
      ]);
      const here = new Set(installed.map((m) => m.modId));
      const inLibrary = new Set(library);
      const out: ModLibraryMod[] = [];
      for (const modId of new Set([...library, ...here])) {
        const release = releases.find((r) => r.modId === modId);
        const found = release ?? (here.has(modId) ? await receiptRelease(modId).catch(() => undefined) : undefined);
        out.push({
          modId,
          title: found?.title ?? readableId(modId),
          inLibrary: inLibrary.has(modId),
          installed: here.has(modId),
          // A mod missing from a catalog that was read is withdrawn; with no catalog to read, nothing can be said about it.
          catalogState: release ? 'listed' : unavailable ? 'unavailable' : 'withdrawn',
          ...(release && aboutOf(release) ? { about: aboutOf(release) } : {}),
        });
      }
      return out;
    },
    withGameMutation: (op) => withGame(op, true),
    withBaseLaunch: (i, op) =>
      lease(
        i,
        async () => {
          await revalidateInstallation(i);
          if ((await managedState(i)).interrupted)
            throw new Error('Recover the interrupted mod change before launching Half-Life');
          await d.afterExit?.(i).catch(() => undefined);
          await d.markLaunch?.(i);
          return op();
        },
        false,
      ),
    chooseSteamRoot: d.chooseSteamRoot,
    async list(gameKey) {
      if (gameKey !== 'steam:70') return [];
      const [installations, catalog] = await Promise.all([d.scan(), readCatalog()]);
      const { releases } = catalog;
      const missing: ModCatalogState = catalog.unavailable ? 'unavailable' : 'withdrawn';
      const tiles = await tileIds();
      const views = await Promise.all(
        installations.map(async (i) => {
          // Under the lease, so it can't run between a Play's beforeLaunch and the game starting.
          if (d.afterExit && (await d.activity(i).catch(() => 'unknown')) === 'idle')
            await lease(i, () => d.afterExit!(i), false).catch(() => undefined);
          const known = new Set(await ModLedger.modIds(d.storage, i.id).catch(() => [] as string[]));
          const rows = await Promise.all(releases.map((release) => describe(i, release, 'listed', known)));
          // Installed here but no longer in the catalog: still listed, so it can be played and removed.
          for (const modId of [...known].sort()) {
            if (releases.some((r) => r.modId === modId)) continue;
            let state: ModState;
            try {
              state = await ledger(i, modId).read();
            } catch (e) {
              rows.push({
                installationId: i.id,
                modId,
                title: modId,
                location: i.canonicalRoot,
                status: 'recovery-needed',
                reason: e instanceof Error ? e.message : 'Mod information is unavailable',
                canImport: false,
                canLaunch: false,
                canRemove: false,
                canRecover: false,
                inSteam: false,
                catalogState: missing,
              });
              continue;
            }
            const receipt = state.receipt ?? state.intent?.prior ?? state.intent?.next;
            if (receipt) rows.push(await describe(i, releaseFromReceipt(receipt), missing, known, state));
          }
          return rows.map((row) => (tiles.has(row.modId) ? { ...row, inSteam: true } : row));
        }),
      );
      return views.flat();
    },
    async prepare(id, modId, operation, source: ModSource = 'file'): Promise<ModPreview | ModPrepareFailure | null> {
      if (!['install', 'update', 'remove'].includes(operation)) throw new Error('Invalid mod operation');
      if (source !== 'file' && source !== 'download') throw new Error('Invalid mod source');
      purge();
      if (pending.size >= 8) throw new Error('Finish or cancel the existing mod previews first');
      const i = await resolve(id);
      const { release, listed } = await releaseFor(i, modId);
      if (operation !== 'remove' && !listed)
        throw new Error(`${release.title} is no longer in the catalog, so it can't be installed or updated. You can still play or remove it.`);
      let staged: StagedMod | null = null;
      try {
        if (operation !== 'remove') {
          const route = await d.route(i, release);
          if (!route.supported) throw new Error(route.reason);
          if (source === 'download') {
            if (!d.downloadArchive) throw new Error('Downloading this mod is not available here');
            try {
              staged = await d.downloadArchive(release);
            } catch (e) {
              // A file that isn't the signed one, or isn't there, is a refusal to install, not a crash.
              if (e instanceof ModDownloadError && (e.kind === 'changed' || e.kind === 'unavailable'))
                return { ok: false, state: 'conflict', reason: DOWNLOAD_REFUSAL };
              throw e;
            }
          } else staged = await d.pickArchive(release);
          if (!staged) return null;
        }
        return await lease(i, async () => {
          const l = ledger(i, modId),
            state = await l.read();
          if ((operation === 'install') === !!state.receipt)
            throw new Error('The installed mod changed; refresh before continuing');
          const intent = await prepareModTransaction(i, l, staged, await d.otherOwned(i));
          const token = randomUUID();
          pending.set(token, { install: i, modId, release, intent, expires: now() + 10 * 60 * 1000 });
          const preview: ModPreview = {
            token,
            add: 0,
            replace: 0,
            remove: 0,
            requiredBytes: 0,
            paths: [],
            conflicts: [],
          };
          for (const c of intent.changes) {
            preview.paths.push(c.path);
            preview.requiredBytes += c.after?.size ?? 0;
            if (!c.before) preview.add++;
            else if (!c.after) preview.remove++;
            else preview.replace++;
          }
          if (operation === 'remove') {
            if ((await tileIds()).has(modId)) preview.removesSteamTile = true;
            if (await removalRestartsSteam(i, modId).catch(() => false)) preview.restartsSteam = true;
          }
          return preview;
        });
      } finally {
        if (staged) await rm(staged.stagingRoot, { recursive: true, force: true });
      }
    },
    async commit(token, allowRestart = false) {
      purge();
      const p = pending.get(token);
      // Consent is checked here, in main, against Steam as it is now: a stale or hostile caller cannot restart Steam by asking.
      if (p && !p.intent.next && !allowRestart && (await removalRestartsSteam(await resolve(p.install.id), p.modId).catch(() => false)))
        return { ok: false, state: 'conflict' as const, needsRestart: true, reason: STEAM_CHANGE_COPY.confirm };
      pending.delete(token);
      if (!p) throw new Error('This preview expired or was already used. Prepare it again.');
      const i = await resolve(p.install.id);
      try {
        return await lease(i, async () => {
          if (p.intent.next) {
            const route = await d.route(i, p.release);
            if (!route.supported) throw new Error(route.reason);
          }
          if ((await d.otherOwned(i)).size) throw new Error('Other recipe ownership changed; prepare again');
          await commitModTransaction(i, ledger(i, p.modId), p.intent, undefined, () => idle(i));
          if (p.intent.next && !p.intent.prior) tell(() => d.library?.added(p.modId));
          tell(() => d.library?.deviceChanged());
          if (p.intent.next) return { ok: true, state: 'installed' as const };
          const last = !(await managedState(i)).managed;
          if (last && d.afterLastModRemoved) {
            // What goes in the one batch, so a failure can say what is still there.
            const tile = (await tileIds()).has(p.modId);
            const compat = (await d.restoresSteamSetting?.(i).catch(() => true)) ?? true;
            try {
              const restore = await d.afterLastModRemoved(i, allowRestart, p.modId);
              if (restore?.needsRestart) throw new Error('Steam started in the meantime and needs a restart to change it.');
              return { ok: true, state: 'removed' as const, ...(restore?.restarting ? { restarting: true } : {}) };
            } catch (e) {
              const why = e instanceof Error ? e.message : 'Steam could not be changed.';
              const still = compat && tile ? 'Half-Life is still set to use Proton in Steam, and its Steam tile is still there'
                : tile && !compat ? 'Its Steam tile is still there' : 'Half-Life is still set to use Proton in Steam';
              return { ok: true, state: 'removed' as const, notice: `${still}: ${why}` };
            }
          }
          // Another mod stays (or there is no setting to put back): only this mod's tile, if it has one, needs to go.
          if (d.steamTiles && (await tileIds()).has(p.modId)) {
            try {
              const done = await d.steamTiles.remove(p.modId, allowRestart);
              if ('needsRestart' in done) throw new Error('Steam started in the meantime and needs a restart to change it.');
              if (!done.ok) throw new Error(done.reason);
              return { ok: true, state: 'removed' as const, ...(done.restarting ? { restarting: true } : {}) };
            } catch (e) {
              return { ok: true, state: 'removed' as const, notice: `Its Steam tile is still there: ${e instanceof Error ? e.message : 'Steam could not be changed.'}` };
            }
          }
          return { ok: true, state: 'removed' as const };
        });
      } catch (e) {
        return {
          ok: false,
          state: 'recovery-needed' as const,
          reason: e instanceof Error ? e.message : 'The mod operation could not finish',
        };
      }
    },
    async recover(id, modId) {
      const i = await resolve(id);
      await releaseFor(i, modId);
      return lease(i, async () => {
        const l = ledger(i, modId);
        const interrupted = (await l.read().catch(() => null))?.intent;
        try {
          await recoverModTransaction(i, l, () => idle(i));
          // An install that recovery carried through (rather than undid) is an install like any other.
          if (interrupted && !interrupted.prior && (await l.read()).receipt) tell(() => d.library?.added(modId));
          tell(() => d.library?.deviceChanged());
          return {
            ok: true,
            state: (await l.read()).receipt ? ('installed' as const) : ('removed' as const),
          };
        } catch (e) {
          return {
            ok: false,
            state: 'recovery-needed' as const,
            reason: e instanceof Error ? e.message : 'Recovery could not finish',
          };
        }
      });
    },
    async cancel(token) {
      pending.delete(token);
    },
    async launch(id, modId) {
      const i = await resolve(id);
      const { release } = await releaseFor(i, modId);
      return lease(i, async () => {
        // An earlier Steam handoff that never produced a game (e.g. the user canceled a Steam prompt)
        // stays "unknown" so files are never changed under it. Starting the game again writes nothing
        // and Steam ignores a duplicate launch, so only a game that is actually running blocks Play.
        const activity = await d.activity(i);
        if (activity === 'running') return { ok: false, reason: `${release.title} or Half-Life is already running.` };
        if (activity !== 'idle' && (await (d.processActivity ?? d.activity)(i)) !== 'idle')
          return { ok: false, reason: 'Cannot confirm Half-Life is closed.' };
        const state = await inspectFiles(i, release);
        if (!state.receipt) return { ok: false, reason: `Install ${release.title} before playing.` };
        if (state.receipt.releaseId !== release.releaseId)
          return { ok: false, reason: `Update ${release.title} before playing.` };
        const route = await d.route(i, release);
        if (!route.supported) return { ok: false, reason: route.reason };
        await d.beforeLaunch?.(i, route, release);
        const attempt = await d.markLaunch?.(i);
        const result = await d.launch(i, route, release);
        if (!result.ok && result.notStarted && attempt) await d.cancelLaunch?.(i, attempt);
        return { ok: result.ok, reason: result.reason };
      }, false);
    },
    async cancelDownload() {
      d.cancelDownload?.();
    },
    async configureSteam(id, modId, allowRestart = false) {
      if (!d.configureSteam) return { ok: false, reason: 'Loadkit cannot change Steam settings on this system.' };
      const i = await resolve(id);
      const { release } = await releaseFor(i, modId);
      try {
        const done = await d.configureSteam(i, release, allowRestart);
        if (done?.needsRestart) return { ok: false, needsRestart: true, reason: STEAM_CHANGE_COPY.confirm };
        return { ok: true, ...(done?.restarting ? { restarting: true } : {}) };
      } catch (e) {
        return { ok: false, reason: e instanceof Error ? e.message : 'Steam settings could not be changed.' };
      }
    },
    async addToSteam(modId, options) {
      if (!d.steamTiles) return { ok: false, reason: 'Steam tiles for mods are only available on SteamOS.' };
      try {
        return await d.steamTiles.add(await anyRelease(modId), options?.allowRestart ?? false);
      } catch (e) {
        return { ok: false, reason: e instanceof Error ? e.message : 'The tile could not be added to Steam.' };
      }
    },
    async removeFromSteam(modId, options) {
      if (!d.steamTiles) return { ok: false, reason: 'Steam tiles for mods are only available on SteamOS.' };
      try {
        return await d.steamTiles.remove(modId, options?.allowRestart ?? false);
      } catch (e) {
        return { ok: false, reason: e instanceof Error ? e.message : 'The tile could not be removed from Steam.' };
      }
    },
    steamChangeResult: async () => (await d.steamChange?.result()) ?? null,
    dismissSteamChangeResult: async () => d.steamChange?.dismiss(),
    async openSource(modId) {
      const url = (await catalogReleases()).find((r) => r.modId === modId)?.sourceUrl ?? (await receiptRelease(modId))?.sourceUrl;
      if (!url) throw new Error('Unknown mod');
      if (!/^https:\/\//.test(url)) throw new Error('This mod has no web page to open.');
      await d.openSource(url);
    },
    catalogStatus: () => d.catalog.status(),
    async resetCatalog() {
      // Clearing the floor throws away rollback protection, so only a catalog that is failing closed for a
      // reason a reset can fix may be reset, whatever the renderer asks.
      const status = await d.catalog.status();
      if (!status.failing || status.resettable === false) return;
      await d.catalog.reset();
      await d.catalog.refresh?.();
    },
  };
}
