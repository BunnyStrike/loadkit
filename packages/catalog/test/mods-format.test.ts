import { describe, expect, it } from "vitest";
import { modReleaseSchema } from "../src/mods-format";

const mod = (modId: string) => ({
  modId,
  releaseId: `${modId}-1`,
  title: "T",
  authors: ["A"],
  summary: "S",
  sourcePage: "https://mods.example.test/x",
  rights: { mode: "link-only", note: "Link only." },
  download: { kind: "origin", originUrl: "https://mods.example.test/x.7z", sha256: "a".repeat(64), byteLength: 10, format: "7z" },
  unpack: { kind: "none" },
  layout: { folder: "x", ignore: [], maxFiles: 10, maxBytes: 1000 },
  baseGame: { key: "steam:70", engine: "goldsrc", content: { os: "windows", arch: "x86" } },
  launch: { args: [] },
  mutablePaths: [],
  tested: [],
  artwork: {},
});

describe("mod ids", () => {
  it("accepts an ordinary id", () => expect(modReleaseSchema.safeParse(mod("they-hunger")).success).toBe(true));
  it.each(["sync", "releases"])("rejects the reserved id %s with a clear message", (id) => {
    const result = modReleaseSchema.safeParse(mod(id));
    expect(result.success).toBe(false);
    expect(JSON.stringify(result.error?.issues)).toContain("reserved");
  });
  it("still accepts ids that merely contain those words", () => {
    expect(modReleaseSchema.safeParse(mod("sync-mod")).success).toBe(true);
    expect(modReleaseSchema.safeParse(mod("releases-2")).success).toBe(true);
  });
});
