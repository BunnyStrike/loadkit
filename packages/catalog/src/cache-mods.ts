import { z } from "zod";
import { fetchCatalogV3 } from "./cache-v3/transport";
import { parseModsCatalog, modsCatalogSha256, MAX_MODS_CATALOG_BYTES, type ModsCatalogV1 } from "./mods-format";
import {
  MODS_MANIFEST_MAX_BYTES,
  MODS_MANIFEST_PATH,
  modsTrustSchema,
  parseModsManifest,
  verifyModsManifest,
  type ModsManifest,
  type ModsTrust,
} from "./protocol-mods";
import { parseJsonV3, sha256V3, validateJsonV3 } from "./protocol-v3";

/**
 * Accepted risk: mods releases carry no `expiresAt`. They are signed by hand (Touch ID), and expiry would force
 * periodic re-signing; with the monotonic floor below, a stale mods catalog is low harm.
 */

/** Last accepted release. `manifest` is the exact signed JSON; `snapshot` is the exact snapshot bytes, base64. */
export interface ModsCacheRecord { manifest: unknown; snapshot: string }
/** Monotonic anti-rollback floor. Persisted separately so it survives a missing or corrupt record. */
export interface ModsFloor { version: number; approvalSha256: string }
const floorSchema = z.object({ version: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER), approvalSha256: z.string().regex(/^[0-9a-f]{64}$/) }).strict();
/**
 * Storage is owned by the app and MUST be separate from the v2/v3 catalog cache.
 *
 * Contract:
 * - `writeFloor` MUST compare-and-raise: keep the max of the stored and incoming version, never lower it,
 *   and be safe across processes (atomic).
 * - `readFloor` MUST throw on unreadable data and return null only when no floor was ever written.
 *   A corrupt floor fails closed permanently; the app's remedy is an explicit, user-visible
 *   "reset mods catalog" action that clears both the record and the floor.
 */
export interface ModsCacheStore {
  read(): Promise<ModsCacheRecord | null>;
  write(record: ModsCacheRecord): Promise<void>;
  readFloor(): Promise<ModsFloor | null>;
  writeFloor(floor: ModsFloor): Promise<void>;
}
export interface ModsCacheDeps {
  fetch: typeof fetch;
  store: ModsCacheStore;
  trust: ModsTrust;
  timeoutMs?: number;
}
export interface ModsRefreshResult { ok: boolean; reason?: string }

const toBase64 = (bytes: Uint8Array) => { let r = ""; for (const b of bytes) r += String.fromCharCode(b); return btoa(r); };
const fromBase64 = (text: string) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

async function admit(manifestInput: unknown, snapshotBytes: Uint8Array, trust: ModsTrust):
  Promise<{ manifest: ModsManifest; approvalSha256: string; catalog: ModsCatalogV1 }> {
  const { manifest, approvalSha256 } = await verifyModsManifest(manifestInput, trust);
  const { snapshot, catalogSha256 } = manifest.approval;
  if (snapshotBytes.byteLength !== snapshot.size || await sha256V3(snapshotBytes) !== snapshot.sha256)
    throw new Error("Snapshot digest mismatch");
  const catalog = parseModsCatalog(parseJsonV3(snapshotBytes, MAX_MODS_CATALOG_BYTES));
  if (await modsCatalogSha256(catalog) !== catalogSha256) throw new Error("Catalog digest mismatch");
  return { manifest, approvalSha256, catalog };
}

const reasonOf = (error: unknown) => (error instanceof Error ? error.message : "unknown error");

/** Independent of the v2/v3 cache: it shares trust anchors and nothing else, and never throws into callers. */
export class ModsCatalogCache {
  private readonly trust: ModsTrust;
  /** The refresh callers may share, and the end of the queue every run waits for. Runs never reject. */
  private refreshing: Promise<ModsRefreshResult> | null = null;
  private tail: Promise<unknown> = Promise.resolve();

  constructor(private readonly deps: ModsCacheDeps) {
    this.trust = validateJsonV3(modsTrustSchema, deps.trust);
  }

