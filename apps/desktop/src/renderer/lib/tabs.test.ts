import { describe, it, expect } from 'vitest';
import { nextTab, routeForTab, tabOrder, tabForRoute } from './tabs';

const on = { minecraftEnabled: true };
const off = { minecraftEnabled: false };

describe('tabOrder', () => {
  it('is the content tabs in TopBar order, Minecraft only when its flag is on', () => {
    expect(tabOrder(off)).toEqual(['library', 'games', 'apps', 'guides']);
    expect(tabOrder(on)).toEqual(['library', 'games', 'apps', 'guides', 'minecraft']);
  });
});

describe('nextTab', () => {
  it('RB walks the content tabs left to right and wraps', () => {
    expect(nextTab('library', 1, off)).toBe('games');
    expect(nextTab('games', 1, off)).toBe('apps');
    expect(nextTab('apps', 1, off)).toBe('guides');
    expect(nextTab('guides', 1, off)).toBe('library');
  });

  it('LB walks right to left and wraps', () => {
    expect(nextTab('library', -1, off)).toBe('guides');
    expect(nextTab('apps', -1, off)).toBe('games');
  });

  it('includes Minecraft as a stop only when enabled', () => {
    expect(nextTab('guides', 1, on)).toBe('minecraft');
    expect(nextTab('minecraft', 1, on)).toBe('library');
    expect(nextTab('guides', 1, off)).toBe('library');
  });

  it('nested screens count as their parent tab', () => {
    expect(nextTab('detail', 1, off)).toBe('guides');       // detail lives under Apps now
    expect(nextTab('recipe', 1, off)).toBe('apps');
    expect(nextTab('game-details', -1, off)).toBe('library');
    expect(nextTab('pre-launch', 1, off)).toBe('apps');
  });

  // Review Focus 5: Settings and Account are no longer stops, but a bumper pressed ON them
  // must still go somewhere sensible rather than doing nothing.
  it('from Settings/Account/Login (not stops): RB → Home, LB → the last content tab', () => {
    for (const r of ['settings', 'account', 'login']) {
      expect(nextTab(r, 1, off)).toBe('library');
      expect(nextTab(r, -1, off)).toBe('guides');
      expect(nextTab(r, -1, on)).toBe('minecraft');
    }
  });

  it('a Minecraft route with the flag off sits before Home: RB → library, LB → guides', () => {
    expect(nextTab('minecraft', 1, off)).toBe('library');
    expect(nextTab('minecraft', -1, off)).toBe('guides');
  });

  it('an unknown route is left alone', () => {
    expect(nextTab('nope', 1, off)).toBeNull();
  });
});

describe('routeForTab', () => {
  it('account becomes login when signed out, like the TopBar button', () => {
    expect(routeForTab('account', { signedIn: false })).toBe('login');
    expect(routeForTab('account', { signedIn: true })).toBe('account');
    expect(routeForTab('games', { signedIn: false })).toBe('games');
  });
});

describe('tabForRoute', () => {
  it('maps every nested route to its parent tab', () => {
    expect(tabForRoute('detail')).toBe('apps');
    expect(tabForRoute('apps')).toBe('apps');
    expect(tabForRoute('game-details')).toBe('games');
    expect(tabForRoute('pre-launch')).toBe('games');
    expect(tabForRoute('recipe')).toBe('games');
    expect(tabForRoute('login')).toBe('account');
  });

  it('returns null for a route under no tab', () => {
    expect(tabForRoute('no-such-route')).toBeNull();
  });
});
