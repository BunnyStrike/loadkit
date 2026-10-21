// Norigin focus keys are a GLOBAL namespace: `setFocus('library-search')` reaches the field no
// matter which component tree rendered it. The search field lives in the TopBar while the code
// that focuses it lives in Library, so the key has to be shared — a drifting string literal
// between the two would silently focus nothing, which is exactly how this app once shipped
// unnavigable.
export const LIBRARY_SEARCH_FOCUS_KEY = 'library-search';
export const LIBRARY_GRID_FOCUS_KEY = 'library-grid';

/** Every shelf's Norigin key is derived from its own stable identity (`shelf-recent`,
 *  `shelf-favorites`, `shelf-cat-<category>`), never from its position. Norigin registers a
 *  focus key ONCE, at mount (`useFocusable`'s register effect has no deps), so a key that moved
 *  to whichever shelf happened to be first non-empty — the previous `home-first-shelf` scheme —
 *  left two mounted shelves believing they owned the same key the moment Recent/Favorites
 *  arrived after the catalog: the newcomer's registration overwrote the category shelf's, that
 *  shelf's tiles stayed parented to a key it no longer held, and unmounting it deleted the
 *  newcomer's registration. Initial focus targets the first non-empty shelf by ITS key instead. */
export const shelfFocusKey = (shelfKey: string): string => `shelf-${shelfKey}`;

/** The collapsed top-bar magnifier. Exists only outside handheld/tv mode. */
export const TOPBAR_SEARCH_FOCUS_KEY = 'topbar::search';

/** The top bar's Settings button: present in every display mode and on every route, so it is the
 *  one focusable a screen can always fall back to when it has nothing of its own to focus. */
export const TOPBAR_SETTINGS_FOCUS_KEY = 'topbar::settings';

/** The Account screen's Back button: where focus falls when a store row has nothing to offer. */
export const ACCOUNT_BACK_FOCUS_KEY = 'account-back';

/** The top bar's Downloads button (omitted when the host passes no handler). */
export const TOPBAR_DOWNLOADS_FOCUS_KEY = 'topbar::downloads';
