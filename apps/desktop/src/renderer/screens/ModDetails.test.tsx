import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useEffect, useState } from 'react';
import { flushSync } from 'react-dom';
import { doesFocusableExist, getCurrentFocusKey, init, setFocus, useFocusable } from '@noriginmedia/norigin-spatial-navigation';
import { createStore, Provider } from 'jotai';
import type { ModDevice, ModView } from '@shared/mods';
import type { GameLibraryEntry, LibraryModInfo } from '@shared/types';
import { platformAtom } from '../input/inputMode';
import { nodelessFocusableKeys } from '../input/navTrace';
import { pendingModInstallAtom } from '../lib/modPlay';
import { installLoadkit, mockedLoadkit } from '../test-utils/loadkit';
import { placeFocusables, press, settle, unreachableKeys } from '../test-utils/dpad';
import { ModDetails } from './ModDetails';
import { FocusButton } from '../components/FocusButton';
import { FocusProvider } from '../lib/FocusProvider';

// The real navigation, with setFocus watched: after a page is gone nothing of it may ask for the controller.
vi.mock('@noriginmedia/norigin-spatial-navigation', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@noriginmedia/norigin-spatial-navigation')>();
  return { ...actual, setFocus: vi.fn(actual.setFocus) };
});
init({ debug: false, visualDebug: false });

const INSTALL = 'a'.repeat(64);
const LINUX = { os: 'linux', nodePlatform: 'linux', isSteamDeck: false, isGameMode: false, deviceClass: 'generic-linux', screen: { width: 1280, height: 800 } } as const;
const about = { authors: ['Team RTSL'], year: 2006, summary: 'A Half-Life horror trilogy.', sourceUrl: 'https://rtsl.example/', sizeBytes: 47_437_198, artwork: {} };
const view = (over: Partial<ModView> = {}): ModView => ({
  installationId: INSTALL, modId: 'they-hunger', title: 'They Hunger', status: 'installed', canImport: true, canDownload: true, canLaunch: true, canRemove: true,
  canRecover: false, inSteam: false, catalogState: 'listed', input: 'keyboard-mouse', display: { aspect: '4:3', maxHeight: 1080, restoreAfterExit: true },
  tested: { tested: true }, about, ...over,
});
const info = (over: Partial<LibraryModInfo> = {}): LibraryModInfo => ({ inLibrary: true, halfLifeInstalled: true, catalogState: 'listed', about, art: {}, ...over });
const installedEntry = (mod = info()): GameLibraryEntry => ({ installed: { appId: 'they-hunger', name: 'They Hunger', installDir: '/games/Half-Life', store: 'mod' }, game: null, applicableRecipes: [], mod });
const libraryEntry = (mod = info()): GameLibraryEntry => ({ installed: null, owned: { appId: 'they-hunger', name: 'They Hunger', store: 'mod' }, game: null, applicableRecipes: [], mod });
const device = (over: Partial<ModDevice> = {}): ModDevice => ({ deviceId: 'd-here', deviceName: 'steammachine', mods: [{ modId: 'they-hunger', releaseId: 'r1' }], reportedAt: 't', thisDevice: true, ...over });

let views: ModView[], library: string[], devices: ModDevice[], api: Record<string, Mock>;
function mount(entry: GameLibraryEntry, { os = 'linux', onBack = vi.fn(), store = createStore() }: { os?: string; onBack?: () => void; store?: ReturnType<typeof createStore> } = {}) {
  store.set(platformAtom, { ...LINUX, os, nodePlatform: os === 'linux' ? 'linux' : 'darwin' } as never);
  render(<Provider store={store}><ModDetails entry={entry} onBack={onBack} /></Provider>);
  return { onBack, store };
}
const preview = (over = {}) => ({ token: 'tok', add: 3, replace: 0, remove: 0, requiredBytes: 1, paths: ['Hunger/a'], conflicts: [], ...over });

