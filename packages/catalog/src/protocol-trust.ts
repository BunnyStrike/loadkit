import { z } from "zod";
import {
  canonicalBytesV3,
  decodeBase64UrlV3,
  encodeBase64UrlV3,
  sha256V3,
  trustV3Schema,
  validateJsonV3,
  type TrustV3,
} from "./protocol-v3";
import { EXTRA_MAX_BYTES_V4 } from "./protocol-v4";

/**
 * `trust@1`: who stands behind each recipe of one exact catalog release, signed with the release key.
 *
 * - `official`: written and signed by the project.
 * - `verified`: a tester's recipe that passed the checks, a review and a run on real hardware.
 *
 * Only a level stated here lets an app apply a recipe by itself; the core catalog always says it may not. A recipe
 * without one is still signed and still applies when a person asks. There is deliberately no way to state
 * "unverified": older apps ignore this extra and would show such a recipe like any other, so an unverified recipe
 * must never be put in a signed catalog at all.
 *
 * The statement names the approval it is about, so it can never lend a level to another release. `revision`
 * lets levels be corrected without a new catalog release; the highest one an app has seen wins.
 */
export const TRUST_EXTRA_V4 = { name: "trust", version: 1 } as const;
export const TRUST_PRODUCT = "loadkit-recipe-trust";
export const TRUST_DOMAIN = "loadkit/recipe-trust/v1\n";
export const SIGNED_RECIPE_LEVELS = ["official", "verified"] as const;
export type SignedRecipeLevel = (typeof SIGNED_RECIPE_LEVELS)[number];

const sha = z.string().regex(/^[0-9a-f]{64}$/);
const keyId = z.string().regex(/^[A-Za-z0-9_-]{1,80}$/);
const signature = z.string().refine((value) => {
  try { decodeBase64UrlV3(value, 64); return true; } catch { return false; }
}, "Canonical Ed25519 signature required");

export const trustPayloadSchema = z.object({
  protocolVersion: z.literal(1),
  product: z.literal(TRUST_PRODUCT),
  environment: trustV3Schema.shape.environment,
  catalogOrigin: trustV3Schema.shape.catalogOrigin,
  coreApprovalSha256: sha,
  revision: z.number().int().min(1).max(1_000_000),
  recipes: z.array(z.object({ id: z.uuid().regex(/^[0-9a-f-]{36}$/), level: z.enum(SIGNED_RECIPE_LEVELS) }).strict()).max(700)
    .refine((list) => list.every((r, i) => i === 0 || list[i - 1].id < r.id), "Recipes must be sorted by id, each once"),
}).strict();
export const trustStatementSchema = z.object({ keyId, payload: trustPayloadSchema, signature }).strict();
export type TrustPayload = z.infer<typeof trustPayloadSchema>;
export type TrustStatement = z.infer<typeof trustStatementSchema>;
export type TrustAnchors = Pick<TrustV3, "environment" | "catalogOrigin" | "releaseKeys">;

export function trustSigningBytes(id: string, payload: unknown): Uint8Array {
  const signed = z.object({ keyId, payload: trustPayloadSchema }).strict();
  const body = canonicalBytesV3(signed, { keyId: id, payload }, EXTRA_MAX_BYTES_V4);
  return new TextEncoder().encode(TRUST_DOMAIN + new TextDecoder().decode(body));
}
/** Local release tool only. */
export async function signTrustStatement(id: string, payload: unknown, privateKey: CryptoKey): Promise<TrustStatement> {
  if (privateKey.type !== "private" || privateKey.algorithm.name !== "Ed25519" || !privateKey.usages.includes("sign"))
    throw new Error("Ed25519 signing key required");
  const bytes = trustSigningBytes(id, payload);
  const made = await crypto.subtle.sign("Ed25519", privateKey, bytes.slice().buffer);
  return validateJsonV3(trustStatementSchema, { keyId: id, payload, signature: encodeBase64UrlV3(new Uint8Array(made)) }, EXTRA_MAX_BYTES_V4);
}
/** Checks shape, environment, origin and signature. The caller checks which release it is about. */
export async function verifyTrustStatement(input: unknown, anchors: TrustAnchors): Promise<TrustStatement> {
  const statement = validateJsonV3(trustStatementSchema, input, EXTRA_MAX_BYTES_V4);
  const { payload } = statement;
  if (payload.environment !== anchors.environment || payload.catalogOrigin !== anchors.catalogOrigin)
    throw new Error("Recipe trust statement is for another catalog");
  const key = Object.hasOwn(anchors.releaseKeys, statement.keyId) ? anchors.releaseKeys[statement.keyId] : undefined;
  if (key?.role !== "release") throw new Error("Recipe trust statement is not signed by a trusted release key");
  const publicKey = await crypto.subtle.importKey("raw", decodeBase64UrlV3(key.publicKey, 32).slice().buffer, "Ed25519", false, ["verify"]);
  const valid = await crypto.subtle.verify("Ed25519", publicKey, decodeBase64UrlV3(statement.signature, 64).slice().buffer,
    trustSigningBytes(statement.keyId, payload).slice().buffer);
  if (!valid) throw new Error("Recipe trust statement signature is invalid");
  return statement;
}
/** Identity of a statement's content, for storage and conflict checks. */
export const trustStatementSha256 = (statement: TrustStatement) => sha256V3(trustSigningBytes(statement.keyId, statement.payload));
