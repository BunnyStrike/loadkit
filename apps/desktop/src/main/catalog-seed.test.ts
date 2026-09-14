import { describe, expect, it } from 'vitest';
import { decideSeed, seedDiff } from './catalog-seed';

describe('decideSeed — the bundle may only contain what the backend actually serves', () => {
  const apps = [{ id: 'netflix', name: 'Netflix' }, { id: 'prism-launcher', name: 'Prism' }];

  it('accepts a healthy published catalog', () => {
    const d = decideSeed({ apps });
    expect(d).toEqual({ ok: true, entries: apps });
  });

  it('REFUSES a degraded feed — that answer is an outage, not a catalog', () => {
    const d = decideSeed({ apps, degraded: true });
    if (d.ok) throw new Error('expected a refusal');
    expect(d.reason).toMatch(/degraded/i);
  });

  it('REFUSES an empty catalog rather than silently blanking every client offline', () => {
    const d = decideSeed({ apps: [] });
    if (d.ok) throw new Error('expected a refusal');
    expect(d.reason).toMatch(/zero apps/i);
  });

  it('REFUSES a malformed body', () => {
    const d = decideSeed({ nope: 1 });
    if (d.ok) throw new Error('expected a refusal');
    expect(d.reason).toMatch(/no apps array/i);
  });

  it('REFUSES an entry with no id — it could never be matched or launched', () => {
    const d = decideSeed({ apps: [{ id: 'ok' }, { name: 'nameless' }] });
    if (d.ok) throw new Error('expected a refusal');
    expect(d.reason).toMatch(/no id/i);
  });
});

describe('seedDiff — a refresh must show what it changed', () => {
  it('reports added and removed ids', () => {
    const d = seedDiff([{ id: 'a' }, { id: 'b' }], [{ id: 'b' }, { id: 'c' }]);
    expect(d).toEqual({ added: ['c'], removed: ['a'] });
  });

  it('reports nothing when the catalog is unchanged', () => {
    const d = seedDiff([{ id: 'a' }], [{ id: 'a' }]);
    expect(d).toEqual({ added: [], removed: [] });
  });
});