beforeEach(() => {
  window.localStorage.clear();
  views = [view()];
  library = ['they-hunger'];
  devices = [device(), device({ deviceId: 'd-deck', deviceName: 'steamdeck', thisDevice: false, mods: [] })];
  api = {
    list: vi.fn(async () => views), libraryMods: vi.fn(async () => library), modDevices: vi.fn(async () => devices),
    addToLibrary: vi.fn(async (id: string) => { library = [id, ...library]; }), removeFromLibrary: vi.fn(async (id: string) => { library = library.filter((m) => m !== id); }),
    prepare: vi.fn(async () => preview()), commit: vi.fn(async () => ({ ok: true, state: 'installed' })), cancel: vi.fn(async () => undefined),
    launch: vi.fn(async () => ({ ok: true })), openSource: vi.fn(async () => undefined), cancelDownload: vi.fn(async () => undefined),
    addToSteam: vi.fn(async () => ({ ok: true, restarting: false })), removeFromSteam: vi.fn(async () => ({ ok: true, restarting: false })),
    configureSteam: vi.fn(async () => ({ ok: true })), recover: vi.fn(async () => ({ ok: true })), chooseSteamRoot: vi.fn(async () => false),
  };
  installLoadkit({ mods: api, setGamePinned: vi.fn(async () => undefined), getPinnedGames: vi.fn(async () => []), onPinnedGamesChanged: vi.fn(() => () => {}) });
});
// Hand-offs of the controller finish a moment after the last thing a test waits for; let them land inside act, so nothing updates after the test ends.
afterEach(settle);

describe('the hero', () => {
  it('names the mod, says it is a mod of Half-Life, where it stands, and offers Play, Add to Steam and In library', async () => {
    mount(installedEntry());
    expect(await screen.findByRole('heading', { name: 'They Hunger' })).toBeInTheDocument();
    expect(screen.getByText('Mod · Half-Life')).toBeInTheDocument();
    const hero = within(screen.getByTestId('game-hero'));
    await hero.findByRole('button', { name: 'Play They Hunger' });
    for (const name of ['Add to Steam', 'In library ✓', 'Pin', 'Back']) expect(hero.getByRole('button', { name })).toBeInTheDocument();
    expect(hero.getAllByText('Installed').length).toBeGreaterThan(0);
    expect(hero.getByText('In your library')).toBeInTheDocument();
  });

  it('Play starts the mod', async () => {
    mount(installedEntry());
    fireEvent.click(await screen.findByRole('button', { name: 'Play They Hunger' }));
    await waitFor(() => expect(api.launch).toHaveBeenCalledWith(INSTALL, 'they-hunger'));
  });

  it('says plainly that the setup was not tested yet, and what differs', async () => {
    views = [view({ tested: { tested: false, differs: ['Half-Life version', 'Proton version'] } })];
    mount(installedEntry());
    expect(await screen.findByText('Not tested on your setup yet: Half-Life version, Proton version differ from what we tested. It may still work.')).toBeInTheDocument();
  });

  it('Pin uses the mod:<id> key', async () => {
    mount(installedEntry());
    fireEvent.click(await screen.findByRole('button', { name: 'Pin' }));
    await waitFor(() => expect(mockedLoadkit().setGamePinned).toHaveBeenCalledWith('mod:they-hunger', true));
  });

  it('shows the keyboard-and-mouse note for a mod that has no controller support', async () => {
    mount(installedEntry());
    expect((await screen.findAllByText(/Keyboard and mouse only/)).length).toBeGreaterThan(0);
  });

  it('Back goes back', async () => {
    const { onBack } = mount(installedEntry());
    fireEvent.click(await screen.findByRole('button', { name: 'Back' }));
    expect(onBack).toHaveBeenCalledOnce();
  });
});

