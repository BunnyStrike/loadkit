import { randomUUID } from 'node:crypto';
import { lstat, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { ModsApi, ModId, ModPreview, ModSetup, ModSource, ModView } from '../../shared/mods';
import { ModLedger, type ModIntent } from '../apply/mod-ledger';
import { prepareModTransaction, commitModTransaction, recoverModTransaction } from '../apply/mod-transaction';
import { checkedTarget, revalidateInstallation, type ModInstallation } from './installation';
import { digest, regularBytes } from '../apply/mod-files';
import { type StagedMod } from './import';
import { THEY_HUNGER } from './they-hunger';
import type { ModRouteStatus } from './launch';
import { createModLease, type Activity } from './activity';
export interface ModServiceDependencies {
  storage: string;
  scan(): Promise<ModInstallation[]>;
  pickArchive(): Promise<StagedMod | null>;
  /** Fetch the release from its publisher and stage it; absent where downloading is not offered. */
  downloadArchive?(): Promise<StagedMod>;
  cancelDownload?(): void;
  route(install: ModInstallation): Promise<ModRouteStatus>;
  activity(install: ModInstallation): Promise<Activity>;
  /** A plain process scan, without the remembered launch handoff that `activity` also considers. */
  processActivity?(install: ModInstallation): Promise<Activity>;
  launch(
    install: ModInstallation,
    route: Extract<ModRouteStatus, { supported: true }>,
  ): Promise<{ ok: boolean; reason?: string; notStarted?: boolean }>;
  otherOwned(install: ModInstallation): Promise<ReadonlySet<string>>;
  openSource(url: string): Promise<void>;
  chooseSteamRoot(): Promise<boolean>;
  /** Outstanding Steam settings for a route that is not ready yet; undefined where none apply. */
  setup?(install: ModInstallation): Promise<ModSetup | undefined>;
  /** Make those settings itself; refuses unless that is safe (ModSetup.canConfigure). */
  configureSteam?(install: ModInstallation): Promise<void>;
  now?(): number;
  markLaunch?(install: ModInstallation): Promise<string>;
  /** Just before the mod starts (e.g. remember the base game's display mode). */
  beforeLaunch?(install: ModInstallation, route: Extract<ModRouteStatus, { supported: true }>): Promise<void>;
  /** When the game is known to be closed (e.g. put that display mode back). Failures are ignored. */
  afterExit?(install: ModInstallation): Promise<void>;
  cancelLaunch?(install: ModInstallation, attempt: string): Promise<void>;
}
export function createModService(d: ModServiceDependencies): ModsApi & {
  withGameMutation<T>(operation: () => Promise<T>): Promise<T>;
  withBaseLaunch<T>(install: ModInstallation, operation: () => Promise<T>): Promise<T>;
} {
  const now = d.now ?? Date.now,
    lease = createModLease(d.activity);
  const pending = new Map<string, { install: ModInstallation; intent: ModIntent; expires: number }>();
  const ledger = (i: ModInstallation) => new ModLedger(d.storage, i.id);
  const validMod = (id: ModId) => {
    if (id !== 'they-hunger') throw new Error('Unknown mod');
  };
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
  async function inspectFiles(i: ModInstallation) {
    const state = await ledger(i).read();
    if (state.intent) throw new Error('An interrupted mod operation needs recovery');
    if (state.receipt)
      for (const f of state.receipt.files) {
        const bytes = await regularBytes(await checkedTarget(i, f.path));
        if (bytes.length !== f.installed.size || digest(bytes) !== f.installed.sha256)
          throw new Error(`Owned file changed: ${f.path}`);
      }
    return state;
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
        const state = await ledger(i).read();
        // Legacy recipe writes are excluded while a managed mod owns this install, avoiding
        // a second journal overwriting files without participating in mod ownership.
        if (mutation && (state.receipt || state.intent))
          throw new Error('Remove or recover They Hunger before applying other Half-Life recipes');
        if (state.intent) throw new Error('Recover the interrupted mod operation before launching Half-Life');
        return op();
      },
      mutation,
    );
  }
  return {
    withGameMutation: (op) => withGame(op, true),
    withBaseLaunch: (i, op) =>
      lease(
        i,
        async () => {
          await revalidateInstallation(i);
          if ((await ledger(i).read()).intent)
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
      const installations = await d.scan();
      return Promise.all(
        installations.map(async (i) => {
          // Under the lease, so it can't run between a Play's beforeLaunch and the game starting.
          if (d.afterExit && (await d.activity(i).catch(() => 'unknown')) === 'idle')
            await lease(i, () => d.afterExit!(i), false).catch(() => undefined);
          const view: ModView = {
            installationId: i.id,
            modId: 'they-hunger',
            title: 'They Hunger',
            ...(THEY_HUNGER.input ? { input: THEY_HUNGER.input } : {}),
            location: i.canonicalRoot,
            status: 'absent',
            canImport: false,
            canLaunch: false,
            canRemove: false,
            canRecover: false,
          };
          try {
            const state = await ledger(i).read();
            if (state.intent)
              return {
                ...view,
                status: 'recovery-needed' as const,
                reason: 'An interrupted change needs to be restored.',
                canRecover: true,
              };
            const route = await d.route(i);
            const setup = route.supported ? undefined : await d.setup?.(i).catch(() => undefined);
            if (setup && !setup.steps.every((step) => step.done)) view.setup = setup;
            if (state.receipt) {
              await inspectFiles(i);
              return {
                ...view,
                status: 'installed' as const,
                canImport: route.supported,
                canDownload: route.supported && !!d.downloadArchive,
                canRemove: true,
                canLaunch: route.supported,
                reason: route.supported ? undefined : route.reason,
              };
            }
            try {
              await lstat(join(i.canonicalRoot, 'Hunger'));
              return {
                ...view,
                status: 'external' as const,
                reason:
                  'An existing Hunger folder is not managed by Loadkit. Move it aside before importing.',
              };
            } catch (e) {
              if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
            }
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
        }),
      );
    },
    async prepare(id, modId, operation, source: ModSource = 'file') {
      validMod(modId);
      if (!['install', 'update', 'remove'].includes(operation)) throw new Error('Invalid mod operation');
      if (source !== 'file' && source !== 'download') throw new Error('Invalid mod source');
      purge();
      if (pending.size >= 8) throw new Error('Finish or cancel the existing mod previews first');
      const i = await resolve(id);
      let staged: StagedMod | null = null;
      try {
        if (operation !== 'remove') {
          const route = await d.route(i);
          if (!route.supported) throw new Error(route.reason);
          if (source === 'download') {
            if (!d.downloadArchive) throw new Error('Downloading this mod is not available here');
            staged = await d.downloadArchive();
          } else staged = await d.pickArchive();
          if (!staged) return null;
        }
        return await lease(i, async () => {
          const l = ledger(i),
            state = await l.read();
          if ((operation === 'install') === !!state.receipt)
            throw new Error('The installed mod changed; refresh before continuing');
          const intent = await prepareModTransaction(i, l, staged, await d.otherOwned(i));
          const token = randomUUID();
          pending.set(token, { install: i, intent, expires: now() + 10 * 60 * 1000 });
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
          return preview;
        });
      } finally {
        if (staged) await rm(staged.stagingRoot, { recursive: true, force: true });
      }
    },
    async commit(token) {
      purge();
      const p = pending.get(token);
      pending.delete(token);
      if (!p) throw new Error('This preview expired or was already used. Prepare it again.');
      const i = await resolve(p.install.id);
      try {
        return await lease(i, async () => {
          if (p.intent.next) {
            const route = await d.route(i);
            if (!route.supported) throw new Error(route.reason);
          }
          if ((await d.otherOwned(i)).size) throw new Error('Other recipe ownership changed; prepare again');
          await commitModTransaction(i, ledger(i), p.intent, undefined, () => idle(i));
          return { ok: true, state: p.intent.next ? ('installed' as const) : ('removed' as const) };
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
      validMod(modId);
      const i = await resolve(id);
      return lease(i, async () => {
        try {
          await recoverModTransaction(i, ledger(i), () => idle(i));
          return {
            ok: true,
            state: (await ledger(i).read()).receipt ? ('installed' as const) : ('removed' as const),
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
      validMod(modId);
      const i = await resolve(id);
      return lease(i, async () => {
        // An earlier Steam handoff that never produced a game (e.g. the user canceled a Steam prompt)
        // stays "unknown" so files are never changed under it. Starting the game again writes nothing
        // and Steam ignores a duplicate launch, so only a game that is actually running blocks Play.
        const activity = await d.activity(i);
        if (activity === 'running') return { ok: false, reason: 'They Hunger or Half-Life is already running.' };
        if (activity !== 'idle' && (await (d.processActivity ?? d.activity)(i)) !== 'idle')
          return { ok: false, reason: 'Cannot confirm Half-Life is closed.' };
        const state = await inspectFiles(i);
        if (!state.receipt || state.receipt.releaseId !== THEY_HUNGER.releaseId)
          return { ok: false, reason: 'Import a verified They Hunger release before playing.' };
        const route = await d.route(i);
        if (!route.supported) return { ok: false, reason: route.reason };
        await d.beforeLaunch?.(i, route);
        const attempt = await d.markLaunch?.(i);
        const result = await d.launch(i, route);
        if (!result.ok && result.notStarted && attempt) await d.cancelLaunch?.(i, attempt);
        return { ok: result.ok, reason: result.reason };
      }, false);
    },
    async cancelDownload() {
      d.cancelDownload?.();
    },
    async configureSteam(id, modId) {
      validMod(modId);
      if (!d.configureSteam) return { ok: false, reason: 'Loadkit cannot change Steam settings on this system.' };
      const i = await resolve(id);
      try {
        await d.configureSteam(i);
        return { ok: true };
      } catch (e) {
        return { ok: false, reason: e instanceof Error ? e.message : 'Steam settings could not be changed.' };
      }
    },
    async openSource(modId) {
      validMod(modId);
      await d.openSource(THEY_HUNGER.sourceUrl);
    },
  };
}
