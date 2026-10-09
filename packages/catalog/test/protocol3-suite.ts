import { z } from "zod";
import * as p from "../src/protocol-v3";
import golden from "./protocol3-golden.json";

export const fixtureV3 = golden;
export const trustV3 = (): p.TrustV3 => ({
  environment: "local-test", catalogOrigin: "https://catalog.example.test:8443",
  releaseKeys: { "release-synthetic": { role: "release", publicKey: golden.releasePublicKey } },
  minimumReleaseVersion: 1, minimumPolicyEpoch: 1,
  legacyPredecessor: { version: 0, snapshotSha256: null },
});
const encoder = new TextEncoder();
const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const clone = <T>(value: T): T => structuredClone(value);
const id = (n: number) => `abcdefab-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;
const now = golden.manifest.policy.payload.issuedAt;
const approval = () => clone(golden.manifest.approval);
const policy = () => clone(golden.manifest.policy);
const manifest = () => clone(golden.manifest);

// Test-runner injection lets the identical suite run in Node and workerd without
// importing a second version of Vitest into either harness.
export function protocol3Suite(it: any, expect: any): void {
  it("matches independent Node Ed25519 golden bytes, full approval hash and manifest ETag", async () => {
    expect(text(p.releaseSigningBytesV3(golden.manifest.approval.keyId, golden.manifest.approval.payload))).toBe(golden.releaseMessage);
    expect(text(p.policySigningBytesV3(golden.manifest.policy.keyId, golden.manifest.policy.payload))).toBe(golden.policyMessage);
    expect(text(p.approvalBytesV3(golden.manifest.approval))).toBe(golden.approvalCanonical);
    expect(text(p.policyBytesV3(golden.manifest.policy))).toBe(golden.policyCanonical);
    expect(text(p.manifestBytesV3(golden.manifest))).toBe(golden.manifestCanonical);
    expect(await p.approvalSha256V3(golden.manifest.approval)).toBe(golden.approvalSha256);
    expect(await p.catalogSha256V3({ schemaVersion: 2, games: [] })).toBe(golden.manifest.approval.payload.catalogSha256);
    expect(await p.manifestEtagV3(golden.manifest)).toBe(golden.etag);
    expect(await p.verifyManifestV3(golden.manifest, trustV3(), now)).toMatchObject({ approvalSha256: golden.approvalSha256, etag: golden.etag });
  });
  it("parses strings, UTF-8 subviews, and streams without altering JSON field order or signature", async () => {
    const bytes = encoder.encode("prefix" + golden.manifestCanonical + "suffix");
    expect(p.parseManifestV3(bytes.subarray(6, bytes.length - 6))).toEqual(golden.manifest);
    expect(p.parseReleaseApprovalV3(golden.approvalCanonical)).toEqual(approval());
    expect(p.parseLivePolicyV3(encoder.encode(golden.policyCanonical))).toEqual(policy());
    const bytes2 = encoder.encode(golden.manifestCanonical);
    const stream = new ReadableStream<Uint8Array>({ start(c) { for (let i = 0; i < bytes2.length; i += 13) c.enqueue(bytes2.slice(i, i + 13)); c.close(); } });
    expect(await p.readManifestV3(stream)).toEqual(manifest());
  });
  it("uses ASCII member order and preserves Unicode code points and array order", () => {
    const value = { z: ["é", "e\u0301", "🦇", "\u2028", "\n"], a: 9007199254740991, A: false, _: null };
    expect(text(p.canonicalBytesV3(z.unknown(), value))).toBe('{"A":false,"_":null,"a":9007199254740991,"z":["é","é","🦇","\u2028","\\n"]}');
    expect(text(p.canonicalBytesV3(z.unknown(), { "10": 10, "2": 2, "1": 1 }))).toBe('{"1":1,"10":10,"2":2}');
    const reversed = Object.fromEntries(Object.entries(approval()).reverse());
    expect(text(p.approvalBytesV3(reversed))).toBe(golden.approvalCanonical);
  });
  it.each([undefined, NaN, Infinity, -Infinity, -0, 1.5, Number.MAX_SAFE_INTEGER + 1,
    { a: undefined }, [undefined], new Array(1), new Date(), new Map(), 1n, () => 1,
    { a: "\ud800" }, { a: "\udc00" }, { "é": 1 }])("canonicalizer rejects non-protocol value %# before schema transformations", (value: unknown) => {
    expect(() => p.canonicalBytesV3(z.unknown(), value)).toThrow();
  });
  it("rejects hidden properties and accessors without executing them", () => {
    const array: any = [1]; array.extra = undefined;
    expect(() => p.canonicalBytesV3(z.unknown(), array)).toThrow();
    const hidden = Object.defineProperty({}, "hidden", { value: undefined });
    expect(() => p.canonicalBytesV3(z.unknown(), hidden)).toThrow();
    let accessed = false;
    const getter = Object.defineProperty({}, "a", { enumerable: true, get() { accessed = true; return 1; } });
    expect(() => p.canonicalBytesV3(z.unknown(), getter)).toThrow();
    expect(accessed).toBe(false);
  });
  it("refuses array subclasses and custom prototypes without calling inherited methods", () => {
    let accessed = false;
    const custom = Object.setPrototypeOf([1], { map() { accessed = true; return ["0"]; } });
    expect(() => p.canonicalBytesV3(z.unknown(), custom)).toThrow();
    class CustomArray extends Array {}
    Object.defineProperty(CustomArray.prototype, "map", { get() { accessed = true; return () => ["0"]; } });
    expect(() => p.canonicalBytesV3(z.unknown(), new CustomArray(1))).toThrow();
    expect(accessed).toBe(false);
  });
  it.each(["symbol", "hidden", "getter"])("object-input wrappers refuse %s before schema access", async (mode: string) => {
    let accessed = false;
    const contaminate = <T extends object>(value: T): T => {
      if (mode === "symbol") Object.defineProperty(value, Symbol("untrusted"), { value: 1 });
      if (mode === "hidden") Object.defineProperty(value, "untrusted", { value: 1 });
      if (mode === "getter") {
        const key = Object.keys(value)[0];
        const original = (value as any)[key];
        Object.defineProperty(value, key, { enumerable: true, get() { accessed = true; return original; } });
      }
      return value;
    };
    const pair = await crypto.subtle.generateKey("Ed25519", true, ["sign", "verify"]) as CryptoKeyPair;
    const calls = [
      () => p.approvalBytesV3(contaminate(approval())),
      () => p.policyBytesV3(contaminate(policy())),
      () => p.manifestBytesV3(contaminate(manifest())),
      () => p.approvalSha256V3(contaminate(approval())),
      () => p.manifestEtagV3(contaminate(manifest())),
      () => p.catalogSha256V3(contaminate({ schemaVersion: 2, games: [] })),
      () => p.signReleaseApprovalV3("release-synthetic", contaminate(approval().payload), pair.privateKey),
      () => p.signLivePolicyV3("policy-synthetic", contaminate(policy().payload), pair.privateKey),
      () => p.releaseSigningBytesV3("release-synthetic", contaminate(approval().payload)),
      () => p.policySigningBytesV3("policy-synthetic", contaminate(policy().payload)),
      () => p.verifyReleaseApprovalV3(contaminate(approval()), trustV3()),
      () => p.verifyReleaseApprovalV3(approval(), contaminate(trustV3())),
      () => p.verifyManifestV3(contaminate(manifest()), trustV3(), now),
      () => p.verifyManifestV3(manifest(), contaminate(trustV3()), now),
      () => p.assertPolicyFreshnessV3(contaminate(policy().payload), now),
      () => p.assertSeparateKeyRolesV3(contaminate(trustV3().releaseKeys), [approval().payload.policyAuthority]),
      () => p.assertSeparateKeyRolesV3(trustV3().releaseKeys, [contaminate(approval().payload.policyAuthority)]),
      () => p.assertSeparateKeyRolesV3(trustV3().releaseKeys, contaminate([approval().payload.policyAuthority])),
    ];
    for (const call of calls) await expect(Promise.resolve().then(call)).rejects.toThrow(/Invalid protocol 3 JSON/);
    expect(accessed).toBe(false);
    const nested = manifest(); contaminate(nested.approval.payload.snapshot);
    await expect(p.verifyManifestV3(nested, trustV3(), now)).rejects.toThrow(/Invalid protocol 3 JSON/);
    expect(accessed).toBe(false);
  });
  it("rejects silent defaults, stripping, coercion and schema transforms", () => {
    expect(() => p.canonicalBytesV3(z.object({ a: z.string().default("x") }), {})).toThrow();
    expect(() => p.canonicalBytesV3(z.object({ a: z.string() }), { a: "x", extra: 1 })).toThrow();
    expect(() => p.canonicalBytesV3(z.coerce.number(), "1")).toThrow();
    expect(() => p.canonicalBytesV3(z.string().transform(() => "changed"), "x")).toThrow();
  });
  it.each(['{"a":1,"a":2}', '{"a":1,"\\u0061":2}', '{"x":{"a":1,"a":1}}',
    '1.0', '1e3', '1E0', '-0', '01', '+1', '9007199254740992', '1.', '.1', 'NaN', 'Infinity',
    '[1,]', '{"a":1,}', '{"a":undefined}', 'true false', '\ufeff{}', '"\\ud800"', '"\\udc00"', '"\\ud800x"'])
    ("rejects ambiguous JSON spelling %#", (raw: string) => { expect(() => p.parseJsonV3(raw, 1024)).toThrow(); });
  it("rejects malformed UTF-8, BOM and literal lone surrogates; accepts valid escaped pairs", () => {
    for (const bytes of [new Uint8Array([0xff]), new Uint8Array([0x22, 0xc0, 0xaf, 0x22]),
      new Uint8Array([0xef, 0xbb, 0xbf, 0x7b, 0x7d]), new Uint8Array([0x22, 0xed, 0xa0, 0x80, 0x22])])
      expect(() => p.parseJsonV3(bytes, 1024)).toThrow();
    expect(() => p.parseJsonV3('"\ud800"', 1024)).toThrow();
    expect(p.parseJsonV3('"\\ud83e\\udd87"', 1024)).toBe("🦇");
    expect(() => p.parseJsonV3("[".repeat(66) + "0" + "]".repeat(66), 1024)).toThrow();
  });
  it("rejects escaped duplicate protocol fields, including nested keys", () => {
    expect(() => p.parseReleaseApprovalV3(golden.approvalCanonical.replace('"keyId":', '"keyId":"other","\\u006beyId":'))).toThrow();
    expect(() => p.parseManifestV3(golden.manifestCanonical.replace('"size":16384', '"size":16384,"size":16384'))).toThrow();
  });
  it.each(["1.0", "1e0", "-0", "9007199254740992"])("rejects numeric spellings inside a valid envelope: %s", (raw: string) => {
    expect(() => p.parseReleaseApprovalV3(golden.approvalCanonical.replace('"version":7', `"version":${raw}`))).toThrow();
  });
  it("bounds actual UTF-8 bytes and exact independent envelope and combined limits", () => {
    const atLimit = golden.approvalCanonical + " ".repeat(p.APPROVAL_MAX_BYTES_V3 - golden.approvalCanonical.length);
    expect(p.parseReleaseApprovalV3(atLimit)).toEqual(approval());
    expect(() => p.parseReleaseApprovalV3(atLimit + " ")).toThrow(/limit/);
    expect(() => p.parseJsonV3('"' + "é".repeat(10) + '"', 21)).toThrow(/limit/);
    expect(() => p.parseLivePolicyV3(golden.policyCanonical + " ".repeat(p.POLICY_MAX_BYTES_V3))).toThrow(/limit/);
    expect(() => p.parseManifestV3(golden.manifestCanonical + " ".repeat(p.MANIFEST_MAX_BYTES_V3))).toThrow(/limit/);
    const largeApproval = golden.approvalCanonical.replace('"payload":', '"payload":' + " ".repeat(p.APPROVAL_MAX_BYTES_V3));
    expect(() => p.parseManifestV3(`{"protocolVersion":3,"approval":${largeApproval},"policy":${golden.policyCanonical}}`)).toThrow(/member byte limit/);
    const largePolicy = golden.policyCanonical.replace('"payload":', '"payload":' + " ".repeat(p.POLICY_MAX_BYTES_V3));
    expect(() => p.parseManifestV3(`{"protocolVersion":3,"approval":${golden.approvalCanonical},"policy":${largePolicy}}`)).toThrow(/member byte limit/);
  });
  it("bounds streamed bytes before retaining a chunk and refuses without awaiting hanging cancellation", async () => {
    let canceled = false;
    const stream = new ReadableStream<Uint8Array>({ start(c) { c.enqueue(new Uint8Array(6)); c.enqueue(new Uint8Array(5)); }, cancel() { canceled = true; return new Promise(() => {}); } });
    await expect(p.readJsonBytesV3(stream, 10)).rejects.toThrow(/limit/);
    expect(canceled).toBe(true);
    expect(stream.locked).toBe(false);
    const rejecting = new ReadableStream<Uint8Array>({ start(c) { c.enqueue(new Uint8Array(11)); }, cancel() { throw new Error("hook failure"); } });
    await expect(p.readJsonBytesV3(rejecting, 10)).rejects.toThrow(/limit/);
  });
  it("supports empty and one-byte chunks with bounded storage and copies reused buffers", async () => {
    let next = 0;
    const reused = new Uint8Array(1);
    const stream = new ReadableStream<Uint8Array>({ pull(c) {
      if (next === 40) { c.close(); return; }
      if (next % 2 === 0) c.enqueue(new Uint8Array());
      else { reused[0] = next; c.enqueue(reused); }
      next++;
    } });
    expect([...await p.readJsonBytesV3(stream, 20)]).toEqual(Array.from({ length: 20 }, (_, i) => i * 2 + 1));
  });
  it.each(["privateMetadata", "approved", "sourceUrl", "policy"])("rejects unknown approval fields at all levels: %s", (field: string) => {
    for (const target of ["envelope", "payload", "snapshot", "predecessor", "policyAuthority"]) {
      const a: any = approval();
      const object = target === "envelope" ? a : target === "payload" ? a.payload : a.payload[target];
      object[field] = "untrusted";
      expect(() => p.parseReleaseApprovalV3(JSON.stringify(a))).toThrow();
    }
  });
  it("rejects policy/manifest unknown fields and missing arrays instead of defaulting them", () => {
    const m: any = manifest(); m.policy.payload.allowRecipeIds = [];
    expect(() => p.parseManifestV3(JSON.stringify(m))).toThrow();
    delete m.policy.payload.allowRecipeIds;
    delete m.policy.payload.deniedRecipeIds;
    expect(() => p.parseManifestV3(JSON.stringify(m))).toThrow();
    const v: any = manifest(); v.extra = true;
    expect(() => p.parseManifestV3(JSON.stringify(v))).toThrow();
  });
  it.each(["https://dl.getloadkit.com/", "http://dl.getloadkit.com", "https://dl.getloadkit.com:443",
    "https://user@dl.getloadkit.com", "https://dl.getloadkit.com?", "https://dl.getloadkit.com#",
    "https://DL.GETLOADKIT.COM", "https://dl.getloadkit.com/path", " https://dl.getloadkit.com"])
    ("rejects origin alias %s", (catalogOrigin: string) => {
      expect(p.releaseApprovalPayloadV3Schema.safeParse({ ...approval().payload, catalogOrigin }).success).toBe(false);
    });
  it("pins production origin and keeps local-test trust separate", async () => {
    expect(p.releaseApprovalPayloadV3Schema.safeParse({ ...approval().payload, environment: "production" }).success).toBe(false);
    expect(p.releaseApprovalPayloadV3Schema.safeParse({ ...approval().payload, environment: "production", catalogOrigin: p.PRODUCTION_CATALOG_ORIGIN_V3 }).success).toBe(true);
    await expect(p.verifyManifestV3(manifest(), { ...trustV3(), environment: "production", catalogOrigin: p.PRODUCTION_CATALOG_ORIGIN_V3 }, now)).rejects.toThrow();
    await expect(p.verifyManifestV3(manifest(), { ...trustV3(), catalogOrigin: "https://different.example.test" }, now)).rejects.toThrow();
  });
  it.each([0, -1, -0, 1.5, "7", Number.MAX_SAFE_INTEGER + 1, Infinity, NaN])("refuses invalid release version %#", (version: unknown) => {
    expect(p.releaseApprovalPayloadV3Schema.safeParse({ ...approval().payload, version }).success).toBe(false);
  });
  it("validates safe integer boundaries and forward predecessor relation", () => {
    expect(p.releaseApprovalPayloadV3Schema.safeParse({ ...approval().payload, version: Number.MAX_SAFE_INTEGER }).success).toBe(true);
    const a = approval().payload;
    expect(p.releaseApprovalPayloadV3Schema.safeParse({ ...a, predecessor: { version: 7, approvalSha256: "b".repeat(64) } }).success).toBe(false);
    expect(p.releaseApprovalPayloadV3Schema.safeParse({ ...a, predecessor: { version: 0, approvalSha256: "b".repeat(64) } }).success).toBe(false);
    expect(p.releaseApprovalPayloadV3Schema.safeParse({ ...a, approvedAt: -0 }).success).toBe(false);
  });
  it.each(["/v2/catalog/snapshots/", "/v3/catalog/snapshots/../", "https://catalog.example.test/v3/catalog/snapshots/"])
    ("rejects snapshot path substitution %s", (prefix: string) => {
      const a = approval().payload;
      expect(p.releaseApprovalPayloadV3Schema.safeParse({ ...a, snapshot: { ...a.snapshot, path: `${prefix}${a.snapshot.sha256}.sqlite` } }).success).toBe(false);
    });
  it("requires exact snapshot hash/path/size and canonical UUIDs", () => {
    for (const change of [
      (a: any) => { a.snapshot.sha256 = "b".repeat(64); },
      (a: any) => { a.snapshot.path += "?"; },
      (a: any) => { a.snapshot.path += "/"; },
      (a: any) => { a.snapshot.path = a.snapshot.path.replace("aaaa", "%61aaa"); },
      (a: any) => { a.releaseId = a.releaseId.toUpperCase(); },
      (a: any) => { a.catalogSha256 = "A".repeat(64); },
      (a: any) => { a.snapshot.size = 511; },
      (a: any) => { a.snapshot.size = 33554433; },
      (a: any) => { a.automaticApply = true; },
      (a: any) => { a.minClientProtocol = 2; },
    ]) { const a = approval().payload; change(a); expect(p.releaseApprovalPayloadV3Schema.safeParse(a).success).toBe(false); }
  });
  it("requires canonical public keys/signatures, including unused base64 bits", () => {
    const good = approval();
    const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    const aliased = good.signature.slice(0, -1) + alphabet[alphabet.indexOf(good.signature.at(-1)!) + 1];
    expect(() => p.decodeBase64UrlV3(aliased, 64)).toThrow();
    expect(p.releaseApprovalV3Schema.safeParse({ ...good, signature: aliased }).success).toBe(false);
    for (const signature of [good.signature + "=", good.signature.slice(1), good.signature.replace(/./, "+"), " ".repeat(86)])
      expect(p.releaseApprovalV3Schema.safeParse({ ...good, signature }).success).toBe(false);
    const pub = good.payload.policyAuthority.publicKey;
    const badPub = pub.slice(0, -1) + alphabet[alphabet.indexOf(pub.at(-1)!) + 1];
    expect(p.publicKeyV3Schema.safeParse(badPub).success).toBe(false);
    expect(p.encodeBase64UrlV3(p.decodeBase64UrlV3(pub, 32))).toBe(pub);
  });
  it("requires sorted, unique, mutually disjoint ID arrays with one aggregate cap", () => {
    const payload = policy().payload;
    for (const arrays of [
      { permanentRevokedRecipeIds: [id(2), id(1)] },
      { permanentRevokedRecipeIds: [id(1), id(1)] },
      { permanentRevokedRecipeIds: [id(1)], snapshotRevokedRecipeIds: [id(1)] },
      { snapshotRevokedRecipeIds: [id(1)], deniedRecipeIds: [id(1)] },
      { permanentRevokedRecipeIds: [id(1)], deniedRecipeIds: [id(1)] },
      { deniedRecipeIds: [id(1).toUpperCase()] },
    ]) expect(p.livePolicyPayloadV3Schema.safeParse({ ...payload, ...arrays }).success).toBe(false);
    const global = Array.from({ length: 8000 }, (_, i) => id(i));
    const scoped = Array.from({ length: 8000 }, (_, i) => id(i + 8000));
    const denied = Array.from({ length: 4000 }, (_, i) => id(i + 16000));
    const max = { ...payload, permanentRevokedRecipeIds: global, snapshotRevokedRecipeIds: scoped, deniedRecipeIds: denied };
    expect(p.livePolicyPayloadV3Schema.safeParse(max).success).toBe(true);
    expect(p.livePolicyPayloadV3Schema.safeParse({ ...max, deniedRecipeIds: [...denied, id(20000)] }).success).toBe(false);
  });
  it("requires an hour-aligned exact 24-hour interval without overflow", () => {
    const payload = policy().payload;
    for (const change of [ { issuedAt: now + 1 }, { expiresAt: payload.expiresAt - 1 },
      { expiresAt: payload.expiresAt + 1 }, { issuedAt: -0 },
      { issuedAt: Number.MAX_SAFE_INTEGER, expiresAt: Number.MAX_SAFE_INTEGER + 86400000 } ])
      expect(p.livePolicyPayloadV3Schema.safeParse({ ...payload, ...change }).success).toBe(false);
    expect(() => p.assertPolicyFreshnessV3(payload, now - 300000)).not.toThrow();
    expect(() => p.assertPolicyFreshnessV3(payload, now - 300001)).toThrow(/fresh/);
    expect(() => p.assertPolicyFreshnessV3(payload, payload.expiresAt - 1)).not.toThrow();
    expect(() => p.assertPolicyFreshnessV3(payload, payload.expiresAt)).toThrow(/fresh/);
    expect(() => p.assertPolicyFreshnessV3(payload, NaN)).toThrow();
  });
  it("separates structural parsing from authenticity and fresh authority, including cached 304 reuse", async () => {
    const m = manifest(); m.policy.signature = p.encodeBase64UrlV3(new Uint8Array(64));
    expect(p.parseManifestV3(JSON.stringify(m))).toEqual(m);
    await expect(p.verifyManifestV3(m, trustV3(), now)).rejects.toThrow(/signature/);
    await expect(p.verifyManifestV3(manifest(), trustV3(), golden.manifest.policy.payload.expiresAt)).rejects.toThrow(/fresh/);
    expect(await p.verifyReleaseApprovalV3(approval(), trustV3())).toHaveProperty("approvalSha256", golden.approvalSha256);
  });
  it("refuses key ID substitution even when aliases resolve to the same public key", async () => {
    const m = manifest(); m.approval.keyId = "alias";
    const trust = trustV3(); trust.releaseKeys.alias = trust.releaseKeys["release-synthetic"];
    await expect(p.verifyManifestV3(m, trust, now)).rejects.toThrow(/signature/);
    const p2 = manifest(); p2.policy.keyId = "different";
    await expect(p.verifyManifestV3(p2, trustV3(), now)).rejects.toThrow(/binding/);
  });
  it("refuses changed payload, approval digest, policy epoch, product, environment and purpose", async () => {
    for (const change of [
      (m: any) => { m.approval.payload.catalogSha256 = "b".repeat(64); },
      (m: any) => { m.policy.payload.approvalSha256 = "b".repeat(64); },
      (m: any) => { m.policy.payload.policyEpoch++; },
      (m: any) => { m.policy.payload.environment = "production"; },
      (m: any) => { m.policy.payload.product = "another-product"; },
      (m: any) => { m.approval.payload.purpose = "catalog-live-policy"; },
      (m: any) => { m.policy.payload.purpose = "catalog-release-approval"; },
      (m: any) => { m.policy.payload.deniedRecipeIds = []; },
      (m: any) => { m.approval.payload.approvedAt++; },
    ]) { const m = manifest(); change(m); await expect(p.verifyManifestV3(m, trustV3(), now)).rejects.toThrow(); }
  });
  it("enforces bundled version/epoch floors and the explicit legacy bootstrap version", async () => {
    await expect(p.verifyManifestV3(manifest(), { ...trustV3(), minimumReleaseVersion: 8 }, now)).rejects.toThrow();
    await expect(p.verifyManifestV3(manifest(), { ...trustV3(), minimumPolicyEpoch: 3 }, now)).rejects.toThrow();
    await expect(p.verifyManifestV3(manifest(), { ...trustV3(), legacyPredecessor: { version: 1, snapshotSha256: "b".repeat(64) } }, now)).rejects.toThrow(/predecessor/);
    await expect(p.verifyManifestV3(manifest(), { ...trustV3(), releaseKeys: {} }, now)).rejects.toThrow();
  });
  it("refuses policy-role trust and equal public keys across roles regardless of IDs", async () => {
    const bad: any = trustV3(); bad.releaseKeys["release-synthetic"].role = "policy";
    await expect(p.verifyManifestV3(manifest(), bad, now)).rejects.toThrow();
    expect(() => p.assertSeparateKeyRolesV3(trustV3().releaseKeys, [{ epoch: 1, keyId: "different", publicKey: golden.releasePublicKey }])).toThrow(/differ/);
    expect(() => p.assertSeparateKeyRolesV3(trustV3().releaseKeys, [approval().payload.policyAuthority])).not.toThrow();
  });
  it("refuses correctly signed policy substitution independently of signature validation", async () => {
    const release = await crypto.subtle.generateKey("Ed25519", true, ["sign", "verify"]) as CryptoKeyPair;
    const live = await crypto.subtle.generateKey("Ed25519", true, ["sign", "verify"]) as CryptoKeyPair;
    const unbound = await crypto.subtle.generateKey("Ed25519", true, ["sign", "verify"]) as CryptoKeyPair;
    const pub = async (key: CryptoKey) => p.encodeBase64UrlV3(new Uint8Array(await crypto.subtle.exportKey("raw", key) as ArrayBuffer));
    const payload = approval().payload; payload.policyAuthority.publicKey = await pub(live.publicKey);
    const approved = await p.signReleaseApprovalV3("release-synthetic", payload, release.privateKey);
    const livePayload = policy().payload; livePayload.approvalSha256 = await p.approvalSha256V3(approved);
    const trust = trustV3(); trust.releaseKeys["release-synthetic"].publicKey = await pub(release.publicKey);
    for (const change of [
      { approvalSha256: "b".repeat(64) }, { policyEpoch: livePayload.policyEpoch + 1 }, { environment: "production" },
    ]) {
      const signed = await p.signLivePolicyV3("policy-synthetic", { ...livePayload, ...change }, live.privateKey);
      expect(await crypto.subtle.verify("Ed25519", live.publicKey, p.decodeBase64UrlV3(signed.signature, 64), p.policySigningBytesV3(signed.keyId, signed.payload))).toBe(true);
      await expect(p.verifyManifestV3({ protocolVersion: 3, approval: approved, policy: signed }, trust, now)).rejects.toThrow(/binding/);
    }
    const wrongId = await p.signLivePolicyV3("unbound-id", livePayload, live.privateKey);
    await expect(p.verifyManifestV3({ protocolVersion: 3, approval: approved, policy: wrongId }, trust, now)).rejects.toThrow(/binding/);
    const wrongKey = await p.signLivePolicyV3("policy-synthetic", livePayload, unbound.privateKey);
    expect(await crypto.subtle.verify("Ed25519", unbound.publicKey, p.decodeBase64UrlV3(wrongKey.signature, 64), p.policySigningBytesV3(wrongKey.keyId, wrongKey.payload))).toBe(true);
    await expect(p.verifyManifestV3({ protocolVersion: 3, approval: approved, policy: wrongKey }, trust, now)).rejects.toThrow(/signature/);
  });
  it("signs fresh synthetic envelopes with role-specific domains and verifies both", async () => {
    const release = await crypto.subtle.generateKey("Ed25519", true, ["sign", "verify"]) as CryptoKeyPair;
    const live = await crypto.subtle.generateKey("Ed25519", true, ["sign", "verify"]) as CryptoKeyPair;
    const pub = async (key: CryptoKey) => p.encodeBase64UrlV3(new Uint8Array(await crypto.subtle.exportKey("raw", key) as ArrayBuffer));
    const payload = approval().payload; payload.policyAuthority.publicKey = await pub(live.publicKey);
    const approved = await p.signReleaseApprovalV3("release-synthetic", payload, release.privateKey);
    const livePayload = policy().payload; livePayload.approvalSha256 = await p.approvalSha256V3(approved);
    const signed = await p.signLivePolicyV3("policy-synthetic", livePayload, live.privateKey);
    const trust = trustV3(); trust.releaseKeys["release-synthetic"].publicKey = await pub(release.publicKey);
    expect(await p.verifyManifestV3({ protocolVersion: 3, approval: approved, policy: signed }, trust, now)).toHaveProperty("approvalSha256", livePayload.approvalSha256);
    // Independent platform crypto verifies the helper-produced bytes and refuses domain substitution.
    expect(await crypto.subtle.verify("Ed25519", release.publicKey, p.decodeBase64UrlV3(approved.signature, 64), p.releaseSigningBytesV3(approved.keyId, approved.payload))).toBe(true);
    const wrongDomain = encoder.encode(golden.releaseMessage.replace(p.RELEASE_DOMAIN_V3, p.POLICY_DOMAIN_V3));
    const key = await crypto.subtle.importKey("raw", p.decodeBase64UrlV3(golden.releasePublicKey, 32), "Ed25519", false, ["verify"]);
    expect(await crypto.subtle.verify("Ed25519", key, p.decodeBase64UrlV3(approval().signature, 64), wrongDomain)).toBe(false);
    await expect(p.signReleaseApprovalV3("release-synthetic", payload, release.publicKey)).rejects.toThrow(/key/);
  });
}
