import { describe, expect, it } from 'vitest';
import { backFromRecipe, originRoute } from './gameOrigin';

// Review finding: Home opens and launches games, but B / Escape still sent every game page to
// the Games tab. These are the mappings App's Back paths all go through.
describe('game flow origin', () => {
  it('returns to Home when the flow started there, else the Games tab', () => {
    expect(originRoute('library')).toEqual({ name: 'library' });
    expect(originRoute('games')).toEqual({ name: 'games' });
    expect(originRoute(undefined)).toEqual({ name: 'games' });
  });

  it('backs out of a recipe to its game page, keeping where that page came from', () => {
    expect(backFromRecipe('hades', 'library')).toEqual({ name: 'game-details', entry: 'hades', from: 'library' });
    expect(backFromRecipe(undefined, 'library')).toEqual({ name: 'games' });
  });

  it('returns to the tab the recipe was opened from', () => {
    expect(backFromRecipe('hades', 'games', 'fixes')).toEqual({ name: 'game-details', entry: 'hades', from: 'games', tab: 'fixes' });
  });
});
