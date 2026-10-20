import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createStore, Provider } from 'jotai';
import { getCurrentFocusKey, init } from '@noriginmedia/norigin-spatial-navigation';
import type { GameLibraryEntry } from '@shared/types';
import { Home } from './Home';
import { __resetHomeGamesCache } from '../lib/useHomeGames';
import { nodelessFocusableKeys } from '../input/navTrace';

// Home's states beyond "games played here": a synced library on a device that never launched
// anything (observed 2026-10-19 on a Mac with 3,467 synced games and an empty Home), nothing
// connected at all, and the library still scanning.

init({ debug: false, visualDebug: false });

const win = window as unknown as { loadkit?: unknown };
afterEach(() => { delete win.loadkit; __resetHomeGamesCache(); });

const DAYS_AGO = (d: number) => new Date(Date.now() - d * 86_400_000).toISOString();

const owned = (store: 'steam' | 'gog' | 'epic', appId: string, name: string, lastPlayedAt?: string): GameLibraryEntry => ({
  installed: null,
  owned: { appId, name, store, ...(lastPlayedAt ? { lastPlayedAt } : {}) } as never,
  game: null,
  applicableRecipes: [],
});
const installed = (appId: string, name: string): GameLibraryEntry => ({
  installed: { appId, name, installDir: `/games/${name}`, store: 'steam' },
  game: null,
  applicableRecipes: [],
});

function bridge(library: () => Promise<GameLibraryEntry[]>) {
  win.loadkit = {
    getGameLibrary: vi.fn(library),
    getGameRecents: vi.fn(async () => []),
    benchmark: { results: vi.fn(async () => ({ status: 'none', rejected: 0, runnable: true })) },
  };
}

const apps = [{ id: 'netflix', name: 'Netflix', url: 'x', category: 'Entertainment', art: {} }];

function renderHome(props: Partial<Parameters<typeof Home>[0]> = {}) {
  const handlers = {
    onOpenGame: vi.fn(), onLaunchGame: vi.fn(), onOpenApps: vi.fn(),
    onOpenGames: vi.fn(), onOpenGuides: vi.fn(), onOpenAccount: vi.fn(),
  };
  render(
    <Provider store={createStore()}>
      <Home entries={apps} recent={[]} favorites={[]} onOpen={() => {}} {...handlers} {...props} />
    </Provider>,
  );
  return handlers;
}

/** The rule from the 2026-10-19 bug: no shelf heading is ever drawn without something under it. */
function expectNoEmptyShelves() {
  for (const heading of screen.queryAllByRole('heading', { level: 2 })) {
    const section = heading.closest('section')!;
    expect(within(section).queryAllByRole('button').length, heading.textContent ?? '').toBeGreaterThan(0);
  }
}

