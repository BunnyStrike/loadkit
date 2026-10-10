import { z } from "zod";
import { catalogV2Schema } from "./catalog-format-v2";
import { canonicalBytesV3, parseJsonV3, readJsonBytesV3, validateJsonV3 } from "./strict-json-v3";
export { canonicalBytesV3, parseJsonV3, readJsonBytesV3, validateJsonV3 } from "./strict-json-v3";

export const APPROVAL_MAX_BYTES_V3 = 8 * 1024;
export const POLICY_MAX_BYTES_V3 = 1024 * 1024;
export const MANIFEST_MAX_BYTES_V3 = 2 * 1024 * 1024;
export const POLICY_MAX_IDS_V3 = 20_000;
export const POLICY_LIFETIME_MS_V3 = 86_400_000;
export const FUTURE_SKEW_MS_V3 = 300_000;
export const RELEASE_DOMAIN_V3 = "loadkit/catalog-release-approval/v3\n";
export const POLICY_DOMAIN_V3 = "loadkit/catalog-live-policy/v3\n";
export const PRODUCTION_CATALOG_ORIGIN_V3 = "https://dl.getloadkit.com";
const encoder = new TextEncoder();
const integer = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).refine((n) => !Object.is(n, -0));
const positive = integer.refine((n) => n > 0);
const uuid = z.string().uuid().regex(/^[0-9a-f-]{36}$/);
const sha = z.string().regex(/^[0-9a-f]{64}$/);
const keyId = z.string().regex(/^[A-Za-z0-9_-]{1,80}$/);
const environment = z.enum(["production", "local-test"]);

export function encodeBase64UrlV3(bytes: Uint8Array): string {
  let raw = "";
  for (const byte of bytes) raw += String.fromCharCode(byte);
  return btoa(raw).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
export function decodeBase64UrlV3(value: string, length: number): Uint8Array {
  if (typeof value !== "string" || !Number.isSafeInteger(length) || length < 0 ||
      value.length !== Math.ceil(length * 8 / 6) || !/^[A-Za-z0-9_-]*$/.test(value))
    throw new Error("Invalid canonical base64url");
  const raw = atob(value.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - value.length % 4) % 4));
  const bytes = Uint8Array.from(raw, (ch) => ch.charCodeAt(0));
  if (bytes.byteLength !== length || encodeBase64UrlV3(bytes) !== value)
    throw new Error("Invalid canonical base64url");
  return bytes;
}
const encoded = (length: number) => z.string().refine((value) => {
  try { decodeBase64UrlV3(value, length); return true; } catch { return false; }
}, "Canonical Ed25519 encoding required");
export const publicKeyV3Schema = encoded(32);
const signature = encoded(64);
const origin = z.string().refine((value) => {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.origin === value && url.username === "" && url.password === "";
  } catch { return false; }
}, "Exact HTTPS origin required");
export const policyAuthorityV3Schema = z.object({ epoch: positive, keyId, publicKey: publicKeyV3Schema }).strict();
const predecessor = z.object({ version: integer, approvalSha256: sha.nullable() }).strict()
  .refine((value) => value.version !== 0 || value.approvalSha256 === null, "Empty predecessor cannot have an approval");
const snapshot = z.object({ path: z.string(), sha256: sha, size: integer.refine((n) => n >= 512 && n <= 33_554_432) }).strict()
  .refine((value) => value.path === `/v3/catalog/snapshots/${value.sha256}.sqlite`, "Exact snapshot path required");
const common = {
  protocolVersion: z.literal(3),
  product: z.literal("loadkit-readonly-catalog"),
  environment,
  automaticApply: z.literal(false),
};
export const releaseApprovalPayloadV3Schema = z.object({
  ...common,
  purpose: z.literal("catalog-release-approval"),
  catalogOrigin: origin,
  releaseId: uuid,
  version: positive,
  predecessor,
  approvedAt: integer,
  catalogSchemaVersion: z.literal(2),
  minClientProtocol: z.literal(3),
  catalogSha256: sha,
  snapshot,
  policyAuthority: policyAuthorityV3Schema,
}).strict().refine((v) => v.version > v.predecessor.version, "Release version must advance")
  .refine((v) => v.environment !== "production" || v.catalogOrigin === PRODUCTION_CATALOG_ORIGIN_V3,
    "Production catalog origin is fixed");
export const releaseApprovalV3Schema = z.object({ keyId, payload: releaseApprovalPayloadV3Schema, signature }).strict();
const ids = z.array(uuid).max(POLICY_MAX_IDS_V3).refine((value) => value.every((id, i) => i === 0 || value[i - 1] < id),
  "Recipe IDs must be sorted and unique");