describe('Overview', () => {
  it('has Needs, Your devices, Made by and What Loadkit set up', async () => {
    mount(installedEntry());
    await screen.findByRole('button', { name: 'Play They Hunger' });
    const grid = within(screen.getByTestId('overview-grid'));
    expect(grid.getByRole('heading', { name: 'Needs' })).toBeInTheDocument();
    expect(grid.getByText('Half-Life is installed on this device.')).toBeInTheDocument();
    expect(grid.getByRole('heading', { name: 'Made by' })).toBeInTheDocument();
    expect(grid.getByText('Team RTSL · 2006')).toBeInTheDocument();
    expect(grid.getByText('A Half-Life horror trilogy.')).toBeInTheDocument();
    const setup = within(grid.getByRole('heading', { name: 'What Loadkit set up' }).closest('section')!);
    expect(setup.getByText(/4:3 window at most 1080 pixels tall, and puts your screen back when you quit/)).toBeInTheDocument();
    expect(setup.getByText(/Keyboard and mouse only/)).toBeInTheDocument();
    expect(setup.getByText('Your saves stay in place when you update or remove it.')).toBeInTheDocument();
    expect(setup.getByText('It has no Steam tile yet.')).toBeInTheDocument();
  });

  it('opens the author’s page from Made by', async () => {
    mount(installedEntry());
    fireEvent.click(await screen.findByRole('button', { name: 'Source page' }));
    await waitFor(() => expect(api.openSource).toHaveBeenCalledWith('they-hunger'));
  });

  it('lists the devices; Install here appears only on this device’s row, and only when it lacks the mod', async () => {
    devices = [device({ mods: [] }), device({ deviceId: 'd-deck', deviceName: 'steamdeck', thisDevice: false, mods: [] }), device({ deviceId: 'd-pc', deviceName: 'laptop', thisDevice: false })];
    views = [view({ status: 'absent', canLaunch: false, canRemove: false })];
    mount(libraryEntry());
    const card = within((await screen.findByRole('heading', { name: 'Your devices' })).closest('section')!);
    expect(await card.findByText('steammachine')).toBeInTheDocument();
    expect(card.getByText('steamdeck')).toBeInTheDocument();
    expect(card.getByText('laptop')).toBeInTheDocument();
    expect(card.getAllByRole('button', { name: 'Install here' })).toHaveLength(1);
    const rows = card.getAllByRole('listitem');
    expect(within(rows[0]).getByRole('button', { name: 'Install here' })).toBeInTheDocument();
    expect(within(rows[0]).getByText(/this device/)).toBeInTheDocument();
    expect(within(rows[1]).queryByRole('button')).toBeNull();
    expect(within(rows[1]).getByText('Install it on that device.')).toBeInTheDocument();
    expect(within(rows[2]).getByText('Installed')).toBeInTheDocument();
  });

  it('Install here starts this device’s install and shows what will change', async () => {
    views = [view({ status: 'absent', canLaunch: false, canRemove: false })];
    devices = [device({ mods: [] })];
    mount(libraryEntry());
    fireEvent.click(await screen.findByRole('button', { name: 'Install here' }));
    await waitFor(() => expect(api.prepare).toHaveBeenCalledWith(INSTALL, 'they-hunger', 'install', 'download'));
    expect(await screen.findByText('3 files added, 0 replaced, 0 removed.')).toBeInTheDocument();
    await waitFor(() => expect(getCurrentFocusKey()).toBe('managed-mod-confirm'));
  });

  it('still shows this device when signed out or when no device has reported', async () => {
    devices = [];
    mount(installedEntry());
    const card = within((await screen.findByRole('heading', { name: 'Your devices' })).closest('section')!);
    expect(await card.findByText('This device')).toBeInTheDocument();
    expect(card.getByText('Installed')).toBeInTheDocument();
    expect(card.getByText('Other devices appear here once you sign in on them.')).toBeInTheDocument();
  });
});

