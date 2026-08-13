// Norigin focus keys are a GLOBAL namespace: `setFocus('library-search')` reaches the field no
// matter which component tree rendered it. The search field lives in the TopBar while the code
// that focuses it lives in Library, so the key has to be shared — a drifting string literal
// between the two would silently focus nothing, which is exactly how this app once shipped
// unnavigable.
export const LIBRARY_SEARCH_FOCUS_KEY = 'library-search';
export const LIBRARY_GRID_FOCUS_KEY = 'library-grid';
// FeaturedHero's quick actions — stable keys so a test (or a future explicit setFocus wiring)
// can target them directly rather than relying only on Norigin's geometry-based Up navigation.
export const HOME_HERO_PLAY_FOCUS_KEY = 'home-hero-play';
export const HOME_HERO_DETAILS_FOCUS_KEY = 'home-hero-details';
