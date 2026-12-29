import { beforeEach, describe, it, expect, vi } from 'vitest';
import { act, render, waitFor, screen, fireEvent, within } from '@testing-library/react';
import { init, setFocus } from '@noriginmedia/norigin-spatial-navigation';
import { getDefaultStore } from 'jotai';
import { Games } from './Games';
import { DEFAULT_GAMES_FILTER, gamesFilterAtom } from '../lib/gamesFilter';
import { nodelessFocusableKeys } from '../input/navTrace';
import { settle } from '../test-utils/dpad';

// Companion to Games.test.tsx, which mocks `setFocus` (a no-op) so its assertions can check
// "which focus key was targeted" without depending on jsdom's zero-size layout engine. That mock
// means GameTile's real `onFocus` never fires there, so it can't prove the useFocusScroll wiring
// (added so this hand-built grid centers the same way FocusableTile/Library does) is safe under
// jsdom. This file uses the REAL Norigin module — same split as Library.test.tsx (mocked) vs.
// Library.nav.test.tsx (real focus graph) — so a tile gets a genuine Norigin focus event and
// GameTile's `onFocus: centerOnFocus` path actually runs.
init({ debug: false });

const libraryGame = (name: string, recipeCount: number) => ({
  installed: { appId: name, name, installDir: `/games/${name}`, store: 'steam' as const, libraryPath: '/games' },
  game: recipeCount ? { id: 'ds', name, art: {}, recipes: [] } : null,
  applicableRecipes: Array.from({ length: recipeCount }, (_, i) => ({
    id: `r${i}`, title: `Recipe ${i}`, category: 'fix', riskClass: 'standard', problem: 'p', steps: [],
    appliesTo: ['steamdeck-lcd'], provenance: [], verifiedOn: [],
  })),
});

beforeEach(() => { getDefaultStore().set(gamesFilterAtom, DEFAULT_GAMES_FILTER); });

const focusedTile = () => document.querySelector('.is-focused[data-focusable="true"]');

