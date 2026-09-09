import { describe, it, expect } from 'vitest';
import { nextTab, routeForTab, tabOrder, tabForRoute } from './tabs';

const on = { minecraftEnabled: true };
const off = { minecraftEnabled: false };

describe('tabOrder', () => {
  it('matches TopBar order, with Minecraft only when its flag is on', () => {
    expect(tabOrder(off)).toEqual(['library', 'games', 'guides', 'settings', 'account']);
    expect(tabOrder(on)).toEqual(['library', 'games', 'guides', 'minecraft', 'settings', 'account']);
  });
});

describe('nextTab', () => {
  it('RB walks the top bar left to right and wraps', () => {
    expect(nextTab('library', 1, off)).toBe('games');
    expect(nextTab('games', 1, off)).toBe('guides');
    expect(nextTab('guides', 1, off)).toBe('settings');
    expect(nextTab('settings', 1, off)).toBe('account');
    expect(nextTab('account', 1, off)).toBe('library');
  });

  it('LB walks right to left and wraps', () => {
    expect(nextTab('library', -1, off)).toBe('account');
    expect(nextTab('account', -1, off)).toBe('settings');
    expect(nextTab('games', -1, off)).toBe('library');
  });

  it('includes Minecraft as a stop only when enabled', () => {
    expect(nextTab('guides', 1, on)).toBe('minecraft');
    expect(nextTab('minecraft', 1, on)).toBe('settings');
    expect(nextTab('guides', 1, off)).toBe('settings');
  });

  it('nested screens count as their parent tab (same mapping as the TopBar highlight)', () => {
    expect(nextTab('detail', 1, off)).toBe('games');
    expect(nextTab('recipe', 1, off)).toBe('guides');
    expect(nextTab('game-details', -1, off)).toBe('library');
    expect(nextTab('pre-launch', 1, off)).toBe('guides');
    expect(nextTab('login', 1, off)).toBe('library');
  });

  it('a Minecraft route with the flag off sits before Library: RB → library, LB → account', () => {
    expect(nextTab('minecraft', 1, off)).toBe('library');
    expect(nextTab('minecraft', -1, off)).toBe('account');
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
    expect(tabForRoute('detail')).toBe('library');
    expect(tabForRoute('game-details')).toBe('games');
    expect(tabForRoute('pre-launch')).toBe('games');
    expect(tabForRoute('recipe')).toBe('games');
    expect(tabForRoute('login')).toBe('account');
  });

  it('returns null for a route under no tab', () => {
    expect(tabForRoute('no-such-route')).toBeNull();
  });
});
