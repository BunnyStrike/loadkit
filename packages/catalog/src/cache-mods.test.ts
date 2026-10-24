import { createHash, randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { ModsCatalogCache, type ModsCacheRecord, type ModsCacheStore, type ModsFloor } from "./cache-mods";
import { modsCatalogSha256, parseModsCatalog } from "./mods-format";
import {
  buildModsManifest, modsApprovalSha256, modsSnapshotPath, signModsApproval, verifyModsManifest,
  MODS_MANIFEST_PATH, type ModsApprovalPayload,
} from "./protocol-mods";
import { encodeBase64UrlV3 } from "./protocol-v3";

const ORIGIN = "https://dl.getloadkit.com";
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const pair = (await crypto.subtle.generateKey("Ed25519", true, ["sign", "verify"])) as CryptoKeyPair;
const other = (await crypto.subtle.generateKey("Ed25519", true, ["sign", "verify"])) as CryptoKeyPair;
const pub = async (k: CryptoKeyPair) => encodeBase64UrlV3(new Uint8Array(await crypto.subtle.exportKey("raw", k.publicKey)));
const trust = { environment: "production" as const, catalogOrigin: ORIGIN, minimumModsReleaseVersion: 1, releaseKeys: { "release-test": { role: "release" as const, publicKey: await pub(pair) } } };

async function release(version: number, prev: { version: number; approvalSha256: string | null } = { version: 0, approvalSha256: null },
  opts: { key?: CryptoKeyPair; patch?: (m: any) => void; env?: "production" | "local-test"; origin?: string; catalogSha?: string } = {}) {
  const catalog = parseModsCatalog({ schemaVersion: 1, mods: [] });
  const text = JSON.stringify(catalog);
  const snapSha = sha(text);
  const payload: ModsApprovalPayload = {
    protocolVersion: 1, product: "loadkit-mods-catalog", environment: opts.env ?? "production", catalogOrigin: opts.origin ?? ORIGIN, releaseId: randomUUID(), version, predecessor: prev,
    catalogSha256: opts.catalogSha ?? await modsCatalogSha256(catalog),
    snapshot: { path: modsSnapshotPath(snapSha), sha256: snapSha, size: text.length },
  };
  const manifest: any = buildModsManifest(payload, [await signModsApproval("release-test", payload, (opts.key ?? pair).privateKey)]);
  opts.patch?.(manifest);
  return { manifest, text, snapSha };
}

function memoryStore(initial: ModsCacheRecord | null = null) {
  const s = { record: initial, floor: null as ModsFloor | null, writes: 0 } as { record: ModsCacheRecord | null; floor: ModsFloor | null; writes: number } & ModsCacheStore;
  s.read = async () => s.record;
  s.write = async (r) => { s.record = r; s.writes++; };
  s.readFloor = async () => s.floor;
  s.writeFloor = async (f) => { s.floor = f; };
  return s;
}
function server(routes: Record<string, string | Error>) {
  const fetchFn = (async (url: string) => {
    const hit = routes[url.replace(ORIGIN, "")];
    if (hit === undefined) return Object.defineProperty(new Response("nf", { status: 404 }), "url", { value: url });
    if (hit instanceof Error) throw hit;
    return Object.defineProperty(new Response(hit, { status: 200 }), "url", { value: url });
  }) as unknown as typeof fetch;
  return fetchFn;
}
const routesFor = (r: Awaited<ReturnType<typeof release>>) =>
  ({ [MODS_MANIFEST_PATH]: JSON.stringify(r.manifest), [modsSnapshotPath(r.snapSha)]: r.text });
const mk = (store: ModsCacheStore, routes: Record<string, string | Error>) =>
  new ModsCatalogCache({ fetch: server(routes), store, trust });

describe("ModsCatalogCache", () => {
  it("accepts a valid signed release and serves it from current()", async () => {
    const store = memoryStore();
    const cache = mk(store, routesFor(await release(1)));
    expect(await cache.current()).toBeNull();
    expect(await cache.refresh()).toEqual({ ok: true });
    expect((await cache.current())?.mods).toEqual([]);
  });

  it("rejects a tampered snapshot (sha mismatch) and keeps the previous release", async () => {
    const store = memoryStore();
    expect((await mk(store, routesFor(await release(1))).refresh()).ok).toBe(true);
    const before = store.record;
    const r2 = await release(2);
    const tampered = r2.text.replace('"mods":[]', '"mods": []');
    const res = await mk(store, { ...routesFor(r2), [modsSnapshotPath(r2.snapSha)]: tampered }).refresh();
    expect(res.ok).toBe(false);
    expect(store.record).toBe(before);
  });

  it("rejects an older version and the same version with different content", async () => {
    const store = memoryStore();
    expect((await mk(store, routesFor(await release(5))).refresh()).ok).toBe(true);
    const older = await mk(store, routesFor(await release(4))).refresh();
    expect(older).toEqual({ ok: false, reason: "rollback rejected" });
    const same = await mk(store, routesFor(await release(5))).refresh();
    expect(same.ok).toBe(false);
  });

  it("accepts a newer version", async () => {
    const store = memoryStore();
    await mk(store, routesFor(await release(1))).refresh();
    expect((await mk(store, routesFor(await release(2))).refresh()).ok).toBe(true);
    expect(store.writes).toBe(2);
  });

  it("rejects a wrong product", async () => {
    const store = memoryStore();
    const r = await release(1, undefined, { patch: (m) => { m.product = "loadkit-readonly-catalog"; } });
    expect((await mk(store, routesFor(r)).refresh()).ok).toBe(false);
    expect(store.record).toBeNull();
  });

  it("rejects an untrusted signer and a forged signature", async () => {
    const store = memoryStore();
    expect((await mk(store, routesFor(await release(1, undefined, { key: other }))).refresh()).ok).toBe(false);
    expect(store.record).toBeNull();
  });

  it("keeps the previous release on network failure", async () => {
    const store = memoryStore();
    const cache = mk(store, routesFor(await release(1)));
    await cache.refresh();
    const failing = mk(store, { [MODS_MANIFEST_PATH]: new Error("offline") });
    expect((await failing.refresh()).ok).toBe(false);
    expect((await failing.current())?.schemaVersion).toBe(1);
  });

  it("current() re-verifies stored data and returns null when it was tampered with", async () => {
    const store = memoryStore();
    await mk(store, routesFor(await release(1))).refresh();
    store.record = { ...store.record!, snapshot: btoa(atob(store.record!.snapshot) + " ") };
    expect(await mk(store, {}).current()).toBeNull();
  });

  it("a signature without the mods domain prefix is rejected (domain separation)", async () => {
    const r = await release(1);
    const { signatures, ...rest } = r.manifest.approval;
    const bare = new TextEncoder().encode(JSON.stringify({ protocolVersion: 1, product: "loadkit-mods-catalog", ...rest }));
    const sig = encodeBase64UrlV3(new Uint8Array(await crypto.subtle.sign("Ed25519", pair.privateKey, bare)));
    const forged = { ...r.manifest, approval: { ...r.manifest.approval, signatures: [{ keyId: "release-test", signature: sig }] } };
    await expect(verifyModsManifest(forged, trust)).rejects.toThrow();
    await expect(verifyModsManifest(r.manifest, trust)).resolves.toBeTruthy();
    expect(await modsApprovalSha256(r.manifest)).toMatch(/^[0-9a-f]{64}$/);
  });

  it("rejects a same-size, differently-ordered snapshot (snapshot sha check)", async () => {
    const store = memoryStore();
    const r = await release(1);
    const swapped = '{"mods":[],"schemaVersion":1}';
    expect(swapped.length).toBe(r.text.length);
    expect((await mk(store, { ...routesFor(r), [modsSnapshotPath(r.snapSha)]: swapped }).refresh()).reason).toBe("Snapshot digest mismatch");
  });

  it("rejects a signed catalogSha256 that does not match the snapshot content", async () => {
    const store = memoryStore();
    const r = await release(1, undefined, { catalogSha: "a".repeat(64) });
    expect((await mk(store, routesFor(r)).refresh()).reason).toBe("Catalog digest mismatch");
    expect(store.record).toBeNull();
  });

  it("rejects a trusted keyId carrying an invalid signature", async () => {
    const store = memoryStore();
    const bad = await release(1);
    const wrong = await release(1, undefined, { key: other });
    bad.manifest.approval.signatures = [{ keyId: "release-test", signature: wrong.manifest.approval.signatures[0].signature }];
    expect((await mk(store, routesFor(bad)).refresh()).reason).toBe("No valid trusted mods catalog signature");
    expect(store.record).toBeNull();
  });

  it("rejects a release signed for another environment or origin", async () => {
    const store = memoryStore();
    const env = await release(1, undefined, { env: "local-test", origin: ORIGIN });
    expect((await mk(store, routesFor(env)).refresh()).ok).toBe(false);
    const localTrust = { ...trust, environment: "local-test" as const, catalogOrigin: "https://catalog.test.example" };
    const origin = await release(1, undefined, { env: "local-test", origin: "https://evil.test.example" });
    const cache = new ModsCatalogCache({ fetch: server({ ...routesFor(origin) }), store, trust: localTrust });
    expect((await cache.refresh()).ok).toBe(false);
    await expect(verifyModsManifest(origin.manifest, localTrust)).rejects.toThrow("trust mismatch");
    expect(store.record).toBeNull();
  });

  it("enforces the bundled minimum version on a fresh store", async () => {
    const store = memoryStore();
    const res = await new ModsCatalogCache({ fetch: server(routesFor(await release(2))), store, trust: { ...trust, minimumModsReleaseVersion: 3 } }).refresh();
    expect(res.ok).toBe(false);
    expect(store.record).toBeNull();
  });

  it("keeps enforcing the floor when the held record is corrupted or missing", async () => {
    const store = memoryStore();
    await mk(store, routesFor(await release(5))).refresh();
    expect(store.floor?.version).toBe(5);
    store.record = { ...store.record!, snapshot: "AAAA" };
    expect((await mk(store, routesFor(await release(4))).refresh()).reason).toBe("rollback rejected");
    store.record = null;
    expect((await mk(store, routesFor(await release(3))).refresh()).reason).toBe("rollback rejected");
    expect((await mk(store, routesFor(await release(5))).refresh()).reason).toBe("conflicting release at same version");
    expect(await mk(store, {}).current()).toBeNull();
    expect((await mk(store, routesFor(await release(6))).refresh()).ok).toBe(true);
    expect(store.floor?.version).toBe(6);
  });

  it("a held record behind the floor is not served", async () => {
    const store = memoryStore();
    await mk(store, routesFor(await release(1))).refresh();
    store.floor = { version: 2, approvalSha256: "b".repeat(64) };
    expect(await mk(store, {}).current()).toBeNull();
  });

  it("a held record with the floor's version but a different approval is not served", async () => {
    const store = memoryStore();
    await mk(store, routesFor(await release(1))).refresh();
    store.floor = { version: 1, approvalSha256: "b".repeat(64) };
    expect(await mk(store, {}).current()).toBeNull();
  });

  it("serializes overlapping refreshes on one instance", async () => {
    const store = memoryStore();
    let calls = 0;
    const r = await release(1);
    const inner = server(routesFor(r));
    const cache = new ModsCatalogCache({ fetch: (async (...a: Parameters<typeof fetch>) => { calls++; return inner(...a); }) as typeof fetch, store, trust });
    const [a, b] = [cache.refresh(), cache.refresh()];
    expect(a).toBe(b);
    await a;
    expect(calls).toBe(2);
  });

  it("an older refresh finishing after a newer one cannot roll the store back", async () => {
    const store = memoryStore();
    const old = await release(1), fresh = await release(2);
    let releaseOld!: () => void;
    const gate = new Promise<void>((r) => { releaseOld = r; });
    const oldInner = server(routesFor(old));
    const slow = new ModsCatalogCache({
      fetch: (async (url: string, init: any) => { if (url.includes("/snapshots/")) await gate; return oldInner(url, init); }) as unknown as typeof fetch,
      store, trust,
    });
    const slowRun = slow.refresh();
    await new Promise((r) => setTimeout(r, 10));
    expect((await mk(store, routesFor(fresh)).refresh()).ok).toBe(true);
    releaseOld();
    expect((await slowRun).reason).toBe("rollback rejected");
    expect(store.floor?.version).toBe(2);
    expect((await mk(store, {}).current())).not.toBeNull();
  });

  it("a failed mods refresh performs no writes in the mods store", async () => {
    const store = memoryStore();
    const res = await mk(store, { [MODS_MANIFEST_PATH]: new Error("down") }).refresh();
    expect(res.ok).toBe(false);
    expect(store.writes).toBe(0);
    expect(store.floor).toBeNull();
  });

  it("stores snapshot bytes exactly (base64) so a stored record always re-verifies", async () => {
    const store = memoryStore();
    await mk(store, routesFor(await release(1))).refresh();
    expect(await mk(store, {}).current()).not.toBeNull();
  });
});
