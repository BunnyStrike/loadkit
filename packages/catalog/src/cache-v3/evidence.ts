import { z } from "zod";
import {
  APPROVAL_MAX_BYTES_V3, POLICY_MAX_BYTES_V3, authenticateHistoricalManifestV3,
  approvalBytesV3, parseReleaseApprovalV3, parseLivePolicyV3, policyBytesV3,
  sha256V3, validateJsonV3, type ManifestV3,
} from "../protocol-v3";
import { CacheFailureV3, cacheIdentityV3Schema, protocolTrustV3, type CacheTrustV3 } from "./trust";

export const CACHE_EVIDENCE_MAX_BYTES_V3 = 32 * 1024 * 1024;
export const CACHE_DENIAL_MAX_ENTRIES_V3 = 20_000;
// Every valid envelope is larger than 128 bytes. This structural ceiling cannot
// exclude evidence that fits the byte budget; it bounds malformed row arrays.
export const CACHE_MAX_EVIDENCE_RECORDS_V3 = CACHE_EVIDENCE_MAX_BYTES_V3 / 128;
// Bounded serialized state includes escaped envelope strings and derived indexes.
export const CACHE_STATE_MAX_BYTES_V3 = 96 * 1024 * 1024;
const sha = z.string().regex(/^[0-9a-f]{64}$/);
const integer = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).refine(n => !Object.is(n, -0));
const uuid = z.string().uuid().regex(/^[0-9a-f-]{36}$/);
const witness = z.object({ recipeId: uuid, policySha256: sha }).strict();
export const cacheDerivedV3Schema = z.object({
  currentPolicySha256: sha.nullable(),
  highestReleaseVersion: integer,
  highestReleaseApprovalSha256: sha.nullable(),
  highestPolicyEpoch: integer,
  highestPolicyGeneration: integer,
  maximumIssuedAt: integer,
  globalDenials: z.array(witness).max(CACHE_DENIAL_MAX_ENTRIES_V3),
  scopedDenials: z.array(witness.extend({ approvalSha256: sha }).strict()).max(CACHE_DENIAL_MAX_ENTRIES_V3),
}).strict();
export type CacheDerivedV3 = z.infer<typeof cacheDerivedV3Schema>;
export const cacheStateV3Schema = z.object({
  stateVersion: z.literal(1),
  identity: cacheIdentityV3Schema,
  // A trust/config update cannot silently erase the initialized lineage anchor.
  legacyPredecessor: z.object({ version: integer, snapshotSha256: sha.nullable() }).strict(),
  approvals: z.array(z.object({ sha256: sha, envelope: z.string().max(APPROVAL_MAX_BYTES_V3) }).strict()).max(CACHE_MAX_EVIDENCE_RECORDS_V3),
  policies: z.array(z.object({ sha256: sha, envelope: z.string().max(POLICY_MAX_BYTES_V3) }).strict()).max(CACHE_MAX_EVIDENCE_RECORDS_V3),
  acceptedPolicyDigests: z.array(sha).max(CACHE_MAX_EVIDENCE_RECORDS_V3),
  evidenceBytes: integer.max(CACHE_EVIDENCE_MAX_BYTES_V3),
  derived: cacheDerivedV3Schema,
}).strict();
export type CacheStateV3 = z.infer<typeof cacheStateV3Schema>;
export interface AuthenticatedEvidenceV3 {
  kind: "authenticated-history-without-snapshot";
  state: CacheStateV3;
  manifests: Map<string, ManifestV3>;
}

/** Pure decoding/authentication only. Never treats missing/damaged state as empty. */
export async function authenticateCacheEvidenceV3(input: unknown, trust: CacheTrustV3): Promise<AuthenticatedEvidenceV3> {
  let state: CacheStateV3;
  try { state = validateJsonV3(cacheStateV3Schema, input, CACHE_STATE_MAX_BYTES_V3); }
  catch { throw new CacheFailureV3("state", "Malformed or oversized catalog cache state"); }
  const approvals = new Map<string, ReturnType<typeof parseReleaseApprovalV3>>();
  const policies = new Map<string, ReturnType<typeof parseLivePolicyV3>>();
  let evidenceBytes = 0;
  const count = (bytes: Uint8Array) => {
    evidenceBytes += bytes.length;
    if (evidenceBytes > CACHE_EVIDENCE_MAX_BYTES_V3)
      throw new CacheFailureV3("capacity", "Catalog cache evidence capacity exceeded");
  };
  // Check the complete byte budget before cryptography or retaining parsed envelopes.
  for (const row of [...state.approvals, ...state.policies]) count(new TextEncoder().encode(row.envelope));
  if (evidenceBytes !== state.evidenceBytes)
    throw new CacheFailureV3("state", "Catalog cache evidence accounting mismatch");
  try {
    for (const row of state.approvals) {
      if (approvals.has(row.sha256)) throw new Error("Duplicate approval evidence");
      const approval = parseReleaseApprovalV3(row.envelope);
      const bytes = approvalBytesV3(approval);
      if (new TextDecoder().decode(bytes) !== row.envelope || await sha256V3(bytes) !== row.sha256)
        throw new Error("Noncanonical or changed approval evidence");
      approvals.set(row.sha256, approval);
    }
    for (const row of state.policies) {
      if (policies.has(row.sha256)) throw new Error("Duplicate policy evidence");
      const policy = parseLivePolicyV3(row.envelope);
      const bytes = policyBytesV3(policy);
      if (new TextDecoder().decode(bytes) !== row.envelope || await sha256V3(bytes) !== row.sha256)
        throw new Error("Noncanonical or changed policy evidence");
      policies.set(row.sha256, policy);
    }
    const manifests = new Map<string, ManifestV3>();
    const usedApprovals = new Set<string>();
    const protocolTrust = protocolTrustV3(trust);
    for (const digest of state.acceptedPolicyDigests) {
      if (manifests.has(digest)) throw new Error("Duplicate accepted policy evidence");
      const policy = policies.get(digest);
      const approval = policy && approvals.get(policy.payload.approvalSha256);
      if (!policy || !approval) throw new Error("Missing signed evidence");
      const result = await authenticateHistoricalManifestV3({ protocolVersion: 3, approval, policy }, protocolTrust);
      manifests.set(digest, result.manifest);
      usedApprovals.add(result.approvalSha256);
    }
    if (manifests.size !== policies.size || usedApprovals.size !== approvals.size)
      throw new Error("Unreferenced catalog evidence");
    return { kind: "authenticated-history-without-snapshot", state, manifests };
  } catch (error) {
    if (error instanceof CacheFailureV3) throw error;
    throw new CacheFailureV3("evidence", "Catalog cache signed evidence could not be authenticated");
  }
}
