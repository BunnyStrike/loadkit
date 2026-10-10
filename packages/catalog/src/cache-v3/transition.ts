import {
  FUTURE_SKEW_MS_V3, approvalBytesV3, authenticateHistoricalManifestV3,
  canonicalBytesV3, manifestV3Schema, parseManifestV3, policyBytesV3, sha256V3,
  type ManifestV3,
} from "../protocol-v3";
import {
  CACHE_DENIAL_MAX_ENTRIES_V3, CACHE_EVIDENCE_MAX_BYTES_V3, CACHE_STATE_MAX_BYTES_V3,
  authenticateCacheEvidenceV3, cacheDerivedV3Schema, cacheStateV3Schema,
  type CacheDerivedV3, type CacheStateV3,
} from "./evidence";
import {
  CacheFailureV3, cacheIdentityV3, cacheIdentityV3Schema, protocolTrustV3,
  validateCacheTrustV3, type CacheTrustV3,
} from "./trust";

function emptyDerived(): CacheDerivedV3 {
  return { currentPolicySha256: null, highestReleaseVersion: 0, highestReleaseApprovalSha256: null,
    highestPolicyEpoch: 0, highestPolicyGeneration: 0, maximumIssuedAt: 0,
    globalDenials: [], scopedDenials: [] };
}
/** Explicit first-use value, not a filesystem initialization or repair operation.
 * The future storage layer must establish first use independently before calling. */
export function createEmptyCacheStateV3(trustInput: CacheTrustV3): CacheStateV3 {
  const trust = validateCacheTrustV3(trustInput);
  return { stateVersion: 1, identity: cacheIdentityV3(trust), legacyPredecessor: { ...trust.legacyPredecessor },
    approvals: [], policies: [], acceptedPolicyDigests: [], evidenceBytes: 0, derived: emptyDerived() };
}
function text(bytes: Uint8Array): string { return new TextDecoder().decode(bytes); }
function validNow(now: number): void {
  if (!Number.isSafeInteger(now) || now < 0 || Object.is(now, -0))
    throw new CacheFailureV3("freshness", "Invalid local catalog clock");
}
function arrays(manifest: ManifestV3): string {
  const p = manifest.policy.payload;
  return JSON.stringify([p.permanentRevokedRecipeIds, p.snapshotRevokedRecipeIds, p.deniedRecipeIds]);
}

