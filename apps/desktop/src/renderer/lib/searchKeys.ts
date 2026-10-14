/** Back with the top-bar search open and empty closes the search; otherwise Back pops the route. */
export function onBackWithSearch(state: { searchOpen: boolean; query: string }):
  'close-search' | 'pop-route' { return state.searchOpen && state.query === '' ? 'close-search' : 'pop-route'; }

/** Routes that have something to search (Y / Ctrl+F only act here). */
export const SEARCHABLE_ROUTES = ['library', 'games', 'apps'] as const;
export function canSearch(route: string): boolean { return (SEARCHABLE_ROUTES as readonly string[]).includes(route); }
