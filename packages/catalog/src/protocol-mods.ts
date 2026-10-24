import { z } from "zod";
import {
  canonicalBytesV3,
  decodeBase64UrlV3,
  encodeBase64UrlV3,
  parseJsonV3,
  sha256V3,
  validateJsonV3,
  PRODUCTION_CATALOG_ORIGIN_V3,
  releaseKeysV3Schema,
} from "./protocol-v3";
import { MAX_MODS_CATALOG_BYTES } from "./mods-format";

/**
 * Signed envelope for the mods catalog. Same release key and trust anchors as protocol 3, but a
 * separate product, path and signing domain so a v3 signature can never authorize a mods catalog.
 */
export const MODS_PROTOCOL_VERSION = 1;
export const MODS_PRODUCT = "loadkit-mods-catalog";
export const MODS_MANIFEST_PATH = "/v3/mods/manifest.json";
export const MODS_MANIFEST_MAX_BYTES = 64 * 1024;
export const MODS_RELEASE_DOMAIN = "loadkit/mods-catalog-release-approval/v1\n";

export const modsSnapshotPath = (sha256: string) => `/v3/mods/snapshots/${sha256}.json`;

const integer = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).refine((n) => !Object.is(n, -0));
const positive = integer.refine((n) => n > 0);
const sha = z.string().regex(/^[0-9a-f]{64}$/);
const uuid = z.string().uuid().regex(/^[0-9a-f-]{36}$/);
const keyId = z.string().regex(/^[A-Za-z0-9_-]{1,80}$/);
const canonical64 = z.string().refine((v) => {
  try { decodeBase64UrlV3(v, 64); return true; } catch { return false; }
}, "Canonical Ed25519 signature required");

const predecessor = z.object({ version: integer, approvalSha256: sha.nullable() }).strict()
  .refine((v) => v.version !== 0 || v.approvalSha256 === null, "Empty predecessor cannot have an approval");
const snapshot = z.object({
  path: z.string(),
  sha256: sha,
  size: integer.refine((n) => n >= 1 && n <= MAX_MODS_CATALOG_BYTES),
}).strict().refine((v) => v.path === modsSnapshotPath(v.sha256), "Exact snapshot path required");

const environment = z.enum(["production", "local-test"]);
const origin = z.string().refine((value) => {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.origin === value && url.username === "" && url.password === "";
  } catch { return false; }
}, "Exact HTTPS origin required");

const header = { protocolVersion: z.literal(MODS_PROTOCOL_VERSION), product: z.literal(MODS_PRODUCT) };
const fields = { environment, catalogOrigin: origin, releaseId: uuid, version: positive, predecessor, catalogSha256: sha, snapshot };
const entry = z.object({ keyId, signature: canonical64 }).strict();

const advances = (v: { version: number; predecessor: { version: number } }) => v.version > v.predecessor.version;
const productionOrigin = (v: { environment: string; catalogOrigin: string }) =>
  v.environment !== "production" || v.catalogOrigin === PRODUCTION_CATALOG_ORIGIN_V3;
export const modsApprovalPayloadSchema = z.object({ ...header, ...fields }).strict()
  .refine(advances, "Release version must advance").refine(productionOrigin, "Production catalog origin is fixed");
export const modsApprovalSchema = z.object({ ...fields, signatures: z.array(entry).min(1).max(4) }).strict()
  .refine(advances, "Release version must advance").refine(productionOrigin, "Production catalog origin is fixed");