/** Replays authenticated acceptances; no current-time/minimum checks on history. */
function replay(manifests: Map<string, ManifestV3>, trust: CacheTrustV3): CacheDerivedV3 {
  const derived = emptyDerived();
  const versions = new Map<number, string>();
  const tuples = new Map<string, string>();
  const global = new Map<string, string>();
  const scoped = new Map<string, { approvalSha256: string; recipeId: string; policySha256: string }>();
  for (const [policyDigest, manifest] of manifests) {
    const release = manifest.approval.payload;
    const policy = manifest.policy.payload;
    const digest = policy.approvalSha256;
    if (release.version < derived.highestReleaseVersion || policy.policyEpoch < derived.highestPolicyEpoch ||
        policy.generation < derived.highestPolicyGeneration || policy.issuedAt < derived.maximumIssuedAt)
      throw new CacheFailureV3("rollback", "Catalog release, policy or clock floor would decrease");
    if (release.version === derived.highestReleaseVersion && digest !== derived.highestReleaseApprovalSha256)
      throw new CacheFailureV3("equivocation", "Equal release version has a different approval");
    // Authenticated predecessor references are retained knowledge too, even
    // when the client skipped that release and never downloaded its snapshot.
    const retainedOwn = versions.get(release.version);
    if (retainedOwn !== undefined && retainedOwn !== digest)
      throw new CacheFailureV3("lineage", "Release conflicts with retained predecessor evidence");
    const predecessor = release.predecessor;
    const known = versions.get(predecessor.version);
    if (known !== undefined && predecessor.approvalSha256 !== known)
      throw new CacheFailureV3("lineage", "Known predecessor approval differs");
    if (predecessor.approvalSha256 === null &&
        (predecessor.version !== trust.legacyPredecessor.version || known !== undefined))
      throw new CacheFailureV3("lineage", "Unknown or protocol 3 legacy predecessor");
    const tuple = `${digest}:${policy.policyEpoch}:${policy.generation}`;
    const denialArrays = arrays(manifest);
    if (tuples.has(tuple) && tuples.get(tuple) !== denialArrays)
      throw new CacheFailureV3("equivocation", "Policy denial arrays changed at the same tuple");
    tuples.set(tuple, denialArrays);
    versions.set(release.version, digest);
    if (predecessor.approvalSha256 !== null) versions.set(predecessor.version, predecessor.approvalSha256);
    for (const id of policy.permanentRevokedRecipeIds) if (!global.has(id)) global.set(id, policyDigest);
    for (const id of policy.snapshotRevokedRecipeIds) {
      const key = `${digest}:${id}`;
      if (!scoped.has(key)) scoped.set(key, { approvalSha256: digest, recipeId: id, policySha256: policyDigest });
    }
    if (global.size + scoped.size > CACHE_DENIAL_MAX_ENTRIES_V3)
      throw new CacheFailureV3("capacity", "Catalog cache permanent denial capacity exceeded");
    derived.currentPolicySha256 = policyDigest;
    derived.highestReleaseVersion = release.version;
    derived.highestReleaseApprovalSha256 = digest;
    derived.highestPolicyEpoch = policy.policyEpoch;
    derived.highestPolicyGeneration = policy.generation;
    derived.maximumIssuedAt = policy.issuedAt;
  }
  derived.globalDenials = [...global].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
    .map(([recipeId, policySha256]) => ({ recipeId, policySha256 }));
  derived.scopedDenials = [...scoped].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([, row]) => row);
  return derived;
}
export interface EnvelopeSelectionV3 {
  // Envelope-only eligibility is never authority to expose unverified snapshot bytes.
  snapshotVerified: false;
  eligible: boolean;
  policyFresh: boolean;
  reason: "empty" | "admission" | "clock-behind" | "policy-future" | "policy-expired" | "fresh";
}
function selection(manifest: ManifestV3 | null, state: CacheStateV3, trust: CacheTrustV3, now: number): EnvelopeSelectionV3 {
  validNow(now);
  const base = { snapshotVerified: false as const, eligible: false, policyFresh: false };
  if (!manifest) return { ...base, reason: "empty" };
  if (manifest.approval.payload.version < trust.minimumReleaseVersion ||
      manifest.approval.payload.policyAuthority.epoch < trust.minimumPolicyEpoch)
    return { ...base, reason: "admission" };
  if (state.derived.maximumIssuedAt - now > FUTURE_SKEW_MS_V3)
    return { ...base, eligible: true, reason: "clock-behind" };
  if (manifest.policy.payload.issuedAt - now > FUTURE_SKEW_MS_V3)
    return { ...base, eligible: true, reason: "policy-future" };
  if (manifest.policy.payload.expiresAt <= now)
    return { ...base, eligible: true, reason: "policy-expired" };
  return { ...base, eligible: true, policyFresh: true, reason: "fresh" };
}
export interface EvaluatedCacheStateV3 {
  kind: "authenticated-history-without-snapshot";
  state: CacheStateV3;
  current: ManifestV3 | null;
  selection: EnvelopeSelectionV3;
}
/** Input is always reauthenticated. A prior result/boolean is never trusted.
 * Admission refusal is returned separately, so refresh can recover valid history
 * with a newer eligible head after minima updates; corrupt evidence still throws. */
export async function evaluateCacheStateV3(input: unknown, trustInput: CacheTrustV3, now: number): Promise<EvaluatedCacheStateV3> {
  const trust = validateCacheTrustV3(trustInput);
  const { state, manifests } = await authenticateCacheEvidenceV3(input, trust);
  if (text(canonicalBytesV3(cacheIdentityV3Schema, state.identity)) !== text(canonicalBytesV3(cacheIdentityV3Schema, cacheIdentityV3(trust))))
    throw new CacheFailureV3("state", "Catalog cache identity mismatch");
  if (state.legacyPredecessor.version !== trust.legacyPredecessor.version ||
      state.legacyPredecessor.snapshotSha256 !== trust.legacyPredecessor.snapshotSha256)
    throw new CacheFailureV3("lineage", "Catalog cache bootstrap configuration changed; trusted recovery required");
  const derived = replay(manifests, trust);
  if (text(canonicalBytesV3(cacheDerivedV3Schema, derived)) !== text(canonicalBytesV3(cacheDerivedV3Schema, state.derived)))
    throw new CacheFailureV3("state", "Catalog cache derived state does not match signed evidence");
  const current = derived.currentPolicySha256 ? manifests.get(derived.currentPolicySha256)! : null;
  return { kind: "authenticated-history-without-snapshot", state, current, selection: selection(current, state, trust, now) };
}

/** Pure proposal only. Before commit, the caller MUST verify complete snapshot
 * bytes/schema/hash/descriptors and re-evaluate against state under a writer lock.
 * This function does not persist, fetch, select guidance or grant install authority. */
