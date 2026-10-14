import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { init, setFocus } from '@noriginmedia/norigin-spatial-navigation';
import { Library } from './Library';
import { nodelessFocusableKeys } from '../input/navTrace';
import { __resetHomeGamesCache } from '../lib/useHomeGames';

// jsdom has no layout engine, so geometry-based spatial navigation (which tile ArrowRight lands
// on) can't be exercised here — that's covered separately by Library.nav.test.tsx using the real
// focus graph. What CAN be tested, and is the actual regression that shipped unnavigable to
// hardware, is WHICH focus key the screen hands to setFocus on mount. Mock only `setFocus`;
// `useFocusable`/`init` stay real so rendering and the rest of this file's DOM-based tests are
// unaffected.
vi.mock('@noriginmedia/norigin-spatial-navigation', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@noriginmedia/norigin-spatial-navigation')>();
  return { ...actual, setFocus: vi.fn() };
});

init({ debug: false });
const entries = [
  { id: 'netflix', name: 'Netflix', url: 'x', art: { 'cover-2:3': { url: 'c' } }, category: 'E' },
  { id: 'spotify', name: 'Spotify', url: 'x', art: { 'cover-2:3': { url: 'c' } }, category: 'E' },
];

beforeEach(() => { vi.mocked(setFocus).mockClear(); });

