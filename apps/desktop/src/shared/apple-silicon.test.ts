import { describe, it, expect } from 'vitest';
import { appleSiliconRecords, worksOnAppleSilicon } from './apple-silicon';
const record = { store: 'gog', result: 'native', evidence: 'verified', chip: 'M2', macosVersion: '15.1', gameVersion: 'test-build', checkedOn: new Date(Date.now() - 86400000).toISOString(), sourceUrl: 'https://example.test/evidence', notes: 'Fixture play test' };
describe('curated Apple Silicon evidence', () => {
  it('matches the exact store independently of store-native availability', () => {
    expect(worksOnAppleSilicon([record], 'gog', 'verified')).toBe(true);
    expect(worksOnAppleSilicon([record], 'steam', 'verified')).toBe(false);
    expect(worksOnAppleSilicon(undefined, 'gog', 'verified')).toBe(false);
  });
  it('separates reports from verification and refuses contradictory recent results', () => {
    expect(worksOnAppleSilicon([{ ...record, evidence: 'reported' }], 'gog', 'verified')).toBe(false);
    expect(worksOnAppleSilicon([{ ...record, evidence: 'reported' }], 'gog', 'reported')).toBe(true);
    expect(worksOnAppleSilicon([record, { ...record, result: 'not-working' }], 'gog', 'verified')).toBe(false);
  });
  it('keeps historical evidence visible but excludes old, future and incomplete claims from works', () => {
    const old = { ...record, checkedOn: new Date(Date.now() - 181 * 86400000).toISOString() };
    expect(appleSiliconRecords([old], 'gog')).toHaveLength(1);
    expect(worksOnAppleSilicon([old], 'gog', 'verified')).toBe(false);
    for (const bad of [{ ...record, result: 'runner' }, { ...record, chip: '' }, { ...record, checkedOn: 'invalid' }, { ...record, checkedOn: '2999-01-01' }, { ...record, sourceUrl: 'javascript:alert(1)' }]) {
      expect(appleSiliconRecords([bad], 'gog')).toEqual([]);
    }
  });
});
