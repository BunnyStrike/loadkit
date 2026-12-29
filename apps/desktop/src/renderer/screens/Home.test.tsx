import { describe, it, expect, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { init, doesFocusableExist, getCurrentFocusKey } from '@noriginmedia/norigin-spatial-navigation';
import { Home } from './Home';
import { nodelessFocusableKeys } from '../input/navTrace';
init({ debug: false });

const entries = [
  { id: 'hades', name: 'Hades', url: 'x', category: 'Action', art: { 'cover-2:3': { url: 'c' } } },
  { id: 'celeste', name: 'Celeste', url: 'x', category: 'Platformer', art: { 'cover-2:3': { url: 'c' } } },
];

describe('Home', () => {
  it('Home no longer shows per-category app shelves; it previews apps with an All apps link', async () => {
    const onOpenApps = vi.fn();
    render(<Home entries={entries} recent={[{ slug: 'hades', at: '2026-10-01T00:00:00Z' }]} favorites={[]}
      onOpen={() => {}} onOpenApps={onOpenApps} />);
    await waitFor(() => expect(screen.getByText('Hades')).toBeInTheDocument());
    expect(screen.queryByRole('heading', { name: 'Action' })).toBeNull();
    expect(screen.getByRole('heading', { name: 'Apps' })).toBeInTheDocument();
    screen.getByRole('button', { name: 'All apps' }).click();
    expect(onOpenApps).toHaveBeenCalled();
  });

  // Was a bare "Apps" heading with only an All apps button beside it: a label with no tiles
  // (the 2026-10-19 empty-Home report). Now an Apps card, still Home's focus target.
  it('with no recent or favorite apps (and no games), Home shows an Apps card and focuses it', async () => {
    const onOpenApps = vi.fn();
    render(<Home entries={entries} recent={[]} favorites={[]} onOpen={() => {}} onOpenApps={onOpenApps} />);
    const card = await screen.findByRole('button', { name: /^Apps/ });
    expect(screen.queryByText('Hades')).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Apps' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'All apps' })).toBeNull();
    await waitFor(() => expect(getCurrentFocusKey()).toBe('home::browse-apps'));
    await waitFor(() => expect(doesFocusableExist('home::browse-apps')).toBe(true));
    expect(card).toHaveClass('is-focused');
    expect(nodelessFocusableKeys()).toEqual([]);
    card.click();
    expect(onOpenApps).toHaveBeenCalled();
  });

  it('with an empty catalog there is no All apps button and nothing node-less registers', async () => {
    render(<Home entries={[]} recent={[]} favorites={[]} onOpen={() => {}} onOpenApps={() => {}} />);
    await waitFor(() => expect(nodelessFocusableKeys()).toEqual([]));
    expect(screen.queryByRole('button', { name: 'All apps' })).toBeNull();
    expect(doesFocusableExist('home::all-apps')).toBe(false);
  });

  it('without onOpenApps there is no All apps button and nothing node-less registers', async () => {
    render(<Home entries={entries} recent={[{ slug: 'hades', at: '2026-10-01' }]} favorites={[]} onOpen={() => {}} />);
    await waitFor(() => expect(screen.getByText('Hades')).toBeInTheDocument());
    expect(screen.queryByRole('button', { name: 'All apps' })).toBeNull();
    expect(nodelessFocusableKeys()).toEqual([]);
  });

  it('previews Favorites when there are no recent apps', async () => {
    render(<Home entries={entries} recent={[]} favorites={['celeste']} onOpen={() => {}} onOpenApps={() => {}} />);
    await waitFor(() => expect(screen.getByText('Celeste')).toBeInTheDocument());
    expect(screen.getByRole('heading', { name: 'Apps' })).toBeInTheDocument();
    expect(screen.queryByText('Hades')).toBeNull();
  });
});
