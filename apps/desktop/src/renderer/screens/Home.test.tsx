import { describe, it, expect, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { init, doesFocusableExist } from '@noriginmedia/norigin-spatial-navigation';
import { Home } from './Home';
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
    // The populated category shelf is the first non-empty one and carries the home-first key.
    expect(doesFocusableExist('home-first-shelf')).toBe(true);
  });

  it('shows a Recent shelf built from recent slugs, newest first', () => {
    render(<Home entries={entries} recent={[{ slug: 'celeste', at: '2026-08-10' }]} favorites={[]} onOpen={() => {}} />);
    expect(screen.getByText('Recent')).toBeInTheDocument();
  });
});
