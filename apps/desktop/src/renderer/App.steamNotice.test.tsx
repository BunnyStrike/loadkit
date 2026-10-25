import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createStore, Provider } from 'jotai';
import { expect, it, vi } from 'vitest';
import { setFocus } from '@noriginmedia/norigin-spatial-navigation';
import { STEAM_CHANGE_COPY } from '@shared/mods';
import { TOPBAR_SETTINGS_FOCUS_KEY } from './lib/focusKeys';
import { App } from './App';

vi.mock('./input/useInput', () => ({ useInput: () => {} }));
vi.mock('./components/TopBar', () => ({ TopBar: ({ onSettings }: { onSettings: () => void }) => <button onClick={onSettings}>Settings</button> }));
vi.mock('./components/NoControllerHint', () => ({ NoControllerHint: () => null }));
vi.mock('./components/ButtonHintBar', () => ({ ButtonHintBar: () => null }));
vi.mock('./screens/Library', () => ({ Library: () => <div>Home</div> }));
vi.mock('./screens/Settings', () => ({ Settings: () => <div>Settings screen</div> }));
vi.mock('@noriginmedia/norigin-spatial-navigation', async (original) => ({
  ...(await original<typeof import('@noriginmedia/norigin-spatial-navigation')>()),
  setFocus: vi.fn(),
}));

it('shows the outcome of the last Steam restart on whatever screen the app opens on, once, until dismissed', async () => {
  const mods = { steamChangeResult: vi.fn().mockResolvedValue({ ok: false, reason: STEAM_CHANGE_COPY.failure }), dismissSteamChangeResult: vi.fn().mockResolvedValue(undefined) };
  (window as any).loadkit = {
    mods, getSession: vi.fn(async () => null), getLibrary: vi.fn(async () => ({ favorites: [], recent: [] })), getCatalog: vi.fn(async () => []),
    getPlatformInfo: vi.fn(async () => ({ os: 'linux', nodePlatform: 'linux', isSteamDeck: false, isGameMode: false, deviceClass: 'generic-desktop', screen: { width: 1920, height: 1080 } })),
    getPresentation: vi.fn(async () => 'desktop'), onUpdateStatus: vi.fn(() => () => {}), getUpdateStatus: vi.fn(async () => ({ kind: 'idle' })),
  };
  render(<Provider store={createStore()}><App /></Provider>);
  expect(await screen.findByRole('alert')).toHaveTextContent(STEAM_CHANGE_COPY.failure);
  fireEvent.click(screen.getByText('Settings')); // still there after navigating
  expect(screen.getByRole('alert')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
  await waitFor(() => expect(mods.dismissSteamChangeResult).toHaveBeenCalledOnce());
  expect(screen.queryByRole('alert')).toBeNull();
  expect(setFocus).toHaveBeenCalledWith(TOPBAR_SETTINGS_FOCUS_KEY);
});
