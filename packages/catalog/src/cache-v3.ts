/** Node/Electron read-only protocol3 cache. This module never installs content. */
import { createRequire } from "node:module";
import initSqlJs from "sql.js";
import { validateSqliteV2 } from "./sqlite-format-v2";
import type { CatalogV2 } from "./catalog-format-v2";
import { catalogSha256V3, canonicalBytesV3, manifestV3Schema, parseManifestV3, sha256V3, type ManifestV3 } from "./protocol-v3";
import { CatalogStateStoreV3 } from "./cache-v3/state";
import { CacheStorageFailureV3 } from "./cache-v3/files";
import { CacheFailureV3, validateCacheTrustV3, type CacheTrustV3 } from "./cache-v3/trust";
import { deniedRecipeIdsV3, evaluateCacheStateV3, proposeCacheTransitionV3, type EvaluatedCacheStateV3 } from "./cache-v3/transition";
import { CacheTransportFailureV3, fetchCatalogV3 } from "./cache-v3/transport";
export { CacheFailureV3, parseCacheTrustV3, type CacheTrustV3 } from "./cache-v3/trust";
export { CacheStorageFailureV3 } from "./cache-v3/files";
export { CacheTransportFailureV3 } from "./cache-v3/transport";
const require = createRequire(import.meta.url);
let sql: ReturnType<typeof initSqlJs> | undefined;
async function sqlite() {
  try { return await (sql ??= initSqlJs({ locateFile: () => require.resolve("sql.js/dist/sql-wasm.wasm") })); }
  catch (cause) { throw new CacheStorageFailureV3("io", "Catalog validator unavailable", { cause }); }
}
export type DeepReadonly<T> = T extends readonly (infer V)[] ? readonly DeepReadonly<V>[] : T extends object ? { readonly [K in keyof T]: DeepReadonly<T[K]> } : T;
export interface CatalogCacheOptionsV3 {
  rootDirectory: string; trust: CacheTrustV3; fetch?: typeof globalThis.fetch; now?: () => number; requestTimeoutMs?: number;
  /** Where candidate manifests come from; protocol 3's own address by default. Never trusted: every check below still runs. */
  manifestSource?: ManifestSourceV3;
}
export interface ManifestRequestV3 { catalogOrigin: string; request: typeof fetch; etag?: string; signal: AbortSignal; timeoutMs: number; }
/** Answers with protocol 3 manifest bytes and their ETag, or 304 when the manifest named by `etag` is still the one offered. */
export type ManifestSourceV3 = (input: ManifestRequestV3) => Promise<{ status: 200 | 304; bytes: Uint8Array | null; etag: string | null }>;
export const fetchManifestV3: ManifestSourceV3 = ({ catalogOrigin, ...options }) =>
  fetchCatalogV3({ ...options, url: `${catalogOrigin}/v3/catalog/manifest`, limit: 2 * 1024 * 1024 });
