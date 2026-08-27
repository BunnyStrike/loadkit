import { describe, expect, it } from 'vitest';
import { parseCatalog } from './schema';
import seed from './seed.json';

// The bundled seed is only useful if the app can actually PARSE it. It is regenerated from the
// live feed by scripts/refresh-seed.ts, so a feed-shape change could silently produce a seed
// that parseCatalog drops entry-by-entry — the offline fallback would then render an empty
// library while looking perfectly healthy. This pins seed.json against the real schema.
describe('bundled seed.json', () => {
  it('parses completely — every bundled entry survives the renderer schema', () => {
    const parsed = parseCatalog(seed);
    expect(parsed).toHaveLength((seed as unknown[]).length);
  });

  it('is not empty (a blank seed would make the offline fallback useless)', () => {
    expect((seed as unknown[]).length).toBeGreaterThan(0);
  });
});
