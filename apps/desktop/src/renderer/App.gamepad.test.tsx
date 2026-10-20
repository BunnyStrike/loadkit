import { act, fireEvent, render, screen } from '@testing-library/react';
import { createStore, Provider } from 'jotai';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { NavIntent } from '@shared/types';
import { App } from './App';

// The real useInput/InputBridge path, driven through the evdev bridge (window.loadkit.onGamepadIntent),
// so B arrives exactly as on hardware: a synthetic Escape dispatched on window, not on the field.
vi.mock('./components/NoControllerHint', () => ({ NoControllerHint: () => null }));
vi.mock('./components/ButtonHintBar', () => ({ ButtonHintBar: () => null }));
vi.mock('./screens/Library', () => ({ Library: ({ browse }: { browse?: string }) => <div>library screen {browse ?? 'home'}</div> }));

let press: (intent: NavIntent) => void = () => {};
function setup() {
  // jsdom has no Gamepad API; GamepadPoller polls it alongside the evdev bridge used here.
  Object.defineProperty(navigator, 'getGamepads', { configurable: true, value: () => [] });
  (window as any).loadkit = {
    getSession: vi.fn(async () => null), getLibrary: vi.fn(async () => ({ favorites: [], recent: [] })),
    getCatalog: vi.fn(async () => []), getPlatformInfo: vi.fn(async () => ({ os: 'linux', nodePlatform: 'linux', isSteamDeck: false, isGameMode: false, deviceClass: 'generic-desktop', screen: { width: 1920, height: 1080 } })),
    getPresentation: vi.fn(async () => 'desktop'), onUpdateStatus: vi.fn(() => () => {}), getUpdateStatus: vi.fn(async () => ({ kind: 'idle' })),
    getTelemetry: vi.fn(async () => ({ decided: true, enabled: false })),
    onGamepadIntent: vi.fn((cb: (i: NavIntent) => void) => { press = cb; return () => {}; }),
  };
  render(<Provider store={createStore()}><App /></Provider>);
}
afterEach(() => { delete (window as any).loadkit; });

describe('App — gamepad B with the top-bar search open', () => {
  it('closes an empty search without leaving the route', async () => {
    setup();
    fireEvent.click(await screen.findByRole('button', { name: 'Apps' }));
    await screen.findByText('library screen apps');

    await act(async () => { press('search'); });
    expect(screen.getByPlaceholderText('Search')).toBeInTheDocument();

    await act(async () => { press('back'); });
    expect(screen.queryByPlaceholderText('Search')).toBeNull();
    expect(screen.getByText('library screen apps')).toBeInTheDocument();

    // With the search closed, the next B pops the route as usual. (Past useInput's 40 ms
    // same-intent dedupe window, or it reads as the same physical press.)
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); press('back'); });
    expect(await screen.findByText('library screen home')).toBeInTheDocument();
  });
});

describe('App — empty Games screen', () => {
  it('puts focus on the Back button, the only focus target there', async () => {
    setup();
    (window as any).loadkit.getGameLibrary = vi.fn(async () => []);
    fireEvent.click(await screen.findByRole('button', { name: 'Games' }));
    const back = await screen.findByRole('button', { name: 'Back' });
    await vi.waitFor(() => expect(back).toHaveClass('is-focused'));
    expect(back).toHaveAttribute('data-focus-key', 'games-back');
  });
});