export interface CatalogReadV3 {
  manifest: DeepReadonly<ManifestV3>; catalog: DeepReadonly<CatalogV2>; etag: string;
  snapshotVerified: true; policyFresh: boolean; freshnessReason: "clock-behind" | "policy-future" | "policy-expired" | "fresh"; automaticApply: false;
}
interface Operation { signal: AbortSignal; check(): void; }
interface Observation { evaluated: EvaluatedCacheStateV3; bytes: Uint8Array; catalog: CatalogV2; etag: string; }
function freeze<T>(value: T): DeepReadonly<T> {
  if (value && typeof value === "object") { for (const child of Object.values(value)) freeze(child); Object.freeze(value); }
  return value as DeepReadonly<T>;
}
async function fullSnapshot(bytes: Uint8Array, manifest: ManifestV3) {
  const SQL = await sqlite(), approval = manifest.approval.payload;
  try {
    const snapshotSha256 = await sha256V3(bytes);
    if (bytes.length !== approval.snapshot.size || snapshotSha256 !== approval.snapshot.sha256) throw new Error("Snapshot byte identity mismatch");
    const catalog = validateSqliteV2(SQL, bytes, approval.version);
    const catalogSha256 = await catalogSha256V3(catalog);
    if (catalogSha256 !== approval.catalogSha256) throw new Error("Full catalog identity mismatch");
    return { catalog, binding: { schemaVersion: 2 as const, version: approval.version, catalogSha256, snapshotSha256, size: bytes.length } };
  } catch (cause) { throw new CacheStorageFailureV3("snapshot", "Catalog content unavailable", { cause }); }
}
export class CatalogCacheV3 {
  private readonly trust: CacheTrustV3;
  private readonly store: CatalogStateStoreV3;
  private readonly clock: () => number;
  private readonly request: typeof fetch;
  private readonly timeout: number;
  private readonly manifestSource: ManifestSourceV3;
  constructor(options: CatalogCacheOptionsV3) {
    this.trust = validateCacheTrustV3(options.trust);
    this.clock = options.now ?? Date.now; this.request = options.fetch ?? globalThis.fetch; this.timeout = options.requestTimeoutMs ?? 15_000;
    this.manifestSource = options.manifestSource ?? fetchManifestV3;
    if (typeof this.clock !== "function" || typeof this.request !== "function" || typeof this.manifestSource !== "function" || !Number.isInteger(this.timeout) || this.timeout < 1 || this.timeout > 15_000)
      throw new CacheFailureV3("configuration", "Invalid catalog cache options");
    this.store = new CatalogStateStoreV3({ rootDirectory: options.rootDirectory, trust: this.trust, now: this.clock, validateSnapshot: async (bytes, manifest) => (await fullSnapshot(bytes, manifest)).binding });
  }
  private async operation<T, R>(caller: AbortSignal | undefined, work: (op: Operation) => Promise<T>, finish: (value: T, op: Operation) => R): Promise<R> {
    const controller = new AbortController(), started = performance.now();
    const expired = () => new CacheTransportFailureV3("timeout", "Catalog operation exceeded cooperative time budget");
    const timer = setTimeout(() => controller.abort(expired()), 120_000);
    const signal = caller ? AbortSignal.any([caller, controller.signal]) : controller.signal;
    const op = { signal, check: () => { signal.throwIfAborted(); if (performance.now() - started >= 120_000) { controller.abort(expired()); signal.throwIfAborted(); } } };
    try { op.check(); const result = await work(op); op.check(); return finish(result, op); }
    finally { clearTimeout(timer); }
  }
  private eligible(evaluated: EvaluatedCacheStateV3): boolean {
    const head = evaluated.current?.approval.payload;
    return !!head && head.version >= this.trust.minimumReleaseVersion && head.policyAuthority.epoch >= this.trust.minimumPolicyEpoch;
  }
  private async observe(op: Operation): Promise<Observation | null> {
    const read = await this.store.readSnapshot(); op.check();
    if (!read.evaluated.current) return null;
    if (!read.bytes) throw new CacheStorageFailureV3("snapshot", "Catalog snapshot unavailable");
    const { catalog } = await fullSnapshot(read.bytes, read.evaluated.current); op.check();
    const evaluated = await evaluateCacheStateV3(read.evaluated.state, this.trust, this.clock()); op.check();
    const etag = `"${await sha256V3(canonicalBytesV3(manifestV3Schema, evaluated.current!, 2 * 1024 * 1024))}"`; op.check();
    return { evaluated, bytes: read.bytes, catalog, etag };
  }
  /** Synchronous: the timestamp is taken after every crypto/SQL await. */
  private result(observation: Observation, op: Operation): Readonly<CatalogReadV3> {
    op.check(); const { evaluated } = observation, manifest = evaluated.current!;
    if (!this.eligible(evaluated)) throw new CacheFailureV3("admission", "Catalog release is below configured minima");
    const denied = new Set(deniedRecipeIdsV3(evaluated));
    const catalog = structuredClone(observation.catalog);
    for (const game of catalog.games) game.recipes = game.recipes.filter(recipe => !denied.has(recipe.id));
    const manifestCopy = structuredClone(manifest);
    const now = this.clock();
    if (!Number.isSafeInteger(now) || now < 0 || Object.is(now, -0)) throw new CacheFailureV3("freshness", "Invalid local catalog clock");
    const reason = evaluated.state.derived.maximumIssuedAt - now > 300_000 ? "clock-behind"
      : manifest.policy.payload.issuedAt - now > 300_000 ? "policy-future"
      : now >= manifest.policy.payload.expiresAt ? "policy-expired" : "fresh";
    op.check();
    return freeze({ manifest: manifestCopy, catalog, etag: observation.etag, snapshotVerified: true as const, policyFresh: reason === "fresh", freshnessReason: reason, automaticApply: false as const });
  }
  async current(signal?: AbortSignal): Promise<Readonly<CatalogReadV3> | null> {
    return this.operation(signal, async op => {
      await this.store.initialize(); op.check(); const observation = await this.observe(op); op.check();
      return observation;
    }, (observation, op) => observation ? this.result(observation, op) : null);
  }
  async refresh(signal?: AbortSignal): Promise<Readonly<CatalogReadV3>> {
    return this.operation(signal, async op => {
      await this.store.initialize(); op.check(); const before = await this.store.readState(); op.check();
      let previous: Observation | null = null;
      try { previous = await this.observe(op); op.check(); }
      catch (error) { op.check(); if (!(error instanceof CacheStorageFailureV3) || error.reason !== "snapshot") throw error; }
      const condition = previous && this.eligible(previous.evaluated) ? previous.etag : undefined;
      const response = await this.manifestSource({ catalogOrigin: this.trust.catalogOrigin, request: this.request, etag: condition, signal: op.signal, timeoutMs: this.timeout }); op.check();
      if (response.status === 304) {
        const observed = await this.observe(op); op.check();
        if (!observed || observed.etag !== condition || observed.etag !== response.etag) throw new CacheTransportFailureV3("protocol", "Catalog condition changed");
        return observed;
      }
      let manifest: ManifestV3;
      try { manifest = parseManifestV3(response.bytes!); }
      catch { throw new CacheFailureV3("evidence", "Invalid candidate manifest"); }
      await proposeCacheTransitionV3(before.state, manifest, this.trust, this.clock()); op.check();
      const etag = `"${await sha256V3(canonicalBytesV3(manifestV3Schema, manifest, 2 * 1024 * 1024))}"`; op.check();
      if (response.etag !== null && response.etag !== etag) throw new CacheTransportFailureV3("protocol", "Catalog response identity differs");
      const approved = manifest.approval.payload;
      const old = previous?.evaluated.current?.approval.payload;
      let bytes: Uint8Array;
      if (previous && old?.version === approved.version && old.snapshot.sha256 === approved.snapshot.sha256 && old.snapshot.size === approved.snapshot.size) bytes = previous.bytes;
      else {
        const snapshot = await fetchCatalogV3({ url: this.trust.catalogOrigin + approved.snapshot.path, limit: approved.snapshot.size, exactSize: approved.snapshot.size, request: this.request, signal: op.signal, timeoutMs: this.timeout }); op.check();
        bytes = snapshot.bytes!;
      }
      await this.store.commit(manifest, bytes, op.signal); op.check();
      const observed = await this.observe(op); op.check();
      if (!observed) throw new CacheStorageFailureV3("state", "Committed catalog unavailable");
      return observed;
    }, (observed, op) => {
      const result = this.result(observed, op);
      if (!result.policyFresh) throw new CacheFailureV3("freshness", "Accepted catalog policy is no longer fresh");
      return result;
    });
  }
}
