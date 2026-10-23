import { fetchCatalogV3 } from "./cache-v3/transport";
import { parseModsCatalog, modsCatalogSha256, type ModsCatalogV1 } from "./mods-format";
import {
  MODS_MANIFEST_MAX_BYTES,
  MODS_MANIFEST_PATH,
  parseModsManifest,
  verifyModsManifest,
  type ModsManifest,
  type ModsTrust,
} from "./protocol-mods";
import { sha256V3 } from "./protocol-v3";

/** Last accepted release. `manifest` is the exact signed JSON; `snapshot` the exact snapshot bytes as text. */
export interface ModsCacheRecord { manifest: unknown; snapshot: string }
/** Storage is owned by the app and MUST be separate from the v2/v3 catalog cache. */
export interface ModsCacheStore {
  read(): Promise<ModsCacheRecord | null>;
  write(record: ModsCacheRecord): Promise<void>;
}
export interface ModsCacheDeps {
  fetch: typeof fetch;
  store: ModsCacheStore;
  trust: ModsTrust;
  now: () => number;
  timeoutMs?: number;
}
export interface ModsRefreshResult { ok: boolean; reason?: string }

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

async function admit(manifestInput: unknown, snapshotBytes: Uint8Array, trust: ModsTrust):
  Promise<{ manifest: ModsManifest; approvalSha256: string; catalog: ModsCatalogV1 }> {
  const { manifest, approvalSha256 } = await verifyModsManifest(manifestInput, trust);
  const { snapshot, catalogSha256 } = manifest.approval;
  if (snapshotBytes.byteLength !== snapshot.size || await sha256V3(snapshotBytes) !== snapshot.sha256)
    throw new Error("Snapshot digest mismatch");
  const catalog = parseModsCatalog(JSON.parse(decoder.decode(snapshotBytes)));
  if (await modsCatalogSha256(catalog) !== catalogSha256) throw new Error("Catalog digest mismatch");
  return { manifest, approvalSha256, catalog };
}

const reasonOf = (error: unknown) => (error instanceof Error ? error.message : "unknown error");

/** Independent of the v2/v3 cache: it shares trust anchors and nothing else, and never throws into callers. */
export class ModsCatalogCache {
  constructor(private readonly deps: ModsCacheDeps) {}

  private async load() {
    const record = await this.deps.store.read();
    if (!record) return null;
    // Re-verify on every read; storage is not trusted.
    return admit(record.manifest, encoder.encode(record.snapshot), this.deps.trust);
  }

  async current(): Promise<ModsCatalogV1 | null> {
    try { return (await this.load())?.catalog ?? null; } catch { return null; }
  }

  async refresh(): Promise<ModsRefreshResult> {
    try {
      let previous: Awaited<ReturnType<ModsCatalogCache["load"]>> = null;
      try { previous = await this.load(); } catch { previous = null; }
      const { fetch: request, trust, timeoutMs = 15_000 } = this.deps;
      const base = trust.catalogOrigin;
      const fetched = await fetchCatalogV3({ url: base + MODS_MANIFEST_PATH, limit: MODS_MANIFEST_MAX_BYTES, request, timeoutMs });
      if (!fetched.bytes) return { ok: false, reason: "unexpected response" };
      const manifest = parseModsManifest(fetched.bytes);
      const verified = await verifyModsManifest(manifest, trust);
      const incoming = verified.manifest.approval;
      if (previous) {
        const held = previous.manifest.approval;
        if (incoming.version < held.version) return { ok: false, reason: "rollback rejected" };
        if (incoming.version === held.version) {
          return verified.approvalSha256 === previous.approvalSha256
            ? { ok: true } : { ok: false, reason: "conflicting release at same version" };
        }
      }
      const body = await fetchCatalogV3({ url: base + incoming.snapshot.path, limit: incoming.snapshot.size, exactSize: incoming.snapshot.size, request, timeoutMs });
      if (!body.bytes) return { ok: false, reason: "unexpected response" };
      await admit(manifest, body.bytes, trust);
      await this.deps.store.write({ manifest, snapshot: decoder.decode(body.bytes) });
      return { ok: true };
    } catch (error) {
      return { ok: false, reason: reasonOf(error) };
    }
  }
}
