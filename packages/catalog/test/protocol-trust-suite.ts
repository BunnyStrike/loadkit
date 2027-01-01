import * as t from "../src/protocol-trust";
import { encodeBase64UrlV3 } from "../src/protocol-v3";

const id = (n: number) => `10000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
export const trustPayload = (): t.TrustPayload => ({
  protocolVersion: 1, product: t.TRUST_PRODUCT, environment: "local-test", catalogOrigin: "https://catalog.example.test:8443",
  coreApprovalSha256: "a".repeat(64), revision: 1,
  recipes: [{ id: id(1), level: "official" }, { id: id(2), level: "verified" }],
});
const signer = async () => {
  const pair = (await crypto.subtle.generateKey("Ed25519", true, ["sign", "verify"])) as CryptoKeyPair;
  const publicKey = encodeBase64UrlV3(new Uint8Array((await crypto.subtle.exportKey("raw", pair.publicKey)) as ArrayBuffer));
  const { environment, catalogOrigin } = trustPayload();
  return { key: pair.privateKey, anchors: { environment, catalogOrigin, releaseKeys: { release: { role: "release" as const, publicKey } } } };
};

// Run by the app (Node) and the catalog server (workerd): both must sign and read exactly the same bytes.
export function protocolTrustSuite(it: any, expect: any): void {
  it("signs fixed bytes under its own domain", () => {
    expect(new TextDecoder().decode(t.trustSigningBytes("release", trustPayload()))).toBe(
      `loadkit/recipe-trust/v1\n{"keyId":"release","payload":{"catalogOrigin":"https://catalog.example.test:8443","coreApprovalSha256":"${"a".repeat(64)}","environment":"local-test","product":"loadkit-recipe-trust","protocolVersion":1,"recipes":[{"id":"${id(1)}","level":"official"},{"id":"${id(2)}","level":"verified"}],"revision":1}}`);
  });
  it("verifies a statement from a trusted key, and nothing that was changed or signed by another", async () => {
    const { key, anchors } = await signer(), statement = await t.signTrustStatement("release", trustPayload(), key);
    expect(await t.verifyTrustStatement(JSON.parse(JSON.stringify(statement)), anchors)).toEqual(statement);
    const raised = structuredClone(statement); raised.payload.recipes[1].level = "official";
    const moved = structuredClone(statement); moved.payload.coreApprovalSha256 = "b".repeat(64);
    const renamed = { ...statement, keyId: "other" };
    for (const bad of [raised, moved, renamed]) await expect(t.verifyTrustStatement(bad, anchors)).rejects.toThrow();
    await expect(t.verifyTrustStatement(statement, (await signer()).anchors)).rejects.toThrow(/signature/);
    await expect(t.verifyTrustStatement(statement, { ...anchors, catalogOrigin: "https://other.example.test" })).rejects.toThrow(/another catalog/);
    await expect(t.verifyTrustStatement(statement, { ...anchors, environment: "production" })).rejects.toThrow();
  });
  it.each([
    ["the level unverified", (p: any) => { p.recipes[0].level = "unverified"; }],
    ["a recipe listed twice", (p: any) => { p.recipes[1].id = p.recipes[0].id; }],
    ["recipes out of order", (p: any) => { p.recipes.reverse(); }],
    ["an unknown field", (p: any) => { p.note = "x"; }],
    ["revision zero", (p: any) => { p.revision = 0; }],
  ])("refuses to sign %s", async (_name: string, change: (p: any) => void) => {
    const { key } = await signer(), payload = trustPayload(); change(payload);
    await expect(t.signTrustStatement("release", payload, key)).rejects.toThrow();
  });
  it("fits the most recipes it allows in one extra", async () => {
    const { key } = await signer();
    const recipes = Array.from({ length: 700 }, (_, n) => ({ id: id(n), level: "official" as const }));
    await expect(t.signTrustStatement("release", { ...trustPayload(), recipes }, key)).resolves.toBeTruthy();
  });
}