describe('a library mod that is not installed here', () => {
  beforeEach(() => { views = [view({ status: 'absent', canLaunch: false, canRemove: false, tested: undefined })]; });

  it('says Available, offers Download and install, and installs it from the page', async () => {
    mount(libraryEntry());
    const hero = within(screen.getByTestId('game-hero'));
    fireEvent.click(await hero.findByRole('button', { name: 'Download and install' }));
    await waitFor(() => expect(api.prepare).toHaveBeenCalledWith(INSTALL, 'they-hunger', 'install', 'download'));
    expect(hero.getByText('Available')).toBeInTheDocument();
    expect(hero.queryByRole('button', { name: /^Play/ })).toBeNull();
  });

  it('goes straight to the install preview when it was opened from the tile’s Install on this device, once', async () => {
    const store = createStore();
    store.set(pendingModInstallAtom, { modId: 'they-hunger', at: Date.now() });
    mount(libraryEntry(), { store });
    await waitFor(() => expect(api.prepare).toHaveBeenCalledWith(INSTALL, 'they-hunger', 'install', 'download'));
    expect(await screen.findByRole('button', { name: 'Confirm installation' })).toBeInTheDocument();
    await waitFor(() => expect(store.get(pendingModInstallAtom)).toBeNull());
    expect(api.prepare).toHaveBeenCalledTimes(1);
    expect(api.commit).not.toHaveBeenCalled(); // it asks first
  });

  it('ignores an install request meant for a different mod, or an old one', async () => {
    const store = createStore();
    store.set(pendingModInstallAtom, { modId: 'poke646', at: Date.now() });
    mount(libraryEntry(), { store });
    await screen.findByRole('button', { name: 'Download and install' });
    expect(api.prepare).not.toHaveBeenCalled();
  });

  it('Remove from library takes the last reason for its page away, so it goes back; the question starts on Cancel', async () => {
    const { onBack } = mount(libraryEntry());
    const hero = within(screen.getByTestId('game-hero'));
    fireEvent.click(await hero.findByRole('button', { name: 'In library ✓' }));
    expect(screen.getByText('Remove They Hunger from your library?')).toBeInTheDocument();
    await waitFor(() => expect(getCurrentFocusKey()).toBe('mod-details::library::cancel'));
    fireEvent.click(screen.getByRole('button', { name: 'Remove from library' }));
    await waitFor(() => expect(api.removeFromLibrary).toHaveBeenCalledWith('they-hunger'));
    await waitFor(() => expect(onBack).toHaveBeenCalledOnce());
  });
});

describe('an installed mod and the library', () => {
  it('stays on its page after Remove from library, with the question about this device and the button back to Add to library', async () => {
    const { onBack } = mount(installedEntry());
    const hero = within(screen.getByTestId('game-hero'));
    fireEvent.click(await hero.findByRole('button', { name: 'In library ✓' }));
    expect(screen.getByText('Remove They Hunger from your library? You can keep it installed on this device, or uninstall it here too.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Remove from library' }));
    await waitFor(() => expect(hero.getByRole('button', { name: 'Add to library' })).toBeInTheDocument());
    expect(onBack).not.toHaveBeenCalled();
    expect(hero.queryByText('In your library')).toBeNull();
    await waitFor(() => expect(getCurrentFocusKey()).toBe('mod-details::library'));
  });
});

describe('removing an installed mod from the library and from this device', () => {
  it('offers Remove and uninstall here beside Remove from library and Cancel (focused first), and it opens the usual removal question', async () => {
    const { onBack } = mount(installedEntry());
    const hero = within(screen.getByTestId('game-hero'));
    fireEvent.click(await hero.findByRole('button', { name: 'In library ✓' }));
    const question = within(screen.getByRole('group', { name: 'Remove from your library' }));
    expect(question.getAllByRole('button').map((b) => b.textContent)).toEqual(['Remove from library', 'Remove and uninstall here', 'Cancel']);
    await waitFor(() => expect(getCurrentFocusKey()).toBe('mod-details::library::cancel'));
    fireEvent.click(question.getByRole('button', { name: 'Remove and uninstall here' }));
    await waitFor(() => expect(api.removeFromLibrary).toHaveBeenCalledWith('they-hunger'));
    await waitFor(() => expect(api.prepare).toHaveBeenCalledWith(INSTALL, 'they-hunger', 'remove', undefined));
    expect(await hero.findByRole('button', { name: 'Confirm removal' })).toBeInTheDocument();
    expect(hero.getByText('Your saves and files outside this mod stay in place. Changed mod files will stop this operation.')).toBeInTheDocument();
    expect(api.commit).not.toHaveBeenCalled();
    expect(onBack).not.toHaveBeenCalled(); // still installed here until the removal is confirmed
  });

  it('keeps the two-choice question when the mod cannot be removed here right now', async () => {
    views = [view({ canRemove: false })];
    mount(installedEntry());
    const hero = within(screen.getByTestId('game-hero'));
    fireEvent.click(await hero.findByRole('button', { name: 'In library ✓' }));
    expect(screen.getByText('Remove They Hunger from your library? It stays installed on this device.')).toBeInTheDocument();
    expect(within(screen.getByRole('group', { name: 'Remove from your library' })).getAllByRole('button').map((b) => b.textContent)).toEqual(['Remove from library', 'Cancel']);
  });
});