export const livePolicyPayloadV3Schema = z.object({
  ...common,
  purpose: z.literal("catalog-live-policy"),
  approvalSha256: sha,
  policyEpoch: positive,
  generation: integer,
  issuedAt: integer,
  expiresAt: integer,
  permanentRevokedRecipeIds: ids,
  snapshotRevokedRecipeIds: ids,
  deniedRecipeIds: ids,
}).strict().superRefine((v, ctx) => {
  const all = [...v.permanentRevokedRecipeIds, ...v.snapshotRevokedRecipeIds, ...v.deniedRecipeIds];
  if (all.length > POLICY_MAX_IDS_V3 || new Set(all).size !== all.length)
    ctx.addIssue({ code: "custom", message: "Policy arrays must be disjoint with at most 20000 total IDs" });
  if (v.issuedAt % 3_600_000 !== 0 || v.expiresAt - v.issuedAt !== POLICY_LIFETIME_MS_V3)
    ctx.addIssue({ code: "custom", message: "Policy must start on the UTC hour and last exactly 24 hours" });
});
export const livePolicyV3Schema = z.object({ keyId, payload: livePolicyPayloadV3Schema, signature }).strict();
export const manifestV3Schema = z.object({ protocolVersion: z.literal(3), approval: releaseApprovalV3Schema, policy: livePolicyV3Schema }).strict();
export type ReleaseApprovalPayloadV3 = z.infer<typeof releaseApprovalPayloadV3Schema>;
export type ReleaseApprovalV3 = z.infer<typeof releaseApprovalV3Schema>;
export type LivePolicyPayloadV3 = z.infer<typeof livePolicyPayloadV3Schema>;
export type LivePolicyV3 = z.infer<typeof livePolicyV3Schema>;
export type ManifestV3 = z.infer<typeof manifestV3Schema>;
export type PolicyAuthorityV3 = z.infer<typeof policyAuthorityV3Schema>;

function boundedCanonical<T>(schema: z.ZodType<T>, input: unknown, max: number): Uint8Array {
  return canonicalBytesV3(schema, input, max);
}
export const approvalBytesV3 = (input: unknown) => boundedCanonical(releaseApprovalV3Schema, input, APPROVAL_MAX_BYTES_V3);
export const policyBytesV3 = (input: unknown) => boundedCanonical(livePolicyV3Schema, input, POLICY_MAX_BYTES_V3);
export function manifestBytesV3(input: unknown): Uint8Array {
  const value = validateJsonV3(manifestV3Schema, input, MANIFEST_MAX_BYTES_V3);
  approvalBytesV3(value.approval); policyBytesV3(value.policy);
  return boundedCanonical(manifestV3Schema, value, MANIFEST_MAX_BYTES_V3);
}
export function parseReleaseApprovalV3(input: string | Uint8Array): ReleaseApprovalV3 {
  return validateJsonV3(releaseApprovalV3Schema, parseJsonV3(input, APPROVAL_MAX_BYTES_V3), APPROVAL_MAX_BYTES_V3);
}
export function parseLivePolicyV3(input: string | Uint8Array): LivePolicyV3 {
  return validateJsonV3(livePolicyV3Schema, parseJsonV3(input, POLICY_MAX_BYTES_V3), POLICY_MAX_BYTES_V3);
}
export function parseManifestV3(input: string | Uint8Array): ManifestV3 {
  return validateJsonV3(manifestV3Schema, parseJsonV3(input, MANIFEST_MAX_BYTES_V3,
    { approval: APPROVAL_MAX_BYTES_V3, policy: POLICY_MAX_BYTES_V3 }), MANIFEST_MAX_BYTES_V3);
}
export async function readReleaseApprovalV3(stream: ReadableStream<Uint8Array>): Promise<ReleaseApprovalV3> {
  return parseReleaseApprovalV3(await readJsonBytesV3(stream, APPROVAL_MAX_BYTES_V3));
}
export async function readLivePolicyV3(stream: ReadableStream<Uint8Array>): Promise<LivePolicyV3> {
  return parseLivePolicyV3(await readJsonBytesV3(stream, POLICY_MAX_BYTES_V3));
}
export async function readManifestV3(stream: ReadableStream<Uint8Array>): Promise<ManifestV3> {
  return parseManifestV3(await readJsonBytesV3(stream, MANIFEST_MAX_BYTES_V3));
}

