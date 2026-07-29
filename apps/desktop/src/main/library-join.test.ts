import { describe, it, expect } from 'vitest';
import { joinLibrary } from './library-join';
import type { GameEntry, InstalledGame } from '../shared/types';

const installed = (appId: string, name: string): InstalledGame =>
  ({ appId, name, installDir: `/games/${name}`, libraryPath: '/games' });

const recipe = (id: string, appliesTo: string[]) =>
  ({ id, title: id, problem: 'p', steps: [], appliesTo, provenance: [], verifiedOn: [] }) as never;

const catalogGame = (steamAppId: string, recipes: unknown[]): GameEntry =>
  ({ id: 'ds', name: 'Dead Space', steamAppId, art: {}, recipes }) as never;

describe('joinLibrary', () => {
  it('matches an installed game to its catalog row by steamAppId', () => {
    const result = joinLibrary([installed('1693980', 'Dead Space')],
      [catalogGame('1693980', [])], 'steamdeck-lcd');
    expect(result[0].game?.id).toBe('ds');
  });

  it('keeps an installed game with NO catalog row', () => {
    const result = joinLibrary([installed('999', 'Unknown Game')], [], 'steamdeck-lcd');
    expect(result).toHaveLength(1);
    expect(result[0].game).toBeNull();
    expect(result[0].applicableRecipes).toEqual([]);
  });

  it('includes only recipes applicable to this device class', () => {
    const game = catalogGame('1693980', [
      recipe('for-lcd', ['steamdeck-lcd']),
      recipe('for-machine', ['steam-machine']),
    ]);
    const result = joinLibrary([installed('1693980', 'Dead Space')], [game], 'steamdeck-lcd');
    expect(result[0].applicableRecipes.map((r) => r.id)).toEqual(['for-lcd']);
  });

  it('includes a recipe that claims multiple classes including this one', () => {
    const game = catalogGame('1693980', [recipe('both', ['steamdeck-lcd', 'steam-machine'])]);
    const result = joinLibrary([installed('1693980', 'Dead Space')], [game], 'steam-machine');
    expect(result[0].applicableRecipes.map((r) => r.id)).toEqual(['both']);
  });

  it('sorts by name so the list is stable', () => {
    const result = joinLibrary(
      [installed('2', 'Zeta'), installed('1', 'Alpha')], [], 'steamdeck-lcd');
    expect(result.map((r) => r.installed.name)).toEqual(['Alpha', 'Zeta']);
  });
});