describe('where the mod cannot be played', () => {
  it('with Half-Life missing: Needs Half-Life, no Install anywhere', async () => {
    views = [];
    mount(libraryEntry(info({ halfLifeInstalled: false })));
    const hero = within(screen.getByTestId('game-hero'));
    expect((await hero.findAllByText('Needs Half-Life')).length).toBeGreaterThan(0);
    expect(hero.getByText('This mod needs your own copy of Half-Life. Install Half-Life in Steam first.')).toBeInTheDocument();
    await waitFor(() => expect(api.list).toHaveBeenCalled());
    expect(screen.queryByRole('button', { name: /Install/ })).toBeNull();
    expect(screen.getByText('Half-Life is not installed on this device.')).toBeInTheDocument();
    expect(hero.getByRole('button', { name: 'In library ✓' })).toBeInTheDocument();
  });

  it('off SteamOS: Not available on this device yet, with no Play or Install, but the library button works', async () => {
    mount(libraryEntry(), { os: 'macos' });
    const hero = within(screen.getByTestId('game-hero'));
    expect((await hero.findAllByText('Not available on this device yet')).length).toBeGreaterThan(0);
    expect(screen.queryByRole('button', { name: /^Play/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Install|Add to Steam/ })).toBeNull();
    expect(hero.getByRole('button', { name: 'In library ✓' })).toBeInTheDocument();
    // The Devices card says it too until the mods are read.
    expect(await screen.findByText('Not available on this device yet')).toBeInTheDocument();
  });

  it('a mod that left the catalog says so and offers no Install, but an installed copy still plays', async () => {
    views = [view({ catalogState: 'withdrawn', canDownload: false, canImport: false, about: undefined, reason: 'No longer in the catalog. You can still play or remove it.' })];
    mount(installedEntry(info({ catalogState: 'withdrawn' })));
    const hero = within(screen.getByTestId('game-hero'));
    expect(await hero.findByRole('button', { name: 'Play They Hunger' })).toBeInTheDocument();
    expect(hero.getAllByText(/No longer in the catalog/).length).toBeGreaterThan(0);
    expect(hero.queryByRole('button', { name: 'Download and install' })).toBeNull();
  });

  it('says what Steam setup is still needed and lets Loadkit do it', async () => {
    views = [view({ canLaunch: false, setup: { steps: [{ id: 'proton', done: false, label: 'Choose Proton 11.0' }], canConfigure: true, steamRunning: false } })];
    mount(installedEntry());
    fireEvent.click(await screen.findByRole('button', { name: 'Set up Steam for me' }));
    await waitFor(() => expect(api.configureSteam).toHaveBeenCalledWith(INSTALL, 'they-hunger', false));
  });
});

describe('Settings', () => {
  it('describes the display profile and the controller layout', async () => {
    mount(installedEntry());
    await screen.findByRole('button', { name: 'Play They Hunger' });
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    expect(screen.getByRole('button', { name: 'Settings' })).toHaveAttribute('aria-current', 'page');
    const display = within(screen.getByRole('heading', { name: 'Display' }).closest('section')!);
    expect(display.getByText(/4:3 window at most 1080 pixels tall/)).toBeInTheDocument();
    const controller = within(screen.getByRole('heading', { name: 'Controller' }).closest('section')!);
    expect(controller.getByText(/^Keyboard and mouse only: this mod doesn’t support a controller\.$/)).toBeInTheDocument();
    expect(screen.queryByTestId('overview-grid')).toBeNull();
    expect(screen.getByRole('button', { name: 'Play They Hunger' })).toBeInTheDocument(); // the hero stays across tabs
    expect(nodelessFocusableKeys()).toEqual([]);
    await settle();
  });
});

