import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { getCurrentFocusKey, init, setFocus } from '@noriginmedia/norigin-spatial-navigation';
import { getDefaultStore } from 'jotai';
import type { GameLibraryEntry, LibraryModInfo } from '@shared/types';
import { Games } from './Games';
import { DEFAULT_GAMES_FILTER, gamesFilterAtom } from '../lib/gamesFilter';
import { pendingModInstallAtom } from '../lib/modPlay';
import { platformAtom } from '../input/inputMode';
import { nodelessFocusableKeys } from '../input/navTrace';
import { settle } from '../test-utils/dpad';
import { installLoadkit, mockedLoadkit } from '../test-utils/loadkit';

// Real focus system: the mod tiles' controls must be reachable the way a controller reaches them.
init({ debug: false, visualDebug: false });

const store = getDefaultStore();
const LINUX = { os: 'linux', nodePlatform: 'linux', isSteamDeck: false, isGameMode: false, deviceClass: 'generic-linux', screen: { width: 1280, height: 800 } } as const;
const info = (over: Partial<LibraryModInfo> = {}): LibraryModInfo => ({ inLibrary: true, halfLifeInstalled: true, catalogState: 'listed', art: {}, ...over });
const halfLife = (): GameLibraryEntry => ({ installed: { appId: '70', name: 'Half-Life', installDir: '/games/Half-Life', store: 'steam' }, game: null, applicableRecipes: [] });
const here = (modId: string, name: string, mod = info()): GameLibraryEntry => ({ installed: { appId: modId, name, installDir: '/games/Half-Life', store: 'mod' }, game: null, applicableRecipes: [], mod });
const elsewhere = (modId: string, name: string, mod = info()): GameLibraryEntry => ({ installed: null, owned: { appId: modId, name, store: 'mod' }, game: null, applicableRecipes: [], mod });
const tile = (name: string) => screen.getByText(name).closest('button')!;

function mount(library: GameLibraryEntry[], props: Partial<Parameters<typeof Games>[0]> = {}) {
  installLoadkit({ getGameLibrary: vi.fn(async () => library), launchGame: vi.fn(async () => ({ ok: true })) });
  const onOpenGameDetails = vi.fn(), onLaunch = vi.fn(async () => ({ ok: true }));
  render(<Games onOpenRecipe={vi.fn()} onOpenGameDetails={onOpenGameDetails} onLaunch={onLaunch} onBack={vi.fn()} {...props} />);
  return { onOpenGameDetails, onLaunch };
}

beforeEach(() => {
  window.localStorage.clear();
  store.set(gamesFilterAtom, DEFAULT_GAMES_FILTER);
  store.set(platformAtom, LINUX);
  store.set(pendingModInstallAtom, null);
});
// Hand-offs of the controller finish a moment after the last thing a test waits for; let them land inside act, so nothing updates after the test ends.
afterEach(settle);