describe('Games keyboard focus (real Norigin focus graph)', () => {
  it('Enter opens the focused installed game page, while the controller menu still launches', async () => {
    const entry = libraryGame('Dead Space', 1);
    (window as any).loadkit = { getGameLibrary: vi.fn(async () => [entry]) };
    const onOpenGameDetails = vi.fn();
    const onOpenRecipe = vi.fn();
    const onLaunch = vi.fn(async () => ({ ok: true }));
    render(<Games onOpenRecipe={onOpenRecipe} onOpenGameDetails={onOpenGameDetails} onLaunch={onLaunch} onBack={vi.fn()} />);
    await waitFor(() => expect(focusedTile()?.textContent).toContain('Dead Space'));
    await settle();
    const tile = focusedTile();
    fireEvent.keyDown(window, { key: 'Enter' });
    fireEvent.keyUp(window, { key: 'Enter' });
    expect(onOpenGameDetails).toHaveBeenCalledWith(entry);
    expect(onOpenRecipe).not.toHaveBeenCalled();
    expect(onLaunch).not.toHaveBeenCalled();
    fireEvent.keyDown(window, { key: 'x' });
    fireEvent.keyDown(window, { key: 'Enter' });
    expect(onLaunch).toHaveBeenCalledWith(entry);
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(focusedTile()).toBe(tile);
    expect(nodelessFocusableKeys()).toEqual([]);
  });

  it('opens Game details from the controller menu for a one-fix game', async () => {
    (window as any).loadkit = { getGameLibrary: vi.fn(async () => [libraryGame('Dead Space', 1)]) };
    const onOpenGameDetails = vi.fn();
    const onOpenRecipe = vi.fn();
    const onLaunch = vi.fn(async () => ({ ok: true }));
    render(<Games onOpenRecipe={onOpenRecipe} onOpenGameDetails={onOpenGameDetails} onLaunch={onLaunch} onBack={vi.fn()} />);
    await waitFor(() => expect(focusedTile()?.textContent).toContain('Dead Space'));
    await settle();
    const tile = focusedTile();
    fireEvent.keyDown(window, { key: 'x' });
    expect(screen.getByRole('menu')).toBeInTheDocument();
    // Controller keys are dispatched on window by InputBridge, not on document.
    fireEvent.keyDown(window, { key: 'ArrowDown' });
    fireEvent.keyDown(window, { key: 'ArrowDown' });
    fireEvent.keyDown(window, { key: 'Enter' });
    expect(onOpenGameDetails).toHaveBeenCalledOnce();
    expect(onOpenRecipe).not.toHaveBeenCalled();
    expect(onLaunch).not.toHaveBeenCalled();
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(focusedTile()).toBe(tile);
    expect(nodelessFocusableKeys()).toEqual([]);
  });

  it('controller Back closes only the menu and restores the tile selector', async () => {
    let resolveLibrary!: (entries: ReturnType<typeof libraryGame>[]) => void;
    const library = new Promise<ReturnType<typeof libraryGame>[]>(resolve => { resolveLibrary = resolve; });
    (window as any).loadkit = { getGameLibrary: vi.fn(() => library) };
    render(<Games onOpenRecipe={vi.fn()} onOpenGameDetails={vi.fn()} onLaunch={async () => ({ ok: true })} onBack={vi.fn()} />);
    // Visible focus can precede GameTile's passive key listener. Settle the scan and
    // real Norigin focus/effects in act before testing a key against the open menu.
    await act(async () => { resolveLibrary([libraryGame('Dead Space', 1)]); });
    await waitFor(() => expect(focusedTile()?.textContent).toContain('Dead Space'));
    await settle();
    const tile = focusedTile();
    fireEvent.keyDown(window, { key: 'x' });
    expect(screen.getByRole('menu')).toBeInTheDocument();
    const outerBack = vi.fn();
    window.addEventListener('keydown', outerBack);
    fireEvent.keyDown(window, { key: 'Escape' });
    window.removeEventListener('keydown', outerBack);
    expect(outerBack).not.toHaveBeenCalled();
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(focusedTile()).toBe(tile);
    expect(nodelessFocusableKeys()).toEqual([]);
  });

  it('real-focuses the first tile on mount and does not throw while centering under jsdom', async () => {
    (window as any).loadkit = {
      getGameLibrary: vi.fn(async () => [libraryGame('Dead Space', 1), libraryGame('Control', 1)]),
    };
    render(<Games onOpenRecipe={vi.fn()} onOpenGameDetails={vi.fn()} onLaunch={async (e) => (await window.loadkit.launchGame(e.installed)) ?? { ok: true }} onBack={vi.fn()} />);
    // If GameTile's useFocusScroll wiring threw during the real onFocus callback, this focus
    // resolution would never land (and/or the render would blow up) — reaching a real
    // `.is-focused` tile is the proof the centering path is safe under jsdom, same as
    // FocusableTile.test.tsx's "does not throw when centering under jsdom" assertion.
    await waitFor(() => expect(focusedTile()).toBeTruthy());
    // Default sort is last played; with no play history ties fall back to name, so Control leads.
    await waitFor(() => expect(focusedTile()!.textContent).toContain('Control'));
  });
});


it('owned-only activation opens details, and filtering leaves a real selector even with no matches', async () => {
  const entry = { ...libraryGame('Owned game', 1), installed: null, owned: { appId: '620', name: 'Owned game' } };
  (window as any).loadkit = { getGameLibrary: vi.fn(async () => [entry]) };
  const onOpenRecipe = vi.fn();
  const onLaunch = vi.fn();
  const onOpenGameDetails = vi.fn();
  render(<Games onOpenRecipe={onOpenRecipe} onOpenGameDetails={onOpenGameDetails} onLaunch={onLaunch} onBack={vi.fn()} />);
  await waitFor(() => expect(focusedTile()?.textContent).toContain('Owned game'));
  await settle();
  fireEvent.keyDown(window, { key: 'Enter' });
  expect(onOpenGameDetails).toHaveBeenCalledWith(entry);
  expect(screen.queryByRole('button', { name: 'Details' })).not.toBeInTheDocument();
  expect(onOpenRecipe).not.toHaveBeenCalled();
  expect(onLaunch).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Installed' }));
  expect(screen.queryByText('Owned game')).not.toBeInTheDocument();
  await waitFor(() => expect(screen.getByRole('button', { name: 'Installed' })).toHaveClass('is-focused'));
  expect(nodelessFocusableKeys()).toEqual([]);
  fireEvent.click(screen.getByRole('button', { name: 'Not installed' }));
  expect(screen.getByText('Owned game')).toBeInTheDocument();
  await waitFor(() => expect(screen.getByRole('button', { name: 'Not installed' })).toHaveClass('is-focused'));
  expect(nodelessFocusableKeys()).toEqual([]);
});