  private async readFloor(): Promise<ModsFloor | null> {
    const raw = await this.deps.store.readFloor();
    return raw === null ? null : validateJsonV3(floorSchema, raw); // corrupt floor fails closed
  }

  private async load() {
    const record = await this.deps.store.read();
    if (!record) return null;
    // Re-verify on every read; storage is not trusted.
    return admit(record.manifest, fromBase64(record.snapshot), this.trust);
  }

  async current(): Promise<ModsCatalogV1 | null> {
    try {
      const held = await this.load();
      if (!held) return null;
      const floor = await this.readFloor();
      if (floor && (held.manifest.approval.version < floor.version ||
          (held.manifest.approval.version === floor.version && held.approvalSha256 !== floor.approvalSha256))) return null; // rolled back or swapped
      return held.catalog;
    } catch { return null; }
  }

  /** One run at a time per instance; overlapping refreshes share a result, but never that of an offered manifest. */
  refresh(): Promise<ModsRefreshResult> {
    return (this.refreshing ??= this.enqueue().finally(() => { this.refreshing = null; }));
  }

  /**
   * The same refresh for a signed mods manifest that arrived another way (the `mods@1` extra of a protocol 4
   * catalog). It is as untrusted as a fetched one and passes the same checks. Waits its turn.
   */
  accept(manifest: unknown): Promise<ModsRefreshResult> {
    return this.enqueue(manifest);
  }

  private enqueue(offered?: unknown): Promise<ModsRefreshResult> {
    const work = this.tail.then(() => this.run(offered));
    this.tail = work;
    return work;
  }

  /** Returns a rejection reason if `incoming` may not be admitted over the floor, else null. */
  private async floorViolation(version: number, approvalSha256: string): Promise<string | null> {
    const floor = await this.readFloor();
    if (!floor) return null;
    if (version < floor.version) return "rollback rejected";
    if (version === floor.version && approvalSha256 !== floor.approvalSha256) return "conflicting release at same version";
    return null;
  }

  private async run(offered?: unknown): Promise<ModsRefreshResult> {
    try {
      const { store, fetch: request, timeoutMs = 15_000 } = this.deps;
      const base = this.trust.catalogOrigin;
      let input = offered;
      if (input === undefined) {
        const fetched = await fetchCatalogV3({ url: base + MODS_MANIFEST_PATH, limit: MODS_MANIFEST_MAX_BYTES, request, timeoutMs });
        if (!fetched.bytes) return { ok: false, reason: "unexpected response" };
        input = parseModsManifest(fetched.bytes);
      }
      const verified = await verifyModsManifest(input, this.trust);
      const manifest = verified.manifest;
      const incoming = verified.manifest.approval;
      let held: Awaited<ReturnType<ModsCatalogCache["load"]>> = null;
      try { held = await this.load(); } catch { held = null; }
      if (held) { // a verified held record raises the floor if the floor is missing or behind it
        const floor = await this.readFloor();
        if (!floor || held.manifest.approval.version > floor.version)
          await store.writeFloor({ version: held.manifest.approval.version, approvalSha256: held.approvalSha256 });
      }
      const violation = await this.floorViolation(incoming.version, verified.approvalSha256);
      if (violation) return { ok: false, reason: violation };
      if (held && held.approvalSha256 === verified.approvalSha256) return { ok: true };
      const body = await fetchCatalogV3({ url: base + incoming.snapshot.path, limit: incoming.snapshot.size, exactSize: incoming.snapshot.size, request, timeoutMs });
      if (!body.bytes) return { ok: false, reason: "unexpected response" };
      await admit(manifest, body.bytes, this.trust);
      // The network awaits above can interleave with another writer on the same store: re-check right before writing.
      const late = await this.floorViolation(incoming.version, verified.approvalSha256);
      if (late) return { ok: false, reason: late };
      await store.writeFloor({ version: incoming.version, approvalSha256: verified.approvalSha256 }); // floor first: never behind the record
      await store.write({ manifest, snapshot: toBase64(body.bytes) });
      return { ok: true };
    } catch (error) {
      return { ok: false, reason: reasonOf(error) };
    }
  }
}