describe('Games, the Show filter', () => {
  const library = () => [halfLife(), here('they-hunger', 'They Hunger'), elsewhere('poke646', 'Poke646')];
  const show = (name: string) => act(async () => { fireEvent.click(within(screen.getByRole('group', { name: 'Show' })).getByRole('button', { name })); });

  it('All lists games and mods together, with a mod badge that names the game it needs', async () => {
    mount(library());
    await screen.findByText('They Hunger');
    expect(screen.getByText('Half-Life')).toBeInTheDocument();
    expect(screen.getByText('Poke646')).toBeInTheDocument();
    expect(tile('They Hunger').textContent).toContain('Mod · Half-Life');
    expect(tile('Half-Life').textContent).not.toContain('Mod ·');
  });

  it('Mods lists only mods and Games hides them', async () => {
    mount(library());
    await screen.findByText('They Hunger');
    await show('Mods');
    expect(screen.queryByText('Half-Life')).toBeNull();
    expect(screen.getByText('They Hunger')).toBeInTheDocument();
    expect(screen.getByText('Poke646')).toBeInTheDocument();
    await show('Games');
    expect(screen.getByText('Half-Life')).toBeInTheDocument();
    expect(screen.queryByText('They Hunger')).toBeNull();
    expect(screen.queryByText('Poke646')).toBeNull();
    await show('All');
    expect(screen.getByText('They Hunger')).toBeInTheDocument();
    expect(nodelessFocusableKeys()).toEqual([]);
  });

  it('keeps the controller on the Show choice that was pressed, and Clear filters puts the filter back', async () => {
    mount(library());
    await screen.findByText('They Hunger');
    await show('Mods');
    await waitFor(() => expect(within(screen.getByRole('group', { name: 'Show' })).getByRole('button', { name: 'Mods' })).toHaveClass('is-focused'));
    expect(getCurrentFocusKey()).toBe('games-bar::kind::mods');
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Clear filters' })); });
    expect(screen.getByText('Half-Life')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Clear filters' })).toBeNull();
  });

  it('says how many games and mods there are', async () => {
    mount(library());
    await screen.findByText('They Hunger');
    expect(screen.getByText(/1 game · 1 installed · 2 mods/)).toBeInTheDocument();
    expect(screen.getByText('3 of 3 shown')).toBeInTheDocument();
  });
});

describe('Games, the Store filter', () => {
  it('has no Mod store: Show: Mods lists mods', async () => {
    mount([halfLife(), here('they-hunger', 'They Hunger')]);
    await screen.findByText('They Hunger');
    fireEvent.click(screen.getByRole('button', { name: /^Store/ }));
    const options = within(screen.getByRole('listbox', { name: 'Store' })).getAllByRole('button').map((o) => o.textContent);
    expect(options).toEqual(expect.arrayContaining(['All', 'Steam', 'Epic', 'GOG']));
    expect(options).not.toContain('Mod');
    await settle();
  });
});

describe('Games, mod tiles', () => {
  it('calls the tile’s page Mod details, never Game details, and has no fixes item', async () => {
    mount([halfLife(), here('they-hunger', 'They Hunger'), elsewhere('poke646', 'Poke646')]);
    await screen.findByText('They Hunger');
    fireEvent.contextMenu(tile('They Hunger'), { clientX: 4, clientY: 4 });
    expect(screen.getAllByRole('menuitem').map((m) => m.textContent)).toEqual(['Launch', 'Mod details', 'Pin']);
    fireEvent.keyDown(window, { key: 'Escape' });
    fireEvent.contextMenu(tile('Poke646'), { clientX: 4, clientY: 4 });
    expect(screen.getAllByRole('menuitem').map((m) => m.textContent)).toEqual(['Mod details', 'Pin', 'Install on this device']);
    await settle();
  });

  it('says the details are not available, not that the mod left the catalog, when the catalog could not be read', async () => {
    mount([halfLife(), elsewhere('poke646', 'Poke646', info({ catalogState: 'unavailable' }))]);
    await screen.findByText('Poke646');
    expect(within(tile('Poke646')).getByText("Mod details aren't available right now.")).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Install on this device' })).toBeNull();
  });

  it('an installed mod says Installed and has no install button', async () => {
    mount([halfLife(), here('they-hunger', 'They Hunger')]);
    await screen.findByText('They Hunger');
    expect(within(tile('They Hunger')).getByText('Installed')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Install on this device' })).toBeNull();
  });

  it('a library mod that is not installed here says so and offers Install on this device, which opens its page for the install', async () => {
    const { onOpenGameDetails } = mount([halfLife(), elsewhere('poke646', 'Poke646')]);
    await screen.findByText('Poke646');
    expect(within(tile('Poke646')).getByText('In your library · not on this device')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Install on this device' }));
    expect(onOpenGameDetails).toHaveBeenCalledWith(expect.objectContaining({ owned: expect.objectContaining({ appId: 'poke646', store: 'mod' }) }));
    expect(store.get(pendingModInstallAtom)).toMatchObject({ modId: 'poke646' });
  });

  it('with Half-Life missing it says Needs Half-Life and offers no Install', async () => {
    mount([elsewhere('poke646', 'Poke646', info({ halfLifeInstalled: false }))]);
    await screen.findByText('Poke646');
    expect(within(tile('Poke646')).getByText('Needs Half-Life')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Install on this device' })).toBeNull();
  });

  it('off SteamOS it says it is not available yet, with no Install', async () => {
    store.set(platformAtom, { ...LINUX, os: 'macos', nodePlatform: 'darwin' });
    mount([elsewhere('poke646', 'Poke646')]);
    await screen.findByText('Poke646');
    expect(within(tile('Poke646')).getByText('Not available on this device yet')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Install on this device' })).toBeNull();
  });

  it('a mod that left the catalog stays listed without an Install', async () => {
    mount([halfLife(), elsewhere('old-mod', 'Old Mod', info({ catalogState: 'withdrawn' }))]);
    await screen.findByText('Old Mod');
    expect(within(tile('Old Mod')).getByText('No longer in the catalog')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Install on this device' })).toBeNull();
  });

  it('pressing a mod tile opens its page, and the menu Launch goes through the app’s launch (which routes a mod to its page)', async () => {
    const entry = here('they-hunger', 'They Hunger');
    const { onOpenGameDetails, onLaunch } = mount([halfLife(), entry]);
    await screen.findByText('They Hunger');
    fireEvent.click(tile('They Hunger'));
    expect(onOpenGameDetails).toHaveBeenCalledWith(entry);
    fireEvent.contextMenu(tile('They Hunger'), { clientX: 4, clientY: 4 });
    fireEvent.click(screen.getByRole('menuitem', { name: 'Launch' }));
    await waitFor(() => expect(onLaunch).toHaveBeenCalledWith(entry));
    expect(mockedLoadkit().launchGame).not.toHaveBeenCalled(); // Games never calls the game launcher for a mod itself
  });

  it('can be pinned like a game, and the pin key is mod:<id>', async () => {
    const setGamePinned = vi.fn(async () => undefined);
    mount([halfLife(), here('they-hunger', 'They Hunger')]);
    Object.assign(mockedLoadkit(), { setGamePinned, getPinnedGames: vi.fn(async () => []), onPinnedGamesChanged: vi.fn(() => () => {}) });
    await screen.findByText('They Hunger');
    fireEvent.contextMenu(tile('They Hunger'), { clientX: 4, clientY: 4 });
    fireEvent.click(screen.getByRole('menuitem', { name: 'Pin' }));
    await waitFor(() => expect(setGamePinned).toHaveBeenCalledWith('mod:they-hunger', true));
  });

  it('the Install button is reachable with the D-pad from its tile and leaves no node-less focusable', async () => {
    mount([elsewhere('poke646', 'Poke646')]);
    await screen.findByText('Install on this device');
    await act(async () => { setFocus('games-mod-install::mod:poke646'); });
    await waitFor(() => expect(getCurrentFocusKey()).toBe('games-mod-install::mod:poke646'));
    expect(screen.getByRole('button', { name: 'Install on this device' })).toHaveClass('is-focused');
    expect(nodelessFocusableKeys()).toEqual([]);
  });

  it('draws a mod from the art main chose for it', async () => {
    mount([elsewhere('poke646', 'Poke646', info({ art: { 'cover-2:3': { url: 'https://mods.example/poke.jpg' } } }))]);
    await screen.findByText('Poke646');
    expect(tile('Poke646').querySelector('img')).toHaveAttribute('src', 'https://mods.example/poke.jpg');
  });
});