export const modsManifestSchema = z.object({ ...header, approval: modsApprovalSchema }).strict();
export type ModsApprovalPayload = z.infer<typeof modsApprovalPayloadSchema>;
export type ModsManifest = z.infer<typeof modsManifestSchema>;
/** Same release keys / environment / origin anchors as protocol 3, plus a bundled mods version floor. */
export const modsTrustSchema = z.object({
  environment,
  catalogOrigin: origin,
  releaseKeys: releaseKeysV3Schema,
  minimumModsReleaseVersion: positive,
}).strict().refine(productionOrigin, "Production catalog origin is fixed");
export type ModsTrust = z.infer<typeof modsTrustSchema>;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function payloadOf(manifest: ModsManifest): ModsApprovalPayload {
  const { signatures: _signatures, ...rest } = manifest.approval;
  return { protocolVersion: manifest.protocolVersion, product: manifest.product, ...rest };
}
export function modsSigningBytes(payload: unknown): Uint8Array {
  const parsed = validateJsonV3(modsApprovalPayloadSchema, payload, MODS_MANIFEST_MAX_BYTES);
  return encoder.encode(MODS_RELEASE_DOMAIN + decoder.decode(canonicalBytesV3(modsApprovalPayloadSchema, parsed)));
}

/** Local release tool only. Returns one signature entry; assemble the manifest with {@link buildModsManifest}. */
export async function signModsApproval(id: string, payload: unknown, privateKey: CryptoKey): Promise<{ keyId: string; signature: string }> {
  if (privateKey.type !== "private" || privateKey.algorithm.name !== "Ed25519" || !privateKey.usages.includes("sign"))
    throw new Error("Ed25519 signing key required");
  const sig = await crypto.subtle.sign("Ed25519", privateKey, modsSigningBytes(payload).slice().buffer);
  return validateJsonV3(entry, { keyId: id, signature: encodeBase64UrlV3(new Uint8Array(sig)) });
}

export function buildModsManifest(payload: ModsApprovalPayload, signatures: Array<{ keyId: string; signature: string }>): ModsManifest {
  const { protocolVersion, product, ...rest } = validateJsonV3(modsApprovalPayloadSchema, payload);
  return validateJsonV3(modsManifestSchema, { protocolVersion, product, approval: { ...rest, signatures } }, MODS_MANIFEST_MAX_BYTES);
}

export function parseModsManifest(input: string | Uint8Array): ModsManifest {
  return validateJsonV3(modsManifestSchema, parseJsonV3(input, MODS_MANIFEST_MAX_BYTES), MODS_MANIFEST_MAX_BYTES);
}

/** Identity of the signed content, independent of which keys signed it. */
export const modsApprovalSha256 = (manifest: ModsManifest) => sha256V3(modsSigningBytes(payloadOf(manifest)));

async function verifyOne(publicKey: string, signature: string, bytes: Uint8Array): Promise<boolean> {
  try {
    const key = await crypto.subtle.importKey("raw", decodeBase64UrlV3(publicKey, 32).slice().buffer, "Ed25519", false, ["verify"]);
    return await crypto.subtle.verify("Ed25519", key, decodeBase64UrlV3(signature, 64).slice().buffer, bytes.slice().buffer);
  } catch { return false; }
}

/** Requires at least one valid signature from a trusted release key (the same anchors v3 uses). */
export async function verifyModsManifest(input: unknown, trustInput: ModsTrust): Promise<{ manifest: ModsManifest; approvalSha256: string }> {
  const trust = validateJsonV3(modsTrustSchema, trustInput);
  const manifest = validateJsonV3(modsManifestSchema, input, MODS_MANIFEST_MAX_BYTES);
  const a = manifest.approval;
  if (a.environment !== trust.environment || a.catalogOrigin !== trust.catalogOrigin ||
      a.version < trust.minimumModsReleaseVersion) throw new Error("Mods release trust mismatch");
  const bytes = modsSigningBytes(payloadOf(manifest));
  for (const { keyId: id, signature } of manifest.approval.signatures) {
    const key = Object.hasOwn(trust.releaseKeys, id) ? trust.releaseKeys[id] : undefined;
    if (key?.role === "release" && await verifyOne(key.publicKey, signature, bytes))
      return { manifest, approvalSha256: await sha256V3(bytes) };
  }
  throw new Error("No valid trusted mods catalog signature");
}
