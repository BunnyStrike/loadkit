import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { init, setFocus } from '@noriginmedia/norigin-spatial-navigation';
import { Library } from './Library';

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
  { id: 'netflix', name: 'Netflix', url: 'x', coverUrl: 'c', category: 'E' },
  { id: 'spotify', name: 'Spotify', url: 'x', coverUrl: 'c', category: 'E' },
];

beforeEach(() => { vi.mocked(setFocus).mockClear(); });

describe('Library', () => {
  it('renders all entries by default', () => {
    render(<Library entries={entries} onOpen={() => {}} />);
    expect(screen.getByText('Netflix')).toBeTruthy();
    expect(screen.getByText('Spotify')).toBeTruthy();
  });
  it('filters by the search query', () => {
    render(<Library entries={entries} onOpen={() => {}} />);
    fireEvent.change(screen.getByPlaceholderText('Search'), { target: { value: 'net' } });
    expect(screen.getByText('Netflix')).toBeTruthy();
    expect(screen.queryByText('Spotify')).toBeNull();
  });
  it('opens an entry on select', () => {
    const onOpen = vi.fn();
    render(<Library entries={entries} onOpen={onOpen} />);
    screen.getByText('Netflix').closest('button')!.click();
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ id: 'netflix' }));
  });
  it('renders a My Library section for favorited entries', () => {
    const entries = [
      { id: 'netflix', name: 'Netflix', url: '', coverUrl: '', category: 'Entertainment' },
      { id: 'spotify', name: 'Spotify', url: '', coverUrl: '', category: 'Music' },
    ];
    render(<Library entries={entries} loading={false} onOpen={() => {}} favorites={['spotify']} />);
    const section = screen.getByTestId('my-library');
    expect(section.textContent).toContain('Spotify');
    expect(section.textContent).not.toContain('Netflix');
  });

  describe('initial focus (the exact hardware regression: nothing focused, arrow keys no-op)', () => {
    it('focuses the search field, not the root, when the catalog is empty (0 published apps)', () => {
      render(<Library entries={[]} onOpen={() => {}} />);
      // The regression: Library used to only call setFocus when entries.length > 0, so an
      // empty catalog left NOTHING focused. A later fix focused the root instead, betting on
      // trackChildren delegation — but CDP measurement on real hardware showed focus landing on
      // and staying on the empty root <div>, with arrow keys doing nothing. It must focus a real,
      // always-present leaf directly: the search field.
      expect(setFocus).toHaveBeenCalledWith('library-search');
      expect(setFocus).not.toHaveBeenCalledWith('library-root');
      expect(setFocus).not.toHaveBeenCalledWith('library-grid');
    });

    it('focuses the grid when entries are present on mount', () => {
      render(<Library entries={entries} onOpen={() => {}} />);
      expect(setFocus).toHaveBeenCalledWith('library-grid');
      // The grid focus is the LAST call — it should win over the unconditional search-field
      // focus that also fires on mount, since the grid is the more useful landing spot once
      // there's content.
      expect(vi.mocked(setFocus).mock.calls.at(-1)).toEqual(['library-grid']);
    });

    it('mounts empty and later receives entries: ends up focused on the grid, never left unfocused', () => {
      const { rerender } = render(<Library entries={[]} onOpen={() => {}} />);
      expect(setFocus).toHaveBeenCalledWith('library-search');
      expect(setFocus).not.toHaveBeenCalledWith('library-grid');

      // Catalog load resolves after mount (the real-world ordering: Library renders before
      // App.tsx's getCatalog() promise settles).
      rerender(<Library entries={entries} onOpen={() => {}} />);
      expect(setFocus).toHaveBeenCalledWith('library-grid');
    });
  });
});