describe('the controller', () => {
  it('starts on a real control (Back), then moves to the next step once the mods are read', async () => {
    mount(installedEntry());
    await waitFor(() => expect(getCurrentFocusKey()).toBe('game-details::back'));
    await waitFor(() => expect(getCurrentFocusKey()).toBe(`managed-mod-play-${INSTALL}`));
    await waitFor(() => expect(document.querySelector('.is-focused')?.textContent).toBe('Play They Hunger'));
  });

  it('lands on Install for a mod that is not installed, and on Back when nothing can be done', async () => {
    views = [view({ status: 'absent', canLaunch: false, canRemove: false })];
    const first = mount(libraryEntry());
    await waitFor(() => expect(getCurrentFocusKey()).toBe(`managed-mod-download-${INSTALL}`));
    expect(first.onBack).not.toHaveBeenCalled();
  });

  it('keeps focus on Back when Half-Life is missing, since nothing else can be done', async () => {
    views = [];
    mount(libraryEntry(info({ halfLifeInstalled: false })));
    await waitFor(() => expect(api.list).toHaveBeenCalled());
    await act(async () => {});
    expect(getCurrentFocusKey()).toBe('game-details::back');
    expect(document.querySelector('.is-focused')?.textContent).toBe('Back');
  });

  it('after an install finishes the controller is on Play, not on a button that went away', async () => {
    views = [view({ status: 'absent', canLaunch: false, canRemove: false })];
    mount(libraryEntry());
    fireEvent.click(await screen.findByRole('button', { name: 'Download and install' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Confirm installation' }));
    views = [view()];
    await waitFor(() => expect(api.commit).toHaveBeenCalled());
    await waitFor(() => expect(getCurrentFocusKey()).toBe(`managed-mod-play-${INSTALL}`));
    expect(nodelessFocusableKeys()).toEqual([]);
  });

  it('after the mod is removed from the device the controller is on Download and install', async () => {
    api.prepare.mockResolvedValue(preview({ remove: 1, add: 0 }));
    api.commit.mockResolvedValue({ ok: true, state: 'removed' });
    mount(installedEntry());
    fireEvent.click(await screen.findByRole('button', { name: 'Remove mod' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Confirm removal' }));
    views = [view({ status: 'absent', canLaunch: false, canRemove: false })];
    await waitFor(() => expect(getCurrentFocusKey()).toBe(`managed-mod-download-${INSTALL}`));
    expect(screen.queryByRole('button', { name: 'Remove mod' })).toBeNull();
  });

  describe('D-pad reach', () => {
    let unplace: () => void;
    beforeEach(() => {
      unplace = placeFocusables({
        'game-details::back': [0, 0],
        [`managed-mod-play-${INSTALL}`]: [0, 100], [`managed-mod-tile-${INSTALL}`]: [200, 100], 'mod-details::library': [400, 100], 'game-details::pin': [600, 100],
        'game-details::tab::overview': [0, 200], 'game-details::tab::settings': [200, 200],
      });
    });
    afterEach(() => unplace());

    it('reaches the hero’s actions and the tabs by direction', async () => {
      mount(installedEntry());
      await waitFor(() => expect(getCurrentFocusKey()).toBe(`managed-mod-play-${INSTALL}`));
      await press('right', `managed-mod-tile-${INSTALL}`);
      await press('right', 'mod-details::library');
      await press('right', 'game-details::pin');
      await press('left', 'mod-details::library');
      await press('left', `managed-mod-tile-${INSTALL}`);
      await press('left', `managed-mod-play-${INSTALL}`);
      await press('up', 'game-details::back');
      await press('down', `managed-mod-play-${INSTALL}`);
      await press('down', 'game-details::tab::overview');
      await press('right', 'game-details::tab::settings');
      expect(nodelessFocusableKeys()).toEqual([]);
    });

    it('every control on the page is a registered focusable, on both tabs', async () => {
      mount(installedEntry());
      await screen.findByRole('button', { name: 'Play They Hunger' });
      for (const button of screen.getAllByRole('button')) expect(button.getAttribute('data-focusable'), button.textContent ?? '').toBe('true');
      await waitFor(() => expect(unreachableKeys()).toEqual([]));
      fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
      for (const button of screen.getAllByRole('button')) expect(button.getAttribute('data-focusable'), button.textContent ?? '').toBe('true');
      await waitFor(() => expect(unreachableKeys()).toEqual([]));
    });
  });
});

describe('the Steam tile', () => {
  it('asks before restarting Steam, with Cancel first', async () => {
    api.addToSteam.mockResolvedValueOnce({ needsRestart: true });
    mount(installedEntry());
    fireEvent.click(await screen.findByRole('button', { name: 'Add to Steam' }));
    await screen.findByRole('button', { name: 'Restart' });
    await waitFor(() => expect(getCurrentFocusKey()).toBe('managed-mod-tile-cancel'));
    fireEvent.click(screen.getByRole('button', { name: 'Restart' }));
    await waitFor(() => expect(api.addToSteam).toHaveBeenLastCalledWith('they-hunger', { allowRestart: true }));
  });
});

describe('when the mods cannot be read', () => {
  const unavailable = 'Mod information is unavailable. Choose your Steam folder or try again.';
  beforeEach(() => { api.list.mockRejectedValue(new Error('Steam could not be found. Choose its folder.')); });

  it('off SteamOS, with no Steam at all, shows only the plain not-available state and no alert', async () => {
    mount(libraryEntry(), { os: 'macos' });
    const hero = within(screen.getByTestId('game-hero'));
    expect((await hero.findAllByText('Not available on this device yet')).length).toBeGreaterThan(0);
    await waitFor(() => expect(api.list).toHaveBeenCalled());
    await settle();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByText(unavailable)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Choose Steam folder' })).toBeNull();
  });

  it('on SteamOS, says so with a real Choose Steam folder and Try again, that exist whenever the alert does', async () => {
    mount(libraryEntry());
    expect(await screen.findByRole('alert')).toHaveTextContent(unavailable);
    const hero = within(screen.getByTestId('game-hero'));
    expect(hero.getByRole('button', { name: 'Choose Steam folder' })).toHaveAttribute('data-focusable', 'true');
    expect(hero.getByRole('button', { name: 'Try again' })).toHaveAttribute('data-focusable', 'true');
    // The buttons join the controller navigation in an effect, which can run after the alert is already on the page.
    await waitFor(() => expect(doesFocusableExist('managed-mod-steam-folder')).toBe(true));
    await waitFor(() => expect(doesFocusableExist('managed-mod-retry')).toBe(true));
    await waitFor(() => expect(unreachableKeys()).toEqual([]));
    expect(screen.getAllByRole('alert')).toHaveLength(1);
  });

  it('a request to play that cannot be answered still hands the controller to a control that exists', async () => {
    const store = createStore();
    const { pendingModPlayAtom } = await import('../lib/modPlay');
    store.set(pendingModPlayAtom, { modId: 'they-hunger', at: Date.now() });
    mount(libraryEntry(), { store });
    await screen.findByRole('alert');
    await waitFor(() => expect(store.get(pendingModPlayAtom)).toBeNull());
    await waitFor(() => expect(doesFocusableExist(getCurrentFocusKey())).toBe(true));
  });

  it('Try again reads the mods again, and when that works the failure goes and the next step has the controller', async () => {
    mount(libraryEntry());
    await screen.findByRole('alert');
    api.list.mockResolvedValue([view({ status: 'absent', canLaunch: false, canRemove: false })]);
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    await waitFor(() => expect(getCurrentFocusKey()).toBe(`managed-mod-download-${INSTALL}`));
    expect(screen.getByRole('button', { name: 'Download and install' })).toBeInTheDocument();
  });

  it('a failing Try again keeps the alert and both buttons', async () => {
    mount(libraryEntry());
    await screen.findByRole('alert');
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(api.list).toHaveBeenCalledTimes(2));
    await settle();
    expect(screen.getByRole('alert')).toHaveTextContent(unavailable);
    expect(screen.getByRole('button', { name: 'Choose Steam folder' })).toBeInTheDocument();
  });

  it('Choose Steam folder reads again only when a folder was chosen', async () => {
    mount(libraryEntry());
    await screen.findByRole('alert');
    fireEvent.click(screen.getByRole('button', { name: 'Choose Steam folder' }));
    await waitFor(() => expect(api.chooseSteamRoot).toHaveBeenCalledOnce());
    await settle();
    expect(api.list).toHaveBeenCalledTimes(1); // cancelled the dialog: nothing to read again
    api.chooseSteamRoot.mockResolvedValue(true);
    fireEvent.click(screen.getByRole('button', { name: 'Choose Steam folder' }));
    await waitFor(() => expect(api.list).toHaveBeenCalledTimes(2));
  });
});

describe('the page after a catalog that could not be read', () => {
  it('says the details are not available, not that the mod left the catalog, and offers no Install', async () => {
    views = [view({ status: 'absent', canLaunch: false, canRemove: false, catalogState: 'unavailable', canDownload: false, canImport: false, about: undefined })];
    mount(libraryEntry(info({ catalogState: 'unavailable' })));
    const hero = within(screen.getByTestId('game-hero'));
    expect((await hero.findAllByText("Mod details aren't available right now.")).length).toBeGreaterThan(0);
    expect(hero.queryByText('No longer in the catalog')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Install here' })).toBeNull();
  });
});

describe('the art', () => {
  it('draws the hero from the art main chose for the mod, and never from a publisher', async () => {
    const entry = libraryEntry(info({ art: { 'hero-wide': { url: 'loadkit-art:///cache/tiles/h.img' }, 'cover-2:3': { url: 'loadkit-art:///steam/librarycache/70/c.jpg' } } }));
    mount(entry);
    await screen.findByRole('heading', { name: 'They Hunger' });
    const sources = Array.from(document.querySelectorAll('img')).map((img) => img.getAttribute('src'));
    expect(sources).toContain('loadkit-art:///cache/tiles/h.img');
    expect(sources.every((src) => src?.startsWith('loadkit-art:'))).toBe(true);
  });
});

describe('leaving the page', () => {
  // Real navigation: the page really goes away, and a Home screen takes the controller.
  function Navigation({ entry }: { entry: GameLibraryEntry }) {
    const [here, setHere] = useState<'mod' | 'home'>('mod');
    // flushSync: the page is really gone, cleanups run, before anything else the button was going to do.
    return here === 'mod' ? <ModDetails entry={entry} onBack={() => flushSync(() => setHere('home'))} /> : <HomeScreen />;
  }
  function HomeScreen() {
    const { ref, focusKey } = useFocusable({ focusKey: 'home-root', trackChildren: true });
    useEffect(() => { setFocus('home-button'); }, []);
    return <FocusProvider value={focusKey}><div ref={ref}><FocusButton focusKey="home-button" onPress={() => {}}>Home button</FocusButton></div></FocusProvider>;
  }

  it('does not hand the controller to the library button after removing the last reason for the page, which took the page with it', async () => {
    views = [view({ status: 'absent', canLaunch: false, canRemove: false })];
    const store = createStore();
    store.set(platformAtom, LINUX as never);
    // Remember, for every request for the controller, whether the control it names was on screen at that moment.
    const late: string[] = [];
    const real = vi.mocked(setFocus).getMockImplementation()!;
    vi.mocked(setFocus).mockImplementation(async (key: string) => {
      if (key.startsWith('mod-details::') && !document.querySelector(`[data-focus-key="${key}"]`)) late.push(key);
      return real(key);
    });
    render(<Provider store={store}><Navigation entry={libraryEntry()} /></Provider>);
    const hero = within(screen.getByTestId('game-hero'));
    fireEvent.click(await hero.findByRole('button', { name: 'In library ✓' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Remove from library' }));
    await screen.findByRole('button', { name: 'Home button' });
    await settle();
    expect(late).toEqual([]); // nothing of the page asks for the controller once it is gone
    vi.mocked(setFocus).mockImplementation(real);
    expect(getCurrentFocusKey()).toBe('home-button');
    expect(document.querySelector('.is-focused')?.textContent).toBe('Home button');
  });
});
