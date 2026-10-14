import { describe, it, expect } from 'vitest';
import { onBackWithSearch, canSearch } from './searchKeys';
describe('search keys', () => {
  it('B with search open and empty closes search instead of leaving the screen', () => {
    expect(onBackWithSearch({ searchOpen: true, query: '' })).toBe('close-search');
    expect(onBackWithSearch({ searchOpen: true, query: 'x' })).toBe('pop-route');
    expect(onBackWithSearch({ searchOpen: false, query: '' })).toBe('pop-route');
  });
  it('Y only searches where there is something to search', () => {
    expect(['library', 'games', 'apps'].every(canSearch)).toBe(true);
    expect(['settings', 'game-details', 'account', 'guides'].some(canSearch)).toBe(false);
  });
});