/** WebCrypto only: this entry point has no Node, storage, environment, or private-key defaults. */
export async function sha256V3(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", Uint8Array.from(bytes).buffer);
  return Array.from(new Uint8Array(digest), (n) => n.toString(16).padStart(2, "0")).join("");
}
export const approvalSha256V3 = (input: unknown) => sha256V3(approvalBytesV3(input));
export async function catalogSha256V3(input: unknown): Promise<string> {
  return sha256V3(boundedCanonical(catalogV2Schema, input, 1_500_000));
}
export async function manifestEtagV3(input: unknown): Promise<string> {
  return `"${await sha256V3(manifestBytesV3(input))}"`;
}
function signingBytes<T>(schema: z.ZodType<T>, domain: string, id: string, payload: unknown): Uint8Array {
  return encoder.encode(domain + new TextDecoder().decode(canonicalBytesV3(z.object({ keyId, payload: schema }).strict(), { keyId: id, payload })));
}
export const releaseSigningBytesV3 = (id: string, payload: unknown) => signingBytes(releaseApprovalPayloadV3Schema, RELEASE_DOMAIN_V3, id, payload);
export const policySigningBytesV3 = (id: string, payload: unknown) => signingBytes(livePolicyPayloadV3Schema, POLICY_DOMAIN_V3, id, payload);
function assertSigningKey(key: CryptoKey): void {
  if (key.type !== "private" || key.algorithm.name !== "Ed25519" || !key.usages.includes("sign"))
    throw new Error("Ed25519 signing key required");
}
/** Only the reviewed local tool may call this for production releases; never expose as a service. */
export async function signReleaseApprovalV3(id: string, payload: unknown, privateKey: CryptoKey): Promise<ReleaseApprovalV3> {
  const parsed = validateJsonV3(releaseApprovalPayloadV3Schema, payload, APPROVAL_MAX_BYTES_V3);
  assertSigningKey(privateKey);
  const sig = await crypto.subtle.sign("Ed25519", privateKey, releaseSigningBytesV3(id, parsed).slice().buffer);
  const envelope = { keyId: id, payload: parsed, signature: encodeBase64UrlV3(new Uint8Array(sig)) };
  approvalBytesV3(envelope);
  return envelope;
}
export async function signLivePolicyV3(id: string, payload: unknown, privateKey: CryptoKey): Promise<LivePolicyV3> {
  const parsed = validateJsonV3(livePolicyPayloadV3Schema, payload, POLICY_MAX_BYTES_V3);
  assertSigningKey(privateKey);
  const sig = await crypto.subtle.sign("Ed25519", privateKey, policySigningBytesV3(id, parsed).slice().buffer);
  const envelope = { keyId: id, payload: parsed, signature: encodeBase64UrlV3(new Uint8Array(sig)) };
  policyBytesV3(envelope);
  return envelope;
}
async function verifySignature(publicKey: string, signature: string, bytes: Uint8Array): Promise<void> {
  const key = await crypto.subtle.importKey("raw", decodeBase64UrlV3(publicKey, 32).slice().buffer, "Ed25519", false, ["verify"]);
  if (!await crypto.subtle.verify("Ed25519", key, decodeBase64UrlV3(signature, 64).slice().buffer, bytes.slice().buffer))
    throw new Error("Invalid protocol 3 signature");
}
const releaseKey = z.object({ role: z.literal("release"), publicKey: publicKeyV3Schema }).strict();
export const releaseKeysV3Schema = z.record(keyId, releaseKey).refine((v) => Object.keys(v).length > 0, "Release trust is required");
export const trustV3Schema = z.object({
  environment,
  catalogOrigin: origin,
  releaseKeys: releaseKeysV3Schema,
  minimumReleaseVersion: positive,
  minimumPolicyEpoch: positive,
  legacyPredecessor: z.object({ version: integer, snapshotSha256: sha.nullable() }).strict()
    .refine((v) => (v.version === 0) === (v.snapshotSha256 === null), "Exact legacy checkpoint required"),
}).strict().refine((v) => v.environment !== "production" || v.catalogOrigin === PRODUCTION_CATALOG_ORIGIN_V3);
export type TrustV3 = z.infer<typeof trustV3Schema>;

/** Provisioning must use separate public keys, even when IDs or purposes differ. */
export function assertSeparateKeyRolesV3(releaseKeys: unknown, policyAuthorities: readonly unknown[]): void {
  const releases = validateJsonV3(releaseKeysV3Schema, releaseKeys);
  const policies = validateJsonV3(z.array(policyAuthorityV3Schema), policyAuthorities);
  const publicKeys = new Set(Object.values(releases).map((key) => key.publicKey));
  for (const policy of policies) {
    if (publicKeys.has(policy.publicKey)) throw new Error("Release and policy keys must differ");
  }
}

