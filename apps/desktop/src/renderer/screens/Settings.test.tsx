import { describe, it, expect } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { createStore, Provider } from 'jotai';
import { init } from '@noriginmedia/norigin-spatial-navigation';
import { Settings } from './Settings';
import { manualModeAtom, displayModeAtom, platformAtom } from '../input/inputMode';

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
