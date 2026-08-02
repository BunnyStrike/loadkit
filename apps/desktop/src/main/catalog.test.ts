import { describe, expect, it, vi } from "vitest";
import { fetchLiveCatalog, loadCatalog, __resetCatalogCache } from "./catalog";
import type { AppEntry } from "../shared/types";

const LIVE: AppEntry[] = [{ id: "a", name: "A", url: "https://a", art: { "cover-2:3": { url: "https://cdn/a.png" } }, category: "C" }];
const SEED: AppEntry[] = [{ id: "s", name: "S", url: "https://s", art: { "cover-2:3": { url: "seed/s.png" } }, category: "Seed" }];
const res = (body: unknown, ok = true, status = 200) =>
  ({ ok, status, json: async () => body }) as Response;

describe("fetchLiveCatalog", () => {
  it("returns apps on a 200 with a valid apps array", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(res({ apps: LIVE }));
    await expect(fetchLiveCatalog("https://x/api/v1/catalog", { fetchImpl })).resolves.toEqual(LIVE);
  });
  it("throws on non-200", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(res({}, false, 503));
    await expect(fetchLiveCatalog("https://x", { fetchImpl })).rejects.toThrow();
  });
  it("throws when apps is missing/not an array", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(res({ nope: 1 }));
    await expect(fetchLiveCatalog("https://x", { fetchImpl })).rejects.toThrow();
  });
});

describe("loadCatalog", () => {
  it("returns the live catalog when the fetch succeeds", async () => {
    __resetCatalogCache();
    const fetchImpl = vi.fn().mockResolvedValue(res({ apps: LIVE }));
    const readSeed = vi.fn().mockResolvedValue(SEED);
    await expect(loadCatalog({ fetchImpl, readSeed, url: "https://x", now: () => 0 })).resolves.toEqual(LIVE);
    expect(readSeed).not.toHaveBeenCalled();
  });
  it("falls back to seed when the live fetch fails", async () => {
    __resetCatalogCache();
    const fetchImpl = vi.fn().mockRejectedValue(new Error("offline"));
    const readSeed = vi.fn().mockResolvedValue(SEED);
    await expect(loadCatalog({ fetchImpl, readSeed, url: "https://x", now: () => 0 })).resolves.toEqual(SEED);
  });
  it("serves the cached live result within the TTL (no second fetch)", async () => {
    __resetCatalogCache();
    const fetchImpl = vi.fn().mockResolvedValue(res({ apps: LIVE }));
    const readSeed = vi.fn().mockResolvedValue(SEED);
    await loadCatalog({ fetchImpl, readSeed, url: "https://x", now: () => 1000 });
    await loadCatalog({ fetchImpl, readSeed, url: "https://x", now: () => 2000 });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
  it("does NOT cache a seed fallback (retries live next call)", async () => {
    __resetCatalogCache();
    const fetchImpl = vi.fn()
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce(res({ apps: LIVE }));
    const readSeed = vi.fn().mockResolvedValue(SEED);
    await expect(loadCatalog({ fetchImpl, readSeed, url: "https://x", now: () => 0 })).resolves.toEqual(SEED);
    await expect(loadCatalog({ fetchImpl, readSeed, url: "https://x", now: () => 10 })).resolves.toEqual(LIVE);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });
});
