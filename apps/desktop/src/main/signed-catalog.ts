import { createHash } from 'node:crypto';
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { CatalogCacheV3, CacheFailureV3, CacheStorageFailureV3, CacheTransportFailureV3, parseCacheTrustV3, type CacheTrustV3 } from '@rig/catalog/cache-v3';
import type { CatalogReadV3 } from '@rig/catalog/cache-v3';
import { manifestSourceV4 } from '@rig/catalog/cache-v4';
import type { ExtraV4 } from '@rig/catalog/protocol-v4';
import type { CatalogV2 } from '@rig/catalog/catalog-format-v2';
import type { CatalogView, GameCatalogStatus, GameEntry, GameLibraryEntry } from '../shared/types';
import type { SignedRecipeLevel } from '@rig/catalog/protocol-trust';
import { adaptCatalog } from './catalog-adapter';
import { createRecipeTrust } from './recipe-trust';

/** Deliberate main-process configuration only. Never follows a final-component symlink. */
export function readCatalogConfig(path: string): CacheTrustV3 {
  if (!isAbsolute(path)) throw new Error('Invalid catalog configuration.');
  const before = lstatSync(path);
  if (!before.isFile() || before.isSymbolicLink()) throw new Error('Invalid catalog configuration.');
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.dev !== before.dev || stat.ino !== before.ino || stat.size > 65536) throw new Error('Invalid catalog configuration.');
    const bytes = Buffer.alloc(65537); let length = 0;
    while (length < bytes.length) { const n = readSync(fd, bytes, length, bytes.length - length, null); if (!n) break; length += n; }
    if (length > 65536) throw new Error('Invalid catalog configuration.');
    return parseCacheTrustV3(bytes.subarray(0, length));
  } finally { closeSync(fd); }
}
function freeze<T>(value: T): T {
  if (value && typeof value === 'object') { Object.values(value).forEach(freeze); Object.freeze(value); }
  return value;
}
function adapt(accepted: CatalogReadV3, levels?: ReadonlyMap<string, SignedRecipeLevel>): GameEntry[] {
  return adaptCatalog(accepted.catalog as CatalogV2, accepted.manifest.approval.payload.catalogOrigin, levels);
}
export function attachCatalogStatus(rows: GameLibraryEntry[], status?: GameCatalogStatus): GameLibraryEntry[] {
  return status ? rows.map(row => ({ ...row, catalogStatus: freeze(structuredClone(status)) })) : rows;
}
export interface SignedCatalogDeps {
  cache: Pick<CatalogCacheV3, 'current' | 'refresh'> | null;
  readSeed: () => Promise<GameEntry[]>;
  /** The signed trust levels for the release with this approval. Empty when there are none; must not throw. */
  levels?: (approvalSha256: string) => Promise<ReadonlyMap<string, SignedRecipeLevel>>;
  onChanged?: () => void;
  now?: () => number;
  random?: () => number;
  configurationError?: string;
}
function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
type Batch = ReturnType<typeof deferred<Readonly<CatalogView>>>;
/** One active cache call, one pending observation and one pending refresh; no accepted-object TTL. */
export function createSignedCatalog(deps: SignedCatalogDeps) {
  const now = deps.now ?? Date.now;
  let readBatch: Batch | undefined, refreshBatch: Batch | undefined, refreshFlight: Batch | undefined, active: Batch | undefined;
  let running = false, disposed = false, started = false, refreshing = false;
  let lastKind: 'read' | 'refresh' = 'refresh';
  let abort: AbortController | undefined, startPromise: Promise<void> | undefined;
  let networkTimer: ReturnType<typeof setTimeout> | undefined, localTimer: ReturnType<typeof setTimeout> | undefined;
  let failures = 0, checkedAt: number | null = null, nextRefreshAt: number | null = null;
  let networkError: string | null = null, fingerprint = '';
  const disposedError = new Error('Catalog service disposed.');
  const changed = () => { if (!disposed) { try { deps.onChanged?.(); } catch { console.warn('[loadkit] Catalog change notification could not be delivered.'); } } };
  const random = () => Math.max(0, Math.min(1, (deps.random ?? Math.random)()));
  function baseStatus(): GameCatalogStatus {
    return { mode: 'read-only', automaticApply: false, snapshotVerified: false, source: 'unavailable', version: null,
      issuedAt: null, expiresAt: null, policyFresh: false, freshnessReason: 'unavailable', refreshing,
      lastCheckedAt: checkedAt, nextRefreshAt, error: null, errorCode: null };
  }
  function unavailable(cause: unknown): CatalogView {
    const code = deps.configurationError ? 'configuration' : cause instanceof CacheFailureV3 ? cause.code
      : cause instanceof CacheStorageFailureV3 ? cause.reason : cause instanceof CacheTransportFailureV3 ? cause.reason : 'unavailable';
    return { games: [], status: { ...baseStatus(), errorCode: code,
      error: deps.configurationError ?? 'Catalog guidance is unavailable. Saved state has been retained for recovery.' } };
  }
  function publish(view: CatalogView) {
    const key = createHash('sha256').update(JSON.stringify([
      view.status.source, view.status.version, view.status.issuedAt, view.status.expiresAt, view.status.policyFresh, view.status.freshnessReason,
      view.status.errorCode, view.status.refreshing,
      view.games.map(g => [g.id, g.recipes, g.readOnlyCatalog]),
    ], (key, value) => ['lastCheckedAt', 'nextRefreshAt'].includes(key) ? undefined : value)).digest('hex');
    if (key !== fingerprint && !disposed) { fingerprint = key; changed(); }
  }
  function scheduleNetwork(delay: number) {
    if (disposed || !deps.cache) return;
    clearTimeout(networkTimer); nextRefreshAt = now() + delay;
    networkTimer = setTimeout(() => { networkTimer = undefined; nextRefreshAt = null; void refresh().catch(() => {}); }, delay);
    networkTimer.unref?.();
  }
  function scheduleLocal(status: GameCatalogStatus) {
    if (!started || disposed || !deps.cache) return;
    clearTimeout(localTimer);
    const delay = status.policyFresh && status.expiresAt !== null ? Math.max(1000, Math.min(300000, status.expiresAt - now() + 1)) : 300000;
    localTimer = setTimeout(() => { localTimer = undefined; void read().catch(() => {}); }, delay); localTimer.unref?.();
  }
  async function observe(signal: AbortSignal): Promise<CatalogView> {
    try {
      if (!deps.cache) return unavailable(new Error('configuration'));
      const accepted = await deps.cache.current(signal); signal.throwIfAborted();
      if (accepted) {
        const policy = accepted.manifest.policy.payload;
        // The cache has checked that the policy names the approval it was accepted with.
        const levels = await deps.levels?.(policy.approvalSha256); signal.throwIfAborted();
        const clock = now();
        const reason = clock < policy.issuedAt - 300000 ? 'clock-behind' : clock >= policy.expiresAt ? 'policy-expired' : accepted.freshnessReason;
        const status: GameCatalogStatus = { ...baseStatus(), mode: 'verified', source: 'signed-cache', snapshotVerified: true,
          version: accepted.manifest.approval.payload.version, issuedAt: policy.issuedAt, expiresAt: policy.expiresAt,
          policyFresh: accepted.policyFresh && reason === 'fresh', freshnessReason: reason,
          error: networkError, errorCode: networkError ? 'network' : null };
        return { games: adapt(accepted, levels), status };
      }
      const seed = await deps.readSeed(); signal.throwIfAborted();
      const status: GameCatalogStatus = { ...baseStatus(), source: 'bundled-seed', freshnessReason: 'first-use', error: networkError, errorCode: networkError ? 'network' : null };
      return { status, games: seed.map(game => ({ id: game.id, name: game.name, art: structuredClone(game.art),
        summary: game.summary, steamAppId: game.steamAppId, epicId: game.epicId, gogId: game.gogId, battleNetId: game.battleNetId,
        recipes: [], readOnlyCatalog: { ...status, gameId: null, recipes: [] } })) };
    } catch (cause) { if (signal.aborted) throw signal.reason; return unavailable(cause); }
  }
  async function pump() {
    if (running || disposed) return;
    running = true;
    try {
      while (!disposed && (readBatch || refreshBatch)) {
        const kind = refreshBatch && (!readBatch || lastKind === 'read') ? 'refresh' : 'read';
        const batch = kind === 'read' ? readBatch! : refreshBatch!;
        if (kind === 'read') readBatch = undefined;
        // A running refresh keeps its single-flight promise until its post-refresh observation.
        active = batch; abort = new AbortController(); const signal = abort.signal; lastKind = kind;
        if (kind === 'refresh') {
          refreshing = true; clearTimeout(networkTimer); networkTimer = undefined; nextRefreshAt = null;
          changed();
          try { await deps.cache!.refresh(signal); signal.throwIfAborted(); failures = 0; networkError = null; }
          catch { if (!disposed) { failures++; networkError = 'Catalog refresh unavailable. Saved guidance may be out of date.'; } }
          if (disposed) break;
          checkedAt = now(); refreshing = false;
          const delay = failures ? Math.min(30000 * 2 ** Math.min(failures - 1, 5), 900000) : 1800000;
          scheduleNetwork(delay + Math.floor(delay * 0.2 * random()));
          // Finish through a NEW current() operation; never expose refresh's return value.
          refreshBatch = undefined;
          const post = readBatch ??= deferred<Readonly<CatalogView>>();
          post.promise.then(batch.resolve, batch.reject);
        } else {
          try {
            const view = freeze(await observe(signal)); signal.throwIfAborted();
            scheduleLocal(view.status); publish(view); batch.resolve(view);
          } catch (cause) { batch.reject(cause); }
        }
        active = undefined; abort = undefined;
      }
    } finally { active = undefined; abort = undefined; running = false; }
  }
  function read(): Promise<Readonly<CatalogView>> {
    if (disposed) return Promise.reject(disposedError);
    const batch = readBatch ??= deferred<Readonly<CatalogView>>();
    // Same-turn requests coalesce before their observation starts.
    queueMicrotask(() => { void pump(); }); return batch.promise;
  }
  function refresh(): Promise<Readonly<CatalogView>> {
    if (disposed) return Promise.reject(disposedError);
    if (!deps.cache) return read();
    if (refreshFlight) return refreshFlight.promise;
    const batch = refreshBatch = refreshFlight = deferred<Readonly<CatalogView>>();
    const clear = () => { if (refreshFlight === batch) refreshFlight = undefined; };
    batch.promise.then(clear, clear);
    queueMicrotask(() => { void pump(); }); return batch.promise;
  }
  return {
    start(): Promise<void> {
      return startPromise ??= (async () => { started = true; await read(); if (!disposed && !refreshBatch && !networkTimer) scheduleNetwork(Math.floor(3000 * random())); })();
    },
    read,
    async status(): Promise<Readonly<GameCatalogStatus>> { return (await read()).status; },
    refresh,
    dispose() {
      if (disposed) return; disposed = true;
      clearTimeout(networkTimer); clearTimeout(localTimer); networkTimer = localTimer = undefined;
      abort?.abort(disposedError); active?.reject(disposedError); readBatch?.reject(disposedError); refreshBatch?.reject(disposedError);
      readBatch = refreshBatch = undefined;
    },
  };
}
/**
 * Why a NEW apply is refused, or null when the catalog is verified current. A clock that is behind
 * the signed policy cannot be fixed by going online, so it gets its own message.
 */
