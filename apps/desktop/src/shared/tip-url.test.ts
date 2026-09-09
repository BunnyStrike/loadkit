import { describe, expect, it } from 'vitest';
import { tipHandoffUrl } from './tip-url';

const ctx = { appVersion: '0.1.37', platform: 'linux' as const, deviceClass: 'steam-machine', launcher: 'steam', presentation: 'big-picture' as const };

describe('tipHandoffUrl', () => {
  it('keeps the trailing slash on /tip/', () => {
    // The site is trailingSlash:true. Without it a phone pays a redirect hop.
    expect(tipHandoffUrl(ctx, { slug: 'dead-space-2', name: 'Dead Space 2' })).toContain('getloadkit.com/tip/?');
  });

  it('carries every context param the site expects', () => {
    const u = new URL(tipHandoffUrl(ctx, { slug: 'dead-space-2', name: 'Dead Space 2' }));
    expect(u.searchParams.get('game')).toBe('dead-space-2');
    expect(u.searchParams.get('title')).toBe('Dead Space 2');
    expect(u.searchParams.get('v')).toBe('0.1.37');
    expect(u.searchParams.get('plat')).toBe('linux');
    expect(u.searchParams.get('dev')).toBe('steam-machine');
    expect(u.searchParams.get('launcher')).toBe('steam');
  });

  it('omits game when there is no slug rather than sending an empty one', () => {
    const u = new URL(tipHandoffUrl(ctx, { slug: null, name: 'Some Game' }));
    expect(u.searchParams.has('game')).toBe(false);
    expect(u.searchParams.get('title')).toBe('Some Game');
  });

  it('encodes values rather than concatenating them into the URL', () => {
    // This test verifies that values go through URLSearchParams encoding, not raw
    // string concatenation. The guarantee is that a raw, unescaped path segment can
    // never appear literally in the URL because every value is percent-encoded.
    // Path exclusion is NOT what this proves - callers who pass display names instead
    // of install directories are what prevents leakage, and that is tested by the
    // callers themselves (e.g., tasks 10 and 11 assert the tip panel never renders
    // installed.installDir).
    const u = tipHandoffUrl(ctx, { slug: 'x', name: '/home/deck/games/x' });
    expect(u).not.toContain('/home/deck/games/x'); // raw form absent
    expect(u).toContain('%2Fhome%2Fdeck%2Fgames%2Fx'); // encoded form present
  });
});