describe('Library', () => {
  it('renders all entries by default', () => {
    render(<Library browse="apps" entries={entries} onOpen={() => {}} />);
    expect(screen.getByText('Netflix')).toBeTruthy();
    expect(screen.getByText('Spotify')).toBeTruthy();
  });
  // The box itself moved to the TopBar (see components/SearchField.tsx) — typing into it is
  // covered by TopBar.test.tsx. What this screen still owns is applying the query.
  it('filters by the search query', () => {
    render(<Library entries={entries} query="net" onOpen={() => {}} />);
    expect(screen.getByText('Netflix')).toBeTruthy();
    expect(screen.queryByText('Spotify')).toBeNull();
  });

  it('does not render a search box of its own — it would sit between the nav and the first tile', () => {
    render(<Library entries={entries} onOpen={() => {}} />);
    expect(screen.queryByPlaceholderText('Search')).toBeNull();
  });
  it('opens an entry on select', () => {
    const onOpen = vi.fn();
    render(<Library browse="apps" entries={entries} onOpen={onOpen} />);
    screen.getByText('Netflix').closest('button')!.click();
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ id: 'netflix' }));
  });
  it('renders a Favorites shelf for favorited entries (browse view, replaces the old My Library grid)', () => {
    const entries = [
      { id: 'netflix', name: 'Netflix', url: '', art: {}, category: 'Entertainment' },
      { id: 'spotify', name: 'Spotify', url: '', art: {}, category: 'Music' },
    ];
    render(<Library browse="apps" entries={entries} loading={false} onOpen={() => {}} favorites={['spotify']} />);
    const section = screen.getByText('Favorites').closest('section')!;
    expect(section.textContent).toContain('Spotify');
    expect(section.textContent).not.toContain('Netflix');
  });

  it('browse="apps" always shows the "Apps" heading and the category shelves', () => {
    render(<Library entries={entries} onOpen={() => {}} browse="apps" />);
    expect(screen.getByRole('heading', { level: 1, name: 'Apps' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'E' })).toBeInTheDocument();
  });

  it('the heading never says "Library"', () => {
    render(<Library browse="apps" entries={[]} loading onOpen={() => {}} />);
    expect(screen.queryByRole('heading', { name: 'Library' })).toBeNull();
    expect(screen.getByRole('heading', { level: 1, name: 'Apps' })).toBeInTheDocument();
  });

  it('Home has no page title and none of the catalog loading text while the catalog loads', () => {
    render(<Library entries={[]} loading onOpen={() => {}} />);
    expect(screen.queryByRole('heading', { level: 1 })).toBeNull();
    expect(screen.queryByText(/Loading your library/)).toBeNull();
  });

  it('a catalog failure on Home shows no error screen and does not hide Home', () => {
    render(<Library entries={[]} loading={false} error="offline" onRetry={() => {}} onOpen={() => {}} />);
    expect(screen.queryByText(/Couldn.t load your library/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    expect(setFocus).not.toHaveBeenCalledWith('library-retry');
    expect(nodelessFocusableKeys()).toEqual([]);
  });

  it('the offline-bundled-list notice belongs to Apps, not Home', () => {
    const { unmount } = render(<Library entries={entries} source="seed" onOpen={() => {}} />);
    expect(screen.queryByRole('status')).toBeNull();
    unmount();
    render(<Library browse="apps" entries={entries} source="seed" onOpen={() => {}} />);
    expect(screen.getByRole('status')).toBeInTheDocument();
  });

  it('Home still renders the user\'s games while the app catalog is loading', async () => {
    (window as any).loadkit = {
      getGameLibrary: vi.fn(async () => [{ installed: { appId: '1', name: 'Hades II', installDir: '/g', store: 'steam' }, game: { id: 'hades-ii', name: 'Hades II', art: {} }, applicableRecipes: [] }]),
      getGameRecents: vi.fn(async () => [{ key: 'steam:1', at: new Date().toISOString() }]),
      benchmark: { results: vi.fn(async () => ({ status: 'none', rejected: 0, runnable: true })) },
    };
    try {
      render(<Library entries={[]} loading onOpen={() => {}} onOpenGame={() => {}} />);
      expect(await screen.findByText('Hades II')).toBeInTheDocument();
      expect(screen.queryByRole('heading', { level: 1 })).toBeNull();
    } finally {
      delete (window as any).loadkit;
      __resetHomeGamesCache();
    }
  });

  // Home remounts on every return to the route, and starts from the cached library, so its
  // one-shot Resume focus fires in its own (child) mount effect. Library's empty-catalog fallback
  // used to fire in the parent's mount effect right after it — whenever the app catalog was still
  // loading or had failed — and steal focus back to Settings.
  it.each([
    ['loading', { loading: true }],
    ['failed', { loading: false, error: 'offline' }],
  ])('a Home remount with cached games keeps Resume focused while the app catalog is %s', async (_, state) => {
    (window as any).loadkit = {
      getGameLibrary: vi.fn(async () => [{ installed: { appId: '1', name: 'Hades II', installDir: '/g', store: 'steam' }, game: { id: 'hades-ii', name: 'Hades II', art: {} }, applicableRecipes: [] }]),
      getGameRecents: vi.fn(async () => [{ key: 'steam:1', at: new Date().toISOString() }]),
      benchmark: { results: vi.fn(async () => ({ status: 'none', rejected: 0, runnable: true })) },
    };
    try {
      const first = render(<Library entries={[]} {...state} onOpen={() => {}} onOpenGame={() => {}} onLaunchGame={() => {}} />);
      await screen.findByTestId('home-hero');
      first.unmount();
      vi.mocked(setFocus).mockClear();

      render(<Library entries={[]} {...state} onOpen={() => {}} onOpenGame={() => {}} onLaunchGame={() => {}} />);
      expect(screen.getByTestId('home-hero')).toBeInTheDocument();
      expect(vi.mocked(setFocus).mock.calls).toEqual([['home-resume']]);
    } finally {
      delete (window as any).loadkit;
      __resetHomeGamesCache();
    }
  });

  describe('initial focus (the exact hardware regression: nothing focused, arrow keys no-op)', () => {
    it('focuses the top bar Settings button, not the root, when the catalog is empty (0 published apps)', () => {
      render(<Library entries={[]} onOpen={() => {}} />);
      // The regression: Library used to only call setFocus when entries.length > 0, so an
      // empty catalog left NOTHING focused. A later fix focused the root instead, betting on
      // trackChildren delegation — but CDP measurement on real hardware showed focus landing on
      // and staying on the empty root <div>, with arrow keys doing nothing. It must focus a real,
      // always-present leaf directly (the search field is NOT one: it mounts only while search is open).
      expect(setFocus).toHaveBeenCalledWith('topbar::settings');
      expect(setFocus).not.toHaveBeenCalledWith('library-root');
      expect(setFocus).not.toHaveBeenCalledWith('library-grid');
    });

    it('focuses the first Apps shelf, and never the search field, when entries are present on mount', () => {
      render(<Library browse="apps" entries={entries} onOpen={() => {}} />);
      // The Apps tab renders AppShelves, which owns its own initial-focus effect and targets its
      // first non-empty shelf — the GRID_FOCUS_KEY path is reserved for search results (see
      // Library.tsx's auto-focus effect, guarded on `query`).
      expect(setFocus).toHaveBeenCalledWith('shelf-cat-E');
      expect(setFocus).not.toHaveBeenCalledWith('library-grid');
      // Library's own Settings fallback is gated to an empty catalog at mount specifically so it
      // never fights the shelves for focus: with entries present it must not fire at all, not
      // just "fire and then lose a last-call race".
      expect(setFocus).not.toHaveBeenCalledWith('topbar::settings');
      expect(vi.mocked(setFocus).mock.calls).toEqual([['shelf-cat-E']]);
    });

    it('mounts empty and later receives entries: ends up focused on the first shelf, never left unfocused', () => {
      const { rerender } = render(<Library browse="apps" entries={[]} onOpen={() => {}} />);
      expect(setFocus).toHaveBeenCalledWith('topbar::settings');
      expect(setFocus).not.toHaveBeenCalledWith('shelf-cat-E');

      // Catalog load resolves after mount (the real-world ordering: Library renders before
      // App.tsx's getCatalog() promise settles).
      rerender(<Library browse="apps" entries={entries} onOpen={() => {}} />);
      expect(setFocus).toHaveBeenCalledWith('shelf-cat-E');
    });
    it('Home mounts empty and later receives entries: Settings first, then the apps preview', () => {
      const { rerender } = render(<Library entries={[]} favorites={['netflix']} onOpen={() => {}} />);
      expect(vi.mocked(setFocus).mock.calls).toEqual([['topbar::settings']]);
      rerender(<Library entries={entries} favorites={['netflix']} onOpen={() => {}} />);
      expect(vi.mocked(setFocus).mock.calls).toEqual([['topbar::settings'], ['shelf-apps-preview']]);
    });
  });

  describe('failed catalog load', () => {
    it('with no onRetry, registers no node-less focusable for the absent button', () => {
      render(<Library browse="apps" entries={[]} loading={false} error="offline" onOpen={() => {}} />);
      expect(screen.getByText(/Couldn.t load your library/)).toBeInTheDocument();
      expect(nodelessFocusableKeys()).toEqual([]);
    });

    // The shipped bug: `loading` meant "the promise hasn't settled", so a request that never
    // settled left the skeleton grid up forever with nothing to press. There must always be a
    // reachable way out.
    it('shows the reason and a focused retry instead of a spinner that never ends', () => {
      const onRetry = vi.fn();
      render(<Library browse="apps" entries={[]} loading={false} error="The catalog didn't respond within 10 seconds."
        onRetry={onRetry} onOpen={() => {}} />);

      expect(screen.getByText(/Couldn’t load your library/)).toBeTruthy();
      expect(screen.getByText(/didn't respond within 10 seconds/)).toBeTruthy();
      expect(setFocus).toHaveBeenCalledWith('library-retry');

      fireEvent.click(screen.getByText('Try again'));
      expect(onRetry).toHaveBeenCalledOnce();
    });

    it('does not show the error while the load is still in flight', () => {
      render(<Library browse="apps" entries={[]} loading error="stale" onOpen={() => {}} />);
      expect(screen.queryByText(/Couldn’t load your library/)).toBeNull();
    });

    it('does not show the error when entries arrived despite one (seed fallback)', () => {
      render(<Library browse="apps" entries={entries} loading={false} error="live fetch failed" onOpen={() => {}} />);
      expect(screen.queryByText(/Couldn’t load your library/)).toBeNull();
      expect(screen.getByText('Netflix')).toBeTruthy();
    });
  });
});

describe('Library — offline/bundled catalog is admitted, not passed off as live (LOAD-20)', () => {
  const entries = [
    { id: 'netflix', name: 'Netflix', url: 'https://netflix.com', category: 'Entertainment', art: {} },
  ] as never;

  it('says the list is the bundled offline one when source is seed', () => {
    const { container } = render(<Library browse="apps" entries={entries} source="seed" onOpen={() => {}} />);
    expect(container.textContent).toMatch(/offline/i);
    expect(container.textContent).toMatch(/bundled/i);
  });

  it('says NOTHING when the catalog is live — the happy path stays quiet', () => {
    const { container } = render(<Library browse="apps" entries={entries} source="live" onOpen={() => {}} />);
    expect(container.textContent).not.toMatch(/offline/i);
    expect(container.textContent).not.toMatch(/bundled/i);
  });

  it('stays quiet when the source is unknown rather than claiming either way', () => {
    const { container } = render(<Library browse="apps" entries={entries} onOpen={() => {}} />);
    expect(container.textContent).not.toMatch(/offline/i);
  });

  it('still shows the apps while offline — the notice explains them, it does not replace them', () => {
    const { container } = render(<Library browse="apps" entries={entries} source="seed" onOpen={() => {}} />);
    expect(container.textContent).toContain('Netflix');
  });
});