export function applyBlockedReason(status: Pick<GameCatalogStatus, 'source' | 'policyFresh' | 'freshnessReason'> | null): string | null {
  if (status && status.source === 'signed-cache' && status.policyFresh) return null;
  if (status?.freshnessReason === 'clock-behind')
    return "This computer's date or time looks wrong (it is earlier than the game catalog), so the catalog cannot be verified as current and nothing was applied. Correct the system clock and try again.";
  return 'The game catalog could not be verified as current, so nothing was applied. Connect to the internet and try again.';
}
/** `onExtras` is given the catalog's extras (mods and later kinds) each time the server confirms them, still unverified. */
export function configuredCatalog(userData: string, configPath: string, readSeed: SignedCatalogDeps['readSeed'], onChanged: () => void,
  onExtras: (extras: readonly ExtraV4[]) => void = () => {}) {
  // `catalogOrigin` comes from the very trust object the cache was built with (null when the
  // configuration is unusable), so nothing re-reads the file.
  try {
    const trust = readCatalogConfig(configPath);
    const recipeTrust = createRecipeTrust({ path: join(userData, 'loadkit', 'recipe-trust.json'), anchors: trust });
    const manifestSource = manifestSourceV4({ onExtras: extras => { recipeTrust.accept(extras); onExtras(extras); } });
    return Object.assign(createSignedCatalog({ cache: new CatalogCacheV3({ rootDirectory: userData, trust, manifestSource }), readSeed, onChanged, levels: recipeTrust.levels }), { catalogOrigin: trust.catalogOrigin as string | null });
  } catch {
    return Object.assign(createSignedCatalog({ cache: null, readSeed, onChanged, configurationError: 'Signed catalog configuration is invalid. Check the local catalog configuration file.' }), { catalogOrigin: null as string | null });
  }
}
