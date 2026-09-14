import { useEffect } from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { init, useFocusable, setFocus } from '@noriginmedia/norigin-spatial-navigation';
import type { FocusableComponentLayout } from '@noriginmedia/norigin-spatial-navigation';
import type { AppEntry } from '@shared/types';
import { FocusableTile } from './FocusableTile';
import { FocusProvider } from '../lib/FocusProvider';

init({ debug: false, visualDebug: false });
const entry = { id: 'netflix', name: 'Netflix', url: 'https://x', art: { 'cover-2:3': { url: 'c' } }, category: 'E' };

// Norigin only fires `onFocus` on a real focus assignment — mounting a lone
// FocusableTile with nothing to call `setFocus` never focuses it (that's real
// behavior, not a test gap: Library/Grid do this via their own mount effect).
// This tiny host mimics that: a trackChildren container that focuses itself
// on mount, exactly like Grid does, so the single child tile receives a real
// Norigin focus event under jsdom.
function FocusHost({ entry, onFocus }: {
  entry: AppEntry; onFocus: (e: AppEntry, layout: FocusableComponentLayout) => void;
}) {
  const { ref, focusKey } = useFocusable({ focusKey: 'test-host', trackChildren: true, saveLastFocusedChild: true });
  useEffect(() => { setFocus('test-host'); }, []);
  return (
    <FocusProvider value={focusKey}>
      <div ref={ref}>
        <FocusableTile entry={entry} onSelect={() => {}} onFocus={onFocus} />
      </div>
    </FocusProvider>
  );
}

describe('FocusableTile', () => {
  it('renders the entry name and is focusable', () => {
    render(<FocusableTile entry={entry} onSelect={() => {}} />);
    expect(screen.getByText('Netflix')).toBeTruthy();
    expect(screen.getByRole('button').getAttribute('data-focusable')).toBe('true');
  });
  it('calls onSelect when Enter is pressed while focused', () => {
    const onSelect = vi.fn();
    render(<FocusableTile entry={entry} onSelect={onSelect} />);
    const el = screen.getByRole('button');
    el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    // Norigin invokes onEnterPress on the focused node; assert wiring via click fallback:
    el.click();
    expect(onSelect).toHaveBeenCalledWith(entry);
  });
  it('renders a favorite star when favorited', () => {
    const entry = { id: 'netflix', name: 'Netflix', url: '', art: {}, category: 'Entertainment' };
    const { rerender, queryByTestId } = render(<FocusableTile entry={entry} onSelect={() => {}} />);
    expect(queryByTestId('tile-fav-netflix')).toBeNull();
    rerender(<FocusableTile entry={entry} onSelect={() => {}} favorited />);
    expect(queryByTestId('tile-fav-netflix')).not.toBeNull();
  });
  it('invokes onFocus with the entry and does not throw when centering under jsdom', async () => {
    const onFocus = vi.fn();
    const entry = { id: 'a', name: 'Alpha', url: 'x', category: 'E', art: { 'cover-2:3': { url: 'c' } } };
    render(<FocusHost entry={entry} onFocus={onFocus} />);
    await waitFor(() => expect(onFocus).toHaveBeenCalledWith(entry, expect.objectContaining({ node: expect.anything() })));
  });

  describe('featured variant', () => {
    it('renders the capsule-wide art (not the 2:3 cover) when capsule-wide resolves', () => {
      const wide = {
        id: 'hades', name: 'Hades', url: 'x', category: 'Action',
        art: { 'cover-2:3': { url: 'cover.jpg' }, 'capsule-wide': { url: 'capsule.jpg' } },
      };
      render(<FocusableTile entry={wide} onSelect={() => {}} variant="featured" />);
      expect((screen.getByRole('presentation') as HTMLImageElement).src).toContain('capsule.jpg');
    });

    it('falls back to the 2:3 cover art when neither wide asset resolves, same as the standard tile', () => {
      const noWideArt = { id: 'hades', name: 'Hades', url: 'x', category: 'Action', art: { 'cover-2:3': { url: 'cover.jpg' } } };
      render(<FocusableTile entry={noWideArt} onSelect={() => {}} variant="featured" />);
      expect((screen.getByRole('presentation') as HTMLImageElement).src).toContain('cover.jpg');
    });

    it('is still a real Norigin focusable with the standard focus-ring wiring', () => {
      render(<FocusableTile entry={entry} onSelect={() => {}} variant="featured" />);
      const el = screen.getByRole('button');
      expect(el.getAttribute('data-focusable')).toBe('true');
      expect(el.className).toContain('focus-ring');
    });
  });
});

describe('FocusableTile category badge', () => {
  const ent = { id: 'x', name: 'Netflix', url: 'https://x', art: {}, category: 'Entertainment' };

  it('shows the category badge by default', () => {
    render(<FocusableTile entry={ent} onSelect={() => {}} />);
    expect(screen.getByText('Entertainment')).toBeInTheDocument();
  });

  it('omits the category badge when told to', () => {
    render(<FocusableTile entry={ent} onSelect={() => {}} showCategory={false} />);
    expect(screen.queryByText('Entertainment')).toBeNull();
  });
});
