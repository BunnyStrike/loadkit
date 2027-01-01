import { ModsCatalogCache } from '@rig/catalog/cache-mods';
import { MODS_MANIFEST_PATH } from '@rig/catalog/protocol-mods';
import { findExtraV4, MODS_EXTRA_V4, type ExtraV4 } from '@rig/catalog/protocol-v4';
import type { CacheTrustV3 } from '@rig/catalog/cache-v3';
import type { ModReleaseV1 } from '@rig/catalog/mods-format';
import type { ModsTrust } from '@rig/catalog/protocol-mods';
import type { ModRelease, ModsCatalogStatus } from '../../shared/mods';
import type { ModsCatalogFiles } from './catalog-store';

/** The oldest mods release this build accepts. Raised only by a build that must refuse older catalogs. */
export const MODS_MINIMUM_RELEASE_VERSION = 1;

/** The signed catalog's release, in the shape the mod engine works with. */
export function adaptModRelease(r: ModReleaseV1): ModRelease {
  return {
    modId: r.modId,
    releaseId: r.releaseId,
    title: r.title,
    archive: { format: r.download.format, bytes: r.download.byteLength, sha256: r.download.sha256 },
    sourceUrl: r.sourcePage,
    downloadUrl: r.download.originUrl,
    root: r.layout.folder,
    content: r.baseGame.content,
    launchArgs: r.launch.args,
    ...(r.launch.display ? { display: r.launch.display } : {}),
    ...(r.input ? { input: r.input } : {}),
    mutablePaths: r.mutablePaths,
    ignore: r.layout.ignore,
    maxFiles: r.layout.maxFiles,
    maxBytes: r.layout.maxBytes,
    unpack: r.unpack,
    tested: r.tested,
    artwork: r.artwork,
    about: { authors: r.authors, ...(r.year ? { year: r.year } : {}), summary: r.summary },
  };
}

/** The mods catalog shares the v3 catalog's origin, environment and release keys, and nothing else.
 *  Fields are picked by name: the mods trust is strict, so spreading the v3 object would be refused. */
export function modsTrust(v3: CacheTrustV3): ModsTrust {
  return {
    environment: v3.environment,
    catalogOrigin: v3.catalogOrigin,
    releaseKeys: v3.releaseKeys,
    minimumModsReleaseVersion: MODS_MINIMUM_RELEASE_VERSION,
  };
}

export interface ModsCatalogDeps {
  fetch: typeof fetch;
  store: ModsCatalogFiles;
  /** Null when the signed catalog is not configured (an unpackaged build without a trust file). */
  trust: ModsTrust | null;
  /** Why there is no trust when one was expected (unreadable trust file). Reported by status(); a reset cannot fix it. */
  trustProblem?: string;
  timeoutMs?: number;
  /** Where failures are reported. Defaults to `console.warn`. */
  warn?: (message: string) => void;
}
export interface ModsCatalog {
  /** The releases of the last catalog this device accepted. Empty before the first one, and when it cannot be read. */
  current(): Promise<ModRelease[]>;
  /** Fetch the signed catalog. Never throws; a 404, an offline device or a refused catalog leave what is saved. */
  refresh(): Promise<void>;
  /** Take the mods release out of the game catalog's extras, when it carries one. Never throws. */
  acceptExtras(extras: readonly ExtraV4[]): Promise<void>;
  /** Whether the game catalog delivered the mods release lately, so fetching the separate mods catalog adds nothing. */
  suppliedByCatalog(): boolean;
  /** Forget the saved catalog and its rollback floor. Installed mods are untouched. */
  reset(): Promise<void>;
  status(): Promise<ModsCatalogStatus>;
}

const UNREADABLE =
  "Loadkit can't read the saved mods catalog data on this device, so it shows no mods from the catalog. Mods you have installed are not affected.";
const NO_TRUST =
  "Loadkit can't verify the mods catalog on this device, so it shows no mods from the catalog. Mods you have installed are not affected.";

