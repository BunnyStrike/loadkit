/** Which screen a game flow started from: Home (the 'library' route) or the Games tab. Carried
 *  on game-details, recipe and pre-launch routes so every way back (on-screen Back, the
 *  controller's B / Escape, finishing the pre-launch prompt) returns where the player started. */
export type GameOrigin = 'library' | 'games';

/** Where a game flow returns to. Absent means the Games tab, as before Home showed games. */
export function originRoute(from: GameOrigin | undefined): { name: 'library' } | { name: 'games' } {
  return from === 'library' ? { name: 'library' } : { name: 'games' };
}

/** Back from a recipe: to the game page it was opened from (keeping that page's own origin, so a
 *  second Back still ends where the player started, and the tab the recipe was opened from), else
 *  to the Games tab. */
export function backFromRecipe<G, T extends string = string>(fromGame: G | undefined, gameFrom: GameOrigin | undefined, tab?: T):
  { name: 'game-details'; entry: G; from?: GameOrigin; tab?: T } | { name: 'games' } {
  return fromGame ? { name: 'game-details', entry: fromGame, from: gameFrom, ...(tab ? { tab } : {}) } : { name: 'games' };
}
