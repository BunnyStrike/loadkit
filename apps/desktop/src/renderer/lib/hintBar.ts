import { canSearch } from './searchKeys';

export interface ButtonHints { confirm: string; back: string; altAction?: string; north?: string; start?: string }

/** The bottom hint bar for a route: each optional hint shows only where its button acts. */
export function hintsFor(route: string): ButtonHints {
  return {
    confirm: 'Select', back: 'Back',
    // X opens a context menu only on Games' tiles; Home's tiles have no X handler.
    altAction: route === 'games' ? 'Game options' : undefined,
    north: canSearch(route) ? 'Search' : undefined,
    start: 'Settings',
  };
}