/** Authenticates only the immutable release; it never establishes current policy or storage health. */
export async function verifyReleaseApprovalV3(input: unknown, trustInput: TrustV3): Promise<{ approval: ReleaseApprovalV3; approvalSha256: string }> {
  const approval = validateJsonV3(releaseApprovalV3Schema, input, APPROVAL_MAX_BYTES_V3);
  const trust = validateJsonV3(trustV3Schema, trustInput);
  const payload = approval.payload;
  if (payload.environment !== trust.environment || payload.catalogOrigin !== trust.catalogOrigin ||
      payload.version < trust.minimumReleaseVersion || payload.policyAuthority.epoch < trust.minimumPolicyEpoch)
    throw new Error("Release trust mismatch");
  if (payload.predecessor.approvalSha256 === null && payload.predecessor.version !== trust.legacyPredecessor.version)
    throw new Error("Unknown legacy predecessor");
  const key = Object.hasOwn(trust.releaseKeys, approval.keyId) ? trust.releaseKeys[approval.keyId] : undefined;
  if (!key || key.role !== "release") throw new Error("Unknown release key");
  assertSeparateKeyRolesV3(trust.releaseKeys, [payload.policyAuthority]);
  await verifySignature(key.publicKey, approval.signature, releaseSigningBytesV3(approval.keyId, payload));
  return { approval, approvalSha256: await approvalSha256V3(approval) };
}
export function assertPolicyFreshnessV3(input: unknown, now: number): LivePolicyPayloadV3 {
  const policy = validateJsonV3(livePolicyPayloadV3Schema, input, POLICY_MAX_BYTES_V3);
  validateJsonV3(integer, now);
  if (policy.issuedAt - now > FUTURE_SKEW_MS_V3 || policy.expiresAt <= now)
    throw new Error("Catalog policy is not fresh");
  return policy;
}

/** Re-verifies both roles every call, including a caller's cached response after HTTP 304.
 * Durable client floors/known predecessor digests and cumulative denials belong to the cache layer. */
export async function verifyManifestV3(input: unknown, trustInput: TrustV3, now: number): Promise<{
  manifest: ManifestV3; approvalSha256: string; etag: string;
}> {
  const manifest = validateJsonV3(manifestV3Schema, input, MANIFEST_MAX_BYTES_V3);
  const { approval, approvalSha256 } = await verifyReleaseApprovalV3(manifest.approval, trustInput);
  const policy = manifest.policy;
  const authority = approval.payload.policyAuthority;
  if (policy.keyId !== authority.keyId || policy.payload.approvalSha256 !== approvalSha256 ||
      policy.payload.policyEpoch !== authority.epoch || policy.payload.environment !== approval.payload.environment)
    throw new Error("Catalog policy binding mismatch");
  await verifySignature(authority.publicKey, policy.signature, policySigningBytesV3(policy.keyId, policy.payload));
  assertPolicyFreshnessV3(policy.payload, now);
  return { manifest, approvalSha256, etag: await manifestEtagV3(manifest) };
}

/** Historical evidence ONLY. This does not establish admission, freshness, lineage,
 * snapshot integrity or storage health. In particular, old policy witnesses remain
 * verifiable after bundled minima increase. The cache must check lineage separately.
 * Never substitute this result for verifyManifestV3 on a network admission path. */
export async function authenticateHistoricalManifestV3(input: unknown, trustInput: TrustV3): Promise<{
  kind: "historical-evidence"; manifest: ManifestV3; approvalSha256: string;
}> {
  const manifest = validateJsonV3(manifestV3Schema, input, MANIFEST_MAX_BYTES_V3);
  // Also enforce each envelope's own bound, not only the combined manifest bound.
  approvalBytesV3(manifest.approval);
  policyBytesV3(manifest.policy);
  const trust = validateJsonV3(trustV3Schema, trustInput);
  const approval = manifest.approval;
  const payload = approval.payload;
  if (payload.environment !== trust.environment || payload.catalogOrigin !== trust.catalogOrigin)
    throw new Error("Release trust mismatch");
  const key = Object.hasOwn(trust.releaseKeys, approval.keyId) ? trust.releaseKeys[approval.keyId] : undefined;
  if (!key || key.role !== "release") throw new Error("Unknown release key");
  assertSeparateKeyRolesV3(trust.releaseKeys, [payload.policyAuthority]);
  await verifySignature(key.publicKey, approval.signature, releaseSigningBytesV3(approval.keyId, payload));
  const approvalSha256 = await approvalSha256V3(approval);
  const policy = manifest.policy;
  const authority = payload.policyAuthority;
  if (policy.keyId !== authority.keyId || policy.payload.approvalSha256 !== approvalSha256 ||
      policy.payload.policyEpoch !== authority.epoch || policy.payload.environment !== payload.environment)
    throw new Error("Catalog policy binding mismatch");
  await verifySignature(authority.publicKey, policy.signature, policySigningBytesV3(policy.keyId, policy.payload));
  return { kind: "historical-evidence", manifest, approvalSha256 };
}
