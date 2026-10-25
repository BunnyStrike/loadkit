import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createStore, Provider } from 'jotai';
import { getCurrentFocusKey, init } from '@noriginmedia/norigin-spatial-navigation';
import { beforeEach, expect, it, vi } from 'vitest';
import type { ModView } from '@shared/mods';
import { NOT_INSTALLED_NOTICE, pendingModPlayAtom } from './lib/modPlay';
import { App } from './App';

// The real Half-Life page and mods panel, so a request is followed all the way to Play (or to what stops it).
init({ debug: false, visualDebug: false });
vi.mock('./input/useInput', () => ({ useInput: () => {} }));
vi.mock('./components/TopBar', () => ({ TopBar: () => null }));
vi.mock('./components/NoControllerHint', () => ({ NoControllerHint: () => null }));
vi.mock('./components/ButtonHintBar', () => ({ ButtonHintBar: () => null }));
vi.mock('./screens/Library', () => ({ Library: () => <div>Home</div> }));

const INSTALL = 'a'.repeat(64);
const hunger: ModView = {
  installationId: INSTALL, modId: 'they-hunger', title: 'They Hunger', status: 'installed', canImport: false, canLaunch: true, canRemove: true,
  canRecover: false, inSteam: false, catalogState: 'listed',
};
const halfLife = { installed: { store: 'steam', appId: '70', name: 'Half-Life', installDir: '/games/Half-Life' }, owned: null, applicableRecipes: [] };

function setup(library: unknown[] = [halfLife], view: ModView = hunger) {
  let deliver: (modId: string) => void = () => {};
  const launch = vi.fn(async () => ({ ok: true as boolean, reason: undefined as string | undefined }));
  (window as any).loadkit = {
    mods: {
      steamChangeResult: vi.fn().mockResolvedValue(null), dismissSteamChangeResult: vi.fn(), list: vi.fn(async () => [view]), launch,
      cancel: vi.fn(), onPlayRequest: vi.fn((cb: (modId: string) => void) => { deliver = cb; return () => {}; }),
    },
    getGameLibrary: vi.fn(async () => library),
    launchProfile: { view: vi.fn(async () => ({ installationId: 'i', effective: {}, userLayer: null, toggles: [], editable: true, runners: [] })), setUser: vi.fn() },
    recipeApplyStatus: vi.fn(async () => ({ applied: false, installState: 'not-installed', removedSinceApplied: false, updatedUpstream: false })),
    gameInstall: { get: vi.fn(async () => null), start: vi.fn(), retry: vi.fn(), cancel: vi.fn(), onChanged: vi.fn(() => () => {}) },
    getSession: vi.fn(async () => null), getLibrary: vi.fn(async () => ({ favorites: [], recent: [] })), getCatalog: vi.fn(async () => []),
    getPlatformInfo: vi.fn(async () => ({ os: 'linux', nodePlatform: 'linux', isSteamDeck: false, isGameMode: false, deviceClass: 'generic-desktop', screen: { width: 1920, height: 1080 } })),
    getPresentation: vi.fn(async () => 'desktop'), onUpdateStatus: vi.fn(() => () => {}), getUpdateStatus: vi.fn(async () => ({ kind: 'idle' })),
  };
  const store = createStore();
  render(<Provider store={store}><App /></Provider>);
  return { store, launch, deliver: (id: string) => act(async () => deliver(id)) };
}
beforeEach(() => window.localStorage.clear());

it('opens Half-Life’s Mods tab from any other page and presses Play once', async () => {
  const { store, launch, deliver } = setup();
  await screen.findByText('Home');
  await deliver('they-hunger');
  await waitFor(() => expect(launch).toHaveBeenCalledTimes(1));
  expect(launch).toHaveBeenCalledWith(INSTALL, 'they-hunger');
  expect(await screen.findByText('Play They Hunger')).toBeInTheDocument();
  await waitFor(() => expect(getCurrentFocusKey()).toBe(`managed-mod-play-${INSTALL}`));
  expect(store.get(pendingModPlayAtom)).toBeNull();
});

it('handles a request once, in place, when the Mods tab is already open: the refusal stays on screen and focus stays on Play', async () => {
  const { launch, deliver } = setup();
  await screen.findByText('Home');
  await deliver('they-hunger');
  await screen.findByText('Play They Hunger');
  await waitFor(() => expect(launch).toHaveBeenCalledTimes(1));
  launch.mockResolvedValue({ ok: false, reason: 'Cannot confirm Half-Life is closed.' });
  await deliver('they-hunger');
  await waitFor(() => expect(launch).toHaveBeenCalledTimes(2));
  expect(await screen.findByRole('alert')).toHaveTextContent('Cannot confirm Half-Life is closed.');
  await waitFor(() => expect(getCurrentFocusKey()).toBe(`managed-mod-play-${INSTALL}`));
  expect(launch).toHaveBeenCalledTimes(2);
});

it('switches an open Half-Life page to its Mods tab, and plays once, when it was on another tab', async () => {
  const { launch, deliver } = setup();
  await screen.findByText('Home');
  await deliver('they-hunger');
  await screen.findByText('Play They Hunger');
  fireEvent.click(screen.getByRole('button', { name: /Overview/ }));
  await waitFor(() => expect(screen.queryByText('Play They Hunger')).toBeNull());
  launch.mockClear();
  launch.mockResolvedValue({ ok: false, reason: 'Update They Hunger before playing.' });
  await deliver('they-hunger');
  expect(await screen.findByRole('alert')).toHaveTextContent('Update They Hunger before playing.');
  expect(launch).toHaveBeenCalledTimes(1);
  await waitFor(() => expect(getCurrentFocusKey()).toBe(`managed-mod-play-${INSTALL}`));
});

it('lands on Setup instead of playing when the mod is not ready', async () => {
  const setup1 = { steps: [{ id: 'proton' as const, done: false, label: 'Choose Proton 11.0' }], canConfigure: true, steamRunning: false };
  const { launch, deliver } = setup([halfLife], { ...hunger, canLaunch: false, setup: setup1 });
  await screen.findByText('Home');
  await deliver('they-hunger');
  expect(await screen.findByText('Choose Proton 11.0')).toBeInTheDocument();
  await waitFor(() => expect(getCurrentFocusKey()).toBe(`managed-mod-configure-${INSTALL}`));
  expect(launch).not.toHaveBeenCalled();
});

it('tells the person the mod isn’t installed, on whatever screen they are on, when Half-Life isn’t installed', async () => {
  const { deliver } = setup([]);
  await screen.findByText('Home');
  await deliver('they-hunger');
  expect(await screen.findByText(NOT_INSTALLED_NOTICE)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
  expect(screen.queryByText(NOT_INSTALLED_NOTICE)).toBeNull();
});