export async function proposeCacheTransitionV3(input: unknown, candidateInput: unknown, trustInput: CacheTrustV3, now: number): Promise<{
  kind: "uncommitted-cache-proposal"; state: CacheStateV3; manifest: ManifestV3; automaticApply: false;
}> {
  const trust = validateCacheTrustV3(trustInput);
  // Copy caller-owned candidate bytes/object before the first await.
  let candidate: ManifestV3;
  try {
    candidate = typeof candidateInput === "string" || candidateInput instanceof Uint8Array
      ? parseManifestV3(candidateInput) : parseManifestV3(canonicalBytesV3(manifestV3Schema, candidateInput, 2 * 1024 * 1024));
  } catch { throw new CacheFailureV3("evidence", "Invalid candidate manifest"); }
  const evaluated = await evaluateCacheStateV3(input, trust, now);
  const state = evaluated.state;
  let authenticated: Awaited<ReturnType<typeof authenticateHistoricalManifestV3>>;
  try { authenticated = await authenticateHistoricalManifestV3(candidate, protocolTrustV3(trust)); }
  catch { throw new CacheFailureV3("evidence", "Candidate manifest could not be authenticated"); }
  const eligibility = selection(authenticated.manifest, state, trust, now);
  if (!eligibility.eligible) throw new CacheFailureV3("admission", "Candidate release is below configured minima");
  if (!eligibility.policyFresh) throw new CacheFailureV3("freshness", "Candidate policy is not fresh under the persisted clock floor");
  const approvalBytes = approvalBytesV3(candidate.approval);
  const policyBytes = policyBytesV3(candidate.policy);
  const approvalDigest = authenticated.approvalSha256;
  const policyDigest = await sha256V3(policyBytes);
  // Replaying an old exact policy after advancing still must pass current floors.
  const { manifests } = await authenticateCacheEvidenceV3(state, trust);
  const proposedSequence = new Map(manifests);
  if (proposedSequence.has(policyDigest)) {
    // Append under a unique internal map key to evaluate reoffering, then discard
    // that temporary key. Serialized duplicate evidence is never admitted.
    proposedSequence.set(`${policyDigest}:reoffer`, candidate);
  } else proposedSequence.set(policyDigest, candidate);
  const proposedDerived = replay(proposedSequence, trust);
  proposedDerived.currentPolicySha256 = policyDigest;
  const addApproval = !state.approvals.some(row => row.sha256 === approvalDigest);
  const addPolicy = !state.policies.some(row => row.sha256 === policyDigest);
  const evidenceBytes = state.evidenceBytes + (addApproval ? approvalBytes.length : 0) + (addPolicy ? policyBytes.length : 0);
  if (evidenceBytes > CACHE_EVIDENCE_MAX_BYTES_V3)
    throw new CacheFailureV3("capacity", "Catalog cache evidence capacity exceeded");
  const next: CacheStateV3 = {
    ...state,
    approvals: addApproval ? [...state.approvals, { sha256: approvalDigest, envelope: text(approvalBytes) }] : state.approvals,
    policies: addPolicy ? [...state.policies, { sha256: policyDigest, envelope: text(policyBytes) }] : state.policies,
    acceptedPolicyDigests: addPolicy ? [...state.acceptedPolicyDigests, policyDigest] : state.acceptedPolicyDigests,
    evidenceBytes, derived: proposedDerived,
  };
  // Defend serialized shape/byte limit too; neither caller input nor prior state mutates.
  const result = parseStateCopy(next);
  return { kind: "uncommitted-cache-proposal", state: result, manifest: candidate, automaticApply: false };
}
function parseStateCopy(state: CacheStateV3): CacheStateV3 {
  // Returning a plain data copy permits durable storage later without a "verified" marker.
  const bytes = canonicalBytesV3(cacheStateV3Schema, state, CACHE_STATE_MAX_BYTES_V3);
  return JSON.parse(text(bytes)) as CacheStateV3;
}

/** Filter metadata only after the future cache has independently verified bytes.
 * Caller receives denial identities, never a positive allow-list/install authority. */
export function deniedRecipeIdsV3(evaluated: EvaluatedCacheStateV3): string[] {
  const approval = evaluated.current?.policy.payload.approvalSha256;
  return [...new Set([
    ...(evaluated.current?.policy.payload.deniedRecipeIds ?? []),
    ...evaluated.state.derived.globalDenials.map(row => row.recipeId),
    ...evaluated.state.derived.scopedDenials.filter(row => row.approvalSha256 === approval).map(row => row.recipeId),
  ])].sort();
}
