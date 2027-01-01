// Synthetic protocol3 envelopes and substantive SQLite2 catalog fixtures.
// Native Node crypto and this independent ASCII serializer avoid testing a signer
// against itself. No production keys, source content or network; filesystem roots are synthetic.
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import type { ManifestV3, ReleaseApprovalPayloadV3, ReleaseApprovalV3, LivePolicyPayloadV3 } from "@rig/catalog/protocol-v3";
import type { CacheTrustV3 } from "@rig/catalog/cache-v3";
export const HOUR = 3_600_000;
export const NOW = 500_000 * HOUR;
export const recipeId = (n: number) => `10000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;
export function fixtureCanonical(input: unknown): string {
  if (Array.isArray(input)) return `[${input.map(fixtureCanonical).join(",")}]`;
  if (input !== null && typeof input === "object")
    return `{${Object.keys(input).sort().map(key => `${JSON.stringify(key)}:${fixtureCanonical((input as Record<string, unknown>)[key])}`).join(",")}}`;
  return JSON.stringify(input);
}
export const fixtureDigest = (value: unknown) => createHash("sha256").update(fixtureCanonical(value)).digest("hex");
export function fixtureKey(id: string) {
  const pair = generateKeyPairSync("ed25519");
  return { id, ...pair, raw: pair.publicKey.export({ format: "jwk" }).x! };
}
export function cacheFixture() {
  const releaseKey = fixtureKey("fixture-release");
  const policyKey = fixtureKey("fixture-policy");
  const trust: CacheTrustV3 = {
    protocolVersion: 3, product: "loadkit-readonly-catalog", environment: "local-test",
    catalogOrigin: "https://catalog.invalid", releaseKeys: { [releaseKey.id]: { role: "release", publicKey: releaseKey.raw } },
    minimumReleaseVersion: 1, minimumPolicyEpoch: 1, legacyPredecessor: { version: 0, snapshotSha256: null },
  };
  const envelope = <T>(domain: string, payload: T, key: ReturnType<typeof fixtureKey>) => ({
    keyId: key.id, payload,
    signature: Buffer.from(sign(null, Buffer.from(domain + fixtureCanonical({ keyId: key.id, payload })), key.privateKey)).toString("base64url"),
  });
  function release(overrides: Partial<ReleaseApprovalPayloadV3> = {}, key = releaseKey): ReleaseApprovalV3 {
    const hash = "a".repeat(64);
    const payload: ReleaseApprovalPayloadV3 = {
      protocolVersion: 3, product: "loadkit-readonly-catalog", purpose: "catalog-release-approval", environment: "local-test",
      catalogOrigin: trust.catalogOrigin, releaseId: "20000000-0000-4000-8000-000000000001", version: 1,
      predecessor: { version: 0, approvalSha256: null }, approvedAt: NOW,
      catalogSchemaVersion: 2, minClientProtocol: 3, catalogSha256: "b".repeat(64),
      snapshot: { path: `/v3/catalog/snapshots/${hash}.sqlite`, sha256: hash, size: 512 },
      policyAuthority: { epoch: 1, keyId: policyKey.id, publicKey: policyKey.raw }, automaticApply: false,
      ...overrides,
    };
    return envelope("loadkit/catalog-release-approval/v3\n", payload, key);
  }
  function manifest(approval = release(), overrides: Partial<LivePolicyPayloadV3> = {}, key = policyKey): ManifestV3 {
    const payload: LivePolicyPayloadV3 = {
      protocolVersion: 3, product: "loadkit-readonly-catalog", purpose: "catalog-live-policy", environment: approval.payload.environment,
      approvalSha256: fixtureDigest(approval), policyEpoch: approval.payload.policyAuthority.epoch,
      generation: 1, issuedAt: NOW, expiresAt: NOW + 24 * HOUR,
      permanentRevokedRecipeIds: [], snapshotRevokedRecipeIds: [], deniedRecipeIds: [], automaticApply: false,
      ...overrides,
    };
    return { protocolVersion: 3, approval, policy: envelope("loadkit/catalog-live-policy/v3\n", payload, key) };
  }
  return { trust, releaseKey, policyKey, release, manifest, envelope };
}


import { mkdtempSync, realpathSync, chmodSync, rmSync } from 'node:fs';
import { onTestFinished } from 'vitest';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import initSqlJs from 'sql.js';
import { buildSqliteV2 } from '@rig/catalog/sqlite-format-v2';
import type { CatalogV2 } from '@rig/catalog/catalog-format-v2';
import { CatalogCacheV3 } from '@rig/catalog/cache-v3';
const require = createRequire(import.meta.url);
let sql: ReturnType<typeof initSqlJs> | undefined;
export function makeCatalog(): CatalogV2 {
 const pin = {id: recipeId(10), revision: 1}, deliveryId = recipeId(11);
 return {schemaVersion: 2, games: [{id: recipeId(20), slug: 'synthetic', name: 'Synthetic', summary: '', steamAppId: '123', recipes: [{
 id: recipeId(1), title: 'Synthetic guidance', slug: 'synthetic-guide', category: 'mod', riskClass: 'standard', problem: '', intro: 'Intro', prerequisites: 'Owned game', caveats: 'Fixture only', appliesTo: ['generic-desktop'],
 provenance: [{url:'https://evidence.invalid/test',supports:'Synthetic'}], verifiedOn:[{deviceClass:'generic-desktop', date:'2026-10-10', observed:'Fixture'}], qualification:null, automaticApply:false,
 steps:[{kind:'artifact',artifact:pin,artifactDest:'<downloads>/fixture.zip'}], downloads:[{artifact:pin,deliveryId,sha256:'a'.repeat(64),byteLength:5,downloadPath:`/downloads/${deliveryId}/content`}]
 }]}]};
}
export async function desktopFixture(catalog = makeCatalog()) {
 const f = cacheFixture(), root = mkdtempSync(join(realpathSync(tmpdir()), 'load114-d-'));
 // Removed when the calling test finishes (after afterEach disposes services), pass or fail.
 try { onTestFinished(() => rmSync(root, { recursive: true, force: true })); } catch (error) { rmSync(root, { recursive: true, force: true }); throw error; }
 chmodSync(root,0o700);
 const SQL = await (sql ??= initSqlJs({locateFile:()=>require.resolve('sql.js/dist/sql-wasm.wasm')}));
 const bytes = buildSqliteV2(SQL,catalog,1), hash=createHash('sha256').update(bytes).digest('hex');
 const approval=f.release({catalogSha256:fixtureDigest(catalog),snapshot:{path:`/v3/catalog/snapshots/${hash}.sqlite`,sha256:hash,size:bytes.length}});
 let manifest=f.manifest(approval), clock=NOW, offline=false;
 const fetcher = (async (input: RequestInfo | URL) => {
 if(offline) throw new Error('offline'); const url=String(input);
 const response=url.endsWith('/manifest') ? new Response(fixtureCanonical(manifest),{headers:{etag:`"${fixtureDigest(manifest)}"`}}) : new Response(Uint8Array.from(bytes).buffer);
 Object.defineProperty(response,'url',{value:url});return response;
 }) as typeof fetch;
 const cache=()=>new CatalogCacheV3({rootDirectory:root,trust:f.trust,fetch:fetcher,now:()=>clock});
 return {...f, root, fetcher, cache, now:()=>clock, setClock:(n:number)=>{clock=n;}, offline:()=>{offline=true;}, revoke:()=>{manifest=f.manifest(approval,{generation:2, permanentRevokedRecipeIds:[recipeId(1)]});}};
}
