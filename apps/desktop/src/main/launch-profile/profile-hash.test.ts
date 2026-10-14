// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { effectiveProfile } from '../../shared/launch-profile';
import { profileHash } from './profile-hash';

const eff = (env: Record<string, string>) => effectiveProfile({ installationId: 'i', layers: [{ source: { kind: 'user' }, env }] }, () => []);

describe('profileHash', () => {
  it('is stable across key order and changes with values', () => {
    const a = eff({ A: '1', B: '2' });
    expect(profileHash(a)).toBe(profileHash(eff({ B: '2', A: '1' })));
    expect(profileHash(a)).not.toBe(profileHash(eff({ A: '1', B: '3' })));
    expect(profileHash(a)).toMatch(/^[0-9a-f]{64}$/);
  });
});
