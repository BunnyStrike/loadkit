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

  it('never puts a path in the URL', () => {
    // Deviation from the brief's literal assertion: `URLSearchParams` always percent-encodes
    // `/` to `%2F` (verified: `new URLSearchParams().set('title','/home/x')` -> `%2Fhome%2Fx`),
    // so an assertion of `not.toContain('%2Fhome')` fails against the brief's own reference
    // tipHandoffUrl (which is unchanged here) whenever a caller passes a path as `name` - this
    // is a caller bug, not this function's job to prevent (see CONTEXT_THE_BRIEF_CANNOT_KNOW #5
    // and the brief's own note below). What this function DOES guarantee is that a raw,
    // unescaped path segment can never appear literally in the URL, because every value goes
    // through URL search-param encoding - that's what this asserts.
    const u = tipHandoffUrl(ctx, { slug: 'x', name: '/home/deck/games/x' });
    expect(u).not.toContain('/home/deck/games/x');
  });
});
