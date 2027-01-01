import * as v4 from "../src/protocol-v4";
import { verifyManifestV3 } from "../src/protocol-v3";
import { modsCatalogSha256, parseModsCatalog } from "../src/mods-format";
import { modsSigningBytes, verifyModsManifest, type ModsManifest } from "../src/protocol-mods";
import { fixtureV3, trustV3 } from "./protocol3-suite";
import golden from "./protocol4-golden.json";

export const fixtureV4 = golden;
const manifest = (): any => structuredClone(golden.manifest);
const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const modsTrust = () => {
  const { environment, catalogOrigin, releaseKeys } = trustV3();
  return { environment, catalogOrigin, releaseKeys, minimumModsReleaseVersion: 1 };
};

// The app (Node) and the catalog server (workerd) both run this suite over the same sample catalog.
export function protocol4Suite(it: any, expect: any): void {
  it("matches the golden bytes and ETag, and carries the protocol 3 manifest unchanged", async () => {
    expect(text(v4.manifestBytesV4(golden.manifest))).toBe(golden.manifestCanonical);
    expect(await v4.manifestEtagV4(golden.manifest)).toBe(golden.etag);
    const parsed = v4.parseManifestV4(golden.manifestCanonical);
    expect(parsed).toEqual(golden.manifest);
    expect(parsed.core).toEqual(fixtureV3.manifest);
    expect(await verifyManifestV3(parsed.core, trustV3(), fixtureV3.manifest.policy.payload.issuedAt)).toMatchObject({ etag: fixtureV3.etag });
  });
  it("carries mods as an extra that verifies with the release key and matches its snapshot", async () => {
    const extra = v4.findExtraV4(v4.parseManifestV4(golden.manifestCanonical).extras, v4.MODS_EXTRA_V4);
    const verified = await verifyModsManifest(extra, modsTrust());
    const { signatures: _, ...approval } = verified.manifest.approval;
    expect(text(modsSigningBytes({ protocolVersion: 1, product: "loadkit-mods-catalog", ...approval }))).toBe(golden.modsMessage);
    const catalog = parseModsCatalog(JSON.parse(golden.modsSnapshot));
    expect(await modsCatalogSha256(catalog)).toBe(approval.catalogSha256);
    expect(catalog.mods.map((mod) => mod.modId)).toEqual(["synthetic-mod"]);
  });
  it("keeps extras nobody here knows, and finds an extra only by its exact name and version", () => {
    const { extras } = v4.parseManifestV4(golden.manifestCanonical);
    expect(extras.map((extra) => `${extra.name}@${extra.version}`)).toEqual(["future-things@7", "mods@1"]);
    expect(v4.findExtraV4(extras, { name: "mods", version: 2 })).toBeNull();
    expect(v4.findExtraV4([], v4.MODS_EXTRA_V4)).toBeNull();
  });
  it("leaves a broken extra to its own reader, without refusing the core", async () => {
    const value = manifest();
    (value.extras[1].manifest as ModsManifest).approval.version = 4;
    const parsed = v4.parseManifestV4(JSON.stringify(value));
    expect(parsed.core).toEqual(fixtureV3.manifest);
    await expect(verifyModsManifest(v4.findExtraV4(parsed.extras, v4.MODS_EXTRA_V4), modsTrust())).rejects.toThrow(/signature/);
  });
  it.each([
    ["an unknown top-level field", (m: any) => { m.mods = []; }],
    ["an unknown core field", (m: any) => { m.core.extra = 1; }],
    ["an unknown core approval field", (m: any) => { m.core.approval.payload.extra = 1; }],
    ["a missing core", (m: any) => { delete m.core; }],
    ["a missing extras list", (m: any) => { delete m.extras; }],
    ["another protocol version", (m: any) => { m.protocolVersion = 3; }],
    ["an unknown field beside an extra's manifest", (m: any) => { m.extras[0].required = true; }],
    ["a badly named extra", (m: any) => { m.extras[0].name = "Mods"; }],
    ["an extra without a version", (m: any) => { delete m.extras[0].version; }],
    ["an extra whose manifest is not an object", (m: any) => { m.extras[0].manifest = ["x"]; }],
    ["the same extra twice", (m: any) => { m.extras.push(structuredClone(m.extras[1])); }],
    ["too many extras", (m: any) => { m.extras = Array.from({ length: 17 }, (_, i) => ({ name: `x${i}`, version: 1, manifest: {} })); }],
    ["an oversized extra", (m: any) => { m.extras[0].manifest = { big: "x".repeat(v4.EXTRA_MAX_BYTES_V4) }; }],
  ])("refuses %s", (_name: string, change: (m: any) => void) => {
    const value = manifest(); change(value);
    expect(() => v4.parseManifestV4(JSON.stringify(value))).toThrow();
    expect(() => v4.manifestBytesV4(value)).toThrow();
  });
}
