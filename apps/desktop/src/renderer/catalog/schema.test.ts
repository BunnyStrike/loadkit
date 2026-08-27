import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, expect } from 'vitest';
import { parseCatalog } from './schema';

describe('parseCatalog', () => {
  it('accepts a valid entry array', () => {
    const raw = [{ id: 'a', name: 'Netflix', url: 'https://netflix.com',
      art: { 'cover-2:3': { url: 'covers/a.png' } }, category: 'Entertainment' }];
    expect(parseCatalog(raw)).toHaveLength(1);
    expect(parseCatalog(raw)[0].name).toBe('Netflix');
  });
  it('drops malformed entries but keeps valid ones', () => {
    const raw = [{ id: 'a', name: 'Netflix', url: 'https://x', category: 'E' },
      { id: 'b' /* missing fields */ }];
    expect(parseCatalog(raw)).toHaveLength(1);
  });
  it('returns [] for non-array input', () => {
    expect(parseCatalog(null)).toEqual([]);
    expect(parseCatalog({})).toEqual([]);
  });
  it('defaults art to {} when the entry has none, and accepts multiple asset kinds', () => {
    const bare = parseCatalog([{ id: 'a', name: 'Netflix', url: 'https://x', category: 'E' }]);
    expect(bare[0].art).toEqual({});

    const raw = [{ id: 'a', name: 'Netflix', url: 'https://x', category: 'E',
      art: { 'hero-wide': { url: 'h' }, 'logo-transparent': { url: 'l', anchor: 'bottom-left' } } }];
    const out = parseCatalog(raw);
    expect(out[0].art['hero-wide']).toEqual({ url: 'h' });
    expect(out[0].art['logo-transparent']).toEqual({ url: 'l', anchor: 'bottom-left' });
  });
  // The regression this guards: zod strips any key not declared on the schema, so a `sources`
  // field missing here would silently drop every app's install data during parsing even though
  // the feed sent it correctly — the whole install path would go dark client-side.
  it('accepts sources[] and passes it through unstripped', () => {
    const raw = [{ id: 'discord', name: 'Discord', url: '', category: 'Apps',
      sources: [{ platform: 'linux', runnerType: 'flatpak', installSource: 'com.discordapp.Discord' }] }];
    const out = parseCatalog(raw);
    expect(out[0].sources).toEqual([
      { platform: 'linux', runnerType: 'flatpak', installSource: 'com.discordapp.Discord' },
    ]);
  });

  it('leaves sources undefined for a web entry (no sources[] at all)', () => {
    const raw = [{ id: 'a', name: 'Netflix', url: 'https://x', category: 'E' }];
    expect(parseCatalog(raw)[0].sources).toBeUndefined();
  });

  // The bundled offline catalog (seed.json) is read via fs.readFile + JSON.parse in
  // main/catalog.ts, then handed to the renderer over IPC where loadCatalogOnce runs it through
  // this SAME parseCatalog — whenever the live fetch fails (offline, API down, first run before
  // network). Reading the real file the same way production does (not a hand-typed fixture)
  // catches drift a hand-typed fixture would miss: this is exactly the bug class Task 7's fix
  // round found — seed.json still shipped the legacy runnerType/installSource shape, which
  // parseCatalog silently drops, so Install disappeared for every offline/first-run user with no
  // test failing anywhere, because nothing had ever parsed the real file through the real schema.
  it('parses the bundled seed.json through the real schema with every source intact', () => {
    const raw = JSON.parse(readFileSync(join(__dirname, 'seed.json'), 'utf-8'));
    const out = parseCatalog(raw);
    expect(out).toHaveLength(raw.length);

    // Derived from the DATA, not a hardcoded id list: seed.json is regenerated from the live
    // published catalog (scripts/refresh-seed.ts), so any hardcoded roster goes stale the moment
    // the operator publishes an app — `prism-launcher` broke exactly that on 2026-08-26. The
    // real invariant is symmetrical and survives catalog growth: an entry that HAS sources keeps
    // them intact, and an entry that has NONE must not be given one.
    const withSources = raw.filter((r: { sources?: unknown[] }) => Array.isArray(r.sources) && r.sources.length > 0);
    expect(withSources.length, 'seed.json should contain at least one installable entry').toBeGreaterThan(0);

    for (const r of withSources) {
      const entry = out.find((e) => e.id === r.id);
      expect(entry?.sources, `seed.json entry "${r.id}"`).toBeDefined();
      expect(entry!.sources!.length, `seed.json entry "${r.id}"`).toBeGreaterThan(0);
      for (const source of entry!.sources!) {
        expect(source.platform).toBeTruthy();
        expect(source.runnerType).toBeTruthy();
        expect(source.installSource).toBeTruthy();
      }
    }

    // Parsing must not FABRICATE a source for a web/streaming tile — and stripping one to []
    // would be just as wrong as never stripping.
    const sourceless = new Set(
      raw.filter((r: { sources?: unknown[] }) => !Array.isArray(r.sources) || r.sources.length === 0)
        .map((r: { id: string }) => r.id),
    );
    for (const entry of out) {
      if (sourceless.has(entry.id)) expect(entry.sources, `seed.json entry "${entry.id}"`).toBeUndefined();
    }
  });
});
