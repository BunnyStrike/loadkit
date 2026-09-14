import { describe, it, expect, vi, afterEach } from 'vitest';
import { loadCatalogOnce } from './load';

const RAW = [{ id: 'netflix', name: 'Netflix', url: 'https://x', category: 'E' }];

afterEach(() => { vi.useRealTimers(); });

describe('loadCatalogOnce', () => {
  it('returns parsed entries on success', async () => {
    const res = await loadCatalogOnce(() => Promise.resolve({ apps: RAW, source: 'live' }));
    expect(res.entries.map((e) => e.id)).toEqual(['netflix']);
    expect(res.error).toBeUndefined();
  });

  // THE regression this module exists for: a getCatalog that never settles used to leave the
  // library on its skeleton grid indefinitely, because "loading" was defined as "unsettled".
  it('resolves with an error when the request never settles', async () => {
    vi.useFakeTimers();
    const pending = loadCatalogOnce(() => new Promise(() => {}), 10_000);
    await vi.advanceTimersByTimeAsync(10_000);
    const res = await pending;
    expect(res.entries).toEqual([]);
    expect(res.error).toBe("The catalog didn't respond within 10 seconds.");
  });

  it('surfaces a rejection message rather than throwing', async () => {
    const res = await loadCatalogOnce(() => Promise.reject(new Error('no handler registered')));
    expect(res.entries).toEqual([]);
    expect(res.error).toBe('no handler registered');
  });

  // parseCatalog is deliberately fail-soft (it drops rows that don't match the schema and
  // returns [] for a non-array), so a malformed payload is an EMPTY catalog, not an error —
  // the app shows "0 apps", which is honest. Asserted so a future change to either side of
  // that contract is a deliberate one.
  it('treats a malformed payload as an empty catalog, not an error', async () => {
    const res = await loadCatalogOnce(() => Promise.resolve(null));
    expect(res.entries).toEqual([]);
    expect(res.error).toBeUndefined();
  });

  it('does not report a timeout when the request wins the race', async () => {
    vi.useFakeTimers();
    const pending = loadCatalogOnce(() => Promise.resolve({ apps: RAW, source: 'live' }), 10_000);
    await vi.advanceTimersByTimeAsync(20_000);
    const res = await pending;
    expect(res.error).toBeUndefined();
    expect(res.entries).toHaveLength(1);
  });
});

describe("loadCatalogOnce — offline provenance reaches the UI (LOAD-20)", () => {
  it("reads apps and source out of the IPC payload", async () => {
    const r = await loadCatalogOnce(async () => ({ apps: RAW, source: "live" }));
    expect(r.entries).toHaveLength(1);
    expect(r.source).toBe("live");
  });

  it("reports source 'seed' so the screen can admit it is showing the bundled list", async () => {
    const r = await loadCatalogOnce(async () => ({ apps: RAW, source: "seed" }));
    expect(r.source).toBe("seed");
    expect(r.entries).toHaveLength(1);
  });

  it("treats a missing source as unknown rather than inventing 'live'", async () => {
    const r = await loadCatalogOnce(async () => ({ apps: RAW }));
    expect(r.source).toBeUndefined();
  });

  it("still yields no entries (and no false 'live') when the payload is junk", async () => {
    const r = await loadCatalogOnce(async () => ({ nope: true }));
    expect(r.entries).toEqual([]);
    expect(r.source).toBeUndefined();
  });
});
