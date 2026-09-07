import { describe, it, expect, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { init, doesFocusableExist } from '@noriginmedia/norigin-spatial-navigation';
import { Home } from './Home';
import { nodelessFocusableKeys } from '../input/navTrace';
init({ debug: false });

const entries = [
  { id: 'hades', name: 'Hades', url: 'x', category: 'Action', art: { 'cover-2:3': { url: 'c' } } },
  { id: 'celeste', name: 'Celeste', url: 'x', category: 'Platformer', art: { 'cover-2:3': { url: 'c' } } },
];

describe('Home', () => {
  it('renders category shelves and a favorites shelf', async () => {
    render(<Home entries={entries} recent={[]} favorites={['celeste']} onOpen={() => {}} />);
    // getByRole('heading', ...), not getByText: 'Action' also appears as the category badge on
    // the Hades tile itself (FocusableTile renders entry.category as an overlay), so a plain
    // text query would match twice — the shelf's <h2> title is the actual thing under test.
    expect(screen.getByRole('heading', { name: 'Action' })).toBeInTheDocument();
    expect(screen.getByText('Favorites')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByText('Hades')).toBeInTheDocument());
  });

  it('empty Recent/Favorites shelves do not exist to Norigin — nothing invisible for UP to land on', async () => {
    render(<Home entries={entries} recent={[]} favorites={[]} onOpen={() => {}} />);
    await waitFor(() => expect(screen.getByText('Hades')).toBeInTheDocument());
    expect(doesFocusableExist('shelf-recent')).toBe(false);
    expect(doesFocusableExist('shelf-favorites')).toBe(false);
    expect(nodelessFocusableKeys()).toEqual([]);
    // The populated category shelf is registered under its own stable key.
    expect(doesFocusableExist('shelf-cat-Action')).toBe(true);
  });

  it('a Recent shelf arriving after the catalog gets its own key and does not take over the category shelf\'s', async () => {
    // Norigin registers a focus key once, at mount. The previous scheme moved a single
    // `home-first-shelf` key to whichever shelf was first non-empty, so when Recent arrived a
    // moment after the catalog it registered under the category shelf's key, overwriting it —
    // two mounted shelves, one registration, tiles parented to a key their shelf no longer held.
    const { rerender } = render(<Home entries={entries} recent={[]} favorites={[]} onOpen={() => {}} />);
    await waitFor(() => expect(screen.getByText('Hades')).toBeInTheDocument());
    expect(doesFocusableExist('shelf-cat-Action')).toBe(true);
    expect(doesFocusableExist('shelf-recent')).toBe(false);

    rerender(<Home entries={entries} recent={[{ slug: 'celeste', at: '2026-08-10' }]} favorites={[]} onOpen={() => {}} />);
    await waitFor(() => expect(screen.getByText('Recent')).toBeInTheDocument());
    expect(doesFocusableExist('shelf-recent')).toBe(true);
    expect(doesFocusableExist('shelf-cat-Action')).toBe(true);
    expect(doesFocusableExist('home-first-shelf')).toBe(false);
  });

  it('shows a Recent shelf built from recent slugs, newest first', () => {
    render(<Home entries={entries} recent={[{ slug: 'celeste', at: '2026-08-10' }]} favorites={[]} onOpen={() => {}} />);
    expect(screen.getByText('Recent')).toBeInTheDocument();
  });
});
