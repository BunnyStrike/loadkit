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
  it("throws when the feed flags itself degraded, even though it answered 200", async () => {
    // The catalog app fails OPEN on its own errors (a missing table after a skipped
    // migration, a DB outage): 200 with an empty apps list. Treating that as a successful
    // fetch caches "no apps" for 30 minutes and skips the bundled seed — every client's
    // library goes blank while the server looks healthy.
    const fetchImpl = vi.fn().mockResolvedValue(res({ apps: [], degraded: true }));
    await expect(fetchLiveCatalog("https://x", { fetchImpl })).rejects.toThrow(/degraded/);
  });
  it("accepts a genuinely empty catalog that does NOT flag itself", async () => {
    // Zero published apps is legitimate data, not a failure — the flag is the only honest
    // way to tell the two apart, so an unflagged empty list must still be believed.
    const fetchImpl = vi.fn().mockResolvedValue(res({ apps: [] }));
    await expect(fetchLiveCatalog("https://x", { fetchImpl })).resolves.toEqual([]);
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
  it("falls back to the seed — and does not cache — when the feed is degraded", async () => {
    __resetCatalogCache();
    const fetchImpl = vi.fn().mockResolvedValue(res({ apps: [], degraded: true }));
    const readSeed = vi.fn().mockResolvedValue(SEED);
    await expect(loadCatalog({ fetchImpl, readSeed, url: "https://x", now: () => 0 })).resolves.toEqual(SEED);
    await loadCatalog({ fetchImpl, readSeed, url: "https://x", now: () => 10 });
    expect(fetchImpl).toHaveBeenCalledTimes(2); // retried live, not served from a poisoned cache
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