it('labels cached ownership with its timestamp and offers one game-details menu action', async () => {
  const entry = { ...libraryGame('Cached game', 1), installed: null, owned: { appId: '620', name: 'Cached game', source: 'cache', lastSyncedAt: '2026-09-10T10:00:00Z', status: 'ready' } };
  (window as any).loadkit = { getGameLibrary: vi.fn(async () => [entry]) };
  render(<Games onOpenRecipe={vi.fn()} onOpenGameDetails={vi.fn()} onLaunch={vi.fn()} onBack={vi.fn()} />);
  await waitFor(() => expect(focusedTile()?.textContent).toContain('Cached game'));
  await settle();
  expect(screen.getByText(/Saved ownership · Last checked:/)).toHaveTextContent(new Date('2026-09-10T10:00:00Z').toLocaleString());
  fireEvent.keyDown(window, { key: 'x' });
  expect(screen.getAllByRole('menuitem', { name: 'Game details' })).toHaveLength(1);
  expect(nodelessFocusableKeys()).toEqual([]);
});


it('controller can select an empty store and return to all stores', async () => {
  (window as any).loadkit = { getGameLibrary: vi.fn(async () => [libraryGame('Control', 0)]) };
  render(<Games onOpenRecipe={vi.fn()} onOpenGameDetails={vi.fn()} onLaunch={async () => ({ ok: true })} onBack={vi.fn()} />);
  await screen.findByText('Control');
  // The tile can be on screen a moment before the filter bar's controls register (passive effects).
  await settle();
  const press = async () => { fireEvent.keyDown(window, { key: 'Enter' }); fireEvent.keyUp(window, { key: 'Enter' }); await act(async () => {}); };
  await act(async () => { setFocus('games-bar::store'); });
  await press();
  await act(async () => { setFocus('games-bar::store::opt::epic'); });
  await press();
  expect(screen.getByText('No games match your search and filters.')).toBeInTheDocument();
  await waitFor(() => expect(focusedTile()).toBe(screen.getByRole('button', { name: /^Store/ })));
  await act(async () => { setFocus('games-bar::clear'); });
  await press();
  expect(screen.getByText('Control')).toBeInTheDocument();
  await waitFor(() => expect(focusedTile()).toBe(within(screen.getByRole('group', { name: 'Status' })).getByRole('button', { name: 'All' })));
  expect(nodelessFocusableKeys()).toEqual([]);
});

it('an empty library lands on Back and the filter bar is reachable from it', async () => {
  (window as any).loadkit = { getGameLibrary: vi.fn(async () => []) };
  render(<Games onOpenRecipe={vi.fn()} onOpenGameDetails={vi.fn()} onLaunch={async () => ({ ok: true })} onBack={vi.fn()} />);
  await screen.findByText('No games found.');
  await waitFor(() => expect(focusedTile()).toBe(screen.getByRole('button', { name: 'Back' })));
  fireEvent.keyDown(window, { key: 'ArrowUp' });
  await act(async () => {});
  // jsdom has no layout, so spatial ArrowUp may not resolve; the bar must at least be focusable by key.
  await act(async () => { setFocus('games-bar::status::all'); });
  await waitFor(() => expect(focusedTile()).toBe(within(screen.getByRole('group', { name: 'Status' })).getByRole('button', { name: 'All' })));
  expect(nodelessFocusableKeys()).toEqual([]);
});
