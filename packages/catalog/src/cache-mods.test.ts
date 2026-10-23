import { createHash, randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { ModsCatalogCache, type ModsCacheRecord, type ModsCacheStore } from "./cache-mods";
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
const trust = { catalogOrigin: ORIGIN, releaseKeys: { "release-test": { role: "release" as const, publicKey: await pub(pair) } } };

async function release(version: number, prev: { version: number; approvalSha256: string | null } = { version: 0, approvalSha256: null },
  opts: { key?: CryptoKeyPair; patch?: (m: any) => void } = {}) {
  const catalog = parseModsCatalog({ schemaVersion: 1, mods: [] });
  const text = JSON.stringify(catalog);
  const snapSha = sha(text);
  const payload: ModsApprovalPayload = {
    protocolVersion: 1, product: "loadkit-mods-catalog", releaseId: randomUUID(), version, predecessor: prev,
    catalogSha256: await modsCatalogSha256(catalog),
    snapshot: { path: modsSnapshotPath(snapSha), sha256: snapSha, size: text.length },
  };
  const manifest: any = buildModsManifest(payload, [await signModsApproval("release-test", payload, (opts.key ?? pair).privateKey)]);
  opts.patch?.(manifest);
  return { manifest, text, snapSha };
}

function memoryStore(initial: ModsCacheRecord | null = null) {
  const s = { record: initial, writes: 0 } as { record: ModsCacheRecord | null; writes: number } & ModsCacheStore;
  s.read = async () => s.record;
  s.write = async (r) => { s.record = r; s.writes++; };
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
  new ModsCatalogCache({ fetch: server(routes), store, trust, now: () => 1 });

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
    store.record = { ...store.record!, snapshot: store.record!.snapshot + " " };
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
});
