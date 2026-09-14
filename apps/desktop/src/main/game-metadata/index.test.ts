// @vitest-environment node
import { expect, it, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createGameMetadata,
  parseGogMetadata,
  parseSteamMetadata,
  parseEpicArtwork,
} from "./index";
it("derives GOG native availability from actual installer OS values", () => {
  expect(
    parseGogMetadata(
      {
        id: 1,
        downloads: {
          installers: [{ os: "mac" }, { os: "windows" }, { os: "mac" }],
        },
        images: { background: "//images-2.gog-statics.com/art.jpg" },
      },
      "1",
      123,
    ),
  ).toEqual({
    platforms: ["macos", "windows"],
    cover: "https://images-2.gog-statics.com/art.jpg",
    checkedAt: 123,
  });
  expect(parseGogMetadata({ id: 1 }, "1", 123).platforms).toBeUndefined();
});
it("refuses mismatched products and off-provider artwork", () => {
  expect(() => parseGogMetadata({ id: 2 }, "1", 123)).toThrow();
  expect(
    parseGogMetadata(
      { id: 1, images: { background: "https://evil.test/art" } },
      "1",
      123,
    ).cover,
  ).toBeUndefined();
});
it("does not infer Linux/Proton from Windows or current Epic support from cross-store data", () => {
  expect(
    parseSteamMetadata(
      {
        "1": {
          success: true,
          data: { platforms: { windows: true, mac: false, linux: false } },
        },
      },
      "1",
      1,
    ).platforms,
  ).toEqual(["windows"]);
  expect(
    parseEpicArtwork(
      {
        external_id: "EpicGame",
        supported_operating_systems: [{ slug: "osx" }],
        game: {
          vertical_cover: {
            url_format: "https://images.gog.com/hash{formatter}.{ext}",
          },
        },
      },
      "EpicGame",
      1,
    ),
  ).toEqual({ cover: "https://images.gog.com/hash.jpg", checkedAt: 1 });
});
it("persists public metadata across restarts and keeps it through an outage", async () => {
  const dir = await mkdtemp(join(tmpdir(), "loadkit-metadata-"));
  try {
    const file = join(dir, "cache.json");
    const fetcher = vi.fn(
      async () =>
        new Response(
          JSON.stringify({ id: 1, downloads: { installers: [{ os: "mac" }] } }),
        ),
    ) as unknown as typeof fetch;
    const entries = [
      {
        installed: null,
        owned: { store: "gog" as const, appId: "1", name: "Game" },
        game: null,
        applicableRecipes: [],
      },
    ];
    const result = await createGameMetadata(file, fetcher).enrich(entries);
    expect(result[0].storeMetadata?.platforms).toEqual(["macos"]);
    const offline = vi.fn(async () => {
      throw new Error("offline");
    });
    expect(
      (await createGameMetadata(file, offline).enrich(entries))[0]
        .storeMetadata,
    ).toEqual(result[0].storeMetadata);
    expect(offline).not.toHaveBeenCalled();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it("coalesces concurrent reads and preserves unknown games during an outage", async () => {
  const dir = await mkdtemp(join(tmpdir(), "loadkit-metadata-"));
  try {
    const fetcher = vi.fn(async () => {
      throw new Error("offline");
    });
    const service = createGameMetadata(join(dir, "cache.json"), fetcher);
    const entries = [
      {
        installed: null,
        owned: { store: "gog" as const, appId: "1", name: "Game" },
        game: null,
        applicableRecipes: [],
      },
    ];
    const [first, second] = await Promise.all([
      service.enrich(entries),
      service.enrich(entries),
    ]);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(first).toEqual(second);
    expect(first[0].storeMetadata?.platforms).toBeUndefined();
    expect(first[0].storeMetadata?.loading).toBe(false);
    expect(first[0].owned?.name).toBe("Game");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