export function createModsCatalog(deps: ModsCatalogDeps): ModsCatalog {
  const warn = deps.warn ?? ((message: string) => console.warn(message));
  let cache: ModsCatalogCache | null = null;
  let unavailable: string | null = deps.trustProblem ? NO_TRUST : null;
  if (deps.trustProblem) warn(`Mods catalog is unavailable: ${deps.trustProblem}`);
  // A 404 on the manifest is the expected "no mods catalog signed yet", not a failure worth reporting.
  let manifestMissing = false;
  let suppliedAt: number | null = null;
  const watched: typeof fetch = async (input, init) => {
    const response = await deps.fetch(input, init);
    if (response.status === 404 && String(input instanceof Request ? input.url : input).endsWith(MODS_MANIFEST_PATH)) manifestMissing = true;
    return response;
  };
  if (deps.trust) {
    try {
      cache = new ModsCatalogCache({ fetch: watched, store: deps.store, trust: deps.trust, timeoutMs: deps.timeoutMs });
    } catch (error) {
      unavailable = NO_TRUST;
      warn(`Mods catalog is unavailable: its trust configuration was refused (${error instanceof Error ? error.message : 'unknown error'})`);
    }
  }
  // The rollback floor is what keeps an old catalog out. If it cannot be read the catalog fails closed
  // (shows nothing) until the person resets it, rather than guessing that no floor ever existed.
  async function status(): Promise<ModsCatalogStatus> {
    if (unavailable) return { failing: true, reason: unavailable, resettable: false };
    try {
      await deps.store.readFloor();
      return { failing: false };
    } catch {
      return { failing: true, reason: UNREADABLE, resettable: true };
    }
  }
  return {
    async current() {
      if (!cache || (await status()).failing) return [];
      return ((await cache.current())?.mods ?? []).map(adaptModRelease);
    },
    async refresh() {
      if (!cache) return;
      manifestMissing = false;
      const result = await cache.refresh();
      if (!result.ok && !manifestMissing) warn(`Mods catalog refresh failed: ${result.reason ?? 'unknown reason'}. Keeping the last accepted catalog.`);
    },
    async acceptExtras(extras) {
      const manifest = findExtraV4(extras, MODS_EXTRA_V4);
      if (!cache || !manifest) { suppliedAt = null; return; }
      const result = await cache.accept(manifest);
      suppliedAt = result.ok ? Date.now() : null;
      if (!result.ok) warn(`Mods in the game catalog were refused: ${result.reason ?? 'unknown reason'}. Keeping the last accepted mods.`);
    },
    suppliedByCatalog: () => suppliedAt !== null && Math.abs(Date.now() - suppliedAt) < SIX_HOURS,
    reset: () => {
      suppliedAt = null;
      return deps.store.reset();
    },
    status,
  };
}

const SIX_HOURS = 6 * 60 * 60 * 1000;
/** Refresh soon after startup, then about every six hours (up to 20% later, so devices do not all ask together).
 *  A turn is skipped while the game catalog itself supplies the mods. */
export function scheduleModsCatalogRefresh(
  catalog: Pick<ModsCatalog, 'refresh'> & Partial<Pick<ModsCatalog, 'suppliedByCatalog'>>,
  options: { random?: () => number; intervalMs?: number } = {},
): { dispose(): void } {
  const random = options.random ?? Math.random;
  const interval = options.intervalMs ?? SIX_HOURS;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let disposed = false;
  const schedule = (delay: number) => {
    if (disposed) return;
    timer = setTimeout(() => {
      const turn = catalog.suppliedByCatalog?.() ? Promise.resolve() : catalog.refresh();
      void turn.finally(() => schedule(interval + Math.floor(interval * 0.2 * random())));
    }, delay);
    timer.unref?.();
  };
  schedule(Math.floor(3000 * random()));
  return {
    dispose() {
      disposed = true;
      clearTimeout(timer);
    },
  };
}
