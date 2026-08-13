import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { createStore, Provider } from 'jotai';
import { init } from '@noriginmedia/norigin-spatial-navigation';
import { Settings } from './Settings';
import { manualModeAtom, displayModeAtom, platformAtom } from '../input/inputMode';
import type { PlatformInfo } from '@shared/types';

init({ debug: false });

describe('Settings', () => {
  it('reflects the resolved display mode and updates the manual override', () => {
    const store = createStore();
    store.set(platformAtom, { os: 'macos', nodePlatform: 'darwin', isSteamDeck: false, isGameMode: false, deviceClass: 'generic-desktop', screen: { width: 1440, height: 900 } });
    render(<Provider store={store}><Settings /></Provider>);
    expect(screen.getByTestId('detected-mode').textContent).toBe('desktop');
    fireEvent.click(screen.getByRole('button', { name: 'TV' }));
    expect(store.get(manualModeAtom)).toBe('tv');
    expect(store.get(displayModeAtom)).toBe('tv');
  });
});

describe('Settings beta section', () => {
  const platform: PlatformInfo = {
    os: 'linux', nodePlatform: 'linux', isSteamDeck: false, isGameMode: false,
    deviceClass: 'generic-desktop', screen: { width: 1920, height: 1080 },
  };

  function setup(setBeta = vi.fn().mockResolvedValue({ ok: true })) {
    const store = createStore();
    store.set(platformAtom, platform);
    (window as unknown as { loadkit: unknown }).loadkit = {
      flags: { get: () => Promise.resolve({}), setBeta },
    };
    render(<Provider store={store}><Settings /></Provider>);
    return { setBeta };
  }

  const betaSwitch = () => screen.getByRole('switch', { name: /beta features/i });

  it('shows the beta toggle off by default', () => {
    setup();
    expect(betaSwitch()).toHaveAttribute('aria-checked', 'false');
  });

  it('persists the opt-in and asks for a restart', async () => {
    const { setBeta } = setup();
    fireEvent.click(betaSwitch());
    await screen.findByText(/restart loadkit/i);
    expect(setBeta).toHaveBeenCalledWith(true);
  });

  // A failed write must be visible. Silently showing the switch as ON when nothing was saved
  // produces bug reports about a state the user was never in.
  it('surfaces a write failure and leaves the switch off', async () => {
    setup(vi.fn().mockResolvedValue({ ok: false, error: 'EROFS' }));
    fireEvent.click(betaSwitch());
    await screen.findByText(/EROFS/);
    expect(betaSwitch()).toHaveAttribute('aria-checked', 'false');
  });

  // Internal flags must never be listed, or the stage stops meaning anything. Today the only
  // declared flag is internal, so the section should show its empty state.
  it('does not list internal-stage features', () => {
    setup();
    expect(screen.queryByText(/Prism instance or world/i)).toBeNull();
    expect(screen.getByText(/nothing is in beta/i)).toBeTruthy();
  });
});