describe('Home with a synced library and nothing played on this device', () => {
  const SYNCED = [
    owned('steam', '620', 'Portal 2', DAYS_AGO(30)),
    owned('steam', '1145360', 'Hades', DAYS_AGO(3)),
    owned('steam', '10', 'Counter-Strike'),
    owned('gog', '1207658924', 'Disco Elysium'),
    owned('epic', 'fortnite', 'Fortnite'),
  ];

  it('shows games Steam last saw played, newest first, marked not installed', async () => {
    bridge(async () => SYNCED);
    const { onOpenGame } = renderHome();
    const shelf = (await screen.findByRole('heading', { name: 'Recently played' })).closest('section')!;
    const tiles = within(shelf).getAllByRole('button');
    expect(tiles.map((t) => t.textContent)).toEqual([expect.stringContaining('Hades'), expect.stringContaining('Portal 2')]);
    expect(tiles[0]).toHaveTextContent(/Not installed/);
    fireEvent.click(tiles[1]);
    expect(onOpenGame).toHaveBeenCalledWith(SYNCED[0]);
  });

  it('leads with the last game played, opening its page instead of launching what is not installed', async () => {
    bridge(async () => SYNCED);
    const { onOpenGame, onLaunchGame } = renderHome();
    const hero = await screen.findByTestId('home-hero');
    expect(within(hero).getByRole('heading', { name: 'Hades' })).toBeInTheDocument();
    expect(hero).toHaveTextContent(/Last played on Steam/);
    expect(within(hero).getAllByRole('button')).toHaveLength(1);
    await waitFor(() => expect(getCurrentFocusKey()).toBe('home-resume'));
    fireEvent.click(within(hero).getByRole('button', { name: 'View game' }));
    expect(onOpenGame).toHaveBeenCalledWith(SYNCED[1]);
    expect(onLaunchGame).not.toHaveBeenCalled();
  });

  it('sums up the library with per-store counts, and a card opens the Games tab', async () => {
    bridge(async () => SYNCED);
    const { onOpenGames } = renderHome();
    const card = await screen.findByRole('button', { name: /5 games/ });
    expect(card).toHaveTextContent('Steam 3 · GOG 1 · Epic 1');
    fireEvent.click(card);
    expect(onOpenGames).toHaveBeenCalled();
  });

  it('replaces the bare Apps label with cards: every heading has tiles under it', async () => {
    bridge(async () => SYNCED);
    const { onOpenApps, onOpenGuides } = renderHome();
    await screen.findByRole('heading', { name: 'Recently played' });
    expect(screen.queryByRole('heading', { name: 'Apps' })).toBeNull();
    expectNoEmptyShelves();
    fireEvent.click(screen.getByRole('button', { name: /^Apps/ }));
    expect(onOpenApps).toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /^Guides/ }));
    expect(onOpenGuides).toHaveBeenCalled();
    expect(nodelessFocusableKeys()).toEqual([]);
  });

  it('shows installed games with no play history under Installed here, not twice', async () => {
    const played = { ...installed('400', 'Portal'), installed: { ...installed('400', 'Portal').installed!, lastPlayedAt: DAYS_AGO(1) } } as GameLibraryEntry;
    bridge(async () => [played, installed('570', 'Dota 2'), ...SYNCED]);
    renderHome();
    const shelf = (await screen.findByRole('heading', { name: 'Installed here' })).closest('section')!;
    expect(within(shelf).getAllByRole('button').map((t) => t.textContent)).toEqual([expect.stringContaining('Dota 2')]);
  });
});

describe('Home first run: nothing connected, nothing installed', () => {
  it('asks to find your games, with a card per store that opens the account screen', async () => {
    bridge(async () => []);
    const { onOpenAccount, onOpenGames } = renderHome();
    expect(await screen.findByRole('heading', { name: "Let's find your games." })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Connect Steam/ }));
    fireEvent.click(screen.getByRole('button', { name: /Connect Epic/ }));
    fireEvent.click(screen.getByRole('button', { name: /Connect GOG/ }));
    expect(onOpenAccount).toHaveBeenCalledTimes(3);
    fireEvent.click(screen.getByRole('button', { name: /Add a game/ }));
    expect(onOpenGames).toHaveBeenCalled();
    expect(screen.queryByRole('heading', { name: 'Recently played' })).toBeNull();
  });

  it('focuses the first store card so a controller has somewhere to start', async () => {
    bridge(async () => []);
    renderHome();
    await waitFor(() => expect(document.querySelector('.is-focused')?.textContent).toContain('Connect Steam'));
    expect(nodelessFocusableKeys()).toEqual([]);
  });

  it('is not shown once there are apps in use: those still lead', async () => {
    bridge(async () => []);
    renderHome({ recent: [{ slug: 'netflix', at: '2026-10-01' }] });
    await screen.findByRole('heading', { name: 'Apps' });
    expect(screen.getByRole('heading', { name: "Let's find your games." })).toBeInTheDocument();
    expectNoEmptyShelves();
  });
});

describe('Home while the library scans', () => {
  it('shows skeletons instead of a blank page, then the shelves', async () => {
    let resolve!: (l: GameLibraryEntry[]) => void;
    bridge(() => new Promise((r) => { resolve = r; }));
    renderHome();
    const skeleton = screen.getByTestId('home-skeleton');
    expect(skeleton).toHaveAttribute('aria-busy', 'true');
    expect(screen.queryByRole('heading', { name: "Let's find your games." })).toBeNull();
    resolve([owned('steam', '620', 'Portal 2', DAYS_AGO(2))]);
    await screen.findByRole('heading', { name: 'Recently played' });
    expect(screen.queryByTestId('home-skeleton')).toBeNull();
  });
});
