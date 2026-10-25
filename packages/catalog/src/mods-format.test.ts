import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  MAX_MOD_ARCHIVE_BYTES,
  modsCatalogSha256,
  parseModsCatalog,
} from "./mods-format";

const sha = (s: string) => createHash("sha256").update(readFileSync(new URL(s, import.meta.url))).digest("hex");

// Values marked "test-only" are invented for this fixture.
const theyHunger = () => ({
  modId: "they-hunger",
  releaseId: "rtsl-trilogy-steamfix-1a3e45ba",
  title: "They Hunger",
  authors: ["Neil Manke"], // test-only
  year: 1999, // test-only
  summary: "A zombie-horror Half-Life trilogy.", // test-only
  sourcePage: "https://www.runthinkshootlive.com/posts/they-hunger/",
  rights: { mode: "link-only", note: "Linked to the author's own host; never mirrored." },
  download: {
    kind: "origin",
    originUrl: "https://files.runthinkshootlive.com/half-life-1/hl1-sp-they-hunger-with-steamfix.7z",
    sha256: "1a3e45ba0d3e4fa764885ac2e1440d46df78352867bc736686a220dc2ef7b2b1",
    byteLength: 47437198,
    format: "7z",
  },
  unpack: { kind: "none" },
  layout: { folder: "Hunger", ignore: ["planetphillip.com.readme.txt"], maxFiles: 5000, maxBytes: 600_000_000 }, // limits test-only
  baseGame: { key: "steam:70", engine: "goldsrc", content: { os: "windows", arch: "x86" } },
  launch: { args: ["-game", "Hunger"], display: { aspect: "4:3", maxHeight: 1080, restoreAfterExit: true } },
  input: "keyboard-mouse",
  mutablePaths: ["config.cfg", "SAVE/", "custom.hpk"],
  tested: [
    {
      platform: "steamos",
      archiveSha256: "1a3e45ba0d3e4fa764885ac2e1440d46df78352867bc736686a220dc2ef7b2b1",
      engineSha256: "a".repeat(64), // test-only
      baseBuildId: "12345678", // test-only
      proton: { name: "proton_11", appId: "4628710" },
      testedAt: "2026-10-22T12:00:00.000Z", // test-only
      evidenceId: "evidence-they-hunger-1", // test-only
    },
  ],
  artwork: {},
});
const catalog = (mods: unknown[] = [theyHunger()]) => ({ schemaVersion: 1, mods });
const withMod = (patch: (m: any) => void) => { const m: any = theyHunger(); patch(m); return catalog([m]); };

describe("mods catalog schema", () => {
  it("parses a They Hunger entry", () => {
    const parsed = parseModsCatalog(catalog());
    expect(parsed.mods[0]!.layout.folder).toBe("Hunger");
    expect(parsed.mods[0]!.input).toBe("keyboard-mouse");
  });

  it("accepts a valid nsis unpack with files", () => {
    const c = withMod((m) => {
      m.unpack = { kind: "nsis", installer: "setup.exe", files: [{ path: "Hunger/liblist.gam", size: 10, sha256: "b".repeat(64) }] };
    });
    expect(parseModsCatalog(c).mods[0]!.unpack.kind).toBe("nsis");
  });

  const rejects: [string, (m: any) => void][] = [
    ["archive over 512 MiB", (m) => { m.download.byteLength = MAX_MOD_ARCHIVE_BYTES + 1; }],
    ["http origin", (m) => { m.download.originUrl = "http://files.runthinkshootlive.com/a.7z"; }],
    ["http sourcePage", (m) => { m.sourcePage = "http://www.runthinkshootlive.com/x"; }],
    ["base-game folder valve", (m) => { m.layout.folder = "valve"; }],
    ["base-game folder cstrike", (m) => { m.layout.folder = "cstrike"; }],
    ["multi-segment folder", (m) => { m.layout.folder = "a/b"; }],
    ["traversal in mutablePaths", (m) => { m.mutablePaths = ["../x"]; }],
    ["absolute mutablePaths", (m) => { m.mutablePaths = ["/etc/x"]; }],
    ["unnormalised mutablePaths", (m) => { m.mutablePaths = ["a//b"]; }],
    ["traversal in nsis files", (m) => { m.unpack = { kind: "nsis", installer: "s.exe", files: [{ path: "../x", size: 1, sha256: "b".repeat(64) }] }; }],
    ["nsis file outside the mod folder", (m) => { m.unpack = { kind: "nsis", installer: "s.exe", files: [{ path: "liblist.gam", size: 1, sha256: "b".repeat(64) }] }; }],
    ["nsis file in another folder", (m) => { m.unpack = { kind: "nsis", installer: "s.exe", files: [{ path: "Hungry/liblist.gam", size: 1, sha256: "b".repeat(64) }] }; }],
    ["nsis with empty files", (m) => { m.unpack = { kind: "nsis", installer: "s.exe", files: [] }; }],
    ["unknown release key", (m) => { m.extra = 1; }],
    ["bad modId", (m) => { m.modId = "Bad_Id"; }],
    ["old display shape", (m) => { m.launch.display = { width: 1440, height: 1080, restoreAfterExit: true }; }],
    ["bad input", (m) => { m.input = "touch"; }],
  ];
  it.each(rejects)("rejects %s", (_n, patch) => {
    expect(() => parseModsCatalog(withMod(patch))).toThrow();
  });

  it("rejects an unknown top-level key", () => {
    expect(() => parseModsCatalog({ ...catalog(), extra: true })).toThrow();
  });
  it("rejects duplicate modId", () => {
    expect(() => parseModsCatalog(catalog([theyHunger(), theyHunger()]))).toThrow();
  });

  it("hash is stable across key order", async () => {
    const a = parseModsCatalog(catalog());
    const o: any = theyHunger();
    const reversed: any = {};
    for (const k of Object.keys(o).reverse()) reversed[k] = o[k];
    const b = parseModsCatalog({ mods: [reversed], schemaVersion: 1 });
    const h = await modsCatalogSha256(a);
    expect(h).toMatch(/^[a-f0-9]{64}$/);
    expect(await modsCatalogSha256(b)).toBe(h);
  });
});

describe("isolation from v2/v3 catalog", () => {
  it("v2 catalog and v3 protocol sources are unchanged", () => {
    expect(sha("./catalog-format-v2.ts")).toBe("10a1cc30760f7585e137521d72f03235c69a5c9f608108dc225cae9b13e8c6fc");
    expect(sha("./protocol-v3.ts")).toBe("4b226729a62ccaf58a5feaecb37c1452f39d4a041b4e0509ebafe4e9ca2fa0cc");
    expect(sha("./strict-json-v3.ts")).toBe("4ca95aaee9d0d065da2e7b2be857e82916eb1c912b411926b5a4e5bd5bfb28ad");
  });
  it("mods module only imports zod and read-only helpers", () => {
    const src = readFileSync(new URL("./mods-format.ts", import.meta.url), "utf8");
    const specs = [...src.matchAll(/from\s+"([^"]+)"/g)].map((m) => m[1]);
    expect(specs.sort()).toEqual(["./catalog-format-v2", "./protocol-v3", "zod"]);
  });
});
