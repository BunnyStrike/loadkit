import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createStore, Provider } from 'jotai';
import { useEffect } from 'react';
import { expect, it, vi } from 'vitest';
import { NOT_INSTALLED_NOTICE, pendingModPlayAtom } from './lib/modPlay';
import { App } from './App';

vi.mock('./input/useInput', () => ({ useInput: () => {} }));
vi.mock('./components/TopBar', () => ({ TopBar: () => null }));
vi.mock('./components/NoControllerHint', () => ({ NoControllerHint: () => null }));
vi.mock('./components/ButtonHintBar', () => ({ ButtonHintBar: () => null }));
vi.mock('./screens/Library', () => ({ Library: () => <div>Home</div> }));
const mounted = vi.fn();
vi.mock('./screens/GameDetails', () => ({
  GameDetails: ({ entry, tab }: { entry: { installed: { name: string } }; tab?: string }) => {
    useEffect(() => { mounted(); }, []);
    return <div>{`Details of ${entry.installed.name} on ${tab}`}</div>;
  },
}));
vi.mock('@noriginmedia/norigin-spatial-navigation', async (original) => ({
  ...(await original<typeof import('@noriginmedia/norigin-spatial-navigation')>()),
  setFocus: vi.fn(),
}));

const halfLife = { installed: { store: 'steam', appId: '70', name: 'Half-Life', installDir: '/g' }, owned: null, applicableRecipes: [] };
function setup(library: unknown[]) {
  let deliver: (modId: string) => void = () => {};
  (window as any).loadkit = {
    mods: {
      steamChangeResult: vi.fn().mockResolvedValue(null), dismissSteamChangeResult: vi.fn(),
      onPlayRequest: vi.fn((cb: (modId: string) => void) => { deliver = cb; return () => {}; }),
    },
    getGameLibrary: vi.fn(async () => library),
    getSession: vi.fn(async () => null), getLibrary: vi.fn(async () => ({ favorites: [], recent: [] })), getCatalog: vi.fn(async () => []),
    getPlatformInfo: vi.fn(async () => ({ os: 'linux', nodePlatform: 'linux', isSteamDeck: false, isGameMode: false, deviceClass: 'generic-desktop', screen: { width: 1920, height: 1080 } })),
    getPresentation: vi.fn(async () => 'desktop'), onUpdateStatus: vi.fn(() => () => {}), getUpdateStatus: vi.fn(async () => ({ kind: 'idle' })),
  };
  const store = createStore();
  render(<Provider store={store}><App /></Provider>);
  return { store, deliver: (id: string) => act(async () => deliver(id)) };
}

it('opens Half-Life on its Mods tab for a play request, remembering which mod, and opens it afresh for the next one', async () => {
  mounted.mockClear();
  const { store, deliver } = setup([halfLife]);
  await screen.findByText('Home');
  await deliver('they-hunger');
  expect(await screen.findByText('Details of Half-Life on mods')).toBeInTheDocument();
  expect(store.get(pendingModPlayAtom)).toMatchObject({ modId: 'they-hunger' });
  expect(mounted).toHaveBeenCalledTimes(1);
  await deliver('poke646'); // already on that page: it is rebuilt so the panel sees the new request
  await waitFor(() => expect(mounted).toHaveBeenCalledTimes(2));
  expect(store.get(pendingModPlayAtom)).toMatchObject({ modId: 'poke646' });
});

it('tells the person the mod isn’t installed, on whatever screen they are on, when Half-Life isn’t installed', async () => {
  const { deliver } = setup([]);
  await screen.findByText('Home');
  await deliver('they-hunger');
  expect(await screen.findByText(NOT_INSTALLED_NOTICE)).toBeInTheDocument();
  expect(screen.queryByText(/Details of/)).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
  expect(screen.queryByText(NOT_INSTALLED_NOTICE)).toBeNull();
});
