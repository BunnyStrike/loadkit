import { z } from "zod";
import {
  canonicalBytesV3, parseJsonV3, sha256V3, trustV3Schema, validateJsonV3,
  type TrustV3,
} from "../protocol-v3";

export const CACHE_CONFIG_MAX_BYTES_V3 = 65_536;
export const cacheIdentityV3Schema = z.object({
  protocolVersion: z.literal(3),
  product: z.literal("loadkit-readonly-catalog"),
  environment: z.enum(["production", "local-test"]),
  catalogOrigin: z.string(),
}).strict();
export type CacheIdentityV3 = z.infer<typeof cacheIdentityV3Schema>;
export const cacheTrustV3Schema = trustV3Schema.safeExtend({
  protocolVersion: z.literal(3),
  product: z.literal("loadkit-readonly-catalog"),
}).strict();
export type CacheTrustV3 = z.infer<typeof cacheTrustV3Schema>;

export type CacheFailureCodeV3 = "configuration" | "evidence" | "state" | "lineage" |
  "rollback" | "equivocation" | "capacity" | "freshness" | "admission";
export class CacheFailureV3 extends Error {
  constructor(readonly code: CacheFailureCodeV3, message: string) {
    super(message);
    this.name = "CacheFailureV3";
  }
}
/** Main-only public configuration. No renderer or environment defaults. */
export function validateCacheTrustV3(input: unknown): CacheTrustV3 {
  try { return validateJsonV3(cacheTrustV3Schema, input, CACHE_CONFIG_MAX_BYTES_V3); }
  catch { throw new CacheFailureV3("configuration", "Invalid protocol 3 cache trust configuration"); }
}
export function parseCacheTrustV3(input: string | Uint8Array): CacheTrustV3 {
  try { return validateCacheTrustV3(parseJsonV3(input, CACHE_CONFIG_MAX_BYTES_V3)); }
  catch { throw new CacheFailureV3("configuration", "Invalid protocol 3 cache trust configuration"); }
}
export function protocolTrustV3(input: CacheTrustV3): TrustV3 {
  const { protocolVersion: _protocol, product: _product, ...trust } = validateCacheTrustV3(input);
  return trust;
}
/** Keys, minima and bootstrap configuration deliberately cannot reset identity. */
export function cacheIdentityV3(input: CacheTrustV3): CacheIdentityV3 {
  const trust = validateCacheTrustV3(input);
  return { protocolVersion: 3, product: trust.product, environment: trust.environment, catalogOrigin: trust.catalogOrigin };
}
export async function cacheNamespaceV3(input: CacheTrustV3): Promise<string> {
  return sha256V3(canonicalBytesV3(cacheIdentityV3Schema, cacheIdentityV3(input)));
}
